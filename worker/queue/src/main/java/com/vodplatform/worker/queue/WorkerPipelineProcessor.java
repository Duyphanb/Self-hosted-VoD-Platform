package com.vodplatform.worker.queue;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.INSUFFICIENT_DISK;
import static com.vodplatform.worker.probe.WorkerFailureCode.INTERNAL_ERROR;
import static com.vodplatform.worker.probe.WorkerFailureCode.STORAGE_ERROR;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.CREATE_NEW;
import static java.nio.file.StandardOpenOption.WRITE;

import com.vodplatform.worker.cleanup.AttemptPrefixCleanup;
import com.vodplatform.worker.cleanup.JobWorkspace;
import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.StreamSelection;
import com.vodplatform.worker.probe.StreamSelector;
import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.queue.WorkerDiskAdmission.Reservation;
import com.vodplatform.worker.queue.messaging.EncodingJobMessage;
import com.vodplatform.worker.queue.messaging.EncodingJobProcessor;
import com.vodplatform.worker.status.WorkerJobStatus;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.status.WorkerJobStatus.CommitOutcomeUnknownException;
import com.vodplatform.worker.status.WorkerJobStatus.Completion;
import com.vodplatform.worker.status.WorkerJobStatus.Failed;
import com.vodplatform.worker.status.WorkerJobStatus.Finish;
import com.vodplatform.worker.status.WorkerJobStatus.FinishOutcome;
import com.vodplatform.worker.status.WorkerJobStatus.HlsObject;
import com.vodplatform.worker.status.WorkerJobStatus.RawObject;
import com.vodplatform.worker.status.WorkerJobStatus.Ready;
import com.vodplatform.worker.storage.HlsUploadService;
import com.vodplatform.worker.storage.WorkerObjectStorage;
import com.vodplatform.worker.transcode.FfmpegHlsService;
import com.vodplatform.worker.transcode.HlsOutput;
import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.time.Duration;
import java.util.List;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.amqp.ImmediateRequeueAmqpException;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;

/** Processes one delivery. A normal return means the broker can acknowledge it. */
final class WorkerPipelineProcessor implements EncodingJobProcessor {
    private static final Logger log = LoggerFactory.getLogger(WorkerPipelineProcessor.class);
    private final WorkerJobStatus status;
    private final JobWorkspace workspace;
    private final WorkerDiskBudget disk;
    private final WorkerObjectStorage storage;
    private final StreamSelector probe;
    private final FfmpegHlsService transcode;
    private final HlsUploadService upload;
    private final AttemptPrefixCleanup cleanup;
    private final String rawBucket;
    private final WorkerDiskAdmission admission;
    private final Runnable haltWorker;
    private final MediaSlot slot;
    private final FramePublication frames;
    private final MediaSandbox sandbox;
    private volatile boolean stopping;
    private volatile boolean stopRequested;
    private volatile boolean fenced;
    private boolean claimed;

    private final int heartbeatSeconds;

    WorkerPipelineProcessor(WorkerJobStatus status, JobWorkspace workspace, WorkerDiskBudget disk,
            WorkerObjectStorage storage, StreamSelector probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, String rawBucket, WorkerDiskAdmission admission,
            MediaSlot slot) {
        this(status, workspace, disk, storage, probe, transcode, upload, cleanup, rawBucket, admission,
                () -> Runtime.getRuntime().halt(1), slot);
    }

    WorkerPipelineProcessor(WorkerJobStatus status, JobWorkspace workspace, WorkerDiskBudget disk,
            WorkerObjectStorage storage, StreamSelector probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, String rawBucket, WorkerDiskAdmission admission,
            Runnable haltWorker, MediaSlot slot) {
        this(status, workspace, disk, storage, probe, transcode, upload, cleanup, rawBucket, admission,
                haltWorker, slot, new FramePublication(status, upload, disk, "vod-thumbnails", 20));
    }

    WorkerPipelineProcessor(WorkerJobStatus status, JobWorkspace workspace, WorkerDiskBudget disk,
            WorkerObjectStorage storage, StreamSelector probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, String rawBucket, WorkerDiskAdmission admission,
            Runnable haltWorker, MediaSlot slot, FramePublication frames) {
        this(status, workspace, disk, storage, probe, transcode, upload, cleanup, rawBucket, admission,
                haltWorker, slot, frames, 10);
    }

