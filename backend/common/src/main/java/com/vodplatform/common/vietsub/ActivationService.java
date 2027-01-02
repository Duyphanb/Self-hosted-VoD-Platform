package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.Activation.*;

import com.vodplatform.catalog.service.CatalogWriteRetry;
import com.vodplatform.encoding.exception.VideoAssetNotFoundException;
import com.vodplatform.playback.service.HlsAccessService;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.storage.ObjectStorage;
import java.io.IOException;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.springframework.security.core.Authentication;
import com.vodplatform.common.web.CurrentAdmin;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Service
class ActivationService {
    private final JdbcTemplate db;
    private final CatalogWriteRetry writes;
    private final TransactionTemplate snapshot;
    private final HlsAccessService hls;
    private final ObjectStorage storage;

    ActivationService(JdbcTemplate db, CatalogWriteRetry writes, PlatformTransactionManager manager,
                      HlsAccessService hls, ObjectStorage storage) {
        this.db = db;
        this.writes = writes;
        this.hls = hls;
        this.storage = storage;
        snapshot = new TransactionTemplate(manager);
        snapshot.setReadOnly(true);
        snapshot.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    Plan plan(UUID id, Timeline timeline) {
        var candidate = Objects.requireNonNull(snapshot.execute(status -> selection(id)));
        var plan = candidate.plan(timeline);
        if (plan.reasons().isEmpty() && candidate.nextMarkers(timeline).confirmed() != null) {
            try {
                candidate.validateMarkers(timeline, verifiedEnd(candidate.target()));
            } catch (ApiException invalid) {
                var reason = Block.ACTIVATION_CARRY_INVALID.name().equals(invalid.getCode())
                        ? Block.ACTIVATION_CARRY_INVALID : Block.ACTIVATION_CONFLICT;
                return new Plan(plan.confirmation(), List.of(reason), plan.resumeKept(), plan.targetMode(),
                        plan.reviewStatus(), plan.before(), plan.after(), plan.hardCleanupRequired());
            }
        }
        return plan;
    }

    Result activate(UUID id, Request request, Authentication principal) {
        Selection before = Objects.requireNonNull(snapshot.execute(status -> selection(id)));
        before.confirm(request);
        // All object reads finish before taking the first write lock. The object prefix is immutable per attempt.
        long end = verifiedEnd(before.target());
        before.validateMarkers(request.timeline(), end);
        return writes.activate(() -> {
            lock(before.episode(), id);
            UUID actor = CurrentAdmin.require(db, principal);
            var fresh = selection(id);
            fresh.confirm(request);
            if (!fresh.equals(before)) throw Block.ACTIVATION_CONFLICT.error();

            if (request.expectedEffect() != Effect.KEEP) {
                replaceCarried(fresh, request, actor);
            }
            fresh.target().markers().replace(db, id, Integer.parseInt(request.target().attempt()),
                    fresh.nextMarkers(request.timeline()));
            UUID timeline = request.timeline() == Timeline.NEW ? UUID.randomUUID() : fresh.active().timeline();
            if (timeline == null || db.update("""
                    UPDATE video_assets SET timeline_id=? WHERE id=? AND episode_id=?
                      AND status='READY' AND retired_at IS NULL
                    """, timeline, id, request.episodeId()) != 1) {
                throw Block.ACTIVATION_CONFLICT.error();
            }
            var generation = db.queryForObject("""
                    UPDATE episodes SET active_video_asset_id=?, activation_generation=activation_generation+1
                    WHERE id=? AND activation_generation=? RETURNING activation_generation::text
                    """, String.class, id, request.episodeId(), fresh.episode().generation());
            return new Result(request.episodeId(), id, timeline, generation);
        });
    }

    private long verifiedEnd(Version target) {
        var id = target.binding().videoAssetId();
        var path = hls.requirePreview(id);
        String expected = "video-assets/" + id + "/attempt-" + target.binding().attempt() + "/master.m3u8";
        if (!path.masterKey().equals(expected)) throw Block.ACTIVATION_CONFLICT.error();
        try (var stream = storage.get(path.bucket(), path.masterKey())) {
            return Evidence.end(stream.readNBytes(1_048_577), target.seconds());
        } catch (IOException | ApiException unavailable) {
            throw Block.ACTIVATION_CONFLICT.error();
        }
    }

    private void lock(Episode episode, UUID target) {
        db.queryForList("SELECT id FROM titles WHERE id=? FOR NO KEY UPDATE", episode.titleId());
        db.queryForList("SELECT id FROM episodes WHERE id=? AND title_id=? FOR NO KEY UPDATE",
                episode.id(), episode.titleId());
        db.queryForList("SELECT id FROM video_assets WHERE id IN (?,?) ORDER BY id FOR UPDATE",
                episode.activeId(), target);
        db.queryForList("SELECT asset_id FROM subtitle_sets WHERE asset_id IN (?,?) ORDER BY asset_id FOR UPDATE",
                episode.activeId(), target);
        db.queryForList("""
                SELECT asset_id FROM vietsub_history WHERE asset_id IN (?,?) ORDER BY asset_id,revision FOR UPDATE
                """, episode.activeId(), target);
        db.queryForList("""
                SELECT id FROM subtitle_rights_roots WHERE id IN (
                    SELECT rights_root_id FROM subtitle_tracks WHERE asset_id IN (?,?)
                ) ORDER BY id FOR UPDATE
                """, episode.activeId(), target);
        MarkerSet.lock(db, episode.activeId(), target);
    }

    private Selection selection(UUID id) {
        var episode = db.query("""
                SELECT t.id,e.id,t.edit_version,e.edit_version,t.episode_order_version,e.activation_generation,
                       e.active_video_asset_id,
                       (CASE WHEN t.content_type='MOVIE' THEN t.status ELSE e.status END)='DRAFT',
                       t.status='PUBLISHED' AND e.status='PUBLISHED'
                FROM video_assets a JOIN episodes e ON e.id=a.episode_id JOIN titles t ON t.id=e.title_id
                WHERE a.id=?
                """, (r, n) -> new Episode(r.getObject(1, UUID.class), r.getObject(2, UUID.class), r.getString(3),
                r.getString(4), r.getString(5), r.getLong(6), r.getObject(7, UUID.class),
                r.getBoolean(8), r.getBoolean(9)), id).stream().findFirst()
                .orElseThrow(VideoAssetNotFoundException::new);
        var active = episode.activeId() == null ? null : version(episode.activeId());
        return new Selection(episode, active, version(id));
    }

    private Version version(UUID id) {
        var cues = db.query("""
                SELECT tr.label,tr.language,tr.forced,tr.is_default,tr.origin,tr.rights_root_id,
                       root.revoked_at IS NOT NULL,tr.source_format,tr.rights_note,encode(tr.digest,'hex'),
                       tr.byte_length,tr.end_ms,p.id IS NOT NULL AND sha256(p.body)=tr.digest
                FROM subtitle_tracks tr JOIN subtitle_rights_roots root ON root.id=tr.rights_root_id
                LEFT JOIN subtitle_payloads p ON p.id=tr.id
                WHERE tr.asset_id=? ORDER BY tr.forced DESC,tr.language
                """, (r, n) -> new Cue(r.getString(1), r.getString(2), r.getBoolean(3), r.getBoolean(4),
                r.getString(5), r.getObject(6, UUID.class), r.getBoolean(7), r.getString(8), r.getString(9),
                r.getString(10), r.getInt(11), r.getLong(12), r.getBoolean(13)), id);
        return db.queryForObject("""
                SELECT coalesce(j.attempt,0), coalesce(s.revision,0), coalesce(r.revision,0), a.timeline_id,
                       a.status='READY' AND a.retired_at IS NULL AND j.status='READY'
                           AND a.hls_master_object_key='video-assets/'||a.id||'/attempt-'||j.attempt||'/master.m3u8',
                       a.duration_seconds, coalesce(r.status,'PENDING'), r.mode,
                       r.status='APPROVED' AND r.episode_id=a.episode_id AND r.attempt=j.attempt::text
                           AND r.set_revision=s.revision AND r.digests=coalesce(i.digests,'{}'::jsonb)
                           AND ((r.mode='HARD' AND i.asset_id IS NULL)
                             OR (r.mode='SIDECAR' AND i.intact AND i.dialogue)),
                       a.hard_cleanup_required
                FROM video_assets a
                LEFT JOIN LATERAL (SELECT attempt,status FROM encoding_jobs WHERE video_asset_id=a.id
                                   ORDER BY attempt DESC LIMIT 1) j ON true
                LEFT JOIN subtitle_sets s ON s.asset_id=a.id
                LEFT JOIN vietsub_reviews r ON r.asset_id=a.id
                LEFT JOIN subtitle_integrity i ON i.asset_id=a.id
                WHERE a.id=?
                """, (r, n) -> {
            var markers = MarkerSet.read(db, id, r.getInt(1));
            var binding = new Binding(id, r.getString(1), r.getString(2), r.getString(3),
                    Long.toString(markers.revision()));
            return new Version(binding, r.getObject(4, UUID.class), r.getBoolean(5), r.getInt(6), r.getString(7),
                    r.getString(8), r.getBoolean(9) && cues.stream().allMatch(cue -> cue.intact() && !cue.revoked()),
                    r.getBoolean(10), List.copyOf(cues), markers);
        }, id);
    }

    private void replaceCarried(Selection selection, Request request, UUID actor) {
        UUID id = request.target().videoAssetId();
        db.update("INSERT INTO subtitle_sets VALUES (?,0) ON CONFLICT DO NOTHING", id);
        db.update("DELETE FROM subtitle_tracks WHERE asset_id=? AND origin='CARRIED'", id);
        if (request.expectedEffect() == Effect.COPY) {
            if (selection.target().hard()) {
                db.update("UPDATE video_assets SET hard_cleanup_required=true WHERE id=?", id);
            }
            int copied = db.update("""
                    WITH copied AS (
                        INSERT INTO subtitle_tracks(id,asset_id,language,label,is_default,forced,source_format,
                            rights_note,uploader,origin,original_track,end_ms,byte_length,digest,rights_root_id)
                        SELECT gen_random_uuid(),?,language,label,is_default,forced,source_format,
                            rights_note,uploader,'CARRIED',id,end_ms,byte_length,digest,rights_root_id
                        FROM subtitle_tracks WHERE asset_id=? RETURNING id,original_track
                    )
                    INSERT INTO subtitle_payloads(id,body)
                    SELECT c.id,p.body FROM copied c JOIN subtitle_payloads p ON p.id=c.original_track
                    """, id, selection.episode().activeId());
            if (copied != selection.active().cues().size()) throw Block.ACTIVATION_CONFLICT.error();
        }
        db.update("UPDATE subtitle_sets SET revision=revision+1 WHERE asset_id=?", id);
        db.update("""
                INSERT INTO vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,reason,
                                            digests,reviewer)
                SELECT s.asset_id,?,?,?,s.revision,'PENDING','ACTIVATION',coalesce(i.digests,'{}'::jsonb),?
                FROM subtitle_sets s LEFT JOIN subtitle_integrity i ON i.asset_id=s.asset_id WHERE s.asset_id=?
                """, Math.incrementExact(Long.parseLong(request.target().reviewRevision())),
                request.episodeId(), request.target().attempt(), actor, id);
    }
}
