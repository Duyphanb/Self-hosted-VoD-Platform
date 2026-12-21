package com.vodplatform.common.web;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.storage.ObjectStorage;
import com.vodplatform.upload.exception.UploadCapacityException;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Service
final class ImageJobs {
    record Intent(UUID actor, UUID title, String kind, UUID key) {
        String path() {
            return "/admin/titles/" + title + "/images/" + kind + "/jobs/by-request/" + key;
        }
    }

    record Snapshot(UUID jobId, String status, String statusPath, String failureCode) {}
    record Admission(Snapshot snapshot, boolean replay) {}

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final ObjectStorage storage;
    private final String bucket;
    private final boolean processingConfigured;
    private final org.springframework.beans.factory.ObjectProvider<UploadReservations> reservations;
    private final Set<UUID> writers = ConcurrentHashMap.newKeySet();

    ImageJobs(JdbcTemplate jdbc, PlatformTransactionManager manager, ObjectStorage storage,
            org.springframework.beans.factory.ObjectProvider<UploadReservations> reservations,
            @Value("${ARTWORK_PROCESSING_CONFIGURED:false}") boolean processingConfigured,
            @Value("${storage.thumbnails-bucket}") String bucket) {
        this.reservations = reservations;
        this.jdbc = jdbc;
        transaction = new TransactionTemplate(manager);
        transaction.setTimeout(5);
        this.storage = storage;
        this.bucket = bucket;
        this.processingConfigured = processingConfigured;
    }

    Snapshot find(Intent intent, boolean replay) {
        return jdbc.query("SELECT * FROM image_jobs WHERE request_key=?", rows -> {
            if (!rows.next()) return null;
            if (!intent.actor().equals(rows.getObject("admin_id")) || !intent.title().equals(rows.getObject("title_id"))
                    || !intent.kind().equals(rows.getString("kind"))) {
                if (replay) throw conflict();
                return null;
            }
            return new Snapshot(rows.getObject("id", UUID.class), rows.getString("state"),
                    intent.path(), rows.getString("failure_code"));
        }, intent.key());
    }