    WorkerPipelineProcessor(WorkerJobStatus status, JobWorkspace workspace, WorkerDiskBudget disk,
            WorkerObjectStorage storage, StreamSelector probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, String rawBucket, WorkerDiskAdmission admission,
            Runnable haltWorker, MediaSlot slot, FramePublication frames, int heartbeatSeconds) {
        this(status, workspace, disk, storage, probe, transcode, upload, cleanup, rawBucket, admission,
                haltWorker, slot, frames, heartbeatSeconds, null);
    }

    WorkerPipelineProcessor(WorkerJobStatus status, JobWorkspace workspace, WorkerDiskBudget disk,
            WorkerObjectStorage storage, StreamSelector probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, String rawBucket, WorkerDiskAdmission admission,
            Runnable haltWorker, MediaSlot slot, FramePublication frames, int heartbeatSeconds, MediaSandbox sandbox) {
        this.sandbox = sandbox;
        if (heartbeatSeconds <= 0) throw new IllegalArgumentException("Heartbeat interval must be positive");
        this.heartbeatSeconds = heartbeatSeconds;
        this.frames = frames;
        this.slot = slot;
        this.admission = admission;
        this.haltWorker = haltWorker;
        this.status = status;
        this.workspace = workspace;
        this.disk = disk;
        this.storage = storage;
        this.probe = probe;
        this.transcode = transcode;
        this.upload = upload;
        this.cleanup = cleanup;
        this.rawBucket = rawBucket;
    }

    @Override
    public void process(EncodingJobMessage message) {
        slot.encode(() -> processInSlot(message));
    }

    private void processInSlot(EncodingJobMessage message) {
        var attempt = new Attempt(message.encodingJobId(), message.videoAssetId(), message.attempt());
        claimed = false;
        stopRequested = false;
        fenced = false;
        status.beginDelivery(attempt, admission.incarnation());
        try {
            handle(attempt);
        } finally {
            status.endDelivery();
        }
    }

    private void handle(Attempt attempt) {
        RawObject raw = claim(attempt, true);
        if (raw == null) return;
        long bytes;
        try {
            bytes = rawSize(raw);
        } catch (WorkerFailureException missing) {
            // A failed stat writes nothing, but even its terminal claim must respect the pause.
            bytes = 0;
        }
        var reservation = admission.begin(attempt.jobId(), this::requireRunning);
        reservation.onWait(() -> checkAdmission(attempt));
        try {
            if (!reservation.admit(Math.max(1, bytes), false)) {
                failQueued(attempt);
            } else {
                RawObject claimed = claim(attempt, false);
                if (claimed != null) {
                    this.claimed = true;
                    complete(attempt, claimed, raw.equals(claimed) ? bytes : 0, reservation);
                }
            }
        } catch (FfmpegHlsService.SinkDidNotStop | StreamSelector.WriterDidNotStop fatal) {
            // A successor alone can release this reservation, after the process and sink are gone.
            throw fatal;
        } catch (Revoked revoked) {
            // No worker ever acquired this nomination. Release the provisional reservation and acknowledge.
            log.info("Encoding job {} lost nomination before claim", attempt.jobId());
        } catch (ImmediateRequeueAmqpException stopped) {
            throw stopped;
        } catch (RuntimeException failure) {
            reservation.release();
            throw failure;
        }
        reservation.release();
    }

    private void failQueued(Attempt attempt) {
        var backoff = new DatabaseBackoff("refused claim", attempt);
        while (true) {
            requireRunning();
            try {
                switch (status.failQueued(attempt)) {
                    case STALE -> {
                        log.info("Encoding job {} capacity wait ended before claim", attempt.jobId());
                        return;
                    }
                    case INVALID -> throw new AmqpRejectAndDontRequeueException(
                            "Encoding job identifiers do not match");
                    default -> { /* Retry an inconsistent pair without claiming. */ }
                }
            } catch (SQLException ignored) {
                // Includes lost commits. The next locked observation recognizes a terminal or superseded pair.
            }
            backoff.pause();
        }
    }

    private static final class RecoveryRequired extends RuntimeException {}

