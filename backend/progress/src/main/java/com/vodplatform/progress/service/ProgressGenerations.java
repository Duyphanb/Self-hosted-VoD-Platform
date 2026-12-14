
package com.vodplatform.progress.service;

import java.sql.Timestamp;
import java.time.Clock;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** ADR-022: the same per-viewer row orders progress saves and explicit actions. */
@Service
public class ProgressGenerations {
    private final JdbcTemplate jdbc;
    private final Clock clock;

    public ProgressGenerations(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public long read(UUID userId) {
        return jdbc.query("SELECT generation FROM progress_generations WHERE user_id = ?",
                (row, index) -> row.getLong(1), userId).stream().findFirst().orElse(0L);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public long lockForSave(UUID userId) {
        ensureRow(userId);
        return jdbc.queryForObject("SELECT generation FROM progress_generations WHERE user_id = ? FOR SHARE",
                Long.class, userId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void lockForAction(UUID userId) {
        ensureRow(userId);
        jdbc.queryForObject("SELECT generation FROM progress_generations WHERE user_id = ? FOR UPDATE",
                Long.class, userId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void advance(UUID userId) {
        jdbc.update("UPDATE progress_generations SET generation = generation + 1, updated_at = ? WHERE user_id = ?",
                Timestamp.from(clock.instant()), userId);
    }

    private void ensureRow(UUID userId) {
        jdbc.update("""
                INSERT INTO progress_generations (user_id, generation, updated_at)
                VALUES (?, 0, ?) ON CONFLICT (user_id) DO NOTHING
                """, userId, Timestamp.from(clock.instant()));
    }
}
