package com.vodplatform.upload;

import com.vodplatform.encoding.exception.UploadCommitUnknownException;
import com.vodplatform.encoding.messaging.EncodingJobMessage;
import com.vodplatform.encoding.service.EncodingJobService;
import com.vodplatform.shared.storage.ObjectStorage;
import com.vodplatform.shared.web.RequestIds;
import com.vodplatform.upload.exception.UnsupportedVideoTypeException;
import com.vodplatform.upload.exception.UploadStorageException;
import com.vodplatform.upload.exception.UploadTooLargeException;
import com.vodplatform.upload.exception.UploadValidationException;

import jakarta.servlet.MultipartConfigElement;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.util.MimeType;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.Locale;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

/**
 * Stores raw media before committing the asset/job pair. Callers must have no ambient transaction.
 * Validation and movie conflicts use typed ApiExceptions. Storage, database and unresolved commit
 * failures are typed service exceptions that the upload endpoint maps to 503/500 (see
 * {@code UploadExceptionHandler}). An unresolved commit retains raw media; a known failed write is
 * compensated best effort.
 */
@Service
public class VideoUploadService {
    private static final Logger log = LoggerFactory.getLogger(VideoUploadService.class);

    private final ObjectStorage storage;

    private final EncodingJobService jobs;

    private final UploadProperties properties;

    private final MultipartConfigElement multipart;

    public VideoUploadService(
            ObjectStorage storage,
            EncodingJobService jobs,
            UploadProperties properties,
            MultipartConfigElement multipart) {
        this.storage = storage;
        this.jobs = jobs;
        this.properties = properties;
        this.multipart = multipart;
    }

    public VideoAssetStatusResponse upload(
            UUID episodeId, MultipartFile file, Optional<String> requestId, UploadReservation reservation) {
        EncodingJobService.requireNoTransaction();
        Objects.requireNonNull(episodeId, "episodeId");
        Optional<String> safeRequestId =
                Objects.requireNonNull(requestId, "requestId").flatMap(RequestIds::sanitize);
        if (file == null || file.isEmpty() || file.getSize() <= 0) {
            throw new UploadValidationException();
        }
        if (file.getSize() > multipart.getMaxFileSize()) {
            throw new UploadTooLargeException();
        }
        String mime;
        try {
            var declared = MimeType.valueOf(Objects.requireNonNullElse(file.getContentType(), ""));
            mime = (declared.getType() + "/" + declared.getSubtype()).toLowerCase(Locale.ROOT);
        } catch (IllegalArgumentException invalid) {
            throw new UnsupportedVideoTypeException();
        }
        if (!properties.allowedMimeTypes().contains(mime)) {
            throw new UnsupportedVideoTypeException();
        }
        boolean iso = mime.equals("video/mp4") || mime.equals("video/quicktime");
        try (var input = file.getInputStream()) {
            byte[] prefix = input.readNBytes(8);
            boolean matches =
                    iso
                            ? prefix.length >= 8
                                    && prefix[4] == 'f'
                                    && prefix[5] == 't'
                                    && prefix[6] == 'y'
                                    && prefix[7] == 'p'
                            : prefix.length >= 4
                                    && prefix[0] == 0x1a
                                    && prefix[1] == 0x45
                                    && prefix[2] == (byte) 0xdf
                                    && prefix[3] == (byte) 0xa3;
            if (!matches) {
                throw new UnsupportedVideoTypeException();
            }
        } catch (IOException failure) {
            throw new UploadStorageException();
        }
        UUID titleId = jobs.precheck(episodeId);
        UUID assetId = UUID.randomUUID();
        try {
            reservation.spooled(assetId, file.getSize());
            return store(episodeId, file, safeRequestId, reservation, titleId, assetId, mime);
        } finally {
            // No future storage writes. Lower before the dispatcher unlinks the spool. During a
            // database outage the reservation still covers the tail and release is retried.
            try {
                reservation.beforeSpoolCleanup();
            } catch (RuntimeException failure) {
                log.error("Cannot lower completed upload footprint videoAssetId={}", assetId);
            }
        }
    }

    private VideoAssetStatusResponse store(UUID episodeId, MultipartFile file, Optional<String> safeRequestId,
            UploadReservation reservation, UUID titleId, UUID assetId, String mime) {
        UUID jobId = UUID.randomUUID();
        String extension =
                switch (mime) {
                    case "video/mp4" -> "mp4";
                    case "video/quicktime" -> "mov";
                    case "video/webm" -> "webm";
                    default -> "mkv";
                };
        String key = titleId + "/" + assetId + "." + extension;
        try (var input = file.getInputStream()) {
            try {
                storage.put(properties.rawBucket(), key, input, file.getSize(), mime);
            } finally {
                reservation.storageEnded();
            }
            reservation.stored(file.getSize());
        } catch (IOException | RuntimeException failure) {
            compensate(episodeId, assetId, jobId, key, safeRequestId, reservation);
            throw new UploadStorageException();
        }
        log.info(
                "raw object stored episodeId={} videoAssetId={} encodingJobId={} requestId={}",
                episodeId,
                assetId,
                jobId,
                safeRequestId.orElse(null));
        try {
            jobs.commitNewUpload(episodeId, assetId, jobId, properties.rawBucket(), key);
        } catch (UploadCommitUnknownException unknown) {
            throw unknown;
        } catch (RuntimeException failure) {
            compensate(episodeId, assetId, jobId, key, safeRequestId, reservation);
            throw failure;
        }
        jobs.publish(new EncodingJobMessage(jobId, assetId, 1), safeRequestId);
        log.info(
                "upload accepted episodeId={} videoAssetId={} encodingJobId={} requestId={}",
                episodeId,
                assetId,
                jobId,
                safeRequestId.orElse(null));
        return VideoAssetStatusResponse.queued(assetId);
    }

    private void compensate(
            UUID episodeId, UUID assetId, UUID jobId, String key, Optional<String> requestId,
            UploadReservation reservation) {
        try {
            reservation.beforeDelete();
            try {
                storage.delete(properties.rawBucket(), key);
            } finally {
                reservation.storageEnded();
            }
            log.warn(
                    "upload compensated episodeId={} videoAssetId={} encodingJobId={} requestId={}",
                    episodeId,
                    assetId,
                    jobId,
                    requestId.orElse(null));
        } catch (IOException | RuntimeException failure) {
            log.warn(
                    "upload compensation failed episodeId={} videoAssetId={} encodingJobId={}"
                            + " requestId={}",
                    episodeId,
                    assetId,
                    jobId,
                    requestId.orElse(null));
        }
    }
}