    private void complete(Attempt attempt, RawObject raw, long bytes, Reservation reservation) {
        var pending = frames.new Pending(attempt);
        Completion completion;
        Finish finished;
        try (var timer = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(
                Thread.ofPlatform().daemon().name("encoding-heartbeat").factory())) {
            timer.scheduleWithFixedDelay(() -> pulse(attempt), heartbeatSeconds, heartbeatSeconds,
                    java.util.concurrent.TimeUnit.SECONDS);
            completion = processMedia(attempt, raw, bytes, reservation, pending);
            finished = finishOrCancel(attempt, completion, reservation);
        } catch (RecoveryRequired unresolved) {
            // Close the heartbeat first. The stale claim stays fenced and visible for operator reconciliation.
            var hold = new DatabaseBackoff("operator recovery", attempt);
            while (true) hold.pause();
        }
        pending.afterFinish(reservation);
        if (stopRequested && finished.outcome() == FinishOutcome.LOST) {
            log.info("Encoding job {} stopped and reconciled", attempt.jobId());
        } else if (finished.outcome() == FinishOutcome.LOST) {
            log.warn("Encoding job {} for video asset {} attempt {} lost its conditional finish to a newer state",
                    attempt.jobId(), attempt.assetId(), attempt.number());
        } else if (completion instanceof Failed failed) {
            log.info("Encoding job {} for video asset {} attempt {} persisted as FAILED with {}", attempt.jobId(),
                    attempt.assetId(), attempt.number(), failed.code());
        } else {
            log.info("Encoding job {} for video asset {} attempt {} persisted as READY", attempt.jobId(),
                    attempt.assetId(), attempt.number());
        }
        if (completion instanceof Failed || finished.outcome() == FinishOutcome.LOST) {
            try {
                reservation.report(0);
                cleanup.deleteUnreferenced(attempt, finished.referencedHls());
            } finally {
                reservation.storageEnded();
            }
        }
    }

    private RawObject claim(Attempt attempt, boolean inspect) {
        var backoff = new DatabaseBackoff("claim", attempt);
        boolean readback = false;
        while (true) {
            requireRunning();
            try {
                var claim = inspect ? status.inspect(attempt)
                        : readback ? status.readClaimAfterUnknownCommit(attempt) : status.claim(attempt);
                switch (claim.outcome()) {
                    case ACQUIRED -> {
                        log.info("Encoding job {} for video asset {} attempt {} claimed", attempt.jobId(),
                                attempt.assetId(), attempt.number());
                        return claim.raw();
                    }
                    case STALE -> {
                        log.info("Encoding job {} for video asset {} attempt {} is finished or superseded; "
                                + "acknowledged without media work", attempt.jobId(), attempt.assetId(),
                                attempt.number());
                        return null;
                    }
                    case INVALID -> throw new AmqpRejectAndDontRequeueException(
                            "Encoding job identifiers do not match");
                    case RETRY -> {
                        if (inspect) return claim.raw();
                        readback = false;
                    }
                    case UNRESOLVED -> { /* Hold the delivery while the DB outcome is unknown. */ }
                }
            } catch (CommitOutcomeUnknownException ignored) {
                readback = true;
            } catch (SQLException ignored) {
                // Preserve the phase, particularly readback after an uncertain COMMIT.
            }
            backoff.pause();
        }
    }

    private Finish finish(Attempt attempt, Completion completion) {
        var backoff = new DatabaseBackoff("finish", attempt);
        int deadlocks = 0;
        boolean readback = false;
        while (true) {
            requireRunning();
            try {
                Finish finish = readback ? status.readFinishAfterUnknownCommit(attempt, completion)
                        : status.finish(attempt, completion);
                switch (finish.outcome()) {
                    case COMPLETED, LOST -> { return finish; }
                    case RETRY -> readback = false;
                    case UNRESOLVED -> { /* Keep this completion in memory and hold the delivery. */ }
                }
            } catch (CommitOutcomeUnknownException ignored) {
                readback = true;
            } catch (SQLException failure) {
                if ("P0395".equals(failure.getSQLState())) {
                    stopRequested = true;
                    throw new StopRequested();
                }
                // One counter per completion. Readback and outage retries neither spend nor reset the budget.
                if (!readback && completion instanceof Ready && "40P01".equals(failure.getSQLState())) {
                    if (++deadlocks == 3) {
                        log.error("READY deadlock budget exhausted for job {} attempt {}. "
                                + "Holding delivery, HLS and reservation for fenced operator recovery.",
                                attempt.jobId(), attempt.number());
                        // Do not return to the listener, requeue, release the ledger or run media again.
                        throw new RecoveryRequired();
                    }
                    continue;
                }
            }
            backoff.pause();
        }
    }

