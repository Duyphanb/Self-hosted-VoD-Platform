package com.vodplatform.worker.transcode;

import static com.vodplatform.worker.transcode.EncodeByteBudget.MIB;

import com.vodplatform.worker.probe.process.MediaProcessRunner;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Checks the ext4 premises of the ADR-016 D2 B + P bound before the worker accepts work. */
final class EncodeFileSystem {
    static final long BLOCK_BYTES = 4096;
    private static final Path PROC = Path.of("/proc/self/mountinfo");
    private static final Path SYS = Path.of("/sys");
    private static final Pattern MOUNT_ESCAPE = Pattern.compile("\\\\(040|011|012|134)");
    private static final Pattern CPU_RANGE = Pattern.compile("([0-9]+)(?:-([0-9]+))?");

    private EncodeFileSystem() {}

    static long verify(Path root, long fileLimit, AllocatedBytes allocated) throws IOException {
        Path path = root.toRealPath();
        var store = Files.getFileStore(path);
        Mount mount = findMount(path, Files.readAllLines(PROC));
        checkLayout(mount, store.type(), store.getBlockSize(), fileLimit);

        String device = SYS.resolve("dev/block").resolve(mount.device()).toRealPath().getFileName().toString();
        long groupPrealloc = Long.parseLong(Files.readString(SYS.resolve("fs/ext4").resolve(device)
                .resolve("mb_group_prealloc")).strip());
        long cpus = countCpus(Files.readString(SYS.resolve("devices/system/cpu/online")).strip());
        Path probe = Files.createTempFile(path, ".hls-probe-", ".tmp");
        long blocks;
        try {
            try (FileChannel output = FileChannel.open(probe, StandardOpenOption.WRITE)) {
                output.write(ByteBuffer.wrap(new byte[1]));
                output.force(true);
            }
            if (Files.size(probe) != 1) throw new IOException("Could not write the filesystem probe");
            blocks = allocated.read(probe);
        } finally {
            Files.delete(probe);
        }
        return overheadBytes(cpus, groupPrealloc, blocks);
    }

    static void checkLayout(Mount mount, String fileStoreType, long blockSize, long fileLimit) throws IOException {
        if (!"ext4".equals(mount.type()) || !"ext4".equals(fileStoreType) || blockSize != BLOCK_BYTES
                || mount.stripe()) {
            throw new IOException("The HLS byte ceiling requires ext4 with 4 KiB blocks and no stripe");
        }
        long maxBlocks = roundedBytes(fileLimit) / BLOCK_BYTES;
        long extentBlocks = 1 + (maxBlocks + 339) / 340;
        // Budget 16 blocks for the two directory updates (insertion can split the ext4 htree and its leaf).
        // The rest of the ADR's 1 MiB allowance is available for the open file's extent blocks.
        if (extentBlocks * BLOCK_BYTES + 16 * BLOCK_BYTES > MIB) {
            throw new IOException("The HLS per-file limit exceeds the extent block allowance");
        }
    }

    static long overheadBytes(long cpus, long groupPreallocBlocks, long probeBytes) throws IOException {
        if (cpus <= 0 || groupPreallocBlocks < 0 || probeBytes != BLOCK_BYTES) {
            throw new IOException("The HLS filesystem probe or ext4 preallocation parameters are invalid");
        }
        return Math.addExact(9 * MIB, Math.multiplyExact(cpus, Math.multiplyExact(groupPreallocBlocks, BLOCK_BYTES)));
    }

    static long roundedBytes(long bytes) {
        return bytes == 0 ? 0 : Math.addExact(bytes, BLOCK_BYTES - 1) / BLOCK_BYTES * BLOCK_BYTES;
    }

    static long countCpus(String online) throws IOException {
        long previous = -1;
        long count = 0;
        for (String range : online.split(",", -1)) {
            Matcher match = CPU_RANGE.matcher(range);
            if (!match.matches()) throw new IOException("Invalid host online CPU list");
            long first = Integer.parseInt(match.group(1));
            long last = match.group(2) == null ? first : Integer.parseInt(match.group(2));
            if (first <= previous || last < first) throw new IOException("Invalid host online CPU range");
            previous = last;
            count += last - first + 1;
        }
        return count;
    }

    static Mount findMount(Path path, List<String> mountInfo) throws IOException {
        Mount best = null;
        int depth = -1;
        for (String line : mountInfo) {
            String[] fields = line.split(" ");
            int separator = 6;
            while (separator < fields.length && !fields[separator].equals("-")) {
                separator++;
            }
            if (fields.length != separator + 4) {
                throw new IOException("Invalid mountinfo record");
            }
            String device = fields[2];
            Path mountPoint = unescapeMountPoint(fields[4]);
            String mountOptions = fields[5];
            String filesystem = fields[separator + 1];
            String superOptions = fields[separator + 3];
            if (!device.matches("[0-9]+:[0-9]+")) {
                throw new IOException("Invalid mountinfo record");
            }
            if (path.startsWith(mountPoint) && mountPoint.getNameCount() >= depth) {
                depth = mountPoint.getNameCount();
                best = new Mount(device, filesystem, stripe(mountOptions) || stripe(superOptions));
            }
        }
        if (best == null) throw new IOException("Could not find the HLS filesystem mount");
        return best;
    }

    private static Path unescapeMountPoint(String value) {
        String decoded = MOUNT_ESCAPE.matcher(value).replaceAll(match -> {
            int code = Integer.parseInt(match.group(1), 8);
            return Matcher.quoteReplacement(Character.toString(code));
        });
        return Path.of(decoded);
    }

    private static boolean stripe(String options) {
        for (String option : options.split(",")) {
            if (option.equals("stripe") || option.startsWith("stripe=")) return true;
        }
        return false;
    }

    static long allocatedBytes(Path path) throws IOException {
        ByteArrayOutputStream stdout = new ByteArrayOutputStream(32);
        try {
            // GNU stat %b reports st_blocks, in 512-byte units. It reports directory allocation as well.
            var result = new MediaProcessRunner().run(List.of("/usr/bin/stat", "-c", "%b", "--", path.toString()),
                    Duration.ofSeconds(3), (bytes, length) -> {
                        if (stdout.size() + length > 32) throw new IllegalStateException("Unexpected stat output");
                        stdout.write(bytes, 0, length);
                    }, (bytes, length) -> {});
            if (!result.succeeded()) throw new IOException("Could not read allocated HLS blocks");
            long blocks = Long.parseLong(stdout.toString(StandardCharsets.US_ASCII).strip());
            if (blocks < 0) throw new IOException("Invalid allocated HLS block count");
            return Math.multiplyExact(blocks, 512);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("Reading allocated HLS blocks was interrupted", e);
        } catch (RuntimeException e) {
            throw new IOException("Invalid allocated HLS block count", e);
        }
    }

    record Mount(String device, String type, boolean stripe) {}

    @FunctionalInterface
    interface AllocatedBytes {
        long read(Path path) throws IOException;
    }
}
