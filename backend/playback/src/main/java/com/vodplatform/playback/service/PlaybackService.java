package com.vodplatform.playback.service;

import com.vodplatform.catalog.service.EpisodeService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.encoding.exception.VideoNotReadyException;
import com.vodplatform.encoding.persistence.VideoAsset;
import com.vodplatform.encoding.persistence.VideoAssetRepository;
import com.vodplatform.encoding.persistence.VideoAssetStatus;
import com.vodplatform.playback.dto.PlaybackInfo;
import com.vodplatform.progress.service.ProgressGenerations;
import com.vodplatform.progress.service.ProgressNormalizer;
import com.vodplatform.progress.service.ProgressReader;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Playback info per ADR-011 D11/D15: visibility, then current READY asset, then caller progress.
 * The read-only transaction normalizes the response without changing stored progress.
 */
@Service
public class PlaybackService {

    private static final tools.jackson.databind.json.JsonMapper JSON = new tools.jackson.databind.json.JsonMapper();

    private record Snapshot(PlaybackInfo.Range opening, PlaybackInfo.Range ending,
                            java.util.List<PlaybackInfo.Chapter> chapters) {}

    private static PlaybackInfo.Markers markers(String revision, String confirmed) {
        if (confirmed == null) return null;
        var timing = JSON.readValue(confirmed, Snapshot.class);
        return new PlaybackInfo.Markers(revision, timing.opening(), timing.ending(), timing.chapters());
    }

    private final EpisodeService episodes;
    private final VideoAssetRepository assets;
    private final ProgressReader progress;
    private final ProgressGenerations generations;

    public PlaybackService(EpisodeService episodes, VideoAssetRepository assets, ProgressReader progress,
                           ProgressGenerations generations) {
        this.episodes = episodes;
        this.assets = assets;
        this.progress = progress;
        this.generations = generations;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PlaybackInfo getPlayback(UUID episodeId, UUID userId) {
        var current = episodes.requireVisible(episodeId);
        UUID titleId = current.getTitle().getId();
        VideoAsset asset = assets.findReleasedByEpisodeId(episodeId).orElseThrow(VideoNotReadyException::new);
        int resume = ProgressNormalizer.normalize(progress.find(userId, episodeId), asset.getDurationSeconds())
                .resumeSeconds();
        var successor = episodes.immediateSuccessor(current);
        var next = successor.filter(item -> MovieVisibility.PUBLISHED_ONLY.includes(item.getStatus()))
                .filter(item -> assets.findReleasedByEpisodeId(item.getId()).isPresent())
                .map(item -> new PlaybackInfo.NextEpisode(item.getId(), item.getDisplayLabel()))
                .orElse(null);
        var release = assets.releaseRows(asset.getId());
        if (release.isEmpty()) throw new VideoNotReadyException();
        var active = release.getFirst();
        String revision = (String) active[1];
        String markerRevision = (String) active[11];
        var tracks = release.stream().filter(row -> row[2] != null).map(row -> new PlaybackInfo.Subtitle(
                (String) row[2], (String) row[3], (String) row[4], (boolean) row[5], (boolean) row[6],
                (int) row[7], "/video-assets/" + asset.getId() + "/subtitles/" + revision + "/" + row[2])).toList();
        return new PlaybackInfo(episodeId, titleId, asset.getId(), VideoAssetStatus.READY.name(),
                "/hls/video-assets/" + asset.getId() + "/master.m3u8", asset.getDurationSeconds(), resume,
                generations.read(userId), (UUID) active[8], (String) active[9],
                (String) active[10], markerRevision, markers(markerRevision, (String) active[12]),
                next, successor.isPresent() && next == null,
                (String) active[0], revision, tracks);
    }
}
