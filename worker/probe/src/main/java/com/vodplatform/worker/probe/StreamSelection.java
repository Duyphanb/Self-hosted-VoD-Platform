package com.vodplatform.worker.probe;

import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;
import static com.vodplatform.worker.probe.WorkerFailureCode.PROBE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.UNSUPPORTED_MEDIA;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import tools.jackson.databind.JsonNode;

/** D9. Only sanitized fields enter the report. Indices always refer to the original input here. */
public final class StreamSelection {
    private static final Set<String> TYPES = Set.of("video", "audio", "attachment", "data", "subtitle");
    private static final Set<String> TEXT = Set.of("ass", "ssa", "subrip", "mov_text", "text", "webvtt",
            "microdvd", "sami", "realtext", "subviewer", "subviewer1", "jacosub", "mpl2", "ttml");
    private final List<Track> tracks;
    private final Track video;
    private final Track audio;
    private final boolean copy;
    private final int audioCap;

    public record SourceStream(int index, String type, String codec, String language, String outcome, String reason) {}

    private record Track(int index, String type, String codec, String language, boolean picture,
                         boolean preferred, JsonNode orientation) {
        boolean allowed() {
            return AllowedDecoder.allows(type, codec);
        }

        boolean pgs() {
            return type.equals("subtitle") && "hdmv_pgs_subtitle".equals(codec);
        }
    }

    static StreamSelection read(byte[] json, int inputCap, int audioCap, int strictCap) {
        JsonNode streams = FfprobeOutput.parse(json).path("streams");
        if (!streams.isArray()) throw malformed();
        if (streams.size() > inputCap) {
            throw new WorkerFailureException(MEDIA_LIMIT_EXCEEDED, "Too many input streams");
        }
        var tracks = new ArrayList<Track>();
        for (var stream : streams) {
            int index = index(stream);
            String type = stream.path("codec_type").asString("");
            if (index != tracks.size() || !TYPES.contains(type)) throw malformed();
            var codec = stream.path("codec_name");
            String name = codec.isString() ? codec.asString() : null;
            if (name != null && !name.matches("[A-Za-z0-9_.-]{1,100}")) throw malformed();
            var language = stream.path("tags").path("language");
            String tag = language.isString() ? language.asString() : "";
            var flags = stream.path("disposition");
            tracks.add(new Track(index, type, name, tag.matches("[a-z]{2,3}") ? tag : null,
                    flag(flags, "attached_pic"), flag(flags, "default"), type.equals("video") ? stream : null));
        }
        return new StreamSelection(tracks, audioCap, strictCap);
    }

    private StreamSelection(List<Track> tracks, int audioCap, int strictCap) {
        this.tracks = List.copyOf(tracks);
        this.audioCap = audioCap;
        video = tracks.stream().filter(t -> t.type.equals("video") && !t.picture).findFirst().orElse(null);
        var usable = tracks.stream().filter(t -> t.type.equals("audio") && t.allowed()).toList();
        audio = usable.stream().filter(Track::preferred).findFirst()
                .orElse(usable.isEmpty() ? null : usable.getFirst());
        copy = tracks.size() > strictCap || tracks.stream().anyMatch(t ->
                AllowedDecoder.MediaType.isDecoded(t.type) && !t.allowed());
    }

    public void requireUsable() {
        if (video == null || !video.allowed()) {
            throw new WorkerFailureException(UNSUPPORTED_MEDIA, "No supported primary video");
        }
        if (audio == null && tracks.stream().anyMatch(t -> t.type.equals("audio"))) {
            throw new WorkerFailureException(UNSUPPORTED_MEDIA, "No usable audio track");
        }
    }

    public boolean needsCopy() {
        return copy;
    }

    public List<Integer> pgs() {
        return tracks.stream().filter(Track::pgs).map(Track::index).toList();
    }

    public List<SourceStream> report(boolean preserved) {
        var result = new ArrayList<SourceStream>();
        int audioCount = audio == null ? 0 : 1;
        for (Track track : tracks) {
            String reason = null;
            String outcome = "DROPPED";
            if (track.pgs()) {
                if (preserved) outcome = "PRESERVED";
                else reason = "PGS_NOT_PRESERVED";
            } else if ((track == video || track == audio) && track.allowed()) {
                outcome = "ENCODED";
            } else if (track.picture) {
                reason = "ATTACHED_PICTURE";
            } else if (track.type.equals("audio") && track.allowed()) {
                reason = ++audioCount > audioCap ? "AUDIO_TRACK_CAP" : "AUDIO_NOT_PACKAGED";
            } else {
                reason = switch (track.type) {
                    case "attachment" -> "ATTACHMENT";
                    case "data" -> "DATA_STREAM";
                    case "subtitle" -> track.codec != null && TEXT.contains(track.codec)
                            ? "TEXT_SUBTITLE" : "UNSUPPORTED_CODEC";
                    default -> "UNSUPPORTED_CODEC";
                };
            }
            result.add(new SourceStream(track.index, track.type.toUpperCase(Locale.ROOT), track.codec,
                    track.language, outcome, reason));
        }
        return List.copyOf(result);
    }

    public int videoIndex() {
        return video.index;
    }

    public Integer audioIndex() {
        return audio == null ? null : audio.index;
    }

    FfprobeOutput.Rotation orientation() {
        return FfprobeOutput.rotation(video.orientation);
    }

    /** Strict probing must see precisely the two mapped streams (one for silent video) on a copy. */
    void verify(JsonNode streams) {
        requireUsable();
        int expected = copy ? (audio == null ? 1 : 2) : tracks.size();
        if (streams.size() != expected) throw malformed();
        for (int i = 0; i < expected; i++) {
            Track track = copy ? (i == 0 ? video : audio) : tracks.get(i);
            JsonNode actual = streams.get(i);
            if (index(actual) != i || !track.type.equals(actual.path("codec_type").asString(""))
                    || !Objects.equals(track.codec, actual.path("codec_name").asString(null))
                    || flag(actual.path("disposition"), "attached_pic") != track.picture) {
                throw malformed();
            }
        }
    }

    private static int index(JsonNode stream) {
        var value = stream.path("index");
        if (!value.isIntegralNumber() || !value.canConvertToInt()) throw malformed();
        return value.intValue();
    }

    private static boolean flag(JsonNode flags, String key) {
        var value = flags.path(key);
        if (!value.isIntegralNumber() || !value.canConvertToInt() || (value.intValue() & ~1) != 0) throw malformed();
        return value.intValue() == 1;
    }

    private static WorkerFailureException malformed() {
        return new WorkerFailureException(PROBE_FAILED, "Invalid or inconsistent stream inventory");
    }
}
