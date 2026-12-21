package com.vodplatform.worker.queue;

import java.awt.color.ICC_ColorSpace;
import java.awt.color.ICC_Profile;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;
import java.util.zip.CRC32;
import java.util.zip.InflaterInputStream;

/** Sandbox-only metadata preflight. The compressed pixels still require a complete D25 decode. */
record ArtworkHeader(int width, int height, int orientation, ICC_ColorSpace profile) {
    private static final int PROFILE_LIMIT = 512 * 1024;

    static ArtworkHeader inspect(byte[] data, String type) throws IOException {
        if (data.length < 12 || data.length > 8388608) throw invalid();
        try {
            var bytes = ByteBuffer.wrap(data);
            var header = switch (type) {
                case "image/png" -> png(bytes);
                case "image/jpeg" -> jpeg(bytes);
                case "image/webp" -> webp(bytes.order(ByteOrder.LITTLE_ENDIAN));
                default -> throw invalid();
            };
            if (header.width < 1 || header.height < 1 || header.width > 4096 || header.height > 4096
                    || (long) header.width * header.height > 12000000) throw invalid();
            return header;
        } catch (RuntimeException malformed) {
            throw invalid();
        }
    }

    private static ArtworkHeader png(ByteBuffer bytes) throws IOException {
        if (bytes.getLong() != 0x89504e470d0a1a0aL) throw invalid();
        int width = 0;
        int height = 0;
        int rotation = 1;
        boolean pixels = false;
        ICC_ColorSpace color = null;
        boolean profile = false;
        while (bytes.remaining() >= 12) {
            int length = bytes.getInt();
            if (length < 0 || length > bytes.remaining() - 8) throw invalid();
            int tag = bytes.getInt();
            int start = bytes.position();
            var crc = new CRC32();
            crc.update(bytes.array(), start - 4, length + 4);
            if ((int) crc.getValue() != bytes.getInt(start + length)) throw invalid();
            if (start == 16 && tag != 0x49484452) throw invalid();
            switch (tag) {
                case 0x49484452 -> {
                    if (start != 16 || length != 13) throw invalid();
                    width = bytes.getInt(start);
                    height = bytes.getInt(start + 4);
                }
                case 0x6163544c, 0x6663544c, 0x66644154 -> throw invalid();
                case 0x49444154 -> pixels = true;
                case 0x65584966 -> rotation = exif(bytes.slice(start, length));
                case 0x69434350 -> {
                    if (profile || pixels) throw invalid();
                    profile = true;
                    int end = start;
                    while (end < start + length && bytes.get(end) != 0) end++;
                    if (end == start || end - start > 79 || end + 2 >= start + length
                            || bytes.get(end + 1) != 0) throw invalid();
                    try (var input = new InflaterInputStream(new ByteArrayInputStream(
                            bytes.array(), end + 2, start + length - end - 2))) {
                        color = rgbProfile(input.readNBytes(PROFILE_LIMIT + 1));
                    }
                }
                case 0x49454e44 -> {
                    if (!pixels || length != 0 || bytes.remaining() != 4) throw invalid();
                    return new ArtworkHeader(width, height, rotation, color);
                }
                default -> { }
            }
            bytes.position(start + length + 4);
        }
        throw invalid();
    }

    private static ArtworkHeader jpeg(ByteBuffer bytes) throws IOException {
        if (bytes.getShort() != (short) 0xffd8) throw invalid();
        int width = 0;
        int height = 0;
        int rotation = 1;
        boolean scan = false;
        ICC_ColorSpace color = null;
        boolean profile = false;
        while (bytes.hasRemaining()) {
            if (bytes.get() != -1) {
                if (!scan) throw invalid();
                continue;
            }
            int marker;
            do {
                marker = Byte.toUnsignedInt(bytes.get());
            } while (marker == 255);
            if (scan && (marker == 0 || marker >= 0xd0 && marker <= 0xd7)) continue;
            if (marker == 0xd9) {
                if (!scan || bytes.hasRemaining()) throw invalid();
                return new ArtworkHeader(width, height, rotation, color);
            }
            if (marker == 0xd8 || marker == 0xdc) throw invalid();
            int length = Short.toUnsignedInt(bytes.getShort()) - 2;
            int start = bytes.position();
            if (length < 0 || length > bytes.remaining()) throw invalid();
            if (marker == 0xc0 || marker == 0xc1 || marker == 0xc2) {
                if (width != 0 || length < 6 || bytes.get(start) != 8) throw invalid();
                height = Short.toUnsignedInt(bytes.getShort(start + 1));
                width = Short.toUnsignedInt(bytes.getShort(start + 3));
                int channels = bytes.get(start + 5);
                if (channels != 1 && channels != 3) throw invalid();
            } else if (marker == 0xda) {
                if (width == 0) throw invalid();
                scan = true;
            } else if (marker == 0xe1 && length >= 6 && bytes.getInt(start) == 0x45786966) {
                rotation = exif(bytes.slice(start + 6, length - 6));
            } else if (marker == 0xe2 && length >= 14 && bytes.getInt(start) == 0x4943435f) {
                if (profile || bytes.get(start + 12) != 1 || bytes.get(start + 13) != 1) throw invalid();
                profile = true;
                color = rgbProfile(Arrays.copyOfRange(bytes.array(), start + 14, start + length));
            }
            bytes.position(start + length);
        }
        throw invalid();
    }

