package com.vodplatform.progress.service;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.vodplatform.catalog.dto.EpisodeSummary;
import com.vodplatform.catalog.dto.ImageDescriptor;
import com.vodplatform.catalog.service.ImageCatalog;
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
import java.util.ArrayList;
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
    private final ImageCatalog images;

    public ViewerEpisodes(EpisodeService episodes, MovieService titles, JdbcClient jdbc, ImageCatalog images) {
        this.images = images;
        this.episodes = episodes;
        this.titles = titles;
        this.jdbc = jdbc;
    }

    public record ViewerEpisode(@JsonUnwrapped EpisodeSummary summary, Integer durationSeconds,
                                ImageDescriptor frameImage) {
    }

    public record ViewerEpisodePageItem(@JsonUnwrapped ViewerEpisode episode, String synopsis) {
    }

    public record EpisodePage(List<ViewerEpisodePageItem> items, PageMeta page) {
    }

    public record ParentTitle(@JsonUnwrapped MovieSummaryResponse summary, ImageDescriptor backdropImage) {}

    public record EpisodeDetail(ViewerEpisode episode, ParentTitle title, String synopsis) {
    }

    public EpisodePage list(UUID titleId, UUID userId, int page, int size) {
        var found = episodes.visibleEpisodes(titleId, PageRequest.of(page, size));
        var ids = found.map(episode -> episode.getId()).getContent();
        var views = projections(ids, userId);
        var items = found.stream().map(episode -> new ViewerEpisodePageItem(
                views.get(episode.getId()).viewerEpisode(), episode.getSynopsis())).toList();
        return new EpisodePage(items, PageMeta.of(found));
    }

    public EpisodeDetail get(UUID episodeId, UUID userId) {
        var episode = episodes.requireVisible(episodeId);
        var title = titles.summaries(List.of(episode.getTitle().getId()), MovieVisibility.PUBLISHED_ONLY).stream()
                .findFirst().orElseThrow(EpisodeNotFoundException::new);
        var view = projections(List.of(episodeId), userId).get(episodeId);
        var artwork = images.project(List.of(title.id()), "backdrop");
        var parent = new ParentTitle(MovieSummaryResponse.of(title),
                artwork.get(new ImageCatalog.Slot(title.id(), "backdrop")));
        return new EpisodeDetail(view.viewerEpisode(), parent, episode.getSynopsis());
    }

    Map<UUID, EpisodeSummary> summaries(List<UUID> episodeIds, UUID userId) {
        return projections(episodeIds, userId).values().stream()
                .collect(Collectors.toMap(View::episodeId, View::summary));
    }

    private record View(UUID episodeId, UUID titleId, int ordinal, String displayLabel, String name,
                        String videoStatus, EpisodeSummary.Progress progress, Integer currentDuration,
                        ImageDescriptor frame) {
        EpisodeSummary summary() {
            return new EpisodeSummary(episodeId, titleId, ordinal, displayLabel, name, videoStatus, progress);
        }

        ViewerEpisode viewerEpisode() {
            // ADR-020 D3 and ADR-010 D26. Never substitute a stale duration from a viewer's progress.
            return new ViewerEpisode(summary(), currentDuration != null && currentDuration > 0
                    && currentDuration <= 10_800 ? currentDuration : null, frame);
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
                   frame.version, frame.variant, frame.width, frame.height, frame.byte_length,
                   progress.current_seconds, progress.duration_seconds, progress.finished, progress.last_played_at
                FROM episodes episode
                LEFT JOIN released_episode_assets current_asset ON current_asset.episode_id = episode.id
                LEFT JOIN effective_playback_progress progress ON progress.episode_id = episode.id AND progress.user_id = :userId
                LEFT JOIN viewer_image_variants frame ON frame.owner_id = episode.id AND frame.kind = 'frame'
                WHERE episode.id IN (:episodeIds)
                ORDER BY episode.id, frame.width
                """)
                .param("userId", userId)
                .param("episodeIds", episodeIds)
                .query((row, index) -> view(row))
                .list()
                .stream()
                .collect(Collectors.toMap(View::episodeId, Function.identity(), (first, next) -> {
                    first.frame().variants().addAll(next.frame().variants());
                    return first;
                }));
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
        UUID version = row.getObject("version", UUID.class);
        ImageDescriptor frame = null;
        if (version != null) {
            String variant = row.getString("variant");
            String path = "/episodes/" + id + "/images/frame/" + version + "/" + variant;
            frame = new ImageDescriptor(version, new ArrayList<>());
            frame.variants().add(new ImageDescriptor.Variant(variant, row.getInt("width"),
                    row.getInt("height"), row.getInt("byte_length"), path));
        }
        return new View(id, row.getObject("title_id", UUID.class), row.getInt("ordinal"),
                row.getString("display_label"), row.getString("name"), row.getString("video_status"),
                progress, currentDuration, frame);
    }
}
