package com.vodplatform.worker.queue;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.CREATE_NEW;
import static java.nio.file.StandardOpenOption.READ;
import static java.nio.file.StandardOpenOption.WRITE;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryNotEmptyException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/** ADR-016 D8. The trusted mount point is opened once. No path supplied by a peer is ever resolved. */
final class SandboxExchange implements AutoCloseable {
    static final String INPUT = "in-0";
    static final String OUTPUT = "out-0";
    static final String REQUEST = "request.json";
    static final String CLAIM = "claimed";
    static final String RERUN = "rerun";
    static final String CANCEL = "cancel";
    static final String STATUS = "status.json";
    static final String BOOT = "supervisor";
    static final String FENCE = "fenced";
    static final UUID CONTROL = new UUID(0, 0);
    private final SecureDirectoryStream<Path> root;

    SandboxExchange(Path mount) throws IOException {
        var directory = Files.newDirectoryStream(mount);
        if (!(directory instanceof SecureDirectoryStream<Path> secure)) {
            directory.close();
            throw new IOException("Media sandbox requires Linux secure directory operations");
        }
        root = secure;
    }

    static Path name(UUID job, String suffix) {
        Path leaf = Path.of(job + "." + suffix);
        if (leaf.getNameCount() != 1) throw new IllegalArgumentException("Not an exchange leaf");
        return leaf;
    }

    Set<UUID> jobs() throws IOException {
        Set<UUID> jobs = new HashSet<>();
        for (String leaf : entries()) {
            if (leaf.length() <= 37 || leaf.charAt(36) != '.') continue;
            String prefix = leaf.substring(0, 36);
            try {
                UUID job = UUID.fromString(prefix);
                if (!job.equals(CONTROL) && job.toString().equals(prefix)) jobs.add(job);
            } catch (IllegalArgumentException ignored) {
                // Never use an untrusted name to open or remove anything.
            }
        }
        return jobs;
    }

    Set<String> entries() throws IOException {
        Set<String> names = new HashSet<>();
        // A DirectoryStream iterator cannot be rewound. Open "." relative to the pinned handle.
        try (var listing = root.newDirectoryStream(Path.of("."), NOFOLLOW_LINKS)) {
            for (Path entry : listing) names.add(entry.getFileName().toString());
        } catch (DirectoryIteratorException failure) {
            throw failure.getCause();
        }
        return names;
    }

    boolean exists(UUID job, String leaf) throws IOException {
        return length(job, leaf) >= 0;
    }

    boolean published(UUID job, String leaf) throws IOException {
        return length(job, leaf) > 0;
    }

    private long length(UUID job, String leaf) throws IOException {
        var view = root.getFileAttributeView(name(job, leaf), BasicFileAttributeView.class, NOFOLLOW_LINKS);
        try {
            var attributes = view.readAttributes();
            if (!attributes.isRegularFile()) throw new IOException("Invalid sandbox file type");
            return attributes.size();
        } catch (NoSuchFileException missing) {
            return -1;
        }
    }

    // Reserve the inode and data page before the request is visible. Only this worker may write it.
    // A non-UUID is an unsettled dispatch, conservatively fenced if the worker dies before settlement.
    FileChannel reserveFence() throws IOException {
        var mode = PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-r-----"));
        var file = (FileChannel) root.newByteChannel(name(CONTROL, FENCE),
                Set.of(CREATE_NEW, WRITE, NOFOLLOW_LINKS), mode);
        try {
            ByteBuffer pending = ByteBuffer.allocate(36);
            while (pending.hasRemaining()) file.write(pending);
            return file;
        } catch (IOException failure) {
            file.close();
            delete(CONTROL, FENCE);
            throw failure;
        }
    }

    Object fenceKey() throws IOException {
        try {
            var view = root.getFileAttributeView(name(CONTROL, FENCE), BasicFileAttributeView.class, NOFOLLOW_LINKS);
            return view.readAttributes().fileKey();
        } catch (NoSuchFileException absent) {
            return null;
        }
    }

