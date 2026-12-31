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
     * The asset only while it is its episode's current asset; HLS checks this on every request. The view is
     * filtered by the asset's own episode, its {@code DISTINCT ON} key, so PostgreSQL reads that episode's index
     * entries instead of ranking every READY asset.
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
            SELECT a.* FROM video_assets a JOIN current_episode_assets c ON a.id=c.asset_id WHERE a.id=:assetId
            """, nativeQuery = true)
    Optional<VideoAsset> findPreviewById(UUID assetId);

    @Query(value = """
            select r.mode,cast(r.revision as text),cast(t.id as text),t.language,t.label,t.is_default,t.forced,t.byte_length
            from vietsub_reviews r left join subtitle_tracks t on r.asset_id=t.asset_id and r.mode='SIDECAR'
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
                SELECT nullif(nullif(asset.status, 'READY'), 'CANCELLED')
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
               WHERE asset.episode_id = episode.id ORDER BY asset.created_at DESC, asset.id DESC LIMIT 1), CAST(current_asset.asset_id AS varchar(36))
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
