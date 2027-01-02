package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.CueParser.invalid;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.vodplatform.catalog.exception.EpisodeNotFoundException;
import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.exception.PublicationConflictException;
import com.vodplatform.catalog.service.CatalogWriteRetry;
import com.vodplatform.catalog.service.TitleSearchIndex;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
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

/** Publication is status-only. A selection or metadata write never implies publication. */
@Service
class PublicationService {
    enum Scope { TITLE, EPISODE }

    record Binding(UUID episodeId, int ordinal, String episodeStatus, String episodeVersion, UUID activeVideoAssetId,
                   String activationGeneration, String attempt, String setRevision, String reviewRevision) {}

    record Entry(@JsonUnwrapped Binding binding, String reviewStatus, String mode, boolean eligible,
                 List<String> reasons) {}
    record Plan(UUID titleId, String type, String titleStatus, String titleVersion, String orderVersion, Scope scope,
                List<Entry> episodes, List<String> reasons, String publicationSnapshot) {}

    record Confirmation(Scope scope, String expectedTitleVersion, String expectedOrderVersion, String expectedStatus,
                        String publicationSnapshot, @JsonInclude(JsonInclude.Include.NON_NULL) Binding episode) {
        void validate() {
            if (scope == null || !"DRAFT".equals(expectedStatus) || publicationSnapshot == null
                    || !publicationSnapshot.matches("[a-f0-9]{64}") || scope == Scope.EPISODE && episode == null) {
                throw invalid("publication");
            }
            Activation.version(expectedTitleVersion);
            Activation.version(expectedOrderVersion);
            if (episode != null) {
                if (episode.episodeId == null || episode.ordinal < 1 || episode.episodeStatus == null
                        || episode.activeVideoAssetId == null || episode.attempt == null) throw invalid("episode");
                Activation.version(episode.episodeVersion);
                Activation.version(episode.activationGeneration);
                Activation.version(episode.setRevision);
                Activation.version(episode.reviewRevision);
            }
        }
    }

    record Conversion(Boolean confirmed, String expectedTitleVersion, String expectedOrderVersion, UUID episodeId,
                      String expectedEpisodeVersion, String expectedEpisodeStatus) {}
    record Published(Scope scope, UUID id, String status, String version) {}
    private record Parent(String type, String status, String version, String order) {}
    private record Row(Entry entry, String rights, String digests) {}

    private final JdbcTemplate db;
    private final CatalogWriteRetry writes;
    private final TitleSearchIndex index;
    private final TransactionTemplate read;