    private static ArtworkHeader webp(ByteBuffer bytes) throws IOException {
        if (bytes.getInt() != 0x46464952 || bytes.getInt() != bytes.limit() - 8
                || bytes.getInt() != 0x50424557) throw invalid();
        int width = 0;
        int height = 0;
        int rotation = 1;
        ICC_ColorSpace color = null;
        boolean profile = false;
        int canvasWidth = 0;
        int canvasHeight = 0;
        while (bytes.hasRemaining()) {
            int tag = bytes.getInt();
            int length = bytes.getInt();
            int start = bytes.position();
            if (length < 0 || length > bytes.remaining()) throw invalid();
            switch (tag) {
                case 0x58385056 -> {
                    if (start != 20 || length != 10 || (bytes.get(start) & 2) != 0) throw invalid();
                    canvasWidth = (bytes.getInt(start + 4) & 0xffffff) + 1;
                    canvasHeight = (bytes.getInt(start + 6) >>> 8) + 1;
                }
                case 0x20385056 -> {
                    if (width != 0 || length < 10 || (bytes.getInt(start + 3) & 0xffffff) != 0x2a019d) throw invalid();
                    width = bytes.getShort(start + 6) & 0x3fff;
                    height = bytes.getShort(start + 8) & 0x3fff;
                }
                case 0x4c385056 -> {
                    if (width != 0 || length < 5 || bytes.get(start) != 47) throw invalid();
                    int dimensions = bytes.getInt(start + 1);
                    width = (dimensions & 0x3fff) + 1;
                    height = ((dimensions >>> 14) & 0x3fff) + 1;
                }
                case 0x50434349 -> {
                    if (profile || length > PROFILE_LIMIT) throw invalid();
                    profile = true;
                    color = rgbProfile(Arrays.copyOfRange(bytes.array(), start, start + length));
                }
                case 0x46495845 -> rotation = exif(bytes.slice(start, length));
                case 0x48504c41, 0x20504d58 -> { }
                default -> throw invalid();
            }
            bytes.position(start + length + (length & 1));
        }
        if (canvasWidth != 0 && (canvasWidth != width || canvasHeight != height)) throw invalid();
        return new ArtworkHeader(width, height, rotation, color);
    }

    private static int exif(ByteBuffer data) throws IOException {
        if (data.getInt(0) == 0x45786966) data = data.slice(6, data.limit() - 6);
        short order = data.getShort();
        if (order == 0x4949) data.order(ByteOrder.LITTLE_ENDIAN);
        else if (order != 0x4d4d) throw invalid();
        if (data.getShort() != 42) throw invalid();
        int offset = data.getInt();
        int count = Short.toUnsignedInt(data.getShort(offset));
        if (offset < 8 || offset + 2L + count * 12L > data.limit()) throw invalid();
        for (int i = 0; i < count; i++) {
            int entry = offset + 2 + i * 12;
            if (data.getShort(entry) != 0x112) continue;
            if (data.getShort(entry + 2) != 3 || data.getInt(entry + 4) != 1) throw invalid();
            int value = data.getShort(entry + 8);
            if (value < 1 || value > 8) throw invalid();
            return value;
        }
        return 1;
    }

    private static ICC_ColorSpace rgbProfile(byte[] profile) throws IOException {
        if (profile.length < 128 || profile.length > PROFILE_LIMIT
                || ByteBuffer.wrap(profile).getInt() != profile.length) throw invalid();
        var space = new ICC_ColorSpace(ICC_Profile.getInstance(profile));
        if (space.getType() != java.awt.color.ColorSpace.TYPE_RGB) throw invalid();
        return space;
    }

    private static IOException invalid() {
        return new IOException("Invalid or unsupported image");
    }
}
