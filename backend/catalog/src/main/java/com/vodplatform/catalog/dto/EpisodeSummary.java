package com.vodplatform.catalog.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.vodplatform.catalog.persistence.Episode;
import com.vodplatform.catalog.persistence.MovieStatus;
import java.time.Instant;
import java.util.UUID;

/**
 * An episode as viewer and admin responses show it (ADR-013 D11). {@code status} is set only in admin responses
 * and omitted from viewer ones.
 */
public record EpisodeSummary(UUID id, UUID titleId, int ordinal, String displayLabel, String name,
                             String videoStatus, Progress progress,
                             @JsonInclude(JsonInclude.Include.NON_NULL) MovieStatus status) {

    /** A viewer episode, without the admin-only status. */
    public EpisodeSummary(UUID id, UUID titleId, int ordinal, String displayLabel, String name,
                          String videoStatus, Progress progress) {
        this(id, titleId, ordinal, displayLabel, name, videoStatus, progress, null);
    }

    public static EpisodeSummary of(Episode episode, String videoStatus, Progress progress) {
        return new EpisodeSummary(episode.getId(), episode.getTitle().getId(), episode.getOrdinal(),
                episode.getDisplayLabel(), episode.getName(), videoStatus, progress);
    }

    /** The episode with its status, for admin responses. */
    public static EpisodeSummary forAdmin(Episode episode, String videoStatus) {
        return new EpisodeSummary(episode.getId(), episode.getTitle().getId(), episode.getOrdinal(),
                episode.getDisplayLabel(), episode.getName(), videoStatus, null, episode.getStatus());
    }

    public record Progress(UUID episodeId, int currentSeconds, Integer durationSeconds,
                           boolean finished, Instant lastPlayedAt) {
    }
}
