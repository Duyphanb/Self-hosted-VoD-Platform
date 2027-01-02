package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.SubtitleService.JSON;

import com.vodplatform.shared.error.ApiException;
import java.util.Objects;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;

/** Read and replace complete snapshots. Callers serialize writes on the asset, even before the first edit. */
record MarkerSet(long revision, long confirmedRevision, MarkerTimes draft, MarkerTimes own,
                 MarkerTimes carried, Source source) {
    record Source(UUID asset, int attempt, long revision) {}

    static ApiException conflict() {
        return new ApiException(HttpStatus.CONFLICT, "MARKER_CONFLICT", "Reload and review the selected cut");
    }

    MarkerTimes confirmed() {
        return own == null ? carried : own;
    }

    MarkerSet edit(MarkerTimes next) {
        return new MarkerSet(revision, confirmedRevision, next, own, carried, source);
    }

    MarkerSet confirm() {
        if (draft == null) throw conflict();
        return new MarkerSet(revision, confirmedRevision, null, draft, null, null);
    }

    MarkerSet carry(MarkerTimes times, Source from) {
        return new MarkerSet(revision, confirmedRevision, draft, own, times, from);
    }

    static MarkerSet read(JdbcTemplate db, UUID id, int attempt) {
        return db.query("""
                SELECT attempt,revision,confirmed_revision,draft::text,own::text,carried::text,
                       source_asset_id,source_attempt,source_revision
                FROM video_marker_sets WHERE asset_id=?
                """, (r, n) -> {
            if (attempt != r.getInt(1)) throw conflict();
            UUID source = r.getObject(7, UUID.class);
            return new MarkerSet(r.getLong(2), r.getLong(3), decode(r.getString(4)), decode(r.getString(5)),
                    decode(r.getString(6)), source == null ? null : new Source(source, r.getInt(8), r.getLong(9)));
        }, id).stream().findFirst().orElse(new MarkerSet(0, 0, null, null, null, null));
    }

    static void lock(JdbcTemplate db, UUID first, UUID second) {
        db.queryForList("SELECT asset_id FROM video_marker_sets WHERE asset_id IN (?,?) ORDER BY asset_id FOR UPDATE",
                first, second);
    }

    void replace(JdbcTemplate db, UUID asset, int attempt, MarkerSet next) {
        if (equals(next)) return;
        long visible = Objects.equals(confirmed(), next.confirmed())
                ? confirmedRevision : Math.incrementExact(confirmedRevision);
        var sourceId = next.source == null ? null : next.source.asset;
        var sourceAttempt = next.source == null ? null : next.source.attempt;
        var sourceVersion = next.source == null ? null : next.source.revision;
        int count = revision == 0
                ? db.update("""
                    INSERT INTO video_marker_sets(asset_id,attempt,revision,confirmed_revision,draft,own,carried,
                                                  source_asset_id,source_attempt,source_revision)
                    VALUES (?,?,1,?,?::jsonb,?::jsonb,?::jsonb,?,?,?)
                    """, asset, attempt, visible, encode(next.draft), encode(next.own), encode(next.carried),
                    sourceId, sourceAttempt, sourceVersion)
                : db.update("""
                    UPDATE video_marker_sets SET revision=revision+1,confirmed_revision=?,
                        draft=?::jsonb,own=?::jsonb,carried=?::jsonb,source_asset_id=?,source_attempt=?,source_revision=?
                    WHERE asset_id=? AND attempt=? AND revision=?
                    """, visible, encode(next.draft), encode(next.own), encode(next.carried),
                    sourceId, sourceAttempt, sourceVersion, asset, attempt, revision);
        if (count != 1) throw conflict();
    }

    private static MarkerTimes decode(String body) {
        if (body == null) return null;
        var times = JSON.readValue(body, MarkerTimes.class);
        times.validate(Long.MAX_VALUE);
        return times;
    }

    private static String encode(MarkerTimes times) {
        return times == null ? null : JSON.writeValueAsString(times);
    }
}
