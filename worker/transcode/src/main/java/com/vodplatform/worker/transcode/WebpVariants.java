package com.vodplatform.worker.transcode;

import java.util.ArrayList;
import java.util.List;
import java.util.function.BiFunction;

/** D2 budgets for the existing worker. The input decoder belongs to the caller's isolation boundary. */
public final class WebpVariants {
    public enum Kind { POSTER, BACKDROP, FRAME }

    public record Size(String id, int width, int height, int kib) {}
    public record Image(Size size, byte[] bytes) {}

    private static final List<Size> POSTER = List.of(new Size("p192", 192, 288, 36),
            new Size("p384", 384, 576, 80), new Size("p576", 576, 864, 144));
    private static final List<Size> WIDE = List.of(new Size("w320", 320, 180, 40),
            new Size("w640", 640, 360, 100), new Size("w960", 960, 540, 180),
            new Size("w1440", 1440, 810, 300), new Size("w1920", 1920, 1080, 450));

    public static List<Size> sizes(Kind kind) {
        return switch (kind) {
            case POSTER -> POSTER;
            case BACKDROP -> WIDE;
            case FRAME -> WIDE.subList(0, 3);
        };
    }

    public static List<Image> encode(Kind kind, java.util.function.Predicate<Size> fits,
                              BiFunction<Size, Integer, byte[]> trial) {
        List<Image> result = new ArrayList<>();
        for (Size size : sizes(kind)) {
            if (!fits.test(size)) break;
            for (int quality = 85; quality >= 70; quality -= 5) {
                byte[] bytes = trial.apply(size, quality);
                if (bytes.length > size.kib() * 1024) continue;
                if (!valid(bytes, size)) throw new IllegalStateException("Invalid static WebP");
                result.add(new Image(size, bytes));
                break;
            }
            if (result.isEmpty()) break;
        }
        return List.copyOf(result);
    }

    // The fixed libwebp lossy encoder produces one VP8 chunk, without metadata, alpha or animation.
    public static boolean valid(byte[] data, Size size) {
        if (data.length < 30) return false;
        var bytes = java.nio.ByteBuffer.wrap(data).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        int length = bytes.getInt(16);
        return bytes.getInt(0) == 0x46464952 && bytes.getInt(4) == data.length - 8
                && bytes.getInt(8) == 0x50424557 && bytes.getInt(12) == 0x20385056
                && length >= 10 && length + (length & 1) == data.length - 20
                && (data[20] & 1) == 0 && data[23] == (byte) 0x9d && data[24] == 1 && data[25] == 42
                && bytes.getShort(26) == size.width() && bytes.getShort(28) == size.height();
    }
}
