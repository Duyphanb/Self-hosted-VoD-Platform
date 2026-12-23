package com.vodplatform.progress.service;

import com.vodplatform.catalog.dto.EpisodeSummary;
import com.vodplatform.catalog.service.EpisodeProgressLookup;
import com.vodplatform.catalog.service.MovieVisibility;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
public class FilmEpisodeProgress implements EpisodeProgressLookup {
    private final ProgressService progress;

    private final JdbcClient jdbc;

    public FilmEpisodeProgress(ProgressService progress, JdbcClient jdbc) {
        this.progress = progress;
        this.jdbc = jdbc;
    }

    @Override
    public int completedPlayable(UUID userId, UUID titleId) {
        // Title visibility has already been checked in this repeatable-read snapshot.
        return jdbc.sql("""
                SELECT count(*) FROM episodes e
                JOIN released_episode_assets a ON a.episode_id = e.id
                JOIN playback_progress p ON p.episode_id = e.id
                WHERE e.title_id = :title AND e.status IN (:statuses) AND p.user_id = :viewer AND p.finished
                """)
                .param("title", titleId)
                .param("statuses", MovieVisibility.PUBLISHED_ONLY.statuses().stream().map(Enum::name).toList())
                .param("viewer", userId)
                .query(Integer.class).single();
    }

    @Override
    public EpisodeSummary.Progress find(UUID userId, UUID episodeId) {
        var row = progress.get(userId, episodeId);
        return row.lastPlayedAt() == null ? null : new EpisodeSummary.Progress(episodeId, row.currentSeconds(),
                row.durationSeconds(), row.finished(), row.lastPlayedAt());
    }
}
