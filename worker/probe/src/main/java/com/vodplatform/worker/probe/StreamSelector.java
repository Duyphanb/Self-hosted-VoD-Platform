package com.vodplatform.worker.probe;

import static com.vodplatform.worker.probe.WorkerFailureCode.INTERNAL_ERROR;
import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;
import static com.vodplatform.worker.probe.WorkerFailureCode.PROBE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.PROBE_TIMEOUT;
import static com.vodplatform.worker.probe.WorkerFailureCode.WORKER_INTERRUPTED;

import com.vodplatform.worker.probe.process.MediaProcessRunner;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;

/** D9 inventory, optional single-pass split, then strict D26 verification. The caller owns admission. */
public final class StreamSelector {
    public static final long COPY_MARGIN = 64L << 20;
    public static final long PGS_LIMIT = 256L << 20;
    private final ProbeSettings settings;
    private final FfprobeService strict;
    private final MediaProcessRunner runner = new MediaProcessRunner();
    private final int inputCap;
    private final int audioCap;
    private final String ffmpeg;
    private final Duration splitTimeout;

    public StreamSelector(ProbeSettings settings, int inputCap, int audioCap, String ffmpeg, int splitSeconds) {
        if (inputCap < 1 || inputCap > 32) throw new IllegalArgumentException("Invalid WORKER_MAX_INPUT_STREAMS");
        if (audioCap < 1 || audioCap > 4) throw new IllegalArgumentException("Invalid WORKER_MAX_AUDIO_TRACKS");
        if (!ProbeSettings.validExecutable(ffmpeg)) throw new IllegalArgumentException("Invalid FFMPEG_PATH");
        this.inputCap = inputCap;
        this.audioCap = audioCap;
        this.settings = settings;
        this.ffmpeg = ffmpeg;
        splitTimeout = Duration.ofSeconds(splitSeconds);
        strict = new FfprobeService(settings, runner);
    }

    List<String> inventoryCommand(Path input, String extension) {
        return List.of("/usr/bin/prlimit", "--as=1073741824", "--cpu=" + settings.timeoutSeconds(),
                "--fsize=0", "--core=0", "--", "/usr/bin/env", "LD_PRELOAD=/opt/worker/inventory.so",
                settings.ffprobePath(), "-hide_banner", "-loglevel", "error", "-nofind_stream_info",
                "-protocol_whitelist", "file", "-codec_whitelist", "none", "-max_streams", String.valueOf(inputCap),
                "-f", TrustedDemuxer.forKeyExtension(extension).ffmpegName(),
                "-show_entries", "stream=index,codec_type,codec_name:stream_disposition=default,attached_pic"
                        + ":stream_tags=language,rotate:stream_side_data=side_data_type,rotation,displaymatrix",
                "-of", "json", "-i", "file:" + input);
    }

    public StreamSelection inventory(Path input, String extension, BooleanSupplier cancelled) {
        byte[] json = strict.read(input, inventoryCommand(input, extension), cancelled);
        return StreamSelection.read(json, inputCap, audioCap, settings.maxStreams());
    }

