package com.vodplatform.common.drafts;

import com.vodplatform.auth.security.AccessTokenAuthenticationConverter.AdminSession;
import com.vodplatform.auth.security.AuthStateUnavailableException;
import com.vodplatform.auth.security.AuthenticatedUserPrincipal;
import com.vodplatform.shared.error.ApiException;
import java.time.Instant;
import java.util.UUID;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class EditorDraftService {
    record State(String version, Instant savedAt, JsonNode payload) {
        static final State EMPTY = new State("0", null, null);
    }

    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    EditorDraftService(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    @Transactional
    public State load(Authentication actor, String key) {
        UUID user = authorize(actor);
        DraftSlot slot = DraftSlot.resolve(key, jdbc);
        return read(user, slot);
    }

    private State read(UUID user, DraftSlot slot) {
        var rows = jdbc.query("""
                SELECT version, saved_at, payload FROM studio_editor_drafts WHERE user_id=? AND slot=?
                """, (row, index) -> {
            var saved = row.getTimestamp("saved_at");
            return new State(row.getString("version"), saved == null ? null : saved.toInstant(),
                    saved == null ? null : mapper.readTree(row.getString("payload")));
        }, user, slot.key());
        return rows.isEmpty() ? State.EMPTY : rows.getFirst();
    }

    /** A null payload means explicit discard. It advances the clock even for an empty slot. */
    @Transactional
    public State write(Authentication actor, String key, long expected, JsonNode payload) {
        UUID user = authorize(actor);
        DraftSlot slot = DraftSlot.resolve(key, jdbc);
        if (payload != null) {
            EditorDraftPayload.validate(slot.form(), payload);
            if (slot.form() == DraftSlot.Form.COLLECTION) {
                var item = payload.get("item");
                var target = item.isNull() ? "new" : item.get("id").asString();
                if (!key.equals("editorial/" + target)) {
                    throw EditorDraftPayload.invalid("payload.item");
                }
            }
        }
        jdbc.update("""
                INSERT INTO studio_editor_drafts(user_id,slot) VALUES (?,?)
                ON CONFLICT (user_id,slot) DO NOTHING
                """, user, key);
        long version = jdbc.queryForObject("""
                SELECT version FROM studio_editor_drafts WHERE user_id=? AND slot=? FOR UPDATE
                """, Long.class, user, key);
        if (version != expected) {
            throw new ApiException(HttpStatus.CONFLICT, "EDITOR_DRAFT_CONFLICT", "Review the current draft");
        }
        if (payload == null) {
            jdbc.update("""
                    UPDATE studio_editor_drafts SET version=version+1, saved_at=NULL, payload=NULL
                    WHERE user_id=? AND slot=?
                    """, user, key);
        } else {
            var json = mapper.writeValueAsString(payload);
            jdbc.update("""
                    UPDATE studio_editor_drafts SET version=version+1, saved_at=clock_timestamp(), payload=?::jsonb
                    WHERE user_id=? AND slot=? AND payload IS DISTINCT FROM ?::jsonb
                    """, json, user, key, json);
        }
        return read(user, slot);
    }

    // Recheck the same signed session as the Admin filter. Hold both grants through the slot transaction.
    private UUID authorize(Authentication actor) {
        if (!(actor.getPrincipal() instanceof AuthenticatedUserPrincipal principal)
                || !(actor.getDetails() instanceof AdminSession session)) {
            throw unauthorized();
        }
        UUID user = principal.userId();
        try {
            if (jdbc.queryForList("""
                    SELECT u.id FROM users u JOIN auth_sessions s ON s.user_id=u.id
                    WHERE u.id=? AND u.status='ACTIVE' AND u.auth_epoch=? AND s.id=?
                      AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                    FOR SHARE OF u, s
                    """, UUID.class, user, session.epoch(), session.id()).isEmpty()) {
                throw unauthorized();
            }
            if (jdbc.queryForList("""
                    SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id=ur.role_id
                    WHERE ur.user_id=? AND r.name='ROLE_ADMIN' FOR SHARE OF ur, r
                    """, UUID.class, user).isEmpty()) {
                throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Access denied");
            }
            return user;
        } catch (DataAccessException failure) {
            throw new AuthStateUnavailableException(failure);
        }
    }

    private static ApiException unauthorized() {
        return new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Authentication required");
    }
}
