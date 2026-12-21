package com.vodplatform.worker.transcode;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_TIMEOUT;
import static com.vodplatform.worker.probe.WorkerFailureCode.WORKER_INTERRUPTED;

import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.probe.process.LineOutput;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import com.vodplatform.worker.transcode.HlsOutput.Segment;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** D10. The digest proves completeness even when a packet-aligned cut still decodes. */
record SegmentIntegrity(TranscodeSettings settings, MediaProcessRunner runner) {
    private static final Logger log = LoggerFactory.getLogger(SegmentIntegrity.class);

    void verify(List<Segment> segments, Duration duration, BooleanSupplier cancelled) {
        long start = System.nanoTime();
        long end = start + settings.deadline(duration).toNanos();
        byte[] buffer = new byte[65536];
        for (var segment : segments) {
            try {
                if (!matches(segment, buffer, end)) throw failed(segment);
                var video = new AtomicBoolean();
                var errors = new AtomicBoolean();
                var result = runner.run(command(segment), remaining(end, segment),
                        new LineOutput(128, line -> {
                            if (line.matches("frame=\\s*[1-9][0-9]*")) video.set(true);
                        }), (bytes, length) -> errors.set(true), cancelled);
                if (result.timedOut()) throw timeout(segment);
                remaining(end, segment);
                if (!result.succeeded() || errors.get() || !video.get()) throw failed(segment);
            } catch (IOException | NoSuchAlgorithmException ex) {
                throw failed(segment);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                throw new WorkerFailureException(WORKER_INTERRUPTED, "Interrupted integrity decode");
            }
        }
        log.info("HLS integrity segments={} mediaMs={} elapsedMs={}", segments.size(), duration.toMillis(),
                (System.nanoTime() - start) / 1_000_000);
    }

    private List<String> command(Segment segment) {
        String threads = Integer.toString(settings.threads());
        return List.of("/usr/bin/prlimit", "--fsize=0", "--core=0", "--", settings.ffmpegPath(),
                "-nostdin", "-hide_banner", "-nostats", "-loglevel", "error", "-progress", "pipe:1",
                "-xerror", "-err_detect", "explode", "-protocol_whitelist", "file", "-codec_whitelist", "h264,aac",
                "-threads", threads, "-filter_threads", threads, "-max_streams", Integer.toString(settings.maxStreams()),
                "-f", "mpegts", "-i", "file:" + segment.path(), "-map", "0", "-fps_mode", "passthrough",
                "-threads", threads, "-f", "null", "-");
    }

    private static boolean matches(Segment segment, byte[] buffer, long end)
            throws IOException, NoSuchAlgorithmException {
        var path = segment.path();
        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) != segment.bytes()) return false;
        var hash = MessageDigest.getInstance("SHA-256");
        try (var input = Files.newInputStream(path, LinkOption.NOFOLLOW_LINKS)) {
            for (int count; (count = input.read(buffer)) != -1;) {
                remaining(end, segment);
                hash.update(buffer, 0, count);
            }
        }
        return HexFormat.of().formatHex(hash.digest()).equals(segment.sha256());
    }

    private static Duration remaining(long end, Segment segment) {
        long nanos = end - System.nanoTime();
        if (nanos <= 0) throw timeout(segment);
        return Duration.ofNanos(nanos);
    }

    static WorkerFailureException failed(Segment segment) {
        log.warn("HLS integrity failed for {}", segment.path().getFileName());
        return new WorkerFailureException(ENCODE_FAILED, "HLS segment failed integrity");
    }

    private static WorkerFailureException timeout(Segment segment) {
        log.warn("HLS integrity deadline expired for {}", segment.path().getFileName());
        return new WorkerFailureException(ENCODE_TIMEOUT, "HLS integrity deadline expired");
    }
}
