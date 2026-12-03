package com.vodplatform.encoding.service;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;

import com.vodplatform.catalog.service.EpisodeRowLocks;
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
 * Transaction boundary reused by upload and later retry. Never hold a DB transaction during send.
 */
@Service
public class EncodingJobService {
    private static final Logger log = LoggerFactory.getLogger(EncodingJobService.class);

    private final VideoAssetRepository assets;

    private final EncodingJobRepository jobs;

    private final EpisodeRowLocks locks;

    private final EncodingJobPublisher publisher;

    private final Clock clock;

    private final TransactionTemplate transaction;

    public EncodingJobService(
            VideoAssetRepository assets,
            EncodingJobRepository jobs,
            EpisodeRowLocks locks,
            EncodingJobPublisher publisher,
            Clock clock,
            PlatformTransactionManager manager) {
        this.assets = assets;
        this.jobs = jobs;
        this.locks = locks;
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
        requireNoTransaction();
        boolean[] bodyCompleted = {false};
        try {
            transaction.executeWithoutResult(
                    status -> {
                        var lock = locks.lockForMediaWrite(episodeId);
                        if (assets.existsInFlightByEpisodeId(episodeId)) {
                            throw new VideoUploadInProgressException();
                        }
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

    public boolean publish(EncodingJobMessage message, Optional<String> requestId) {
        return publish(message, requestId, false);
    }

    boolean republish(EncodingJobMessage message) {
        return publish(message, Optional.empty(), true);
    }

    private boolean publish(EncodingJobMessage message, Optional<String> requestId, boolean relay) {
        requireNoTransaction();
        try {
            PublishOutcome outcome = publisher.publish(message, requestId);
            if (relay) {
                log.info(
                        "encoding relay republish encodingJobId={} videoAssetId={} attempt={}"
                                + " outcome={}",
                        message.encodingJobId(),
                        message.videoAssetId(),
                        message.attempt(),
                        outcome.getClass().getSimpleName());
            }
            if (!(outcome instanceof PublishOutcome.Confirmed)) {
                return false;
            }
            transaction.executeWithoutResult(
                    status -> {
                        int count =
                                jobs.markPublished(
                                        message.encodingJobId(),
                                        clock.instant().truncatedTo(ChronoUnit.MICROS));
                        if (count == 0) {
                            log.debug(
                                    "publication already recorded encodingJobId={}",
                                    message.encodingJobId());
                        }
                    });
            return true;
        } catch (RuntimeException failure) {
            log.warn(
                    "publication pending source={} encodingJobId={} videoAssetId={} attempt={}"
                            + " exceptionClass={}",
                    relay ? "relay" : "upload",
                    message.encodingJobId(),
                    message.videoAssetId(),
                    message.attempt(),
                    failure.getClass().getSimpleName());
            return false;
        }
    }
}
