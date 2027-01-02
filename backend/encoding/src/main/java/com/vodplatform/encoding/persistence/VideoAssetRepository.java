package com.vodplatform.encoding.persistence;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface VideoAssetRepository extends JpaRepository<VideoAsset, UUID> {
    Page<VideoAsset> findByEpisodeId(UUID episodeId, Pageable pageable);

    Page<VideoAsset> findByStatus(VideoAssetStatus status, Pageable pageable);

    Optional<VideoAsset> findFirstByEpisodeIdOrderByCreatedAtDescIdDesc(UUID episodeId);

    /** Greatest (created_at, id), using database UUID order rather than Java UUID.compareTo. */
    default Optional<VideoAsset> findNewestByEpisodeId(UUID episodeId) {
        return findFirstByEpisodeIdOrderByCreatedAtDescIdDesc(episodeId);
    }

    @Query(value = """
            SELECT asset.* FROM video_assets asset
            JOIN current_episode_assets c ON c.asset_id = asset.id WHERE c.episode_id = :episodeId
            """, nativeQuery = true)
    Optional<VideoAsset> findCurrentReadyByEpisodeId(UUID episodeId);

    /** Viewer playback and progress require approval of the current encode. */
    @Query(value = """
            SELECT asset.* FROM video_assets asset
            JOIN released_episode_assets current_asset ON current_asset.asset_id = asset.id
            WHERE current_asset.episode_id = :episodeId
            """, nativeQuery = true)
    Optional<VideoAsset> findReleasedByEpisodeId(UUID episodeId);

    /**
     * Every Viewer HLS request checks the selected version and its current release decision.
     */
    @Query(value = """
            SELECT asset.* FROM video_assets asset
            WHERE asset.id = :assetId
              AND asset.id = (
                  SELECT current_asset.asset_id FROM released_episode_assets current_asset
                  WHERE current_asset.episode_id = asset.episode_id
              )
            """, nativeQuery = true)
    Optional<VideoAsset> findCurrentReadyById(UUID assetId);

    @Query(value = """
            SELECT a.* FROM video_assets a JOIN encoding_jobs j ON j.video_asset_id = a.id
            WHERE a.id = :assetId AND a.status = 'READY' AND a.retired_at IS NULL AND j.status = 'READY'
              AND j.attempt = (SELECT max(attempt) FROM encoding_jobs WHERE video_asset_id = a.id)
              AND a.hls_master_object_key = 'video-assets/' || a.id || '/attempt-' || j.attempt || '/master.m3u8'
            """, nativeQuery = true)
    Optional<VideoAsset> findPreviewById(UUID assetId);

    @Query(value = """
            select r.mode,cast(r.revision as text),cast(t.id as text),t.language,t.label,t.is_default,t.forced,
                   t.byte_length,a.timeline_id,cast(e.activation_generation as text),r.attempt,
                   cast(coalesce(m.confirmed_revision,0) as text),cast(coalesce(m.own,m.carried) as text)
            from vietsub_reviews r join video_assets a on a.id=r.asset_id
            join episodes e on e.id=a.episode_id and e.active_video_asset_id=a.id
            left join video_marker_sets m on m.asset_id=a.id and cast(m.attempt as text)=r.attempt
            left join subtitle_tracks t on r.asset_id=t.asset_id and r.mode='SIDECAR'
            where r.asset_id=:assetId and r.status='APPROVED' order by t.forced desc,t.language
            """, nativeQuery = true)
    List<Object[]> releaseRows(UUID assetId);

    boolean existsByEpisodeIdAndStatusIn(UUID episodeId, Collection<VideoAssetStatus> statuses);

    /** Advisory check only; the partial unique index {@code ux_video_assets_episode_in_flight} decides races. */
    default boolean existsInFlightByEpisodeId(UUID episodeId) {
        return existsByEpisodeIdAndStatusIn(episodeId, VideoAssetStatus.IN_FLIGHT);
    }

    String EPISODE_VIDEO_STATUS = """
            CASE WHEN current_asset.asset_id IS NOT NULL THEN 'READY' ELSE (
                SELECT CASE WHEN asset.status = 'READY' AND asset.timeline_id IS NULL
                                  AND asset.retired_at IS NULL AND episode.active_video_asset_id IS NULL
                            THEN 'PROCESSING' ELSE nullif(nullif(asset.status, 'READY'), 'CANCELLED') END
                FROM video_assets asset
                WHERE asset.episode_id = episode.id
                ORDER BY asset.created_at DESC, asset.id DESC LIMIT 1
            ) END
            """;

    @Query(value = """
            SELECT CAST(episode.title_id AS varchar(36)),
            """ + EPISODE_VIDEO_STATUS + """
            FROM episodes episode
            LEFT JOIN current_episode_assets current_asset ON current_asset.episode_id = episode.id
            WHERE episode.title_id IN (:movieIds) AND episode.ordinal = 1
            """, nativeQuery = true)
    List<Object[]> findVideoStatusRows(Collection<UUID> movieIds);

    @Query(value = """
            SELECT
            """ + EPISODE_VIDEO_STATUS + """
            FROM episodes episode
            LEFT JOIN released_episode_assets current_asset ON current_asset.episode_id = episode.id
            WHERE episode.title_id = :movieId AND episode.ordinal = 1
            """, nativeQuery = true)
    String viewerVideoStatus(UUID movieId);

    @Query(value = """
            SELECT CAST(episode.id AS varchar(36)),
            """ + EPISODE_VIDEO_STATUS + """
            , (SELECT CAST(asset.source_streams AS text) FROM video_assets asset
               WHERE asset.episode_id = episode.id ORDER BY asset.created_at DESC, asset.id DESC LIMIT 1),
               CAST(current_asset.asset_id AS varchar(36)), episode.activation_generation,
               (SELECT count(*) FROM video_assets candidate WHERE candidate.episode_id = episode.id
                    AND candidate.status = 'READY' AND candidate.retired_at IS NULL AND candidate.timeline_id IS NULL)
            FROM episodes episode
            LEFT JOIN current_episode_assets current_asset ON current_asset.episode_id = episode.id
            WHERE episode.id IN (:episodeIds)
            """, nativeQuery = true)
    List<Object[]> findAdminEpisodeVideoRows(Collection<UUID> episodeIds);

    @Query(value = """
            WITH counts AS (
            SELECT rows.title_id, count(*) AS episodes,
                   count(rows.playable_asset) AS playable,
                   count(CASE WHEN rows.video_status IN ('UPLOADED', 'QUEUED', 'PROCESSING') THEN 1 END) AS processing
            FROM (
                SELECT episode.title_id, current_asset.asset_id AS playable_asset,
            """ + EPISODE_VIDEO_STATUS + """
                AS video_status
                FROM episodes episode
                LEFT JOIN (
                    SELECT episode_id, asset_id FROM released_episode_assets WHERE :viewer
                    UNION ALL
                    SELECT episode_id, asset_id FROM current_episode_assets WHERE NOT :viewer
                ) current_asset ON current_asset.episode_id = episode.id
                WHERE episode.title_id IN (:titleIds) AND episode.status IN (:statuses)
            ) rows
            GROUP BY rows.title_id
            )
            SELECT CAST(t.id AS varchar(36)), coalesce(c.episodes, 0), coalesce(c.playable, 0),
                   coalesce(c.processing, 0), CAST(p.version AS varchar(36)),
                   p.variant, p.width, p.height, p.byte_length
            FROM titles t
            LEFT JOIN counts c ON c.title_id = t.id
            LEFT JOIN (
                SELECT owner_id, version, variant, width, height, byte_length
                FROM viewer_image_variants WHERE :viewer AND kind = 'poster' AND owner_id IN (:titleIds)
                UNION ALL
                SELECT owner_id, version, variant, width, height, byte_length
                FROM admin_image_variants WHERE NOT :viewer AND kind = 'poster' AND owner_id IN (:titleIds)
            ) p ON p.owner_id = t.id
            WHERE t.id IN (:titleIds)
            ORDER BY t.id, p.width
            """, nativeQuery = true)
    List<Object[]> findTitleAvailability(Collection<UUID> titleIds, Collection<String> statuses,
                                         boolean viewer);
}
