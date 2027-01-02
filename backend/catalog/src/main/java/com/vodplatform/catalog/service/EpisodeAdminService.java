package com.vodplatform.catalog.service;

import com.vodplatform.catalog.dto.BulkEpisodeCreateRequest;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.exception.EpisodeNotFoundException;
import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.exception.PublicationConflictException;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.Episode;
import com.vodplatform.catalog.persistence.EpisodeRepository;
import com.vodplatform.catalog.persistence.Movie;
import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.text.TextNormalizer;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import jakarta.persistence.EntityManager;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.springframework.data.domain.Sort;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class EpisodeAdminService {
    private final EpisodeRepository episodes;
    private final MovieRepository titles;
    private final VideoStatusLookup videos;
    private final JdbcClient jdbc;
    private final Clock clock;
    private final EntityManager entities;
    private final CatalogWriteRetry writes;

    EpisodeAdminService(EpisodeRepository episodes, MovieRepository titles, VideoStatusLookup videos,
                        JdbcClient jdbc, Clock clock, EntityManager entities, CatalogWriteRetry writes) {
        this.writes = writes;
        this.entities = entities;
        this.episodes = episodes;
        this.titles = titles;
        this.videos = videos;
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public EpisodePage list(UUID titleId, int page, int size, String expectedOrderVersion) {
        // Load the parent once for every revision on this page, in place of a separate existence check.
        Movie title = titles.findById(titleId).orElseThrow(MovieNotFoundException::new);
        String orderVersion = Long.toString(title.getEpisodeOrderVersion());
        if (expectedOrderVersion != null && !orderVersion.equals(expectedOrderVersion)) {
            throw orderConflict();
        }
        var selected = episodes.findByTitleIdOrderByOrdinal(titleId,
                CatalogPaging.pageRequest(page, size, Sort.unsorted()));
        var statuses = videos.adminEpisodeVideos(selected.map(Episode::getId).getContent());
        return new EpisodePage(selected.map(episode -> EpisodeData.of(episode, statuses.get(episode.getId())))
                .getContent(), PageMeta.of(selected), orderVersion);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public EpisodeData get(UUID episodeId) {
        return withVideo(episodes.findById(episodeId).orElseThrow(EpisodeNotFoundException::new));
    }

    /** The caller holds the parent and episode locks until admission or enqueue commits. */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void requireUploadTarget(UUID episodeId, String expected) {
        if (!get(episodeId).uploadTargetRevision().equals(expected)) {
            throw new ApiException(HttpStatus.CONFLICT, "VIDEO_TARGET_CHANGED", "Review the video target again.");
        }
    }

    public EpisodeData create(UUID titleId, Upsert request) {
        var input = validate(request);
        long expected = CatalogVersions.parse(input.expectedOrderVersion(), "expectedOrderVersion");
        return writes.execute(() -> createInTransaction(titleId, input, expected));
    }

    private EpisodeData createInTransaction(UUID titleId, Upsert input, long expected) {
        Movie title = lockTitle(titleId);
        if (title.getContentType() == ContentType.MOVIE) {
            throw filmConflict();
        }
        requireOrder(title, expected);
        if (input.status() == MovieStatus.PUBLISHED) throw new PublicationConflictException();
        int highest = episodes.maxOrdinal(titleId).orElse(0);
        if (highest == Integer.MAX_VALUE) {
            throw orderConflict();
        }
        var episode = new Episode(title, highest + 1, input.displayLabel(), input.name(), input.synopsis(),
                input.status(), clock.instant());
        title.advanceEpisodeOrderVersion();
        return EpisodeData.of(episodes.save(episode), null);
    }

    @Transactional
    public BulkEpisodeCreateResponse bulkCreate(UUID titleId, BulkEpisodeCreateRequest request) {
        var batch = BulkEpisodeInput.validate(request);
        long expected = CatalogVersions.parse(request.expectedOrderVersion, "expectedOrderVersion");
        Movie title = lockTitle(titleId);
        if (title.getContentType() == ContentType.MOVIE) {
            throw filmConflict();
        }
        // A separate statement after the lock sees commits by the preceding writer, including archives.
        var labels = new HashSet<String>();
        int highest = 0;
        var current = jdbc.sql("SELECT ordinal, display_label FROM episodes WHERE title_id = ?")
                .param(titleId).query(ExistingLabel.class).list();
        for (var existing : current) {
            String label = existing.displayLabel();
            labels.add(label == null ? Integer.toString(existing.ordinal())
                    : TextNormalizer.normalizeSingleLine(label));
            highest = Math.max(highest, existing.ordinal());
        }
        BulkEpisodeInput.checkConflicts(batch, labels);
        requireOrder(title, expected);
        if ((long) highest + batch.size() > Integer.MAX_VALUE) {
            throw new ApiException(HttpStatus.CONFLICT, "EPISODE_ORDER_CONFLICT",
                    "Not enough ordinal space to append this batch.");
        }
        var now = clock.instant();
        var created = new ArrayList<EpisodeData>();
        for (var input : batch) {
            var draft = new Episode(title, ++highest, input.displayLabel(), input.name(), null, MovieStatus.DRAFT, now);
            // Assigned UUIDs are new. Persist directly to avoid a merge lookup per draft.
            entities.persist(draft);
            created.add(EpisodeData.of(draft, null));
        }
        title.advanceEpisodeOrderVersion();
        return new BulkEpisodeCreateResponse(created);
    }

    private record ExistingLabel(int ordinal, String displayLabel) {
    }

    public record BulkEpisodeCreateResponse(List<EpisodeData> items) {
    }

    public EpisodeData update(UUID episodeId, Upsert request) {
        var input = validate(request);
        CatalogVersions.parse(input.expectedVersion(), "expectedVersion");
        return writes.execute(() -> updateInTransaction(episodeId, input));
    }

    private EpisodeData updateInTransaction(UUID episodeId, Upsert input) {
        var episode = lockEpisode(episodeId);
        CatalogVersions.require(episode.getEditVersion(), input.expectedVersion());
        if (input.status() == MovieStatus.PUBLISHED && episode.getStatus() != MovieStatus.PUBLISHED) {
            throw new PublicationConflictException();
        }
        if (episode.getTitle().getContentType() == ContentType.MOVIE && input.status() != MovieStatus.PUBLISHED) {
            throw filmConflict();
        }
        if (!Objects.equals(episode.getStoredDisplayLabel(), input.displayLabel())
                || !Objects.equals(episode.getName(), input.name())
                || !Objects.equals(episode.getSynopsis(), input.synopsis()) || episode.getStatus() != input.status()) {
            episode.update(input.displayLabel(), input.name(), input.synopsis(), input.status(), clock.instant());
        }
        return withVideo(episode);
    }

    @Transactional
    public void archive(UUID episodeId, String expectedVersion) {
        var episode = lockEpisode(episodeId);
        CatalogVersions.require(episode.getEditVersion(), expectedVersion);
        if (episode.getTitle().getContentType() == ContentType.MOVIE) {
            throw filmConflict();
        }
        episode.archive(clock.instant());
    }

    @Transactional
    public void reorder(UUID titleId, List<UUID> order, String expectedVersion) {
        long expected = CatalogVersions.parse(expectedVersion, "expectedVersion");
        Movie title = lockTitle(titleId);
        requireOrder(title, expected);
        var members = episodes.lockTitleEpisodes(titleId);
        var byId = CatalogOrder.index(members, Episode::getId, order, EpisodeAdminService::orderConflict);
        if (title.getContentType() == ContentType.MOVIE || CatalogOrder.unchanged(byId, order, Episode::getOrdinal)) {
            return;
        }
        jdbc.sql("SET CONSTRAINTS ux_episodes_title_ordinal DEFERRED").update();
        var now = clock.instant();
        for (int position = 0; position < order.size(); position++) {
            byId.get(order.get(position)).reorder(position + 1, now);
        }
        title.advanceEpisodeOrderVersion();
        episodes.flush();
    }

    private static void requireOrder(Movie title, long expected) {
        if (title.getEpisodeOrderVersion() != expected) {
            throw orderConflict();
        }
    }

    private Movie lockTitle(UUID titleId) {
        return titles.findForUpdateById(titleId).orElseThrow(MovieNotFoundException::new);
    }

    private Episode lockEpisode(UUID id) {
        UUID titleId = episodes.findTitleId(id).orElseThrow(EpisodeNotFoundException::new);
        lockTitle(titleId);
        return episodes.findForUpdateById(id).orElseThrow(EpisodeNotFoundException::new);
    }

    private EpisodeData withVideo(Episode episode) {
        return EpisodeData.of(episode, videos.adminEpisodeVideos(List.of(episode.getId())).get(episode.getId()));
    }

    private static ApiException filmConflict() {
        return new ApiException(HttpStatus.CONFLICT, "TITLE_CONTENT_TYPE_CONFLICT",
                "A movie must keep its single published episode at ordinal 1.");
    }

    private static ApiException orderConflict() {
        return new ApiException(HttpStatus.CONFLICT, "EPISODE_ORDER_CONFLICT",
                "Review the episode list and include each episode exactly once.");
    }

    private static Upsert validate(Upsert input) {
        List<ApiFieldError> errors = new ArrayList<>();
        String label = input.displayLabel() == null ? null : TextFields.required(errors, "displayLabel",
                input.displayLabel(), 50, TextNormalizer::normalizeSingleLine);
        String name = input.name() == null ? null : TextFields.required(errors, "name", input.name(),
                255, TextNormalizer::normalizeSingleLine);
        String synopsis = input.synopsis() == null ? null : TextFields.required(errors, "synopsis", input.synopsis(),
                5000, TextNormalizer::normalizeMultiLine);
        if (input.status() == null) {
            errors.add(new ApiFieldError("status", TextFields.NOT_NULL));
        }
        if (!errors.isEmpty()) {
            throw new CatalogValidationException(errors);
        }
        return new Upsert(label, name, synopsis, input.status(), input.expectedVersion(), input.expectedOrderVersion());
    }

    public record Upsert(String displayLabel, String name, String synopsis, MovieStatus status,
                         String expectedVersion, String expectedOrderVersion) {
    }

    public record EpisodeData(UUID id, UUID titleId, int ordinal, String displayLabel, String name, String synopsis,
                              String videoStatus, MovieStatus status,
                              List<VideoStatusLookup.SourceStream> sourceStreams, UUID currentReadyAssetId,
                              String activationGeneration, int candidateCount,
                              String uploadTargetRevision, String version) {
        static EpisodeData of(Episode episode, VideoStatusLookup.AdminVideo video) {
            return new EpisodeData(episode.getId(), episode.getTitle().getId(), episode.getOrdinal(),
                    episode.getStoredDisplayLabel(), episode.getName(), episode.getSynopsis(),
                    video == null ? null : video.status(), episode.getStatus(),
                    video == null ? null : video.sourceStreams(),
                    video == null ? null : video.currentReadyAssetId(),
                    video == null ? "0" : Long.toString(video.activationGeneration()),
                    video == null ? 0 : video.candidateCount(), revision(episode, video),
                    Long.toString(episode.getEditVersion()));
        }

        private static String revision(Episode episode, VideoStatusLookup.AdminVideo video) {
            var title = episode.getTitle();
            try {
                var digest = MessageDigest.getInstance("SHA-256");
                // Length prefixes distinguish null, empty and arbitrary Unicode labels without normalization.
                for (Object field : new Object[] {
                        "S5", title.getId(), title.getStatus(), title.getTitle(), title.getSlug(), title.getPartLabel(),
                        title.getContentType(), episode.getId(), episode.getOrdinal(), episode.getStoredDisplayLabel(),
                        episode.getName(), episode.getStatus(), video == null ? null : video.status(),
                        video == null ? null : video.currentReadyAssetId(),
                        video == null ? 0L : video.activationGeneration() }) {
                    if (field == null) {
                        digest.update((byte) 0);
                    } else {
                        digest.update((byte) 1);
                        byte[] bytes = field.toString().getBytes(StandardCharsets.UTF_8);
                        digest.update(java.nio.ByteBuffer.allocate(4).putInt(bytes.length).array());
                        digest.update(bytes);
                    }
                }
                return HexFormat.of().formatHex(digest.digest());
            } catch (NoSuchAlgorithmException unavailable) {
                throw new IllegalStateException(unavailable);
            }
        }
    }

    public record EpisodePage(List<EpisodeData> items, PageMeta page, String orderVersion) {
    }
}
