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
import com.vodplatform.worker.probe.FfprobeService;
import com.vodplatform.worker.probe.MediaMetadata;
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
    private final FfprobeService probe;
    private final FfmpegHlsService transcode;
    private final HlsUploadService upload;
    private final AttemptPrefixCleanup cleanup;
    private final String rawBucket;
    private final WorkerDiskAdmission admission;
    private final Runnable haltWorker;
    private final MediaSlot slot;
    private volatile boolean stopping;

    WorkerPipelineProcessor(WorkerJobStatus status, JobWorkspace workspace, WorkerDiskBudget disk,
            WorkerObjectStorage storage, FfprobeService probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, String rawBucket, WorkerDiskAdmission admission,
            MediaSlot slot) {
        this(status, workspace, disk, storage, probe, transcode, upload, cleanup, rawBucket, admission,
                () -> Runtime.getRuntime().halt(1), slot);
    }

    WorkerPipelineProcessor(WorkerJobStatus status, JobWorkspace workspace, WorkerDiskBudget disk,
            WorkerObjectStorage storage, FfprobeService probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, String rawBucket, WorkerDiskAdmission admission,
            Runnable haltWorker, MediaSlot slot) {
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
        try {
            if (!reservation.admit(Math.max(1, bytes), false)) {
                failQueued(attempt);
            } else {
                RawObject claimed = claim(attempt, false);
                if (claimed != null) complete(attempt, claimed, raw.equals(claimed) ? bytes : 0, reservation);
            }
        } catch (FfmpegHlsService.SinkDidNotStop fatal) {
            // A successor alone can release this reservation, after the process and sink are gone.
            throw fatal;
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

    private void complete(Attempt attempt, RawObject raw, long bytes, Reservation reservation) {
        Completion completion = processMedia(attempt, raw, bytes, reservation);
        Finish finished = finish(attempt, completion);
        if (finished.outcome() == FinishOutcome.LOST) {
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
            } catch (SQLException ignored) {
                // Retry this database phase without repeating any media work.
            }
            backoff.pause();
        }
    }

    private Completion processMedia(Attempt attempt, RawObject raw, long rawBytes, Reservation reservation) {
        Path job = null;
        try {
            requireRunning();
            if (rawBytes == 0) throw new WorkerFailureException(STORAGE_ERROR, "Raw metadata unavailable");
            job = workspace.createJobDirectory();
            Path input = job.resolve("source");
            try (var downloadWatch = disk.watchDownload(job)) {
                downloadWatch.check();
                try {
                    download(raw, input, rawBytes, downloadWatch);
                } finally {
                    downloadWatch.check();
                }
            }
            reservation.report(rawBytes);
            requireRunning();
            int dot = raw.objectKey().lastIndexOf('.');
            String extension = dot < 0 ? "" : raw.objectKey().substring(dot + 1);
            MediaMetadata metadata;
            try (var watch = disk.watchDownload(job)) {
                watch.check();
                try {
                    metadata = probe.probe(input, extension, () -> stopping || watch.failed());
                } finally {
                    watch.check();
                }
            }
            if (!reservation.admit(disk.finalReservation(rawBytes, metadata.duration()), true)) {
                throw new WorkerFailureException(INSUFFICIENT_DISK, "Disk reservation growth timed out");
            }
            reservation.encoding(job.resolve(FfmpegHlsService.HLS_DIRECTORY).resolve("segments"));

            // Until the split arrives the downloaded object is the encode source and G is zero.
            HlsOutput hls;
            var encode = disk.watchEncode(job, Files.size(input), metadata.duration());
            try (encode) {
                encode.check();
                hls = transcode.transcode(job, input, extension, metadata, () -> stopping || encode.failed());
            } catch (FfmpegHlsService.SinkDidNotStop fatal) {
                throw fatal;
            } catch (RuntimeException failure) {
                encode.check();
                throw failure;
            }
            encode.check();
            long output = disk.beforeUpload(hls.directory(), metadata.duration());
            reservation.report(rawBytes + output);
            reservation.report(output);
            Files.delete(input);
            requireRunning();
            var watch = disk.watchUpload(job, metadata.duration(), upload::cancelActiveUpload);
            HlsUploadService.UploadedHls result;
            try (watch) {
                watch.check();
                BooleanSupplier cancelled = () -> stopping || watch.failed();
                try {
                    reservation.uploading();
                    result = upload.upload(attempt.assetId(), attempt.number(), hls, cancelled, reservation::stored);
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
            return new Ready(new HlsObject(result.bucket(), result.masterObjectKey()), metadata);
        } catch (FfmpegHlsService.SinkDidNotStop fatal) {
            // The sink may still own an open file. Leave the workspace for startup recovery.
            job = null;
            stopAfterSinkFailure(attempt);
            throw fatal;
        } catch (WorkerFailureException failure) {
            requireRunning();
            log.warn("Encoding job {} for video asset {} attempt {} failed as {}", attempt.jobId(),
                    attempt.assetId(), attempt.number(), failure.code());
            return new Failed(failure.code());
        } catch (IOException | RuntimeException ignored) {
            requireRunning();
            log.warn("Encoding job {} for video asset {} attempt {} failed as {}", attempt.jobId(),
                    attempt.assetId(), attempt.number(), INTERNAL_ERROR);
            return new Failed(INTERNAL_ERROR);
        } finally {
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

    private void stopAfterSinkFailure(Attempt attempt) {
        log.error("HLS sink did not stop for encoding job {} attempt {}. Exiting worker with {}",
                attempt.jobId(), attempt.number(), ENCODE_FAILED);
        try {
            // Keep a bounded chance to persist the terminal code without delaying a failed worker indefinitely.
            Thread writeStatus = Thread.ofPlatform().daemon().name("encode-fatal-status")
                    .start(() -> finish(attempt, new Failed(ENCODE_FAILED)));
            if (!writeStatus.join(Duration.ofSeconds(5))) {
                log.error("Encoding job {} status could not be confirmed before worker exit", attempt.jobId());
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            haltWorker.run();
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

    private static final class BoundedDownload extends FilterOutputStream {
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
            watch.check();
            if (length > remaining) throw new IOException("Raw object exceeded its verified length");
        }
    }
}
