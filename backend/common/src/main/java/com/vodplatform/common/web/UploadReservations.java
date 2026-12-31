package com.vodplatform.common.web;

import com.vodplatform.encoding.exception.UploadDatabaseException;
import com.vodplatform.upload.UploadReservation;
import com.vodplatform.upload.exception.UploadCapacityException;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;

import java.io.IOException;
import java.sql.SQLException;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;

/** D4 process registry. A request enters before INSERT and leaves only after a confirmed release. */
public final class UploadReservations {

    private static final Logger log = LoggerFactory.getLogger(UploadReservations.class);
    private static final long TAIL = Duration.ofSeconds(15).toNanos();

    interface Space {
        long total() throws IOException;
        long free() throws IOException;
    }

    private final UploadLedger ledger;
    private final Space space;
    private final long headroom;
    private final LongSupplier clock;
    private final long started;
    private final Map<UUID, Request> requests = new ConcurrentHashMap<>();
    private volatile boolean registered;

    UploadReservations(UploadLedger ledger, Space space, long headroomMb, LongSupplier clock) {
        this.ledger = ledger;
        this.space = space;
        if (headroomMb < 480) throw new IllegalArgumentException("DISK_HEADROOM_MB must cover the Silo tail");
        this.headroom = Math.multiplyExact(headroomMb, 1024 * 1024);
        this.clock = clock;
        this.started = clock.getAsLong();
    }

    @Scheduled(scheduler = "uploadLedgerScheduler", initialDelayString = "${upload.maintenance-start:PT15S}",
            fixedDelay = 1000)
    public synchronized void maintain() {
        if (clock.getAsLong() - started < TAIL) return;
        try {
            if (!registered) {
                var orphans = ledger.register(space.total(), headroom);
                registered = true;
                for (UUID id : orphans) {
                    log.warn("Inspect possible orphaned upload videoAssetId={}", id);
                }
            }
            for (Request request : requests.values()) {
                request.releaseIfDue();
            }
            // Snapshot under the SQL lock. A concurrent reserve is either already in this map or
            // its INSERT cannot yet have executed. A concurrent removal already committed its DELETE.
            ledger.reconcile(() -> requests.keySet().toArray(UUID[]::new));
        } catch (IOException | RuntimeException failure) {
            log.error("Upload ledger maintenance failed ({})", failure.getClass().getSimpleName());
        }
    }

    UUID incarnation() {
        return ledger.incarnation();
    }

    Request reserve(long bodyBytes) {
        if (!registered) throw new UploadCapacityException();
        Request request = new Request();
        requests.put(request.id, request);
        try {
            String outcome = ledger.reserve(request.id, Math.multiplyExact(bodyBytes, 2), this::free);
            if ("GRANTED".equals(outcome)) return request;
            if ("MISMATCH".equals(outcome)) log.error("Upload ledger filesystem or headroom mismatch");
        } catch (RuntimeException failure) {
            log.error("Upload admission failed ({})", failure.getClass().getSimpleName());
        }
        // Includes ambiguous commits. Release is idempotent even when no row exists.
        request.close();
        throw new UploadCapacityException();
    }

    private long free() {
        try {
            return space.free();
        } catch (IOException failure) {
            throw new UploadCapacityException();
        }
    }

    final class Request implements UploadReservation, AutoCloseable {
        private final UUID id = UUID.randomUUID();
        private boolean admitted;
        private boolean releasing;
        private Long lastCall;
        private long storedBytes;

        private String targetRevision;

        @Override
        public String targetRevision() {
            return targetRevision;
        }

        void admit(UUID episode, String revision) {
            ledger.admit(id, episode, revision);
            targetRevision = revision;
            admitted = true;
        }

        UUID id() {
            return id;
        }

        UUID incarnation() {
            return ledger.incarnation();
        }

        @Override
        public void spooled(UUID assetId, long bytes) {
            try {
                ledger.report(id, bytes, assetId);
            } catch (RuntimeException failure) {
                log.error("Cannot record upload subject ({})", failure.getClass().getSimpleName());
                throw new UploadDatabaseException();
            }
        }

        @Override
        public void stored(long bytes) {
            storedBytes = bytes;
            try {
                ledger.report(id, Math.multiplyExact(2, bytes), null);
            } catch (RuntimeException failure) {
                // A missed raise overcounts future growth. No more PUTs can start in this request.
                log.error("Cannot report stored upload ({})", failure.getClass().getSimpleName());
            }
        }

        @Override
        public void beforeDelete() {
            storedBytes = 0;
            ledger.report(id, 0, null);
        }

        @Override
        public void beforeSpoolCleanup() {
            // Returning allows Tomcat to unlink immediately. A lost commit reply is not proof of
            // the reduction. Retry just the idempotent report, outside any business transaction.
            long delay = 100;
            boolean interrupted = false;
            try {
                while (true) {
                    try {
                        ledger.report(id, storedBytes, null);
                        return;
                    } catch (RuntimeException failure) {
                        if (delay == 100) log.error("Waiting for upload footprint reduction before spool cleanup");
                        if (superseded(failure)) {
                            // The successor already reclaimed this incarnation under the domain lock.
                            log.error("Upload ledger incarnation superseded during spool cleanup");
                            return;
                        }
                    }
                    try {
                        Thread.sleep(delay);
                    } catch (InterruptedException ignored) {
                        interrupted = true;
                    }
                    delay = Math.min(5000, delay * 2);
                }
            } finally {
                if (interrupted) Thread.currentThread().interrupt();
            }
        }

        private static boolean superseded(Throwable failure) {
            for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
                if (cause instanceof SQLException sql && "P0190".equals(sql.getSQLState())) return true;
            }
            return false;
        }

        @Override
        public void storageEnded() {
            lastCall = clock.getAsLong();
        }

        @Override
        public synchronized void close() {
            if (releasing) return;
            releasing = true;
            // The object-storage tail still holds disk bytes. It cannot create another job.
            if (admitted) {
                try {
                    ledger.finishAdmission(id);
                } catch (RuntimeException failure) {
                    log.warn("Video admission release deferred to reservation cleanup");
                }
            }
            releaseIfDue();
        }

        private synchronized void releaseIfDue() {
            if (!releasing || lastCall != null && clock.getAsLong() - lastCall < TAIL) return;
            try {
                ledger.release(id);
                requests.remove(id, this);
            } catch (RuntimeException failure) {
                log.error("Upload release deferred ({})", failure.getClass().getSimpleName());
            }
        }
    }
}
