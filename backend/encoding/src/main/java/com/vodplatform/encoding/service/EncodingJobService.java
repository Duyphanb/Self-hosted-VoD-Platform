package com.vodplatform.encoding.service;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;

import com.vodplatform.catalog.service.EpisodeAdminService;
import com.vodplatform.catalog.service.EpisodeRowLocks;
import com.vodplatform.encoding.config.EncodingQueueProperties;
import org.springframework.beans.factory.annotation.Value;
import com.vodplatform.encoding.exception.UploadCommitUnknownException;
import com.vodplatform.encoding.exception.UploadDatabaseException;
import com.vodplatform.encoding.exception.VideoUploadInProgressException;
import com.vodplatform.encoding.messaging.EncodingJobMessage;
import com.vodplatform.encoding.messaging.EncodingJobPublisher;
import com.vodplatform.encoding.messaging.PublishOutcome;
import com.vodplatform.encoding.persistence.EncodingConstraints;
import com.vodplatform.encoding.persistence.EncodingJob;
import com.vodplatform.encoding.persistence.EncodingJobRepository;
import com.vodplatform.encoding.persistence.VideoAsset;
import com.vodplatform.encoding.persistence.VideoAssetRepository;
import com.vodplatform.shared.error.ApiException;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;

/**
 * Transaction boundary shared by upload and retry. Never hold a DB transaction during send.
 */
@Service
public class EncodingJobService {
    private static final Logger log = LoggerFactory.getLogger(EncodingJobService.class);

    private final VideoAssetRepository assets;

    private final EncodingJobRepository jobs;

    private final EpisodeRowLocks locks;
    private final EpisodeAdminService episodes;

    private final EncodingJobPublisher publisher;

    private final Clock clock;
    private final long graceMs;
    private final int agingSeconds;

    private final TransactionTemplate transaction;

    public EncodingJobService(
            VideoAssetRepository assets,
            EncodingJobRepository jobs,
            EpisodeRowLocks locks,
            EpisodeAdminService episodes,
            EncodingJobPublisher publisher,
            Clock clock,
            PlatformTransactionManager manager,
            EncodingQueueProperties queue,
            @Value("${ENCODING_AGING_SECONDS:1800}") int agingSeconds) {
        if (agingSeconds < 1) throw new IllegalArgumentException("Aging interval must be positive");
        this.agingSeconds = agingSeconds;
        graceMs = Math.multiplyExact(queue.publishConfirmTimeoutMs(), 2);
        this.assets = assets;
        this.jobs = jobs;
        this.locks = locks;
        this.episodes = episodes;
        this.publisher = publisher;
        this.clock = clock;
        transaction = new TransactionTemplate(manager);
        transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        transaction.setTimeout(20);
    }

    public static void requireNoTransaction() {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException(
                    "Upload and publication require no ambient transaction");
        }
    }

    public UUID precheck(UUID episodeId) {
        requireNoTransaction();
        try {
            return transaction.execute(
                    status -> {
                        var episode = locks.lockForMediaWrite(episodeId);
                        if (assets.existsInFlightByEpisodeId(episodeId)) {
                            throw new VideoUploadInProgressException();
                        }
                        return episode.titleId();
                    });
        } catch (ApiException business) {
            throw business;
        } catch (RuntimeException failure) {
            throw new UploadDatabaseException();
        }
    }

    public void commitNewUpload(UUID episodeId, UUID assetId, UUID jobId, String bucket, String key) {
        commitNewUpload(episodeId, assetId, jobId, bucket, key, null);
    }

    public void commitNewUpload(UUID episodeId, UUID assetId, UUID jobId, String bucket, String key,
            String targetRevision) {
        requireNoTransaction();
        boolean[] bodyCompleted = {false};
        try {
            transaction.executeWithoutResult(
                    status -> {
                        var lock = locks.lockForMediaWrite(episodeId);
                        if (assets.existsInFlightByEpisodeId(episodeId)) {
                            throw new VideoUploadInProgressException();
                        }
                        if (targetRevision != null) episodes.requireUploadTarget(episodeId, targetRevision);
                        var asset =
                                assets.save(VideoAsset.queued(lock, assetId, bucket, key, clock));
                        jobs.saveAndFlush(EncodingJob.firstAttempt(asset, jobId));
                        bodyCompleted[0] = true;
                    });
        } catch (RuntimeException failure) {
            if (bodyCompleted[0]) {
                // Acquiring the same episode lock waits for an in-doubt original writer. Read in
                // a fresh READ COMMITTED transaction, never in the aborted transaction.
                try {
                    Boolean committed =
                            transaction.execute(
                                    status -> {
                                        locks.lockForMediaWrite(episodeId);
                                        boolean asset = assets.existsById(assetId);
                                        boolean job = jobs.existsById(jobId);
                                        if (asset != job) {
                                            throw new UploadCommitUnknownException();
                                        }
                                        return asset;
                                    });
                    log.warn(
                            "upload commit resolved outcome={} episodeId={} videoAssetId={}"
                                    + " encodingJobId={}",
                            Boolean.TRUE.equals(committed) ? "COMMITTED" : "ROLLED_BACK",
                            episodeId,
                            assetId,
                            jobId);
                    if (Boolean.TRUE.equals(committed)) {
                        return;
                    }
                } catch (RuntimeException unknown) {
                    log.warn(
                            "upload commit unknown episodeId={} videoAssetId={} encodingJobId={}",
                            episodeId,
                            assetId,
                            jobId);
                    throw new UploadCommitUnknownException();
                }
                throw new UploadDatabaseException();
            }
            if (isViolationOf(
                    failure, EncodingConstraints.VIDEO_ASSETS_EPISODE_IN_FLIGHT)) {
                throw new VideoUploadInProgressException();
            }
            if (failure instanceof ApiException business) {
                throw business;
            }
            throw new UploadDatabaseException();
        }
    }

    public boolean publish(EncodingJobMessage accepted, Optional<String> requestId) {
        return dispatch(Optional.of(accepted), requestId);
    }

    boolean relay() {
        return dispatch(Optional.empty(), Optional.empty());
    }

    private boolean dispatch(Optional<EncodingJobMessage> accepted, Optional<String> requestId) {
        requireNoTransaction();
        try {
            var ticket = transaction.execute(status -> jobs.nominate(graceMs, agingSeconds));
            if (ticket.isEmpty()) return false;
            var head = ticket.orElseThrow();
            var message = new EncodingJobMessage(head.jobId(), head.assetId(), head.attempt());
            var correlation = accepted.filter(message::equals).flatMap(ignored -> requestId);
            PublishOutcome outcome = publisher.publish(message, correlation);
            log.info("encoding {} encodingJobId={} videoAssetId={} attempt={} outcome={}",
                    accepted.isPresent() ? "dispatch" : "relay republish",
                    head.jobId(), head.assetId(), head.attempt(), outcome.getClass().getSimpleName());
            if (!(outcome instanceof PublishOutcome.Confirmed)) return false;
            transaction.executeWithoutResult(status ->
                    jobs.markPublished(head.jobId(), head.generation(),
                            clock.instant().truncatedTo(ChronoUnit.MICROS)));
            return true;
        } catch (RuntimeException failure) {
            log.warn("encoding dispatch deferred exceptionClass={}", failure.getClass().getSimpleName());
            return false;
        }
    }
}