    private Completion processMedia(Attempt attempt, RawObject raw, long rawBytes, Reservation reservation,
                                    FramePublication.Pending pending) {
        Path job = null;
        boolean authorizing = false;
        List<StreamSelection.SourceStream> report = null;
        try {
            requireRunning();
            if (rawBytes == 0) throw new WorkerFailureException(STORAGE_ERROR, "Raw metadata unavailable");
            job = workspace.createJobDirectory();
            Path input = job.resolve("source");
            var downloadWatch = disk.watchDownload(job);
            try (downloadWatch) {
                downloadWatch.check();
                download(raw, input, rawBytes, downloadWatch);
            } finally {
                downloadWatch.check();
            }
            reservation.report(rawBytes);
            requireRunning();
            int dot = raw.objectKey().lastIndexOf('.');
            String extension = dot < 0 ? "" : raw.objectKey().substring(dot + 1);
            StreamSelection selection;
            ChapterData chapters;
            var inventoryWatch = disk.watchDownload(job);
            try (inventoryWatch) {
                inventoryWatch.check();
                selection = probe.inventory(input, extension, () -> cancelled() || inventoryWatch.failed());
                report = selection.report(false);
                selection.requireUsable();
                chapters = ChapterStage.extract(sandbox, probe, input, extension,
                        () -> cancelled() || inventoryWatch.failed());
                if (cancelled()) throw new StopRequested();
            } finally {
                inventoryWatch.check();
            }

            long sourceBytes = rawBytes;
            long sidecars = 0;
            if (selection.needsCopy()) {
                long bound = disk.splitReservation(rawBytes, selection.pgs().size());
                grow(reservation, bound, false);
                reservation.splitting();
                StreamSelector.Split split;
                var splitWatch = disk.watchSplit(job, bound);
                try (splitWatch) {
                    splitWatch.check();
                    split = probe.split(input, extension, selection, () -> cancelled() || splitWatch.failed());
                } catch (StreamSelector.WriterDidNotStop fatal) {
                    throw fatal;
                } catch (RuntimeException | IOException failure) {
                    // Closing joins any sample in flight. Its recorded failure survives a recovery in free space.
                    splitWatch.check();
                    disk.afterSplit(job, bound);
                    throw failure;
                }
                splitWatch.check();
                disk.afterSplit(job, bound);
                sidecars = split.sidecarBytes();
                sourceBytes = Math.addExact(split.inputBytes(), sidecars);
                reservation.report(sourceBytes);
                Files.delete(input);
                grow(reservation, sourceBytes, false);
                input = split.input();
                extension = "mkv";
            }

            MediaMetadata metadata;
            var strictWatch = disk.watchDownload(job);
            try (strictWatch) {
                strictWatch.check();
                metadata = probe.probe(input, extension, () -> cancelled() || strictWatch.failed(), selection);
            } finally {
                strictWatch.check();
            }
            grow(reservation, disk.finalReservation(sourceBytes - sidecars, sidecars, metadata.duration()), true);
            reservation.encoding(job.resolve(FfmpegHlsService.HLS_DIRECTORY).resolve("segments"));

            HlsOutput hls;
            var encode = disk.watchEncode(job, sourceBytes, metadata.duration());
            try (encode) {
                encode.check();
                hls = transcode.transcode(job, input, extension, metadata, () -> cancelled() || encode.failed());
            } catch (FfmpegHlsService.SinkDidNotStop | StreamSelector.WriterDidNotStop fatal) {
                throw fatal;
            } catch (RuntimeException failure) {
                encode.check();
                throw failure;
            }
            encode.check();
            String candidates = ChapterStage.finish(attempt, chapters, selection, metadata, hls);
            long output = disk.beforeUpload(hls.directory(), metadata.duration());
            reservation.report(sourceBytes + output);
            reservation.report(sidecars + output);
            Files.delete(input);
            requireRunning();
            var winner = frames.select(attempt, transcode, hls, job, sidecars, metadata.duration(), this::cancelled);
            requireRunning();
            var watch = disk.watchUpload(job, sidecars, metadata.duration(), upload::cancelActiveUpload);
            HlsUploadService.UploadedHls result;
            try (watch) {
                watch.check();
                BooleanSupplier cancelled = () -> cancelled() || watch.failed();
                try {
                    verifyWriter(attempt);
                    upload.authorizeWrites(() -> verifyWriter(attempt));
                    authorizing = true;
                    reservation.uploading();
                    result = upload.upload(attempt.assetId(), attempt.number(), hls, selection.pgs(),
                            cancelled, reservation::stored);
                } catch (IOException ignored) {
                    throw new WorkerFailureException(STORAGE_ERROR, "Worker HLS upload failed");
                } finally {
                    reservation.storageEnded();
                }
            } catch (RuntimeException failure) {
                watch.check();
                throw failure;
            }
            watch.check();
            requireRunning();
            verifyWriter(attempt);
            var frame = pending.store(winner, job, sidecars, metadata.duration(), reservation, this::cancelled);
            requireRunning();
            return new Ready(new HlsObject(result.bucket(), result.masterObjectKey()), metadata,
                    selection.report(true), frame, candidates);
        } catch (FfmpegHlsService.SinkDidNotStop | StreamSelector.WriterDidNotStop fatal) {
            // An output writer may still own an open file. Leave the workspace for startup recovery.
            job = null;
            log.error("Encoding writer for {} did not stop. Retaining its claim for recovery.", attempt.jobId());
            haltWorker.run();
            throw fatal;
        } catch (StopRequested stopped) {
            // Only finishOrCancel may reconcile a stopped writer. Never persist a failure for this signal.
            return new Failed(INTERNAL_ERROR, report);
        } catch (WorkerFailureException failure) {
            requireRunning();
            log.warn("Encoding job {} for video asset {} attempt {} failed as {}", attempt.jobId(),
                    attempt.assetId(), attempt.number(), failure.code());
            return new Failed(failure.code(), report);
        } catch (IOException | RuntimeException ignored) {
            requireRunning();
            log.warn("Encoding job {} for video asset {} attempt {} failed as {}", attempt.jobId(),
                    attempt.assetId(), attempt.number(), INTERNAL_ERROR);
            return new Failed(INTERNAL_ERROR, report);
        } finally {
            if (authorizing) upload.authorizeWrites(null);
            if (job != null) {
                try {
                    // Serialize against periodic reports and lower before local and remote cleanup.
                    reservation.beforeWorkspaceRemoval();
                    workspace.removeJobDirectory(job);
                } catch (IOException ignored) {
                    log.warn("Could not remove the local workspace for encoding job {} for video asset {}",
                            attempt.jobId(), attempt.assetId());
                }
            }
        }
    }

