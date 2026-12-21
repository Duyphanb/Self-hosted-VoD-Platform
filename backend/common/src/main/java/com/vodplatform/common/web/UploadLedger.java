package com.vodplatform.common.web;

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
    private final TransactionTemplate transaction;
    private final UUID incarnation = UUID.randomUUID();

    UploadLedger(JdbcTemplate jdbc, PlatformTransactionManager manager) {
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
