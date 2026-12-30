package com.vodplatform.worker.queue;

import com.vodplatform.worker.storage.WorkerObjectStorage;
import com.vodplatform.worker.transcode.WebpVariants;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.SQLException;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import tools.jackson.databind.json.JsonMapper;

/** Single image poller. The default turn includes reservation, dispatch, storage and database finish. */
final class ArtworkProcessor implements AutoCloseable {
    private static final Logger LOG = LoggerFactory.getLogger(ArtworkProcessor.class);
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("artwork-poll").factory());
    private final DataSource source;
    private final WorkerDiskAdmission admission;
    private final WorkerObjectStorage storage;
    private final String bucket;
    private final MediaSlot slot;
    private final MediaSandbox sandbox;
    private volatile boolean stopping;
    private int delay = 2;

    ArtworkProcessor(DataSource source, WorkerDiskAdmission admission, WorkerObjectStorage storage,
                     String bucket, MediaSlot slot, MediaSandbox sandbox) {
        this.source = source;
        this.admission = admission;
        this.storage = storage;
        this.bucket = bucket;
        this.slot = slot;
        this.sandbox = sandbox;
    }

    record Variant(String id, int width, int height, int length, String sha256) {}
    record Manifest(int width, int height, int orientation, int cropWidth, int cropHeight, List<Variant> variants) {}
    record Job(UUID id, UUID title, String kind, String state, String type, int length, String sha256,
               long fence, UUID version, Manifest manifest, boolean cleanup) {
        String staging() {
            return "staging/title-images/" + id + "/source";
        }

        String prefix(UUID token) {
            return "titles/" + title + "/" + kind + "/" + token + "/";
        }

        String original(UUID token) {
            return "sources/title-images/" + title + "/" + kind + "/" + token + "/source";
        }
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        timer.execute(this::poll);
    }

    private void poll() {
        try {
            var previous = read("recover");
            if (previous != null && !stopping) {
                slot.sandbox(() -> {
                    try {
                        clean(previous);
                    } catch (SQLException unsettled) {
                        throw new IOException("Artwork cleanup transaction unsettled");
                    }
                    return null;
                });
            }
            var job = sandbox.available() ? read("next") : null;
            if (job != null && !stopping) {
                // If busy, leave the job QUEUED without a disk reservation for the next poll.
                slot.tryArtwork(() -> {
                    process(job);
                    return null;
                });
            }
            delay = 2;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return;
        } catch (SQLException | IOException | RuntimeException failure) {
            delay = Math.min(30, delay * 2);
            LOG.warn("Artwork poll deferred ({})", failure.getClass().getSimpleName());
        } finally {
            if (!stopping) timer.schedule(this::poll, delay, TimeUnit.SECONDS);
        }
    }

    private Job read(String action) throws SQLException {
        String row = step(action, null, 0, null, null);
        return row == null ? null : JSON.readValue(row, Job.class);
    }

    private void process(Job job) throws IOException, InterruptedException {
        var reservation = admission.beginSandbox(job.id(), () -> {
            if (stopping) throw new IllegalStateException("Worker stopping");
        });
        try {
            long total = job.length() + (job.kind().equals("poster") ? 260L : 1070L) * 1024;
            if (!reservation.admit(total, true)) {
                step("short", job.id(), job.fence(), null, null);
                return;
            }
            String claim = step("claim", job.id(), job.fence(), reservation.reservationId(), null);
            if (claim == null) return;
            long fence = JSON.readTree(claim).get("fence").asLong();
            byte[] original = storage.readImageSource(bucket, job.staging(), job.length());
            if (!digest(original).equals(job.sha256())) {
                step("reject", job.id(), fence, null, null);
                return;
            }
            UUID exchange = UUID.randomUUID();
            if (step("dispatch", job.id(), fence, exchange, null) == null) return;
            MediaSandbox.Artwork art;
            try {
                art = sandbox.artwork(exchange, original, job.kind(), job.type());
            } catch (IOException invalid) {
                step("reject", job.id(), fence, null, null);
                return;
            }
            UUID version = UUID.randomUUID();
            var manifest = new Manifest(art.width(), art.height(), art.orientation(), art.cropWidth(), art.cropHeight(),
                    art.images().stream().map(ArtworkProcessor::describe).toList());
            if (step("prepare", job.id(), fence, version, manifest) == null) return;
            reservation.uploading();
            try {
                storage.putArtwork(bucket, job.original(version), original, job.type());
                reservation.stored(original.length);
                storage.verifyImageSource(bucket, job.original(version), original);
                for (var image : art.images()) {
                    storage.putArtwork(bucket, job.prefix(version) + image.size().id() + ".webp",
                            image.bytes(), "image/webp");
                    reservation.stored(image.bytes().length);
                }
            } finally {
                reservation.storageEnded();
            }
            step("finish", job.id(), fence, version, null);
        } catch (SQLException failure) {
            // The next recover operation takes the same row lock before deciding which copies to keep.
            throw new IOException("Artwork transaction unsettled");
        } finally {
            reservation.release();
        }
    }

    private void clean(Job job) throws SQLException {
        if (!job.cleanup() || !List.of("FAILED", "SUCCEEDED").contains(job.state())) return;
        try {
            if (job.version() != null && job.state().equals("FAILED")) {
                var kind = WebpVariants.Kind.valueOf(job.kind().toUpperCase(java.util.Locale.ROOT));
                for (var variant : job.manifest().variants()) {
                    if (WebpVariants.sizes(kind).stream().noneMatch(size -> size.id().equals(variant.id()))) {
                        throw new IOException("Invalid cleanup inventory");
                    }
                    storage.deleteArtwork(bucket, job.prefix(job.version()) + variant.id() + ".webp");
                }
                storage.deleteArtwork(bucket, job.original(job.version()));
            }
            storage.deleteArtwork(bucket, job.staging());
            step("clean", job.id(), job.fence(), null, null);
        } catch (IOException unavailable) {
            step("defer", job.id(), job.fence(), null, null);
        }
    }

    private String step(String action, UUID job, long fence, UUID token, Manifest manifest) throws SQLException {
        try (var connection = source.getConnection();
             var call = connection.prepareStatement("SELECT frame_api.artwork_step(?,?,?,?,?,?::jsonb)")) {
            call.setQueryTimeout(5);
            call.setString(1, action);
            call.setObject(2, admission.incarnation());
            call.setObject(3, job);
            call.setLong(4, fence);
            call.setObject(5, token);
            call.setString(6, manifest == null ? null : JSON.writeValueAsString(manifest));
            try (var rows = call.executeQuery()) {
                if (!rows.next()) throw new SQLException("No artwork result");
                return rows.getString(1);
            }
        }
    }

    private static Variant describe(WebpVariants.Image image) {
        var size = image.size();
        return new Variant(size.id(), size.width(), size.height(), image.bytes().length, digest(image.bytes()));
    }

    private static String digest(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    @Override
    public void close() {
        stopping = true;
        timer.shutdownNow();
    }
}
