package com.vodplatform.worker.transcode;

import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Objects;

/**
 * A validated single-quality VOD HLS output (ADR-010 D27): Issue 5.6 uploads exactly these files under the
 * attempt prefix, the playlist as {@code master.m3u8} and each segment under {@code segments/}.
 *
 * @param directory      the local HLS directory, {@code <job>/hls}
 * @param playlist       {@code <job>/hls/master.m3u8}
 * @param segments       the segment files in playlist order, each {@code <job>/hls/segments/<name>.ts}; no others exist
 * @param playlistLength the sum of the playlist's EXTINF durations
 */
public record HlsOutput(Path directory, Path playlist, List<Path> segments, Duration playlistLength,
                        List<Segment> timeline) {
    public record Segment(Path path, Duration duration, long bytes, String sha256) {}

    public HlsOutput(Path directory, Path playlist, List<Path> segments, Duration playlistLength) {
        this(directory, playlist, segments, playlistLength, List.of());
    }

    HlsOutput bind(java.util.Map<String, HlsEncodeSink.WrittenFile> files) {
        var verified = timeline.stream().map(segment -> {
            var file = files.get("segments/" + segment.path().getFileName());
            if (file == null) throw SegmentIntegrity.failed(segment);
            return new Segment(segment.path(), segment.duration(), file.size(), file.sha256());
        }).toList();
        return new HlsOutput(directory, playlist, segments, playlistLength, verified);
    }

    public HlsOutput {
        Objects.requireNonNull(directory, "directory");
        Objects.requireNonNull(playlist, "playlist");
        segments = List.copyOf(segments);
        timeline = List.copyOf(timeline);
        Objects.requireNonNull(playlistLength, "playlistLength");
    }
}
