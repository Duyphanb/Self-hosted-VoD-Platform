package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.CueParser.invalid;

import com.vodplatform.catalog.service.CatalogWriteRetry;
import com.vodplatform.encoding.exception.VideoAssetNotFoundException;
import com.vodplatform.playback.service.HlsAccessService;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.storage.ObjectStorage;
import com.vodplatform.shared.web.CanonicalUuid;
import java.io.IOException;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

@Service
class SubtitleService {
    static final JsonMapper JSON = JsonMapper.builder()
            .enable(tools.jackson.core.StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    private final JdbcTemplate db;
    private final CatalogWriteRetry writes;
    private final HlsAccessService hls;
    private final ObjectStorage storage;

    SubtitleService(JdbcTemplate db, CatalogWriteRetry writes, HlsAccessService hls, ObjectStorage storage) {
        this.db = db;
        this.writes = writes;
        this.hls = hls;
        this.storage = storage;
    }

    static ApiException conflict() {
        return new ApiException(HttpStatus.CONFLICT, "VIETSUB_CONFLICT", "Refresh asset and review");
    }

    private record Asset(UUID id, UUID title, UUID episode, int ordinal, String attempt,
                         long set, long review, int duration, boolean current, boolean draft, boolean movie,
                         String status, String evidence) {
        Map<String,Object> binding() {
            return Map.of("titleId", title.toString(), "episodeId", episode.toString(), "ordinal", ordinal,
                    "attempt", attempt, "setRevision", Long.toString(set), "reviewRevision", Long.toString(review));
        }
    }

    private Asset asset(UUID id) {
        var rows = db.query("""
                select a.id,t.id,e.id,e.ordinal,
                  coalesce(substring(a.hls_master_object_key from '/attempt-([1-9][0-9]*)/master[.]m3u8$'),
                    a.status||':'||coalesce((select max(attempt) from encoding_jobs where video_asset_id=a.id),0)),
                  coalesce(s.revision,0),coalesce(r.revision,0),a.duration_seconds,c.asset_id is not null,
                  (case when t.content_type='MOVIE' then t.status else e.status end)='DRAFT',
                  t.content_type='MOVIE',coalesce(r.status,'PENDING'),r.evidence::text
                from video_assets a join episodes e on a.episode_id=e.id join titles t on t.id=e.title_id
                left join current_episode_assets c on a.id=c.asset_id
                left join subtitle_sets s on s.asset_id=a.id left join vietsub_reviews r on r.asset_id=a.id
                where a.id=?
                """, (rs, n) -> new Asset(id, rs.getObject(2, UUID.class), rs.getObject(3, UUID.class),
                rs.getInt(4), rs.getString(5), rs.getLong(6), rs.getLong(7), rs.getInt(8), rs.getBoolean(9),
                rs.getBoolean(10), rs.getBoolean(11), rs.getString(12), rs.getString(13)), id);
        if (rows.isEmpty()) throw new VideoAssetNotFoundException();
        return rows.getFirst();
    }

    private List<Map<String,Object>> tracks(UUID id) {
        return db.queryForList("""
                select id,language,label,is_default as "default",forced,source_format as "sourceFormat",
                       rights_note as "rightsNote",origin,byte_length as "byteLength"
                from subtitle_tracks where asset_id=? order by forced desc
                """, id);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> snapshot(UUID id, String view) {
        Asset a = asset(id);
        var result = new LinkedHashMap<>(a.binding());
        result.put("videoAssetId", id);
        if ("review".equals(view)) {
            result.put("status", a.status);
            if (a.evidence != null) result.put("evidence", JSON.readTree(a.evidence));
        } else {
            var tracks = tracks(id);
            if ("preview".equals(view)) {
                if (!a.current || a.duration <= 0) throw new VideoAssetNotFoundException();
                hls.requirePreview(id);
                result.remove("ordinal");
                result.put("durationSeconds", a.duration);
                result.put("hlsManifestUrl", "/hls/admin/video-assets/" + id + "/master.m3u8");
                for (var track : tracks) {
                    track.keySet().removeAll(List.of("rightsNote", "origin", "sourceFormat"));
                    track.put("path", "/admin/video-assets/" + id + "/subtitles/preview/" + a.set + "/" + track.get("id"));
                }
            }
            result.put("tracks", tracks);
        }
        return result;
    }

    public byte[] bytes(UUID id, String revision, UUID track, boolean preview) {
        String guard = preview ? """
                join current_episode_assets c on c.asset_id=t.asset_id
                join subtitle_sets s on s.asset_id=c.asset_id where s.revision::text=?
                """ : """
                join released_episode_assets c on c.asset_id=t.asset_id
                join episodes e on e.id=c.episode_id and e.status='PUBLISHED'
                join titles m on m.id=e.title_id and m.status='PUBLISHED'
                join vietsub_reviews r on r.asset_id=c.asset_id and r.mode='SIDECAR'
                where r.revision::text=?
                """;
        var rows = db.queryForList("select p.body from subtitle_tracks t join subtitle_payloads p on t.id=p.id "
                + guard + " and t.asset_id=? and t.id=? and sha256(p.body)=t.digest", byte[].class, revision, id, track);
        if (rows.isEmpty()) throw new VideoAssetNotFoundException();
        return rows.getFirst();
    }

    @SuppressWarnings("unchecked")
    Object write(UUID id, UUID track, String operation, String raw, SubtitleUpload upload, UUID actor) {
        Map<String,Object> fields;
        try {
            fields = JSON.readValue(raw, Map.class);
        } catch (tools.jackson.core.JacksonException bad) {
            throw invalid("metadata");
        }
        if (fields != null) Evidence.validateStringFields(fields);
        Asset before = asset(id);
        if (fields == null || !fields.keySet().containsAll(before.binding().keySet())
                || !(fields.get("ordinal") instanceof Integer ordinal) || ordinal < 1) throw invalid("mapping");
        for (String key : List.of("titleId", "episodeId", "attempt", "setRevision", "reviewRevision")) {
            if (!(fields.get(key) instanceof String value) || value.isBlank()) throw invalid(key);
            if (key.endsWith("Revision") && !value.matches("0|[1-9][0-9]{0,18}")) throw invalid(key);
        }
        for (String key : List.of("titleId", "episodeId")) {
            try {
                fields.put(key, CanonicalUuid.parse((String) fields.get(key)).toString());
            } catch (IllegalArgumentException malformed) {
                throw invalid(key);
            }
        }
        if (!fields.entrySet().containsAll(before.binding().entrySet())) throw conflict();
        var input = new HashMap<>(fields);
        input.keySet().removeAll(before.binding().keySet());
        boolean review = operation.equals("review");
        boolean revoke = review && "REVOKE".equals(input.get("decision"));
        boolean delete = operation.equals("delete");
        if (!delete && !revoke && (!before.current || before.duration <= 0)) throw conflict();
        if (!review && before.current && !before.draft) throw conflict();
        // Validate cue bytes outside the catalog lock, then bind that work to the same intact set.
        boolean needsIntegrity = (review && !revoke) || operation.equals("offset");
        String verifiedSet = needsIntegrity ? intactDigests(id) : null;
        var pending = new ArrayList<Change>();
        switch (operation) {
            case "review" -> {
                Evidence.validate(input, Long.MAX_VALUE);
                long end = revoke ? 0 : playableEnd(before);
                if (!revoke) Evidence.validate(input, end);
                if (!revoke) verifyTracks(before, input, end);
            }
            case "upload" -> {
                Evidence.metadata(input, upload.filename());
                pending.add(new Change(track, input, new CueParser().parse(upload.file(),
                        input.get("sourceFormat").equals("SRT"), false, before.duration * 1000L, 0)));
            }
            case "offset" -> {
                long delta = Evidence.number(input.get("offsetMs"));
                if (input.size() != 1) throw invalid("offsetMs");
                long end = Math.min(playableEnd(before), before.duration * 1000L);
                for (var meta : tracks(id)) {
                    UUID old = (UUID) meta.get("id");
                    pending.add(new Change(old, meta, new CueParser().parse(
                            writePayload(before, old), false, true, end, delta)));
                }
                if (pending.isEmpty()) throw conflict();
            }
            case "delete" -> {
                if (!input.isEmpty()) throw invalid("mapping");
            }
            default -> throw invalid("operation");
        }
        return writes.execute(() -> {
            lock(before);
            if (!asset(id).equals(before)) throw conflict();
            if (needsIntegrity && !verifiedSet.equals(intactDigests(id))) throw conflict();
            if (!before.draft && before.current && !revoke) throw conflict();
            if (review) {
                if (revoke && before.current && !before.draft) {
                    if (before.movie) {
                        db.update("update titles set status='DRAFT',updated_at=now(),edit_version=edit_version+1 "
                                    + "where id=? and status='PUBLISHED'",
                                before.title);
                    } else {
                        db.update("update episodes set status='DRAFT',updated_at=now(),edit_version=edit_version+1 "
                                    + "where id=? and status='PUBLISHED'",
                                before.episode);
                    }
                }
            } else {
                if (delete) remove(id, track);
                for (Change change : pending) change.save(db, id, actor);
                db.update("update subtitle_sets set revision=revision+1 where asset_id=?", id);
            }
            db.update("""
                    insert into vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,mode,
                        evidence,reason,digests,reviewer)
                    values(?,?,?,?,?,?,?,?::jsonb,?,coalesce((select digests from subtitle_integrity where asset_id=?),
                        '{}'::jsonb),?)
                    """, id, before.review + 1, before.episode, before.attempt, review ? before.set : before.set + 1,
                    review ? revoke ? "REVOKED" : "APPROVED" : "PENDING", review && !revoke ? input.get("mode") : null,
                    review ? raw : null, review ? input.get("reason") : operation, id, actor);
            if (upload != null) return tracks(id).stream()
                    .filter(t -> t.get("forced").equals(input.get("forced"))).findFirst().orElseThrow();
            return snapshot(id, review ? "review" : "list");
        });
    }

    private void lock(Asset a) {
        db.queryForList("select id from titles where id=? for update", a.title);
        db.queryForList("select id from episodes where id=? for update", a.episode);
        db.queryForList("select id from video_assets where id=? for update", a.id);
        db.update("insert into subtitle_sets values (?,0) on conflict do nothing", a.id);
        db.queryForList("select asset_id from subtitle_sets where asset_id=? for update", a.id);
    }

    private String intactDigests(UUID id) {
        // A lost PENDING payload does not change the set or review revision.
        var rows = db.queryForList("""
                select case when intact then digests::text end from subtitle_integrity where asset_id=?
                """, String.class, id);
        if (rows.isEmpty()) return "{}";
        if (rows.getFirst() == null) throw conflict();
        return rows.getFirst();
    }

    private byte[] writePayload(Asset snapshot, UUID track) {
        try {
            return bytes(snapshot.id, Long.toString(snapshot.set), track, true);
        } catch (VideoAssetNotFoundException stale) {
            asset(snapshot.id); // Preserve 404 only if the asset itself disappeared.
            throw conflict();
        }
    }

    private void verifyTracks(Asset a, Map<String,Object> input, long end) {
        var all = tracks(a.id);
        if ("HARD".equals(input.get("mode"))) {
            if (!all.isEmpty()) throw conflict();
            return;
        }
        if (all.stream().noneMatch(t -> Boolean.FALSE.equals(t.get("forced")))) throw conflict();
        for (var track : all) {
            byte[] body = writePayload(a, (UUID) track.get("id"));
            var parsed = new CueParser().parse(body, false, true, a.duration * 1000L, 0);
            if (parsed.end() > end || !Arrays.equals(body, parsed.bytes())) {
                throw conflict();
            }
        }
    }

    private long playableEnd(Asset a) {
        try {
            var access = hls.requirePreview(a.id);
            try (var object = storage.get(access.bucket(), access.masterKey())) {
                return Evidence.end(object.readNBytes(1048577), a.duration);
            }
        } catch (VideoAssetNotFoundException stale) {
            asset(a.id);
            throw conflict();
        } catch (IOException unavailable) {
            throw conflict();
        }
    }

    private void remove(UUID asset, UUID track) {
        if (db.update("delete from subtitle_tracks where asset_id=? and id=?", asset, track) != 1) {
            throw new VideoAssetNotFoundException();
        }
    }

    private record Change(UUID old, Map<String,Object> meta, CueParser.Track track) {
        void save(JdbcTemplate db, UUID asset, UUID actor) {
            if (old != null && db.update("delete from subtitle_tracks where asset_id=? and id=?", asset, old) != 1) {
                throw new VideoAssetNotFoundException();
            }
            if (!db.queryForList("""
                    select id from subtitle_tracks where asset_id=? and (forced=? or (is_default and ?))
                    """, asset, meta.get("forced"), meta.get("default")).isEmpty()) throw conflict();
            UUID id = UUID.randomUUID();
            db.update("""
                    insert into subtitle_tracks(id,asset_id,language,label,is_default,forced,source_format,
                        rights_note,uploader,end_ms,byte_length,digest)
                    values(?,?,'vi',?,?,?,?,?,?,?,?,sha256(?))
                    """, id, asset, meta.get("label"), meta.get("default"), meta.get("forced"),
                    meta.get("sourceFormat"), meta.get("rightsNote"), actor, track.end(), track.bytes().length,
                    track.bytes());
            db.update("insert into subtitle_payloads(id,body) values(?,?)", id, track.bytes());
        }
    }
}
