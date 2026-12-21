package com.vodplatform.worker.transcode;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_TIMEOUT;
import static com.vodplatform.worker.probe.WorkerFailureCode.INTERNAL_ERROR;
import static com.vodplatform.worker.probe.WorkerFailureCode.WORKER_INTERRUPTED;

import com.vodplatform.worker.probe.AllowedDecoder;
import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.TrustedDemuxer;
import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.probe.process.LineOutput;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Objects;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Issue 5.5: turns the probed raw copy into single-quality VOD HLS in the job directory, with the ADR-010 D27
 * profile: H.264 High 8-bit 4:2:0 video, optional AAC-LC stereo audio, MPEG-TS segments under {@code segments/}
 * and one media playlist {@code master.m3u8}. FFmpeg runs under the D6-D10 process rules through the shared
 * {@link MediaProcessRunner} (typed arguments, no shell, closed stdin, PATH/LANG/HOME only, both pipes drained
 * concurrently into bounded sinks, a process-tree deadline), and exit 0 is not success: the
 * {@link HlsOutputValidator} must accept the output too. Every failure carries a D28 code.
 */
public final class FfmpegHlsService {
    /** The output directory inside the job directory; Issue 5.6 uploads its contents. */
    public static final String HLS_DIRECTORY = "hls";
    /** FFmpeg formats a log line in at most 1 KiB; longer lines are truncated, never buffered whole. */
    static final int MAX_LINE_BYTES = 4 * 1024;
    private static final Duration SINK_WAIT = Duration.ofSeconds(10);
    private static final Logger log = LoggerFactory.getLogger(FfmpegHlsService.class);
    private final TranscodeSettings settings;
    private final MediaProcessRunner runner;
    private final EncodeByteBudget budget;
    private final long fileLimit;
    private final long allocationOverhead;
    private final EncodeFileSystem.AllocatedBytes allocated;

    public static FfmpegHlsService forWorkspace(TranscodeSettings settings, MediaProcessRunner runner,
                                               EncodeByteBudget budget, Path workspace) {
        requireExecutable(settings.ffmpegPath(), System.getenv("PATH"));
        long fileLimit = budget.fileBytes(settings);
        long overhead;
        try {
            overhead = EncodeFileSystem.verify(workspace, fileLimit, EncodeFileSystem::allocatedBytes);
            log.info("Verified ext4 HLS accounting with {} bytes of allocation overhead", overhead);
        } catch (IOException | RuntimeException e) {
            throw new IllegalStateException("Worker startup could not verify the HLS filesystem byte ceiling", e);
        }
        if (!Files.isExecutable(Path.of("/usr/bin/prlimit"))) {
            throw new IllegalStateException("Worker startup requires /usr/bin/prlimit for bounded HLS encoding");
        }
        return new FfmpegHlsService(settings, runner, budget, EncodeFileSystem::allocatedBytes, overhead);
    }

    static void requireExecutable(String executable, String searchPath) {
        Path path = Path.of(executable);
        if (path.isAbsolute()) {
            if (Files.isRegularFile(path) && Files.isExecutable(path)) return;
        } else if (searchPath != null) {
            for (String entry : searchPath.split(File.pathSeparator)) {
                Path candidate = Path.of(entry).resolve(path);
                if (Files.isRegularFile(candidate) && Files.isExecutable(candidate)) return;
            }
        }
        throw new IllegalStateException("FFMPEG_PATH must resolve to an executable file");
    }

    public long allocationOverhead() {
        return allocationOverhead;
    }

    FfmpegHlsService(TranscodeSettings settings, MediaProcessRunner runner, EncodeByteBudget budget,
                     EncodeFileSystem.AllocatedBytes allocated) {
        this(settings, runner, budget, allocated, 0);
    }

    private FfmpegHlsService(TranscodeSettings settings, MediaProcessRunner runner, EncodeByteBudget budget,
                             EncodeFileSystem.AllocatedBytes allocated, long allocationOverhead) {
        this.allocationOverhead = allocationOverhead;
        this.settings = Objects.requireNonNull(settings, "settings");
        this.runner = Objects.requireNonNull(runner, "runner");
        this.budget = Objects.requireNonNull(budget, "budget");
        this.fileLimit = budget.fileBytes(settings);
        this.allocated = Objects.requireNonNull(allocated, "allocated");
    }

