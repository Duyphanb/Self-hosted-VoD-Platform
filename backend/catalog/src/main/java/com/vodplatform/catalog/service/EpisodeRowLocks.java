package com.vodplatform.catalog.service;

import com.vodplatform.catalog.exception.EpisodeNotFoundException;
import com.vodplatform.catalog.persistence.Episode;
import com.vodplatform.catalog.persistence.EpisodeRepository;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Per-episode transaction serialization shared by upload commit and retry (ADR-010, ADR-013 D5). */
@Service
public class EpisodeRowLocks {

    private final EpisodeRepository episodes;
    private final com.vodplatform.catalog.persistence.MovieRepository movies;

    public EpisodeRowLocks(EpisodeRepository episodes, com.vodplatform.catalog.persistence.MovieRepository movies) {
        this.movies = movies;
        this.episodes = episodes;
    }

    /**
     * Locks an episode in any status until the caller's transaction ends. This must be the first
     * statement in that transaction that loads the episode, so an existing managed instance cannot
     * hide the previous writer's committed state. Under this lock, read newest/in-flight, insert
     * the asset (or conditionally claim a FAILED retry), then insert the unpublished job. Commit
     * before publishing. Generate the asset id and finish the raw PUT before entering this transaction.
     * Take a shared parent lock first to serialize release. Pre-S5 READY locks the title first,
     * then this episode before any media rows. PESSIMISTIC_WRITE uses FOR NO KEY UPDATE on PostgreSQL
     * and FOR UPDATE on H2.
     *
     * @throws EpisodeNotFoundException if the episode does not exist
     * @throws org.springframework.transaction.IllegalTransactionStateException without a transaction
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public LockedEpisode lockForMediaWrite(UUID episodeId) {
        var parent = episodes.findTitleId(episodeId).orElseThrow(EpisodeNotFoundException::new);
        movies.findForMediaById(parent).orElseThrow(EpisodeNotFoundException::new);
        Episode episode = episodes.findForUpdateById(episodeId).orElseThrow(EpisodeNotFoundException::new);
        var title = episode.getTitle();
        var status = title.getContentType().name().equals("MOVIE") ? title.getStatus() : episode.getStatus();
        if (!status.name().equals("DRAFT")) {
            throw new com.vodplatform.shared.error.ApiException(org.springframework.http.HttpStatus.CONFLICT,
                    "VIDEO_DRAFT_REQUIRED", "Withdraw before changing video");
        }
        return new LockedEpisode(episodeId, episode.getTitle().getId());
    }
}
