package com.vodplatform.encoding.persistence;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

public interface EncodingJobRepository extends JpaRepository<EncodingJob, UUID> {
    record Dispatch(UUID jobId, UUID assetId, int attempt, long generation) {}

    @Query(value = "SELECT * FROM encoding_dispatch(:graceMs, :agingSeconds)", nativeQuery = true)
    Optional<Dispatch> nominate(long graceMs, int agingSeconds);

    // Take the same control lock as selection, before touching the job. A late confirm cannot revive a ticket.
    @Modifying
    @Query(value = """
            WITH ticket AS (
                SELECT dispatch_job_id FROM encoding_queue_control
                WHERE singleton AND dispatch_job_id=:id AND dispatch_generation=:generation FOR UPDATE
            )
            UPDATE encoding_jobs SET published_at=:at
            WHERE id IN (SELECT dispatch_job_id FROM ticket) AND published_at IS NULL
            """, nativeQuery = true)
    int markPublished(UUID id, long generation, Instant at);
}