    /**
     * Creates {@code <jobDirectory>/hls/segments/}, runs FFmpeg into it and validates the result.
     *
     * @param jobDirectory the owned job directory: an absolute, normalized path without {@code %} to an existing
     *                     directory (not a link) that has no {@code hls} entry yet
     * @param input        the raw copy: an absolute regular file (not a link) inside {@code jobDirectory}
     * @param keyExtension the extension of the trusted raw-object key ({@code mp4}, {@code mov}, {@code mkv} or
     *                     {@code webm}); any other value fails as {@code UNSUPPORTED_MEDIA} before FFmpeg runs
     * @param metadata     what the FFprobe service returned for {@code input}
     * @return the validated output, for Issue 5.6 to upload
     * @throws WorkerFailureException {@code ENCODE_FAILED} for a non-zero exit or an output that fails validation;
     *                                {@code ENCODE_TIMEOUT} when the deadline killed the process tree;
     *                                {@code INTERNAL_ERROR} when the output directories cannot be created or FFmpeg
     *                                cannot be started; {@code WORKER_INTERRUPTED} when the calling thread is
     *                                interrupted, after the process tree was killed and with the interrupt status kept
     */
    public HlsOutput transcode(Path jobDirectory, Path input, String keyExtension, MediaMetadata metadata) {
        return transcode(jobDirectory, input, keyExtension, metadata, () -> false);
    }

    /** Run with a cancellation signal from the worker's disk watchdog or shutdown. */
    public HlsOutput transcode(Path jobDirectory, Path input, String keyExtension, MediaMetadata metadata,
                               BooleanSupplier cancelled) {
        TrustedDemuxer demuxer = TrustedDemuxer.forKeyExtension(keyExtension);
        Objects.requireNonNull(metadata, "metadata");
        requireJobPaths(jobDirectory, input);
        Path hls = jobDirectory.resolve(HLS_DIRECTORY);
        HlsEncodeSink sink;
        try {
            Files.createDirectory(hls);
            Files.createDirectory(hls.resolve(FfmpegCommand.SEGMENTS));
            // The strict probe verifies the actual stream at this index. Reject unsupported metadata
            // from direct callers as well, before starting an encode with an absolute map.
            if (!AllowedDecoder.allows("video", metadata.codec())) {
                throw new WorkerFailureException(ENCODE_FAILED, "Unsupported selected video codec");
            }
            sink = new HlsEncodeSink(hls, budget.totalBytes(metadata.duration()), fileLimit, allocated);
        } catch (IOException e) {
            throw new WorkerFailureException(INTERNAL_ERROR, "HLS output sink could not be started", e);
        }
        Duration deadline = settings.deadline(metadata.duration());
        FfmpegProgress progress = new FfmpegProgress();
        AtomicLong errorLines = new AtomicLong();
        long started = System.nanoTime();
        MediaProcessRunner.Result result = runEncode(sink, demuxer, input, metadata, cancelled, deadline, progress,
                errorLines);
        Duration elapsed = Duration.ofNanos(System.nanoTime() - started);
        // Only counts and times are logged: FFmpeg's own lines can quote paths and media metadata (SECURITY.md).
        String encoded = progress.outTime().map(time -> time.toMillis() + " ms").orElse("no");
        try {
            HlsOutput output = interpret(result, hls, metadata.duration()).bind(sink.writtenFiles());
            new SegmentIntegrity(settings, runner).verify(output.timeline(), metadata.duration(), cancelled);
            log.info("FFmpeg encoded {} of {} ms of media into {} segment(s) in {} ms", encoded,
                    metadata.duration().toMillis(), output.segments().size(), elapsed.toMillis());
            return output;
        } catch (WorkerFailureException e) {
            log.warn("FFmpeg failed as {} after {} ms (deadline {} s): encoded {} of {} ms of media, {} error line(s)",
                    e.code(), elapsed.toMillis(), deadline.toSeconds(), encoded, metadata.duration().toMillis(),
                    errorLines.get());
            throw e;
        }
    }

