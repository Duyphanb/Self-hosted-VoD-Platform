package com.vodplatform.catalog.service;

import com.vodplatform.catalog.dto.EpisodeSummary;
import java.util.UUID;

/** Caller progress on viewer title detail. */
public interface EpisodeProgressLookup {
    int completedPlayable(UUID userId, UUID titleId);

    EpisodeSummary.Progress find(UUID userId, UUID episodeId);
}
