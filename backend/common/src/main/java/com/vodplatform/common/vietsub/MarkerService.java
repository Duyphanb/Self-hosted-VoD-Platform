package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.MarkerSet.conflict;
import static com.vodplatform.common.vietsub.Markers.*;
import static com.vodplatform.common.vietsub.SubtitleService.JSON;

import com.vodplatform.catalog.service.CatalogWriteRetry;
import com.vodplatform.common.web.CurrentAdmin;
import com.vodplatform.encoding.exception.VideoAssetNotFoundException;
import com.vodplatform.playback.service.HlsAccessService;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.storage.ObjectStorage;
import java.io.IOException;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;

@Service
class MarkerService {
    private final JdbcTemplate db;
    private final CatalogWriteRetry writes;
    private final HlsAccessService hls;
    private final ObjectStorage storage;

    MarkerService(JdbcTemplate db, CatalogWriteRetry writes, HlsAccessService hls, ObjectStorage storage) {
        this.db = db;
        this.writes = writes;
        this.hls = hls;
        this.storage = storage;
    }

    private record Cut(UUID asset, UUID title, UUID episode, String orderVersion, String generation,
                       int attempt, String master, int seconds, boolean active, UUID timeline,
                       String streams, String candidates) {
        Identity identity(MarkerSet set) {
            return new Identity(title, episode, orderVersion, asset, Integer.toString(attempt),
                    generation, Long.toString(set.revision()));
        }

        State state(MarkerSet set, Long end) {
            Identity id = identity(set);
            String revision = Long.toString(set.confirmedRevision());
            String origin = set.own() != null ? "OWN" : set.carried() != null ? "CARRIED" : null;
            return new State(title, episode, orderVersion, asset, id.attempt(), generation, id.revision(),
                    active, timeline, end, JSON.readTree(streams), suggestions(end), Draft.from(id, set.draft()),
                    revision, origin, Confirmed.from(revision, set.confirmed()));
        }

        private Candidates suggestions(Long end) {
            if (candidates == null) return null;
            var node = JSON.readTree(candidates);
            String status = node.path("status").asString();
            if (!"FOUND".equals(status)) return new Candidates(status, List.of());
            if (end == null) return new Candidates("UNMAPPED", List.of());
            try {
                var points = List.of(JSON.treeToValue(node.get("chapters"), MarkerTimes.Chapter[].class));
                new MarkerTimes(null, null, points).validate(end);
                if (!points.isEmpty()) return new Candidates(status, points);
            } catch (tools.jackson.core.JacksonException | ApiException | NullPointerException malformed) {
                // Optional suggestions never make the retained cut unavailable.
            }
            return new Candidates("INVALID", List.of());
        }
    }

    private Cut cut(UUID id) {
        return db.query("""
                SELECT t.id,e.id,t.episode_order_version,e.activation_generation,j.attempt,
                       a.hls_master_object_key,a.duration_seconds,e.active_video_asset_id=a.id,a.timeline_id,
                       coalesce(a.source_streams,'[]'::jsonb)::text,a.chapter_candidates::text
                FROM video_assets a JOIN episodes e ON e.id=a.episode_id JOIN titles t ON t.id=e.title_id
                JOIN encoding_jobs j ON j.video_asset_id=a.id AND j.status='READY'
                  AND j.attempt=(SELECT max(attempt) FROM encoding_jobs WHERE video_asset_id=a.id)
                WHERE a.id=? AND a.status='READY' AND a.retired_at IS NULL
                  AND a.hls_master_object_key='video-assets/'||a.id||'/attempt-'||j.attempt||'/master.m3u8'
                """, (r, n) -> new Cut(id, r.getObject(1, UUID.class), r.getObject(2, UUID.class),
                r.getString(3), r.getString(4), r.getInt(5), r.getString(6), r.getInt(7), r.getBoolean(8),
                r.getObject(9, UUID.class), r.getString(10), r.getString(11)), id)
                .stream().findFirst().orElseThrow(VideoAssetNotFoundException::new);
    }

    private Long playableEnd(Cut cut) {
        var path = hls.requirePreview(cut.asset);
        if (!path.masterKey().equals(cut.master)) throw conflict();
        try (var input = storage.get(path.bucket(), path.masterKey())) {
            return Evidence.end(input.readNBytes(1_048_577), cut.seconds);
        } catch (IOException | ApiException unavailable) {
            return null;
        }
    }

    State edit(UUID id, Action action, Binding expected, MarkerTimes draft, Authentication actor) {
        Cut target = cut(id);
        Long end = playableEnd(target);
        return writes.activate(() -> {
            lock(target, target, actor);
            MarkerSet set = MarkerSet.read(db, id, target.attempt);
            if (action == Action.READ) return target.state(set, end);
            expected.require(target.identity(set));
            MarkerSet next = switch (action) {
                case SAVE -> set.edit(draft);
                case CONFIRM -> set.confirm();
                case DISCARD -> {
                    if (set.draft() == null) throw conflict();
                    yield set.edit(null);
                }
                default -> throw new IllegalStateException("Invalid marker operation");
            };
            if (action != Action.DISCARD) {
                if (end == null) throw conflict();
                (action == Action.SAVE ? draft : next.confirmed()).validate(end);
            }
            set.replace(db, id, target.attempt, next);
            return target.state(MarkerSet.read(db, id, target.attempt), end);
        });
    }

    Object copy(Copy request, boolean preview, Authentication actor) {
        Cut source = cut(request.source().videoAssetId());
        Cut target = cut(request.target().videoAssetId());
        if (!source.title.equals(target.title)) throw conflict();
        Long end = playableEnd(target);
        return writes.activate(() -> {
            lock(source, target, actor);
            MarkerSet from = MarkerSet.read(db, source.asset, source.attempt);
            MarkerSet to = MarkerSet.read(db, target.asset, target.attempt);
            if (!source.identity(from).equals(request.source()) || !target.identity(to).equals(request.target())
                    || from.confirmed() == null || to.draft() != null || to.own() != null || end == null) {
                throw conflict();
            }
            var shifted = from.confirmed().shifted(request.offsetMs(), end);
            if (preview) return Draft.from(request.target(), shifted);
            to.replace(db, target.asset, target.attempt, to.edit(shifted));
            return target.state(MarkerSet.read(db, target.asset, target.attempt), end);
        });
    }

    // Storage I/O is always outside these locks. Serialize missing marker rows on the asset itself.
    private void lock(Cut source, Cut target, Authentication actor) {
        db.queryForList("SELECT id FROM titles WHERE id=? FOR NO KEY UPDATE", target.title);
        db.queryForList("SELECT id FROM episodes WHERE id IN (?,?) AND title_id=? ORDER BY id FOR NO KEY UPDATE",
                source.episode, target.episode, target.title);
        db.queryForList("SELECT id FROM video_assets WHERE id IN (?,?) ORDER BY id FOR UPDATE",
                source.asset, target.asset);
        MarkerSet.lock(db, source.asset, target.asset);
        CurrentAdmin.require(db, actor);
        if (!target.equals(cut(target.asset)) || source != target && !source.equals(cut(source.asset))) {
            throw conflict();
        }
    }
}