    public FrameStage.Result frames(HlsOutput output, Duration timeout, BooleanSupplier cancelled,
                                    BooleanSupplier stopping) {
        long start = System.nanoTime();
        var result = new FrameStage(settings, runner, timeout, cancelled).run(output, stopping);
        log.info("Frame stage elapsedMs={} selected={}", (System.nanoTime() - start) / 1_000_000,
                result.winner() != null);
        return result;
    }

    private MediaProcessRunner.Result runEncode(HlsEncodeSink sink, TrustedDemuxer demuxer, Path input,
                                                 MediaMetadata metadata, BooleanSupplier cancelled, Duration deadline,
                                                 FfmpegProgress progress, AtomicLong errorLines) {
        MediaProcessRunner.Result result = null;
        boolean playlistReady = false;
        CancellationException cancellation = null;
        try {
            result = runner.run(FfmpegCommand.sinkArguments(settings, demuxer, input, sink, metadata), deadline,
                    new LineOutput(MAX_LINE_BYTES, progress),
                    new LineOutput(MAX_LINE_BYTES, line -> errorLines.incrementAndGet()),
                    () -> sink.failure() != null || cancelled.getAsBoolean());
            if (result.succeeded()) playlistReady = sink.awaitPlaylist(SINK_WAIT);
        } catch (CancellationException e) {
            cancellation = e;
        } catch (IOException e) {
            throw new WorkerFailureException(INTERNAL_ERROR, "FFmpeg could not be started", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new WorkerFailureException(WORKER_INTERRUPTED, "FFmpeg was interrupted", e);
        } finally {
            if (!sink.close(SINK_WAIT)) {
                throw new SinkDidNotStop();
            }
        }
        if (result != null && result.timedOut()) return result;
        if (sink.failure() != null) throw sink.failure();
        if (cancellation != null) throw cancellation;
        if (result.succeeded() && !playlistReady) {
            throw new WorkerFailureException(ENCODE_FAILED, "HLS sink did not finish the playlist");
        }
        return result;
    }

    /** Maps a finished run to a validated output or a D28 failure: the deadline first, then the exit, then D27. */
    static HlsOutput interpret(MediaProcessRunner.Result result, Path hlsDirectory, Duration mediaDuration) {
        if (result.timedOut()) throw new WorkerFailureException(ENCODE_TIMEOUT, "FFmpeg exceeded its deadline");
        if (result.exitCode() != 0) throw new WorkerFailureException(ENCODE_FAILED, "FFmpeg exited with an error");
        return HlsOutputValidator.validate(hlsDirectory, mediaDuration);
    }

    /** The caller must stop the worker without cleaning up the job directory. */
    public static final class SinkDidNotStop extends RuntimeException {
        public SinkDidNotStop() {
            super("HLS request did not end after the sink closed");
        }
    }

    private static void requireJobPaths(Path jobDirectory, Path input) {
        if (jobDirectory == null || !jobDirectory.isAbsolute() || !jobDirectory.equals(jobDirectory.normalize())
                || jobDirectory.toString().indexOf('%') >= 0
                || !Files.isDirectory(jobDirectory, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException("The job directory must be an absolute, normalized path without '%' to a directory");
        }
        if (input == null || !input.isAbsolute() || !input.equals(input.normalize()) || !input.startsWith(jobDirectory)
                || input.equals(jobDirectory) || !Files.isRegularFile(input, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException("FFmpeg input must be a regular file inside the job directory");
        }
        try {
            Path expectedInput = jobDirectory.toRealPath().resolve(jobDirectory.relativize(input));
            if (!input.toRealPath().equals(expectedInput)) {
                throw new IllegalArgumentException("FFmpeg input path must not traverse a link inside the job directory");
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("FFmpeg input path could not be resolved", e);
        }
    }
}