    void checkTitle(Intent intent) {
        var states = jdbc.queryForList("SELECT status FROM titles WHERE id=?", String.class, intent.title());
        if (states.isEmpty()) throw new ApiException(HttpStatus.NOT_FOUND, "TITLE_NOT_FOUND", "Title not found");
        if ("ARCHIVED".equals(states.getFirst()) || Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT FROM image_jobs WHERE title_id=? AND kind=?
                    AND state IN ('STAGING','QUEUED','PROCESSING'))
                """, Boolean.class, intent.title(), intent.kind()))) throw conflict();
    }

    void requireProcessor() {
        if (!processingConfigured) throw new UploadCapacityException();
    }

    Admission begin(Intent intent, UploadReservations.Request reservation) {
        UUID id = UUID.randomUUID();
        writers.add(id);
        boolean accepted = false;
        var binding = new java.util.concurrent.atomic.AtomicBoolean();
        try {
            var admission = transaction.execute(tx -> {
                // Serialize the short quota decision, including key races across different titles.
                jdbc.execute("SELECT pg_advisory_xact_lock(303, 831)");
                var previous = find(intent, true);
                if (previous != null) return new Admission(previous, true);
                var states = jdbc.queryForList("SELECT status FROM titles WHERE id=? FOR UPDATE",
                        String.class, intent.title());
                if (states.isEmpty()) throw new ApiException(HttpStatus.NOT_FOUND, "TITLE_NOT_FOUND", "Title not found");
                if ("ARCHIVED".equals(states.getFirst()) || Boolean.TRUE.equals(jdbc.queryForObject("""
                        SELECT EXISTS (SELECT FROM image_jobs WHERE title_id=? AND kind=?
                            AND state IN ('STAGING','QUEUED','PROCESSING'))
                        """, Boolean.class, intent.title(), intent.kind()))) throw conflict();
                if (jdbc.queryForObject("""
                        SELECT count(*) FROM image_jobs
                        WHERE state IN ('STAGING','QUEUED','PROCESSING') OR cleanup_pending
                        """, Integer.class) >= 32) throw new UploadCapacityException();
                int inserted = jdbc.update("""
                        INSERT INTO image_jobs(id,request_key,admin_id,title_id,kind,state,
                                               upload_reservation_id,writer_incarnation)
                        SELECT ?,?,?,?,?,'STAGING',r.id,r.holder_incarnation FROM disk_reservations r
                        JOIN disk_ledger_holders h ON h.role=r.holder_role AND h.incarnation=r.holder_incarnation
                        WHERE r.kind='UPLOAD_REQUEST' AND r.subject_id IS NULL AND r.id=?
                          AND h.role='BACKEND' AND h.incarnation=?
                        """, id, intent.key(), intent.actor(), intent.title(), intent.kind(), reservation.id(),
                        reservation.incarnation());
                if (inserted != 1) throw new UploadCapacityException();
                binding.set(true);
                return new Admission(new Snapshot(id, "STAGING", intent.path(), null), false);
            });
            accepted = !admission.replay();
            return admission;
        } catch (RuntimeException failure) {
            // A lost reply to the binding COMMIT must be resolved by lookup and fenced recovery.
            if (binding.get()) throw uncertain();
            if (failure instanceof org.springframework.transaction.TransactionException) {
                throw new UploadCapacityException();
            }
            throw failure;
        } finally {
            if (!accepted) writers.remove(id);
        }
    }

    Snapshot queue(Intent intent, UUID id, ArtworkMultipart.File file, UploadReservations.Request reservation) {
        reservation.spooled(null, file.length());
        try (var input = Files.newInputStream(file.path())) {
            storage.put(bucket, staging(id), input, file.length(), file.type());
            reservation.stored(file.length());
        } catch (IOException failure) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "UPLOAD_STORAGE_UNAVAILABLE", "Storage unavailable");
        } finally {
            reservation.storageEnded();
        }
        try {
            int changed = jdbc.update("""
                    UPDATE image_jobs SET state='QUEUED',queued_at=clock_timestamp(),sha256=?,byte_length=?,media_type=?
                    WHERE id=? AND state='STAGING' AND writer_incarnation=? AND EXISTS (
                        SELECT FROM disk_ledger_holders WHERE role='BACKEND' AND incarnation=?)
                    """, file.digest(), file.length(), file.type(), id, reservation.incarnation(),
                    reservation.incarnation());
            if (changed != 1) throw new IllegalStateException();
        } catch (RuntimeException uncertain) {
            throw uncertain();
        }
        return new Snapshot(id, "QUEUED", intent.path(), null);
    }

    void stopped(UUID id) {
        writers.remove(id);
    }

    // Only the registered backend may settle STAGING. The conditional update waits out a lost commit.
    @Scheduled(initialDelay = 20000, fixedDelay = 5000)
    void recover() {
        try {
            var registry = reservations.getIfAvailable();
            if (registry == null) return;
            for (UUID id : jdbc.queryForList("""
                    SELECT id FROM image_jobs WHERE state='STAGING' OR (state='FAILED' AND cleanup_pending
                        AND worker_incarnation IS NULL) ORDER BY created_at,id LIMIT 32
                    """, UUID.class)) {
                if (writers.contains(id)) continue;
                recover(id, registry.incarnation());
            }
        } catch (org.springframework.dao.DataAccessException unavailable) {
            // The next bounded scan retries from committed rows.
        }
    }

    private void recover(UUID id, UUID owner) {
        jdbc.update("""
                UPDATE image_jobs SET state='FAILED',failure_code='UPLOAD_INTERRUPTED',cleanup_pending=true
                WHERE id=? AND state='STAGING'
                    AND EXISTS (SELECT FROM disk_ledger_holders WHERE role='BACKEND' AND incarnation=?)
                    AND NOT EXISTS (
                    SELECT FROM disk_reservations WHERE id=image_jobs.upload_reservation_id)
                """, id, owner);
        if (!Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT FROM image_jobs WHERE id=? AND state='FAILED' AND cleanup_pending
                    AND EXISTS (SELECT FROM disk_ledger_holders WHERE role='BACKEND' AND incarnation=?)
                    AND worker_incarnation IS NULL AND NOT EXISTS (
                        SELECT FROM disk_reservations WHERE id=image_jobs.upload_reservation_id))
                """, Boolean.class, id, owner))) return;
        try {
            storage.delete(bucket, staging(id));
            jdbc.update("UPDATE image_jobs SET cleanup_pending=false WHERE id=? AND state='FAILED'", id);
        } catch (IOException unavailable) {
            // Exact-key delete is idempotent. Retain the quota slot until it succeeds.
        }
    }

    private static String staging(UUID id) {
        return "staging/title-images/" + id + "/source";
    }

    private static ApiException uncertain() {
        return new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "UPLOAD_OUTCOME_UNKNOWN", "Check upload status");
    }

    private static ApiException conflict() {
        return new ApiException(HttpStatus.CONFLICT, "IMAGE_UPLOAD_CONFLICT", "Conflicting artwork upload");
    }
}
