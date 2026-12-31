package com.vodplatform.common.web;

import com.vodplatform.catalog.service.EpisodeAdminService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;

/** Lock, measure and mutate in that order. No servlet I/O or S3 call runs inside these transactions. */
class UploadLedger {

    private final JdbcTemplate jdbc;
    private final EpisodeAdminService episodes;
    private final TransactionTemplate transaction;
    private final UUID incarnation = UUID.randomUUID();

    UploadLedger(JdbcTemplate jdbc, PlatformTransactionManager manager, EpisodeAdminService episodes) {
        this.episodes = episodes;
        this.jdbc = jdbc;
        transaction = new TransactionTemplate(manager);
        transaction.setTimeout(5);
        transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    UUID incarnation() {
        return incarnation;
    }

    List<UUID> register(long total, long headroom) {
        return locked(() -> {
            var orphans = jdbc.queryForList("""
                    select r.subject_id from disk_reservations r
                    join disk_ledger_holders h on h.role=r.holder_role and h.incarnation=r.holder_incarnation
                    where r.kind='UPLOAD_REQUEST' and h.role='BACKEND' and r.subject_id is not null
                    and not exists (select 1 from video_assets a where a.id=r.subject_id)
                    """, UUID.class);
            jdbc.queryForObject("select disk_register('BACKEND', ?, ?, ?)", Object.class,
                    incarnation, total, headroom);
            return orphans;
        });
    }

    String reserve(UUID id, long bytes, Supplier<Long> free) {
        return locked(() -> jdbc.queryForObject(
                "select disk_reserve('BACKEND', ?, ?, null::uuid, ?, ?, false)",
                String.class, incarnation, id, bytes, free.get()));
    }

    void admit(UUID reservation, UUID episode, String targetRevision) {
        transaction.executeWithoutResult(tx -> {
            jdbc.queryForList("select id from titles where id=(select title_id from episodes where id=?) for share",
                    episode);
            if (jdbc.queryForList("select id from episodes where id=? for update", episode).isEmpty()) {
                throw new com.vodplatform.catalog.exception.EpisodeNotFoundException();
            }
            int rows = jdbc.update("""
                    insert into video_admissions select ?,e.id from episodes e join titles t on t.id=e.title_id
                    where e.id=? and (case when t.content_type='MOVIE' then t.status else e.status end)='DRAFT'
                    """, reservation, episode);
            if (rows != 1) {
                throw new com.vodplatform.shared.error.ApiException(org.springframework.http.HttpStatus.CONFLICT,
                        "VIDEO_DRAFT_REQUIRED", "Withdraw before changing video");
            }
            if (targetRevision != null) episodes.requireUploadTarget(episode, targetRevision);
        });
    }

    void finishAdmission(UUID id) {
        transaction.executeWithoutResult(tx ->
                jdbc.update("delete from video_admissions where reservation_id=?", id));
    }

    void report(UUID id, long materialized, UUID subject) {
        locked(() -> jdbc.queryForObject(
                "select disk_report('BACKEND', ?, ?, ?, ?::uuid)", Object.class,
                incarnation, id, materialized, subject));
    }

    void release(UUID id) {
        locked(() -> jdbc.queryForObject(
                "select disk_release('BACKEND', ?, ?)", Object.class, incarnation, id));
    }

    void reconcile(Supplier<UUID[]> active) {
        locked(() -> jdbc.queryForObject(
                "select disk_reconcile('BACKEND', ?, ?::uuid[])", Object.class, incarnation, active.get()));
    }

    private <T> T locked(Supplier<T> action) {
        return transaction.execute(status -> {
            jdbc.queryForObject("select mode from disk_domains where name='media' for update", String.class);
            return action.get();
        });
    }
}