    PublicationService(JdbcTemplate db, CatalogWriteRetry writes, TitleSearchIndex index,
                       PlatformTransactionManager manager) {
        this.db = db;
        this.writes = writes;
        this.index = index;
        read = new TransactionTemplate(manager);
        read.setReadOnly(true);
        read.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    Plan plan(UUID title, Scope scope, UUID episode) {
        if (scope == null || (scope == Scope.EPISODE) != (episode != null)) throw invalid("scope");
        return read.execute(status -> snapshot(title, scope, episode));
    }

    private Parent parent(UUID title, boolean lock) {
        return db.query("""
                SELECT content_type,status,edit_version,episode_order_version FROM titles WHERE id=?
                """ + (lock ? " FOR NO KEY UPDATE" : ""), (r, n) -> new Parent(r.getString(1), r.getString(2),
                r.getString(3), r.getString(4)), title).stream().findFirst().orElseThrow(MovieNotFoundException::new);
    }

    private Plan snapshot(UUID title, Scope scope, UUID episode) {
        var t = parent(title, false);
        boolean movie = t.type.equals("MOVIE");
        if (scope == Scope.EPISODE && movie) throw new PublicationConflictException();
        var rows = db.query("""
                SELECT e.id,e.ordinal,e.status,e.edit_version,e.active_video_asset_id,e.activation_generation,
                       j.attempt,s.revision,r.revision,r.status,r.mode,p.asset_id IS NOT NULL,
                       (SELECT jsonb_agg(jsonb_build_array(tr.id,tr.rights_root_id,o.revoked_at IS NOT NULL,
                                encode(tr.digest,'hex'),tr.forced,tr.is_default) ORDER BY tr.id)::text
                        FROM subtitle_tracks tr JOIN subtitle_rights_roots o ON o.id=tr.rights_root_id
                        WHERE tr.asset_id=e.active_video_asset_id), r.digests::text
                FROM episodes e
                LEFT JOIN LATERAL (SELECT attempt FROM encoding_jobs WHERE video_asset_id=e.active_video_asset_id
                                   ORDER BY attempt DESC LIMIT 1) j ON true
                LEFT JOIN subtitle_sets s ON s.asset_id=e.active_video_asset_id
                LEFT JOIN vietsub_reviews r ON r.asset_id=e.active_video_asset_id
                LEFT JOIN released_episode_assets p ON p.episode_id=e.id
                WHERE e.title_id=? AND
                """ + (episode != null ? " e.id=?" : movie ? " true" : " e.status='PUBLISHED'") + " ORDER BY e.id",
                (rs, n) -> {
                    var binding = new Binding(rs.getObject(1, UUID.class), rs.getInt(2), rs.getString(3),
                            rs.getString(4), rs.getObject(5, UUID.class), rs.getString(6), rs.getString(7),
                            rs.getString(8), rs.getString(9));
                    var reasons = new ArrayList<String>();
                    if (episode != null && !"DRAFT".equals(binding.episodeStatus)
                            || movie && !"PUBLISHED".equals(binding.episodeStatus)) reasons.add("PUBLICATION_CONFLICT");
                    if (!rs.getBoolean(12)) reasons.add("VIETSUB_REQUIRED");
                    return new Row(new Entry(binding, rs.getString(10), rs.getString(11), reasons.isEmpty(),
                            List.copyOf(reasons)), rs.getString(13), rs.getString(14));
                }, episode == null ? new Object[]{title} : new Object[]{title, episode});
        if (episode != null && rows.isEmpty()) throw new EpisodeNotFoundException();
        var reasons = new ArrayList<String>();
        if (!t.status.equals(episode == null ? "DRAFT" : "PUBLISHED")
                || movie && (rows.size() != 1 || rows.getFirst().entry.binding.ordinal != 1)) {
            reasons.add("PUBLICATION_CONFLICT");
        }
        var hash = new Snapshot();
        hash.add("publication-v1", scope, episode, title, t.type, t.status, t.version, t.order, rows.size());
        for (Row row : rows) {
            var b = row.entry.binding;
            hash.add(b.episodeId, b.ordinal, b.episodeStatus, b.episodeVersion, b.activeVideoAssetId,
                    b.activationGeneration, b.attempt, b.setRevision, b.reviewRevision, row.entry.reviewStatus,
                    row.entry.mode, row.entry.eligible, row.rights, row.digests);
            for (var reason : row.entry.reasons) if (!reasons.contains(reason)) reasons.add(reason);
        }
        return new Plan(title, t.type, t.status, t.version, t.order, scope, rows.stream().map(Row::entry).toList(),
                List.copyOf(reasons), hash.finish());
    }

    private static final class Snapshot {
        private final MessageDigest digest;
        Snapshot() {
            try {
                digest = MessageDigest.getInstance("SHA-256");
            } catch (NoSuchAlgorithmException impossible) {
                throw new IllegalStateException(impossible);
            }
        }

        void add(Object... fields) {
            for (var field : fields) {
                byte[] bytes = field == null ? null : field.toString().getBytes(StandardCharsets.UTF_8);
                digest.update(ByteBuffer.allocate(4).putInt(bytes == null ? -1 : bytes.length).array());
                if (bytes != null) digest.update(bytes);
            }
        }

        String finish() {
            return HexFormat.of().formatHex(digest.digest());
        }
    }

    Published publish(UUID title, Confirmation input, Authentication actor) {
        input.validate();
        UUID episode = input.scope == Scope.EPISODE ? input.episode.episodeId : null;
        verify(plan(title, input.scope, episode), input);
        return writes.execute(() -> {
            parent(title, true);
            lockChildren(title, episode);
            CurrentAdmin.require(db, actor);
            verify(snapshot(title, input.scope, episode), input);
            UUID target = episode == null ? title : episode;
            String version = db.queryForObject("UPDATE " + (episode == null ? "titles" : "episodes")
                    + " SET status='PUBLISHED', edit_version=edit_version+1, updated_at=clock_timestamp()"
                    + " WHERE id=? AND status='DRAFT' RETURNING edit_version::text", String.class, target);
            index.titleChanged(title);
            return new Published(input.scope, target, "PUBLISHED", version);
        });
    }

    private static void verify(Plan plan, Confirmation input) {
        boolean single = plan.type.equals("MOVIE") || input.scope == Scope.EPISODE;
        if (!plan.publicationSnapshot.equals(input.publicationSnapshot)
                || !plan.titleVersion.equals(input.expectedTitleVersion)
                || !plan.orderVersion.equals(input.expectedOrderVersion)
                || plan.reasons.contains("PUBLICATION_CONFLICT")
                || !Objects.equals(single ? plan.episodes.getFirst().binding : null, input.episode)) {
            throw new PublicationConflictException();
        }
        if (!plan.reasons.isEmpty()) throw Activation.Block.VIETSUB_REQUIRED.error();
    }

    private void lockChildren(UUID title, UUID episode) {
        String where = " WHERE title_id=? AND " + (episode == null ? "status='PUBLISHED'" : "id=?");
        Object[] args = episode == null ? new Object[]{title} : new Object[]{title, episode};
        db.queryForList("SELECT id FROM episodes" + where + " ORDER BY id FOR NO KEY UPDATE", args);
        String assets = " IN (SELECT active_video_asset_id FROM episodes" + where + ")";
        db.queryForList("SELECT id FROM video_assets WHERE id" + assets + " ORDER BY id FOR UPDATE", args);
        db.queryForList("SELECT asset_id FROM subtitle_sets WHERE asset_id" + assets + " ORDER BY asset_id FOR UPDATE", args);
        db.queryForList("SELECT asset_id FROM vietsub_history WHERE asset_id" + assets
                + " ORDER BY asset_id,revision FOR UPDATE", args);
        db.queryForList("SELECT id FROM subtitle_rights_roots WHERE id IN "
                + "(SELECT rights_root_id FROM subtitle_tracks WHERE asset_id" + assets + ") ORDER BY id FOR UPDATE", args);
    }

    void convert(UUID title, Conversion input, Authentication actor) {
        if (!Boolean.TRUE.equals(input.confirmed) || input.episodeId == null || input.expectedEpisodeStatus == null) {
            throw invalid("confirmation");
        }
        Activation.version(input.expectedTitleVersion);
        Activation.version(input.expectedOrderVersion);
        Activation.version(input.expectedEpisodeVersion);
        writes.execute(() -> {
            var t = parent(title, true);
            if ("MOVIE".equals(t.type) || !"DRAFT".equals(t.status) || !t.version.equals(input.expectedTitleVersion)
                    || !t.order.equals(input.expectedOrderVersion)) throw new PublicationConflictException();
            var matches = db.query("""
                    SELECT id,ordinal,status,edit_version FROM episodes WHERE title_id=? ORDER BY id FOR NO KEY UPDATE
                    """, (r, n) -> input.episodeId.equals(r.getObject(1, UUID.class)) && r.getInt(2) == 1
                    && List.of("PUBLISHED", "DRAFT").contains(r.getString(3))
                    && input.expectedEpisodeStatus.equals(r.getString(3))
                    && input.expectedEpisodeVersion.equals(r.getString(4)), title);
            CurrentAdmin.require(db, actor);
            if (matches.size() != 1 || !matches.getFirst()) throw new PublicationConflictException();
            db.update("""
                    UPDATE titles SET content_type='MOVIE', expected_episode_count=null, edit_version=edit_version+1,
                        updated_at=clock_timestamp() WHERE id=? AND status='DRAFT'
                    """, title);
            db.update("""
                    UPDATE episodes SET status='PUBLISHED', edit_version=edit_version+1, updated_at=clock_timestamp()
                    WHERE id=? AND status='DRAFT'
                    """, input.episodeId);
            index.titleChanged(title);
            return null;
        });
    }
}