    private static void grow(Reservation reservation, long bytes, boolean last) {
        if (!reservation.admit(bytes, last)) {
            throw new WorkerFailureException(INSUFFICIENT_DISK, "Disk reservation growth timed out");
        }
    }

    private static final class Revoked extends RuntimeException {}
    private static final class StopRequested extends RuntimeException {}

    private void checkAdmission(Attempt attempt) {
        requireRunning();
        if (claimed) {
            if (cancelled()) throw new StopRequested();
            return;
        }
        var backoff = new DatabaseBackoff("nomination", attempt);
        while (true) {
            try {
                if (!status.nominated(attempt)) throw new Revoked();
                return;
            } catch (SQLException unavailable) {
                backoff.pause();
            }
        }
    }

    private boolean cancelled() {
        return stopping || stopRequested || fenced;
    }

    private void pulse(Attempt attempt) {
        try {
            var outcome = status.heartbeat(attempt);
            if (outcome == WorkerJobStatus.Pulse.STOPPING) stopRequested = true;
            if (outcome == WorkerJobStatus.Pulse.FENCED) fenced = true;
            if (cancelled()) upload.cancelActiveUpload();
        } catch (SQLException unavailable) {
            log.warn("Heartbeat unavailable for encoding job {}", attempt.jobId());
        }
    }

