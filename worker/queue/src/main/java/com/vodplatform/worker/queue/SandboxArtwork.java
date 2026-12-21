package com.vodplatform.worker.queue;

import com.vodplatform.worker.transcode.WebpVariants;
import com.vodplatform.worker.transcode.WebpVariants.Size;
import java.awt.color.ColorSpace;
import java.awt.image.BufferedImage;
import java.awt.image.ColorConvertOp;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;

/** Runs only inside the D8 supervisor. No raw raster or trial file is shared with the worker. */
record SandboxArtwork(SandboxExchange files, Path mount, UUID job, SandboxOperation operation, long start) {
    static final String INFO = "out-info";
    private static final List<String> COMMAND = List.of("/usr/bin/setsid", "/usr/bin/prlimit",
            "--as=536870912", "--fsize=1100000", "--cpu=10", "--core=0", "--", "/usr/bin/ffmpeg",
            "-nostdin", "-v", "error", "-xerror", "-y", "-threads", "1", "-filter_threads", "1");

    void produce() throws IOException, InterruptedException {
        var header = ArtworkHeader.inspect(files.read(job, SandboxExchange.INPUT, 8388608), operation.type());
        var sizes = WebpVariants.sizes(operation.kind());
        boolean rotated = header.orientation() >= 5;
        int width = rotated ? header.height() : header.width();
        int height = rotated ? header.width() : header.height();
        var largest = sizes.stream().filter(size -> width >= size.width() && height >= size.height())
                .reduce((first, second) -> second).orElseThrow(() -> new IOException("Undersized crop"));
        int unit = operation.kind() == WebpVariants.Kind.POSTER ? 2 : 16;
        int vertical = unit == 2 ? 3 : 9;
        int scale = Math.min(width / unit, height / vertical);
        int cropWidth = scale * unit;
        int cropHeight = scale * vertical;
        byte[] pixels = decode(header, cropWidth, cropHeight, largest);
        convert(pixels, largest, header);
        List<WebpVariants.Image> images;
        try {
            images = WebpVariants.encode(operation.kind(), size -> size.width() <= largest.width(),
                    (size, quality) -> trial(pixels, largest, size, quality));
        } catch (UncheckedIOException failure) {
            throw failure.getCause();
        }
        if (images.isEmpty()) throw new IOException("No minimum artwork");
        for (var image : images) {
            files.create(job, "out-" + sizes.indexOf(image.size()), image.bytes());
        }
        var metadata = ByteBuffer.allocate(20).putInt(header.width()).putInt(header.height())
                .putInt(header.orientation()).putInt(cropWidth).putInt(cropHeight);
        files.create(job, INFO, metadata.array());
    }

    private byte[] decode(ArtworkHeader header, int width, int height, Size largest)
            throws IOException, InterruptedException {
        String codec = switch (operation.type()) {
            case "image/png" -> "png";
            case "image/jpeg" -> "mjpeg";
            case "image/webp" -> "webp";
            default -> throw new IOException("Invalid image type");
        };
        String rotation = switch (header.orientation()) {
            case 2 -> "hflip,";
            case 3 -> "hflip,vflip,";
            case 4 -> "vflip,";
            case 5 -> "transpose=clock,hflip,";
            case 6 -> "transpose=clock,";
            case 7 -> "transpose=clock,vflip,";
            case 8 -> "transpose=cclock,";
            default -> "";
        };
        // Reject a decoder/header disagreement before scaling. A negative crop width fails closed.
        int orientedWidth = header.orientation() >= 5 ? header.height() : header.width();
        int orientedHeight = header.orientation() >= 5 ? header.width() : header.height();
        String filter = "format=rgba," + rotation + "crop='if(eq(iw," + orientedWidth + ")*eq(ih,"
                + orientedHeight + ")," + width + ",-1)':" + height
                + ",scale=" + largest.width() + ":" + largest.height() + ":flags=lanczos,format=rgba";
        int length = largest.width() * largest.height() * 4;
        byte[] pixels = run(List.of("-noautorotate", "-f", codec.equals("mjpeg") ? "jpeg_pipe" : codec + "_pipe",
                "-codec_whitelist", codec, "-protocol_whitelist", "file", "-i", "file:" + job + ".in-0",
                "-map", "0:v:0", "-vf", filter, "-frames:v", "1", "-threads", "1", "-f", "rawvideo",
                "-protocol_whitelist", "file", "file:/dev/stdout"), null, length);
        if (pixels.length != length) throw new IOException("Short image decode");
        return pixels;
    }

