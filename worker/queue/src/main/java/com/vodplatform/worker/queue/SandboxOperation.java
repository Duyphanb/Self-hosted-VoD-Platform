package com.vodplatform.worker.queue;

import static java.nio.charset.StandardCharsets.US_ASCII;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/** Closed operation names carry the requested slot and declared image format. */
enum SandboxOperation {
    CHECK_FRAME, CHAPTERS,
    POSTER_JPEG, POSTER_PNG, POSTER_WEBP,
    BACKDROP_JPEG, BACKDROP_PNG, BACKDROP_WEBP;

    static SandboxOperation artwork(String kind, String type) throws IOException {
        for (var operation : values()) {
            if (operation != CHECK_FRAME && operation != CHAPTERS && operation.kind().name().equalsIgnoreCase(kind)
                    && operation.type().equals(type)) return operation;
        }
        throw new IOException("Unsupported artwork operation");
    }

    com.vodplatform.worker.transcode.WebpVariants.Kind kind() {
        return com.vodplatform.worker.transcode.WebpVariants.Kind.valueOf(name().split("_")[0]);
    }

    String type() {
        return "image/" + name().split("_")[1].toLowerCase(java.util.Locale.ROOT);
    }

    static final int INPUT_BYTES = 16 * 16 * 3;
    static final int OUTPUT_BYTES = 54 + INPUT_BYTES;

    byte[] request() {
        return ("{\"operation\":\"" + name() + "\"}").getBytes(US_ASCII);
    }

    // Canonical wire forms only. No unknown or duplicate properties, argv, paths or codec strings.
    static SandboxOperation parse(byte[] request) throws IOException {
        for (var operation : values()) {
            if (Arrays.equals(operation.request(), request)) return operation;
        }
        throw new IOException("Unknown sandbox request");
    }

    List<String> command(UUID job) {
        return List.of("/usr/bin/setsid", "/usr/bin/prlimit", "--as=536870912", "--fsize=" + OUTPUT_BYTES,
                "--cpu=10", "--core=0", "--", "/usr/bin/ffmpeg", "-nostdin", "-v", "error", "-xerror", "-n",
                "-threads", "1", "-filter_threads", "1", "-f", "rawvideo", "-pixel_format", "rgb24",
                "-video_size", "16x16", "-codec_whitelist", "rawvideo", "-protocol_whitelist", "file",
                "-i", "file:" + job + ".in-0", "-frames:v", "1", "-threads", "1", "-c:v", "bmp",
                "-f", "image2pipe", "-protocol_whitelist", "file", "file:" + job + ".out-0");
    }

    byte[] validate(byte[] bytes) throws IOException {
        var header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        if (bytes.length != OUTPUT_BYTES || bytes[0] != 'B' || bytes[1] != 'M'
                || header.getInt(2) != bytes.length || header.getInt(10) != 54 || header.getInt(14) != 40
                || header.getInt(18) != 16 || header.getInt(22) != 16 || header.getShort(26) != 1
                || header.getShort(28) != 24 || header.getInt(30) != 0) {
            throw new IOException("Invalid sandbox result");
        }
        return bytes;
    }
}
