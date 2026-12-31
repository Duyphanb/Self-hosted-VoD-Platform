package com.vodplatform.worker.queue;

import static com.vodplatform.worker.queue.WorkerDiskLedger.Decision.GRANTED;
import static com.vodplatform.worker.queue.WorkerDiskLedger.Decision.MISMATCH;
import static com.vodplatform.worker.queue.WorkerDiskLedger.Decision.PAUSED;
import static java.util.concurrent.TimeUnit.SECONDS;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.function.LongSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.ImmediateRequeueAmqpException;

/** D4 registry. Only one delivery may own the provisional hold. Finished storage tails can overlap it. */
final class WorkerDiskAdmission implements AutoCloseable {
    private static final Logger log = LoggerFactory.getLogger(WorkerDiskAdmission.class);
    private static final long TAIL = SECONDS.toNanos(15);
    private final Map<UUID, Reservation> live = new ConcurrentHashMap<>();
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("worker-disk-ledger").factory());
    private final WorkerDiskLedger ledger;
    private final long waitBudget;
    private final LongSupplier clock;
    private final Sleeper sleeper;
    private final long started;

    WorkerDiskAdmission(WorkerDiskLedger ledger, int waitSeconds, LongSupplier clock, Sleeper sleeper) {
        this.ledger = ledger;
        waitBudget = SECONDS.toNanos(waitSeconds);
        this.clock = clock;
        this.sleeper = sleeper;
        started = clock.getAsLong();
    }

    UUID incarnation() {
        return ledger.incarnation();
    }

    void awaitPredecessorTail() {
        long remaining;
        while ((remaining = TAIL - (clock.getAsLong() - started)) > 0) sleep(remaining);
    }

    void register() {
        awaitPredecessorTail();
        try {
            ledger.register();
        } catch (SQLException ignored) {
            throw new IllegalStateException("Worker disk ledger registration failed");
        }
        timer.scheduleAtFixedRate(this::maintain, 5, 5, SECONDS);
    }

    Reservation begin(UUID job, Runnable requireRunning) {
        return begin(job, requireRunning, false);
    }

    Reservation beginSandbox(UUID job, Runnable requireRunning) {
        return begin(job, requireRunning, true);
    }

    private Reservation begin(UUID job, Runnable requireRunning, boolean sandbox) {
        var reservation = new Reservation(job, requireRunning, sandbox);
        live.put(reservation.id, reservation);
        return reservation;
    }

    void maintain() {
        for (var reservation : live.values()) {
            try {
                reservation.poll();
            } catch (SQLException | IOException | RuntimeException ignored) {
                log.error("Worker disk ledger report or release deferred for job {}", reservation.job);
            }
        }
        try {
            ledger.reconcile(() -> live.keySet().toArray(UUID[]::new));
        } catch (SQLException | RuntimeException ignored) {
            log.error("Worker disk ledger reconciliation deferred");
        }
    }

    final class Reservation {
        private final UUID job;
        private final UUID id = UUID.randomUUID();
        private final Runnable requireRunning;
        private final boolean sandbox;
        private boolean finalized;
        private boolean releasing;
        private boolean wrote;
        private long stopped;
        private Path segments;
        private long local;
        private long uploaded;
        private boolean reporting;

        private Reservation(UUID job, Runnable requireRunning, boolean sandbox) {
            this.sandbox = sandbox;
            this.job = job;
            this.requireRunning = requireRunning;
        }

        private Runnable onWait = () -> {};

        void onWait(Runnable callback) {
            onWait = callback;
        }

        boolean admit(long bytes, boolean last) {
            long remaining = waitBudget;
            long elapsed = 0;
            while (true) {
                var decision = retry(() -> sandbox
                        ? ledger.reserveSandbox(id, job, bytes)
                        : ledger.reserve(id, job, bytes, last));
                if (decision == GRANTED) {
                    finalized = last;
                    return true;
                }
                if (decision == MISMATCH) log.error("Worker disk layout mismatch for job {}", job);
                boolean paused = decision == PAUSED;
                // A poll that observes PAUSED cannot attribute the preceding interval to a shortage.
                if (!paused) remaining -= elapsed;
                if (!paused && remaining <= 0) return false;
                long start = clock.getAsLong();
                long interval = paused ? SECONDS.toNanos(30) : Math.min(remaining, SECONDS.toNanos(30));
                while (clock.getAsLong() - start < interval) {
                    requireRunning.run();
                    onWait.run();
                    sleep(Math.min(SECONDS.toNanos(1), interval - (clock.getAsLong() - start)));
                }
                elapsed = paused ? 0 : clock.getAsLong() - start;
            }
        }

        void awaitStorageTail() {
            while (wrote && clock.getAsLong() - stopped < TAIL) sleep(SECONDS.toNanos(1));
        }

        // D2: during a split the raw file is the only closed, verified input. FFmpeg can seek
        // in the MKV and the SUP readers hold their FIFOs until it exits. Refresh R on each poll.
        // The synchronized report after every writer closes replaces R with S + G before raw deletion.
        synchronized void splitting() {
            reporting = true;
        }

        // Only closed immutable segments are eligible. The sink may replace the playlist until it stops.
        synchronized void encoding(Path directory) {
            segments = directory;
            reporting = true;
        }

        UUID reservationId() {
            return id;
        }

        synchronized void uploading() {
            reporting = true;
            wrote = true;
        }

        synchronized void stored(long bytes) {
            uploaded = Math.addExact(uploaded, bytes);
        }

        synchronized long uploadedBytes() {
            return uploaded;
        }

        synchronized void storageEnded() {
            if (wrote) stopped = clock.getAsLong();
        }

        synchronized void beforeWorkspaceRemoval() {
            // The remote files still exist during finish and any subsequent READY tail.
            report(uploaded);
        }

        synchronized void report(long bytes) {
            segments = null;
            reporting = false;
            local = bytes;
            uploaded = 0;
            retry(() -> {
                ledger.report(id, bytes);
                return null;
            });
        }

        synchronized void release() {
            releasing = true;
            if (wrote && clock.getAsLong() - stopped < TAIL) return;
            // Clear a provisional hold before the next delivery. An old finalized tail never clears a newer hold.
            retry(() -> {
                delete();
                return null;
            });
        }

        private void delete() throws SQLException {
            if (sandbox) ledger.releaseSandbox(id);
            else ledger.release(id, !finalized);
            live.remove(id);
        }

        private synchronized void poll() throws SQLException, IOException {
            if (live.get(id) != this) return;
            if (releasing) {
                if (!wrote || clock.getAsLong() - stopped >= TAIL) delete();
            } else if (reporting) {
                long bytes = local + uploaded;
                if (segments != null && Files.isDirectory(segments)) {
                    try (var files = Files.newDirectoryStream(segments, "*.ts")) {
                        for (var segment : files) bytes = Math.addExact(bytes, Files.size(segment));
                    }
                }
                ledger.report(id, bytes);
            }
        }

        private <T> T retry(Operation<T> operation) {
            long delayMillis = 100;
            while (true) {
                requireRunning.run();
                try {
                    return operation.run();
                } catch (SQLException failure) {
                    if ("P0190".equals(failure.getSQLState())) {
                        log.error("Worker disk ledger incarnation superseded for job {}", job);
                    } else if (delayMillis == 100) {
                        log.warn("Worker job {} waiting for disk ledger", job);
                    }
                    sleep(delayMillis * 1_000_000L);
                    delayMillis = Math.min(5000, delayMillis * 2);
                }
            }
        }
    }

    private void sleep(long nanos) {
        if (nanos <= 0) return;
        try {
            sleeper.sleep(nanos);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
            throw new ImmediateRequeueAmqpException("Worker stopped during disk admission");
        }
    }

    @Override
    public void close() {
        timer.shutdownNow();
    }

    @FunctionalInterface
    interface Sleeper {
        void sleep(long nanos) throws InterruptedException;
    }

    @FunctionalInterface
    private interface Operation<T> {
        T run() throws SQLException;
    }
}