    // Only the supervisor takes this shared lock. The worker owns the sticky mount and the marker.
    // A decoder can rewrite BOOT, but cannot replace this inode or release another process's lock.
    FileChannel guardPendingFence(Object key) throws IOException {
        Path marker = name(CONTROL, FENCE);
        var view = root.getFileAttributeView(marker, PosixFileAttributeView.class, NOFOLLOW_LINKS);
        var owner = root.getFileAttributeView(PosixFileAttributeView.class).readAttributes().owner();
        var attributes = view.readAttributes();
        if (!key.equals(attributes.fileKey()) || !attributes.isRegularFile() || !attributes.owner().equals(owner)
                || !attributes.permissions().equals(PosixFilePermissions.fromString("rw-r-----"))) {
            throw new IOException("Unexpected sandbox fence");
        }
        var guard = (FileChannel) root.newByteChannel(marker, Set.of(READ, NOFOLLOW_LINKS));
        try {
            if (guard.tryLock(0, 1, true) == null) throw new IOException("Busy sandbox fence");
            ByteBuffer first = ByteBuffer.allocate(1);
            if (guard.read(first, 0) == 1 && first.get(0) == 0) return guard;
            // Already fenced before this supervisor took over. Do not pin the old generation again.
            guard.close();
            return null;
        } catch (IOException failure) {
            guard.close();
            throw failure;
        }
    }

    boolean fenceInUse() throws IOException {
        if (!exists(CONTROL, FENCE)) return false;
        try (FileChannel marker = open(CONTROL, FENCE);
             var lock = marker.tryLock(0, 1, false)) {
            return lock == null;
        }
    }

    void create(UUID job, String leaf, byte[] bytes) throws IOException {
        Path file = name(job, leaf);
        try (var channel = root.newByteChannel(file, Set.of(CREATE_NEW, WRITE, NOFOLLOW_LINKS))) {
            ByteBuffer data = ByteBuffer.wrap(bytes);
            while (data.hasRemaining()) channel.write(data);
        }
        // Both peers use the same group. The sticky root protects worker-owned names from replacement.
        if (leaf.equals(INPUT) || leaf.equals(REQUEST + ".tmp") || leaf.equals(STATUS + ".tmp") || leaf.equals(BOOT)) {
            root.getFileAttributeView(file, PosixFileAttributeView.class, NOFOLLOW_LINKS)
                    .setPermissions(PosixFilePermissions.fromString("rw-rw----"));
        }
    }

    void publish(UUID job, String leaf, byte[] bytes) throws IOException {
        String temp = leaf + ".tmp";
        create(job, temp, bytes);
        // renameat can overwrite. Reserve the destination exclusively first. The sticky mount prevents
        // the other uid replacing a worker reservation. A zero-length name is never a published message.
        create(job, leaf, new byte[0]);
        root.move(name(job, temp), root, name(job, leaf));
    }

    FileChannel open(UUID job, String leaf) throws IOException {
        if (!exists(job, leaf)) throw new NoSuchFileException(leaf);
        // Linux tmpfs: O_RDWR opens even a swapped-in FIFO without waiting for a writer. Positional
        // reads use pread (ESPIPE on a FIFO). Never truncate, stream-read or write the peer's file.
        return (FileChannel) root.newByteChannel(name(job, leaf), Set.of(READ, WRITE, NOFOLLOW_LINKS));
    }

    byte[] read(UUID job, String leaf, int cap) throws IOException {
        try (FileChannel channel = open(job, leaf)) {
            if (channel.size() > cap) throw new IOException("Oversized sandbox file");
            ByteBuffer data = ByteBuffer.allocate(cap + 1);
            while (data.hasRemaining()) {
                int count = channel.read(data, data.position());
                if (count < 0) break;
                if (count == 0) throw new IOException("Short sandbox read");
            }
            if (!data.hasRemaining()) throw new IOException("Oversized sandbox file");
            return java.util.Arrays.copyOf(data.array(), data.position());
        }
    }

    void delete(UUID job, String leaf) throws IOException {
        try {
            Path path = name(job, leaf);
            var attributes = root.getFileAttributeView(path, BasicFileAttributeView.class, NOFOLLOW_LINKS);
            if (!attributes.readAttributes().isDirectory()) {
                root.deleteFile(path);
                return;
            }
            try {
                root.deleteDirectory(path);
            } catch (DirectoryNotEmptyException planted) {
                // Do not descend into a hostile tree. Keep it on this bounded mount, outside the job namespace.
                root.move(path, root, name(CONTROL, "rejected-" + UUID.randomUUID()));
            }
        } catch (NoSuchFileException ignored) {
            // Partial jobs and already collected results need no special cleanup.
        }
    }

    @Override
    public void close() throws IOException {
        root.close();
    }
}
