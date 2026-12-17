package com.vodplatform.progress.service;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.vodplatform.catalog.dto.EpisodeSummary;
import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.exception.EpisodeNotFoundException;
import com.vodplatform.catalog.service.EpisodeService;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.encoding.persistence.VideoAssetRepository;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class ViewerEpisodes {
    private final EpisodeService episodes;
    private final MovieService titles;
    private final JdbcClient jdbc;

    public ViewerEpisodes(EpisodeService episodes, MovieService titles, JdbcClient jdbc) {
        this.episodes = episodes;
        this.titles = titles;
        this.jdbc = jdbc;
    }

    public record ViewerEpisode(@JsonUnwrapped EpisodeSummary summary, Integer durationSeconds) {
    }

    public record EpisodePage(List<ViewerEpisode> items, PageMeta page) {
    }

    public record EpisodeDetail(ViewerEpisode episode, MovieSummaryResponse title, String synopsis) {
    }

    public EpisodePage list(UUID titleId, UUID userId, int page, int size) {
        var found = episodes.visibleEpisodes(titleId, PageRequest.of(page, size));
        var views = projections(found.map(episode -> episode.getId()).getContent(), userId);
        return new EpisodePage(found.stream().map(episode -> views.get(episode.getId()).viewerEpisode()).toList(),
                PageMeta.of(found));
    }

    public EpisodeDetail get(UUID episodeId, UUID userId) {
        var episode = episodes.requireVisible(episodeId);
        var title = titles.summaries(List.of(episode.getTitle().getId()), MovieVisibility.PUBLISHED_ONLY).stream()
                .findFirst().orElseThrow(EpisodeNotFoundException::new);
        var view = projections(List.of(episodeId), userId).get(episodeId);
        return new EpisodeDetail(view.viewerEpisode(),
                MovieSummaryResponse.of(title), episode.getSynopsis());
    }

    Map<UUID, EpisodeSummary> summaries(List<UUID> episodeIds, UUID userId) {
        return projections(episodeIds, userId).values().stream()
                .collect(Collectors.toMap(View::episodeId, View::summary));
    }

    private record View(UUID episodeId, UUID titleId, int ordinal, String displayLabel, String name,
                        String videoStatus, EpisodeSummary.Progress progress, Integer currentDuration) {
        EpisodeSummary summary() {
            return new EpisodeSummary(episodeId, titleId, ordinal, displayLabel, name, videoStatus, progress);
        }

        ViewerEpisode viewerEpisode() {
            // ADR-020 D3 and ADR-010 D26. Never substitute a stale duration from a viewer's progress.
            return new ViewerEpisode(summary(), currentDuration != null && currentDuration > 0
                    && currentDuration <= 10_800 ? currentDuration : null);
        }
    }

    private Map<UUID, View> projections(List<UUID> episodeIds, UUID userId) {
        if (episodeIds.isEmpty()) {
            return Map.of();
        }
        return jdbc.sql("""
                SELECT episode.id, episode.title_id, episode.ordinal, episode.name,
                       coalesce(episode.display_label, CAST(episode.ordinal AS varchar(50))) AS display_label,
                """ + VideoAssetRepository.EPISODE_VIDEO_STATUS + """
                AS video_status, current_asset.duration_seconds AS current_duration,
                   progress.current_seconds, progress.duration_seconds, progress.finished, progress.last_played_at
                FROM episodes episode
                LEFT JOIN current_episode_assets current_asset ON current_asset.episode_id = episode.id
                LEFT JOIN playback_progress progress ON progress.episode_id = episode.id AND progress.user_id = :userId
                WHERE episode.id IN (:episodeIds)
                """)
                .param("userId", userId)
                .param("episodeIds", episodeIds)
                .query((row, index) -> view(row))
                .list()
                .stream()
                .collect(Collectors.toMap(View::episodeId, Function.identity()));
    }

    /** The caller's progress is normalized against the episode's current asset, as GET /progress does. */
    private static View view(ResultSet row) throws SQLException {
        UUID id = row.getObject("id", UUID.class);
        Timestamp lastPlayed = row.getTimestamp("last_played_at");
        Optional<StoredProgress> stored = Optional.empty();
        if (lastPlayed != null) {
            stored = Optional.of(new StoredProgress(row.getInt("current_seconds"),
                    row.getObject("duration_seconds", Integer.class), row.getBoolean("finished"),
                    lastPlayed.toInstant()));
        }
        Integer currentDuration = row.getObject("current_duration", Integer.class);
        EpisodeSummary.Progress progress = ProgressNormalizer.normalize(stored, currentDuration)
                .progress()
                .map(normalized -> new EpisodeSummary.Progress(id, normalized.currentSeconds(),
                        normalized.durationSeconds(), normalized.finished(), normalized.lastPlayedAt()))
                .orElse(null);
        return new View(id, row.getObject("title_id", UUID.class), row.getInt("ordinal"),
                row.getString("display_label"), row.getString("name"), row.getString("video_status"),
                progress, currentDuration);
    }
}
