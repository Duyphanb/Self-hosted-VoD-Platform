package com.vodplatform.playback.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.UUID;

/** Frozen PlaybackInfo projection, including an explicit null for an unknown duration. */
@JsonInclude(JsonInclude.Include.ALWAYS)
public record PlaybackInfo(UUID episodeId, UUID titleId, UUID videoAssetId, String status, String hlsManifestUrl,
                           Integer durationSeconds, int resumeSeconds, long progressGeneration,
                           UUID timelineId, String activationGeneration,
                           String attempt, String markerRevision,
                           @JsonInclude(JsonInclude.Include.NON_NULL) Markers markers,
                           NextEpisode nextEpisode, boolean nextEpisodeUnavailable, String vietsubMode,
                           String vietsubRevision, java.util.List<Subtitle> subtitles) {
    public record Range(long startMs, long endMs) {}
    public record Chapter(long timeMs, String label) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Markers(String revision, Range opening, Range ending, java.util.List<Chapter> chapters) {}

    public record Subtitle(String id, String language, String label,
                           @com.fasterxml.jackson.annotation.JsonProperty("default") boolean primary,
                           boolean forced, int byteLength, String path) {}
    public record NextEpisode(UUID episodeId, String displayLabel) {
    }
}