    /** One optional seekable demux pass. Keep mandatory inventory and its output budget independent. */
    public ChapterProbe.Result chapters(Path input, String extension, BooleanSupplier cancelled) {
        if (!input.isAbsolute() || !Files.isRegularFile(input, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException("Expected local RAW");
        }
        var command = new ArrayList<>(inventoryCommand(input, extension));
        command.set(command.indexOf("--cpu=" + settings.timeoutSeconds()), "--cpu=2");
        int entries = command.indexOf("-show_entries");
        command.set(entries + 1, "stream=index,start_pts,time_base:packet=stream_index,pts,flags"
                + ":chapter=id,time_base,start,end:chapter_tags=title");
        command.addAll(entries, List.of("-read_intervals", "%+#64"));
        command.set(command.indexOf("json"), "json=string_validation=fail");
        return ChapterProbe.run(runner, command, cancelled);
    }

    public MediaMetadata probe(Path input, String extension, BooleanSupplier cancelled, StreamSelection selection) {
        return strict.probe(input, extension, cancelled, selection);
    }

    /** Keep the reservation and scratch for startup recovery if an output is still open. */
    public static final class WriterDidNotStop extends RuntimeException {
        public WriterDidNotStop() {
            super("Split writer did not stop");
        }

        private WriterDidNotStop(MediaProcessRunner.ProcessDidNotStop cause) {
            super("Split process did not stop", cause);
        }
    }

    public record Split(Path input, long inputBytes, long sidecarBytes) {}

    public Split split(Path raw, String extension, StreamSelection selection, BooleanSupplier cancelled)
            throws IOException {
        return split(raw, extension, selection, cancelled, Math.addExact(Files.size(raw), COPY_MARGIN), PGS_LIMIT);
    }

    Split split(Path raw, String extension, StreamSelection selection, BooleanSupplier cancelled,
                long copyLimit, long pgsLimit) throws IOException {
        selection.requireUsable();
        if (!raw.isAbsolute() || !Files.isRegularFile(raw, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException("Expected a regular file inside the job");
        }
        Path copy = raw.resolveSibling("selected.mkv");
        // -y opens the pre-created FIFOs. Never let it overwrite an existing regular output.
        Files.createFile(copy);
        var args = new ArrayList<>(List.of("/usr/bin/prlimit", "--fsize=" + copyLimit, "--core=0", "--",
                ffmpeg, "-nostdin", "-y", "-hide_banner", "-loglevel", "error",
                "-xerror", "-protocol_whitelist", "file", "-codec_whitelist", AllowedDecoder.codecWhitelist(),
                "-max_streams", String.valueOf(inputCap), "-f", TrustedDemuxer.forKeyExtension(extension).ffmpegName(),
                "-i", "file:" + raw, "-map", "0:" + selection.videoIndex()));
        if (selection.audioIndex() != null) args.addAll(List.of("-map", "0:" + selection.audioIndex()));
        output(args, copy, "matroska", copyLimit);
        for (int index : selection.pgs()) {
            args.addAll(List.of("-map", "0:" + index));
            output(args, PgsWriters.pipe(raw, index), "sup", pgsLimit);
        }
        MediaProcessRunner.Result result;
        var writers = new PgsWriters();
        try {
            try {
                writers.start(runner, raw, selection.pgs(), pgsLimit, cancelled);
                result = runner.runFileWriter(args, splitTimeout, () -> cancelled.getAsBoolean() || writers.failed());
            } catch (MediaProcessRunner.ProcessDidNotStop stuck) {
                // A reader error during close must never mask a surviving direct MKV writer.
                try (writers) {
                    throw new WriterDidNotStop(stuck);
                }
            } catch (IOException | InterruptedException | RuntimeException | Error failure) {
                // An unjoined SUP writer takes priority over an ordinary failure or cancellation.
                writers.close();
                throw failure;
            }
            writers.close();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new WorkerFailureException(WORKER_INTERRUPTED, "Split interrupted", e);
        } catch (IOException e) {
            throw new WorkerFailureException(INTERNAL_ERROR, "Cannot run stream copy", e);
        }
        if (result.timedOut()) throw new WorkerFailureException(PROBE_TIMEOUT, "Split exceeded its deadline");
        long inputBytes = size(copy, copyLimit);
        long sidecarBytes = 0;
        boolean complete = inputBytes > 0;
        for (int index : selection.pgs()) {
            long bytes = size(raw.resolveSibling("pgs-" + index + ".sup"), pgsLimit);
            complete &= bytes > 0;
            sidecarBytes = Math.addExact(sidecarBytes, bytes);
        }
        if (!result.succeeded() || !complete) {
            throw new WorkerFailureException(PROBE_FAILED, "Stream copy failed");
        }
        return new Split(copy, inputBytes, sidecarBytes);
    }

    private static void output(List<String> args, Path file, String format, long limit) {
        args.addAll(List.of("-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1",
                "-c", "copy",
                "-fs", String.valueOf(limit), "-f", format, "file:" + file));
    }

    private static long size(Path file, long limit) throws IOException {
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) return 0;
        long size = Files.size(file);
        if (size >= limit) throw new WorkerFailureException(MEDIA_LIMIT_EXCEEDED, "Split output reached its limit");
        return size;
    }
}
