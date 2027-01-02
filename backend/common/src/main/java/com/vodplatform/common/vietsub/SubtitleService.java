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
import org.springframework.security.core.Authentication;
import com.vodplatform.common.web.CurrentAdmin;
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
                         String status, String evidence, UUID timeline, UUID activeId, UUID activeTimeline,
                         long generation, boolean usable, boolean cleanup) {
        Map<String,Object> binding() {
            return Map.of("titleId", title.toString(), "episodeId", episode.toString(), "ordinal", ordinal,
                    "attempt", attempt, "setRevision", Long.toString(set), "reviewRevision", Long.toString(review),
                    "expectedActivationGeneration", Long.toString(generation));
        }
    }

    private Asset asset(UUID id) {
        var rows = db.query("""
                select a.id,t.id,e.id,e.ordinal,
                  coalesce(substring(a.hls_master_object_key from '/attempt-([1-9][0-9]*)/master[.]m3u8$'),
                    a.status||':'||coalesce((select max(attempt) from encoding_jobs where video_asset_id=a.id),0)),
                  coalesce(s.revision,0),coalesce(r.revision,0),a.duration_seconds,c.asset_id is not null,
                  (case when t.content_type='MOVIE' then t.status else e.status end)='DRAFT',
                  t.content_type='MOVIE',coalesce(r.status,'PENDING'),r.evidence::text,
                  a.timeline_id, e.active_video_asset_id, selected.timeline_id, e.activation_generation,
                  a.status='READY' and a.retired_at is null and exists (
                      select from encoding_jobs j where j.video_asset_id=a.id and j.status='READY'
                        and j.attempt=(select max(attempt) from encoding_jobs where video_asset_id=a.id)
                        and a.hls_master_object_key='video-assets/'||a.id||'/attempt-'||j.attempt||'/master.m3u8'
                  ), a.hard_cleanup_required
                from video_assets a join episodes e on a.episode_id=e.id join titles t on t.id=e.title_id
                left join video_assets selected on selected.id=e.active_video_asset_id
                left join current_episode_assets c on a.id=c.asset_id
                left join subtitle_sets s on s.asset_id=a.id left join vietsub_reviews r on r.asset_id=a.id
                where a.id=?
                """, (rs, n) -> new Asset(id, rs.getObject(2, UUID.class), rs.getObject(3, UUID.class),
                rs.getInt(4), rs.getString(5), rs.getLong(6), rs.getLong(7), rs.getInt(8), rs.getBoolean(9),
                rs.getBoolean(10), rs.getBoolean(11), rs.getString(12), rs.getString(13),
                rs.getObject(14, UUID.class), rs.getObject(15, UUID.class), rs.getObject(16, UUID.class),
                rs.getLong(17), rs.getBoolean(18), rs.getBoolean(19)), id);
        if (rows.isEmpty()) throw new VideoAssetNotFoundException();
        return rows.getFirst();
    }

    private List<Map<String,Object>> tracks(UUID id) {
        return db.queryForList("""
                select tr.id,language,label,is_default as "default",forced,source_format as "sourceFormat",
                       rights_note as "rightsNote",origin,byte_length as "byteLength",tr.rights_root_id as "rightsRootId",
                       case when root.revoked_at is not null then 'RIGHTS_REVOKED'
                            when a.hard_cleanup_required or r.mode='HARD' then 'HARD_OVERLAY' end as "blockedReason"
                from subtitle_tracks tr join video_assets a on a.id=tr.asset_id
                join subtitle_rights_roots root on root.id=tr.rights_root_id and root.episode_id=a.episode_id
                left join vietsub_reviews r on r.asset_id=tr.asset_id
                where tr.asset_id=? order by forced desc
                """, id);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> snapshot(UUID id, String view) {
        Asset a = asset(id);
        var result = new LinkedHashMap<>(a.binding());
        result.put("videoAssetId", id);
        result.put("activationGeneration", result.remove("expectedActivationGeneration"));
        if ("review".equals(view)) {
            result.put("status", a.status);
            if (a.evidence != null) result.put("evidence", JSON.readTree(a.evidence));
        } else {
            var tracks = tracks(id);
            var allowed = tracks.stream().filter(track -> a.usable && track.get("blockedReason") == null).toList();
            if ("preview".equals(view)) {
                if (!a.usable || a.duration <= 0) throw new VideoAssetNotFoundException();
                tracks = allowed;
                result.put("active", a.current);
                result.put("candidate", !a.current && a.timeline == null);
                result.put("timelineId", a.timeline);
                result.put("activeVideoAssetId", a.activeId);
                result.put("activeTimelineId", a.activeTimeline);
                hls.requirePreview(id);
                result.remove("ordinal");
                result.put("durationSeconds", a.duration);
                result.put("hlsManifestUrl", "/hls/admin/video-assets/" + id + "/master.m3u8");
                for (var track : tracks) {
                    track.keySet().retainAll(List.of("id", "language", "label", "default", "forced", "byteLength"));
                    track.put("path", "/admin/video-assets/" + id + "/subtitles/preview/" + a.set + "/" + track.get("id"));
                }
            } else {
                result.put("previewTrackIds", allowed.stream().map(track -> track.get("id")).toList());
                result.put("hardCleanupRequired", a.cleanup);
            }
            result.put("tracks", tracks);
        }
        return result;
    }

    public byte[] bytes(UUID id, String revision, UUID track, boolean preview) {
        String guard = preview ? """
                join video_assets a on a.id=t.asset_id and a.status='READY' and a.retired_at is null
                join subtitle_rights_roots root on root.id=t.rights_root_id and root.episode_id=a.episode_id
                join subtitle_sets s on s.asset_id=a.id
                join encoding_jobs j on j.video_asset_id=a.id and j.status='READY'
                left join vietsub_reviews r on r.asset_id=a.id
                where s.revision::text=? and root.revoked_at is null and not a.hard_cleanup_required
                  and r.mode is distinct from 'HARD'
                  and j.attempt=(select max(attempt) from encoding_jobs where video_asset_id=a.id)
                  and a.hls_master_object_key='video-assets/'||a.id||'/attempt-'||j.attempt||'/master.m3u8'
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
    Object write(UUID id, UUID track, String operation, String raw, SubtitleUpload upload, Authentication principal) {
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
        for (String key : List.of("titleId", "episodeId", "attempt", "setRevision", "reviewRevision",
                "expectedActivationGeneration")) {
            if (!(fields.get(key) instanceof String value) || value.isBlank()) throw invalid(key);
            if ((key.endsWith("Revision") || key.endsWith("Generation")) && !value.matches("0|[1-9][0-9]{0,18}")) throw invalid(key);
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
        if (!delete && !revoke && (!before.usable || before.duration <= 0)) throw conflict();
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
        List<UUID> roots = revoke ? Evidence.sharedRoots(input) : List.of();
        return writes.execute(() -> {
            lock(before, roots);
            UUID actor = CurrentAdmin.require(db, principal);
            if (!asset(id).equals(before)) throw conflict();
            if (needsIntegrity && !verifiedSet.equals(intactDigests(id))) throw conflict();
            if (!before.draft && before.current && !revoke) throw conflict();
            if (review) {
                if (!roots.isEmpty()) {
                    revokeShared(before, roots, (String) input.get("reason"), actor);
                    return snapshot(id, "review");
                }
                if (revoke) withdraw(before);
                else if (before.cleanup) {
                    if (!"HARD".equals(input.get("mode"))) throw conflict();
                    db.update("update video_assets set hard_cleanup_required=false where id=?", id);
                }
            } else {
                if (delete) remove(id, track);
                for (Change change : pending) change.save(db, id, actor);
                db.update("""
                        update subtitle_tracks set origin='OWN',original_track=null
                        where asset_id=? and origin='CARRIED'
                          and not exists (select from subtitle_rights_roots r
                              where r.id=rights_root_id and r.revoked_at is not null)
                        """, id);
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

    private void lock(Asset a, List<UUID> roots) {
        db.queryForList("select id from titles where id=? for no key update", a.title);
        db.queryForList("select id from episodes where id=? for no key update", a.episode);
        if (roots.isEmpty()) {
            db.queryForList("select id from video_assets where id=? for update", a.id);
            db.update("insert into subtitle_sets values (?,0) on conflict do nothing", a.id);
            db.queryForList("select asset_id from subtitle_sets where asset_id=? for update", a.id);
            db.queryForList("select asset_id from vietsub_history where asset_id=? order by revision for update", a.id);
            db.queryForList("""
                    select id from subtitle_rights_roots where id in (
                        select rights_root_id from subtitle_tracks where asset_id=?
                    ) order by id for update
                    """, a.id);
            return;
        }
        // A root cannot span episodes. The same parent lock serializes edits and new copies.
        db.queryForList("select id from video_assets where episode_id=? order by id for update", a.episode);
        db.queryForList("""
                select asset_id from subtitle_sets where asset_id in (select id from video_assets where episode_id=?)
                order by asset_id for update
                """, a.episode);
        db.queryForList("""
                select asset_id from vietsub_history where episode_id=? order by asset_id,revision for update
                """, a.episode);
        var locked = db.queryForList("""
                select id from subtitle_rights_roots where episode_id=? and revoked_at is null
                and id in (select rights_root_id from subtitle_tracks where asset_id=?) order by id for update
                """, UUID.class, a.episode, a.id);
        if (!locked.containsAll(roots)) throw conflict();
    }

    private void withdraw(Asset current) {
        if (!current.current || current.draft) return;
        String table = current.movie ? "titles" : "episodes";
        db.update("update " + table + " set status='DRAFT',updated_at=now(),edit_version=edit_version+1"
                + " where id=? and status='PUBLISHED'", current.movie ? current.title : current.episode);
    }

    private void revokeShared(Asset source, List<UUID> roots, String reason, UUID actor) {
        var affected = new TreeSet<UUID>();
        for (var root : roots) {
            if (db.update("""
                    update subtitle_rights_roots set revoked_at=clock_timestamp(),revoked_by=?,reason=?
                    where id=? and episode_id=? and revoked_at is null
                    """, actor, reason, root, source.episode) != 1) throw conflict();
            affected.addAll(db.queryForList("select asset_id from subtitle_tracks where rights_root_id=?",
                    UUID.class, root));
        }
        if (!affected.contains(source.id)) throw conflict();
        for (UUID id : affected) {
            Asset target = asset(id);
            if (!target.episode.equals(source.episode)) throw conflict();
            withdraw(target);
            var evidence = new LinkedHashMap<>(target.binding());
            evidence.put("decision", "REVOKE");
            evidence.put("scope", "SHARED_RIGHTS");
            evidence.put("reason", reason);
            evidence.put("rightsRootIds", roots);
            db.update("""
                    insert into vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,
                        evidence,reason,digests,reviewer)
                    values(?,?,?,?,?,'REVOKED',?::jsonb,?,coalesce((select digests from subtitle_integrity
                        where asset_id=?),'{}'::jsonb),?)
                    """, id, Math.incrementExact(target.review), target.episode, target.attempt, target.set,
                    JSON.writeValueAsString(evidence), reason, id, actor);
        }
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
        if (a.cleanup || all.stream().anyMatch(t -> t.get("blockedReason") != null)) throw conflict();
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
            UUID root = (UUID) meta.get("rightsRootId");
            if (root == null) {
                root = id;
                db.update("insert into subtitle_rights_roots(id,episode_id) select ?,episode_id from video_assets "
                        + "where id=?", root, asset);
            }
            db.update("""
                    insert into subtitle_tracks(id,asset_id,language,label,is_default,forced,source_format,
                        rights_note,uploader,end_ms,byte_length,digest,rights_root_id)
                    values(?,?,'vi',?,?,?,?,?,?,?,?,sha256(?),?)
                    """, id, asset, meta.get("label"), meta.get("default"), meta.get("forced"),
                    meta.get("sourceFormat"), meta.get("rightsNote"), actor, track.end(), track.bytes().length,
                    track.bytes(), root);
            db.update("insert into subtitle_payloads(id,body) values(?,?)", id, track.bytes());
        }
    }
}
