package com.vodplatform.progress.service;

import com.vodplatform.catalog.service.EpisodeService;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.encoding.exception.VideoNotReadyException;
import com.vodplatform.encoding.persistence.VideoAsset;
import com.vodplatform.encoding.persistence.VideoAssetRepository;
import com.vodplatform.progress.dto.ProgressRequest;
import com.vodplatform.progress.dto.ProgressResponse;
import com.vodplatform.progress.exception.ProgressSupersededException;
import com.vodplatform.progress.exception.VideoAssetNotCurrentException;
import com.vodplatform.progress.persistence.ProgressActionWrites;
import com.vodplatform.progress.persistence.ProgressWrites;
import com.vodplatform.progress.persistence.WatchHistoryWriter;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** D9–D12: visibility → current asset → guarded progress → history, in one transaction. */
@Service
public class ProgressService {
    private final EpisodeService episodes;
    private final MovieService titles;
    private final ProgressActionWrites actions;
    private final VideoAssetRepository assets;
    private final ProgressReader reader;
    private final ProgressWrites writes;
    private final WatchHistoryWriter history;
    private final Clock clock;
    private final ProgressGenerations generations;
    private final List<AcceptedProgressSave> acceptedSaveSteps;

    public ProgressService(EpisodeService episodes, VideoAssetRepository assets, ProgressReader reader,
                           ProgressWrites writes, WatchHistoryWriter history, Clock clock,
                           ProgressGenerations generations, List<AcceptedProgressSave> acceptedSaveSteps,
                           MovieService titles, ProgressActionWrites actions) {
        this.episodes = episodes;
        this.titles = titles;
        this.actions = actions;
        this.assets = assets;
        this.reader = reader;
        this.writes = writes;
        this.history = history;
        this.clock = clock;
        this.generations = generations;
        this.acceptedSaveSteps = acceptedSaveSteps;
    }

    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ProgressResponse get(UUID user, UUID episodeId) {
        episodes.requireVisible(episodeId);
        Integer duration = assets.findReleasedByEpisodeId(episodeId)
                .map(VideoAsset::getDurationSeconds)
                .orElse(null);
        return response(episodeId, reader.find(user, episodeId), duration);
    }

    @Transactional
    public ProgressResponse save(UUID user, UUID episodeId, ProgressRequest request) {
        var activation = generations.lockEpisode(episodeId);
        long generation = generations.lockForSave(user);
        UUID titleId = episodes.requireVisible(episodeId).getTitle().getId();
        var asset = assets.findReleasedByEpisodeId(episodeId).orElseThrow(VideoNotReadyException::new);
        if (!asset.getId().equals(request.videoAssetId())
                || !activation.generation().equals(request.activationGeneration())) {
            throw new VideoAssetNotCurrentException();
        }
        if (generation != request.progressGeneration()) throw new ProgressSupersededException();
        var value = ProgressWriteValues.derive(request.currentSeconds(), request.finished(), asset.getDurationSeconds());
        var now = now();
        var accepted = writes.upsert(user, episodeId, activation.timelineId(), value, now);
        if (accepted.isPresent()) {
            history.record(user, episodeId, value.finished(), now);
            acceptedSaveSteps.forEach(step -> step.afterSave(user, titleId, now));
        }
        var stored = accepted.orElseGet(() -> writes.stored(user, episodeId));
        return response(episodeId, Optional.of(stored), asset.getDurationSeconds());
    }

    @Transactional
    public ProgressResponse markWatched(UUID user, UUID episodeId) {
        var activation = generations.lockEpisode(episodeId);
        generations.lockForAction(user);
        episodes.requireVisible(episodeId);
        var current = reader.find(user, episodeId);
        var asset = assets.findReleasedByEpisodeId(episodeId);
        if (current.filter(StoredProgress::finished).isPresent()) {
            return response(episodeId, current, asset.map(VideoAsset::getDurationSeconds).orElse(null));
        }

        Integer duration = asset.orElseThrow(VideoNotReadyException::new).getDurationSeconds();
        var value = ProgressWriteValues.derive(current.map(StoredProgress::currentSeconds).orElse(0), true, duration);
        var now = now();
        var accepted = writes.upsert(user, episodeId, activation.timelineId(), value, now);
        if (accepted.isPresent()) {
            history.record(user, episodeId, true, now);
            generations.advance(user);
        }
        return response(episodeId, Optional.of(accepted.orElseGet(() -> writes.stored(user, episodeId))), duration);
    }

    @Transactional
    public void markUnwatched(UUID user, UUID episodeId) {
        generations.lockForAction(user);
        episodes.requireVisible(episodeId);
        advanceIfChanged(user, actions.clearCompletion(user, episodeId));
    }

    @Transactional
    public void deleteEpisodeHistory(UUID user, UUID episodeId) {
        generations.lockForAction(user);
        episodes.requireVisible(episodeId);
        advanceIfChanged(user, actions.deleteEpisode(user, episodeId));
    }

    @Transactional
    public void deleteTitleHistory(UUID user, UUID titleId) {
        generations.lockForAction(user);
        titles.requireVisible(titleId, MovieVisibility.PUBLISHED_ONLY);
        advanceIfChanged(user, actions.deleteTitle(user, titleId));
    }

    @Transactional
    public void deleteAllHistory(UUID user) {
        generations.lockForAction(user);
        advanceIfChanged(user, actions.deleteAll(user));
    }

    @Transactional
    public void restartTitle(UUID user, UUID titleId) {
        generations.lockForAction(user);
        titles.requireVisible(titleId, MovieVisibility.PUBLISHED_ONLY);
        advanceIfChanged(user, actions.restartTitle(user, titleId));
    }

    @Transactional
    public void hideTitle(UUID user, UUID titleId) {
        generations.lockForAction(user);
        titles.requireVisible(titleId, MovieVisibility.PUBLISHED_ONLY);
        advanceIfChanged(user, actions.hideTitle(user, titleId, now()));
    }

    private void advanceIfChanged(UUID user, boolean changed) {
        if (changed) generations.advance(user);
    }

    private Instant now() {
        return clock.instant().truncatedTo(ChronoUnit.MICROS);
    }

    private static ProgressResponse response(UUID episodeId, Optional<StoredProgress> stored, Integer duration) {
        var row = ProgressNormalizer.normalize(stored, duration).progress()
                .orElseGet(() -> new StoredProgress(0, null, false, null));
        return new ProgressResponse(episodeId, row.currentSeconds(), row.durationSeconds(), row.finished(),
                row.lastPlayedAt());
    }
}