    private void verifyWriter(Attempt attempt) {
        var backoff = new DatabaseBackoff("write authorization", attempt);
        while (true) {
            requireRunning();
            try {
                var outcome = status.heartbeat(attempt);
                if (outcome == WorkerJobStatus.Pulse.STOPPING) stopRequested = true;
                if (outcome == WorkerJobStatus.Pulse.FENCED) fenced = true;
                if (cancelled()) throw new StopRequested();
                return;
            } catch (SQLException unavailable) {
                backoff.pause();
            }
        }
    }

    private Finish finishOrCancel(Attempt attempt, Completion result, Reservation reservation) {
        if (!stopRequested && !fenced) {
            try {
                return finish(attempt, result);
            } catch (StopRequested ignored) {
                // Stop acquired the paired job lock before READY or FAILED. Both writes rolled back.
            }
        }
        reservation.awaitStorageTail();
        var backoff = new DatabaseBackoff("stop reconciliation", attempt);
        while (true) {
            requireRunning();
            try {
                // A heartbeat can see our own committed cancellation before its reply arrives.
                if (stopRequested && status.cancelStopped(attempt)) return new Finish(FinishOutcome.LOST, null);
                // A rejected stop or lost claim needs reconciliation. Never keep the writer looking healthy.
                throw new RecoveryRequired();
            } catch (SQLException unavailable) {
                // Same token, same attempt. The operation recognizes a committed cancellation.
            }
            backoff.pause();
        }
    }

    private long rawSize(RawObject raw) {
        if (!rawBucket.equals(raw.bucket())) throw new WorkerFailureException(STORAGE_ERROR, "Unexpected raw bucket");
        try {
            long size = storage.rawSize(raw.objectKey());
            if (size > 0) return size;
        } catch (IOException ignored) {
            // The object service hides all remote details.
        }
        throw new WorkerFailureException(STORAGE_ERROR, "Raw object metadata is unavailable");
    }

    private void download(RawObject raw, Path input, long size, WorkerDiskBudget.Watch watch) {
        try (var output = new BoundedDownload(Files.newOutputStream(input, CREATE_NEW, WRITE, NOFOLLOW_LINKS),
                size, watch)) {
            if (storage.downloadRaw(raw.objectKey(), output) != size || output.remaining != 0) {
                throw new IOException("Raw object length changed during download");
            }
        } catch (IOException ignored) {
            throw new WorkerFailureException(STORAGE_ERROR, "Worker raw download failed");
        }
    }

    private void requireRunning() {
        if (stopping || Thread.currentThread().isInterrupted()) {
            throw new ImmediateRequeueAmqpException("Worker stopped before terminal persistence");
        }
    }

    @EventListener(ContextClosedEvent.class)
    void stop() {
        stopping = true;
        upload.cancelActiveUpload();
    }

    private final class DatabaseBackoff {
        private final String phase;
        private final Attempt attempt;
        private long millis = 100;

        private DatabaseBackoff(String phase, Attempt attempt) {
            this.phase = phase;
            this.attempt = attempt;
        }

        private void pause() {
            if (millis == 100) {
                log.warn("Encoding job {} for video asset {} is waiting for database {}", attempt.jobId(),
                        attempt.assetId(), phase);
            }
            requireRunning();
            try {
                Thread.sleep(millis);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
                requireRunning();
            }
            millis = Math.min(millis * 2, 5_000);
        }
    }

    private final class BoundedDownload extends FilterOutputStream {
        private long remaining;
        private final WorkerDiskBudget.Watch watch;

        private BoundedDownload(OutputStream output, long size, WorkerDiskBudget.Watch watch) {
            super(output);
            this.watch = watch;
            remaining = size;
        }

        @Override
        public void write(byte[] bytes, int offset, int length) throws IOException {
            requireCapacity(length);
            out.write(bytes, offset, length);
            remaining -= length;
        }

        @Override
        public void write(int value) throws IOException {
            requireCapacity(1);
            out.write(value);
            remaining--;
        }

        private void requireCapacity(int length) throws IOException {
            requireRunning();
            if (cancelled()) throw new StopRequested();
            watch.check();
            if (length > remaining) throw new IOException("Raw object exceeded its verified length");
        }
    }
}
