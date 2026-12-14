package com.vodplatform.playback.service;

import com.vodplatform.catalog.service.EpisodeService;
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
        UUID titleId = episodes.requireVisible(episodeId).getTitle().getId();
        VideoAsset asset = assets.findCurrentReadyByEpisodeId(episodeId).orElseThrow(VideoNotReadyException::new);
        int resume = ProgressNormalizer.normalize(progress.find(userId, episodeId), asset.getDurationSeconds())
                .resumeSeconds();
        return new PlaybackInfo(episodeId, titleId, asset.getId(), VideoAssetStatus.READY.name(),
                "/hls/video-assets/" + asset.getId() + "/master.m3u8", asset.getDurationSeconds(), resume,
                generations.read(userId));
    }
}
