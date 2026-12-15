package com.vodplatform.common.web;

import com.vodplatform.encoding.exception.UploadDatabaseException;
import com.vodplatform.upload.UploadReservation;
import com.vodplatform.upload.exception.UploadCapacityException;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;

import java.io.IOException;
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
        private boolean releasing;
        private Long lastCall;
        private long storedBytes;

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
            ledger.report(id, storedBytes, null);
        }

        @Override
        public void storageEnded() {
            lastCall = clock.getAsLong();
        }

        @Override
        public synchronized void close() {
            if (releasing) return;
            releasing = true;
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