    private void convert(byte[] pixels, Size size, ArtworkHeader header) throws IOException {
        int width = size.width();
        var row = new BufferedImage(width, 1, BufferedImage.TYPE_3BYTE_BGR);
        byte[] rgb = new byte[width * 3];
        var conversion = header.profile() == null ? null : new ColorConvertOp(header.profile(),
                ColorSpace.getInstance(ColorSpace.CS_sRGB), null);
        for (int y = 0; y < size.height(); y++) {
            if (y % 32 == 0) check();
            int offset = y * width * 4;
            for (int x = 0; x < width; x++) {
                System.arraycopy(pixels, offset + x * 4, rgb, x * 3, 3);
            }
            if (conversion != null) {
                row.getRaster().setDataElements(0, 0, width, 1, rgb);
                var result = conversion.filter(row.getRaster(), null);
                result.getDataElements(0, 0, width, 1, rgb);
            }
            for (int x = 0; x < width; x++) {
                int alpha = pixels[offset + x * 4 + 3] & 255;
                for (int channel = 0; channel < 3; channel++) {
                    int value = rgb[x * 3 + channel] & 255;
                    pixels[offset + x * 4 + channel] = (byte) ((value * alpha + 16 * (255 - alpha) + 127) / 255);
                }
                pixels[offset + x * 4 + 3] = -1;
            }
        }
    }

    private byte[] trial(byte[] pixels, Size input, Size size, int quality) {
        try {
            return run(List.of("-f", "rawvideo", "-video_size", input.width() + "x" + input.height(),
                    "-pixel_format", "rgba", "-codec_whitelist", "rawvideo", "-protocol_whitelist", "file",
                    "-i", "file:/dev/stdin", "-vf", "scale=" + size.width() + ":" + size.height()
                            + ":flags=lanczos,format=yuv420p", "-frames:v", "1", "-threads", "1",
                    "-c:v", "libwebp", "-quality", Integer.toString(quality), "-map_metadata", "-1",
                    "-f", "webp", "-protocol_whitelist", "file", "file:/dev/stdout"), pixels, size.kib() * 1024);
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw new UncheckedIOException(new IOException("Sandbox interrupted"));
        }
    }

    private void check() throws IOException {
        if (files.exists(job, SandboxExchange.CANCEL) || System.nanoTime() - start >= TimeUnit.SECONDS.toNanos(20)) {
            throw new IOException("Sandbox cancelled or expired");
        }
    }

    private byte[] run(List<String> arguments, byte[] source, int cap) throws IOException, InterruptedException {
        check();
        var command = new ArrayList<>(COMMAND);
        command.addAll(arguments);
        var builder = new ProcessBuilder(command).directory(mount.toFile())
                .redirectError(ProcessBuilder.Redirect.DISCARD);
        builder.environment().clear();
        var process = builder.start();
        var output = new FutureTask<byte[]>(() -> {
            try (var stream = process.getInputStream()) {
                byte[] data = stream.readNBytes(cap + 1);
                stream.transferTo(java.io.OutputStream.nullOutputStream());
                return data;
            }
        });
        var input = new FutureTask<Void>(() -> {
            try (var stream = process.getOutputStream()) {
                if (source != null) stream.write(source);
            }
            return null;
        });
        try {
            Thread.startVirtualThread(output);
            Thread.startVirtualThread(input);
            while (!process.waitFor(25, TimeUnit.MILLISECONDS)) check();
            check();
            if (process.exitValue() != 0) throw new IOException("Image codec rejected input");
            input.get(1, TimeUnit.SECONDS);
            return output.get(1, TimeUnit.SECONDS);
        } catch (ExecutionException | java.util.concurrent.TimeoutException failed) {
            throw new IOException("Image I/O failed");
        } finally {
            SandboxSupervisor.stopGroup(process);
        }
    }
}
