package com.vodplatform.catalog.editorial.viewer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.common.VodBackendApplication;
import com.vodplatform.common.storage.ImageReads;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.shared.storage.ObjectStorage;
import jakarta.persistence.EntityManagerFactory;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = VodBackendApplication.class,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@Transactional
class ViewerEditorialIntegrationTests implements PostgresTestDatabase {
    private static final Logger LOG = LoggerFactory.getLogger(ViewerEditorialIntegrationTests.class);
    private static final String DIRECTORY = "/api/v1/collections";
    private static final String PINS = "/api/v1/home/collections";
    private static final String HERO = "/api/v1/home/hero";

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate db;
    @Autowired EntityManagerFactory factory;
    @MockitoSpyBean JdbcClient client;
    @MockitoBean ImageReads reads;
    @MockitoBean ObjectStorage storage;
    @RegisterExtension final BearerSessionFixture tokens = new BearerSessionFixture();

    private final UUID userId = UUID.randomUUID();
    private final UUID adminId = UUID.randomUUID();
    private String viewer;
    private String admin;

    @BeforeEach
    void signIn() {
        viewer = signedIn(userId, "ROLE_USER");
        admin = signedIn(adminId, "ROLE_ADMIN");
    }

    private String signedIn(UUID id, String role) {
        String email = id + "@example.test";
        DatabaseFixtures.insertUser(db, id, email, "unused", "fixture", null);
        db.update("INSERT INTO user_roles SELECT ?, id FROM roles WHERE name = ?", id, role);
        return "Bearer " + tokens.tokenFor(id, email, role);
    }

    private ResultActions request(String caller, String path) throws Exception {
        return mvc.perform(get(path).header("Authorization", caller))
                .andExpect(header().string("Cache-Control", "private, no-store"));
    }

    private JsonNode read(String caller, String path) throws Exception {
        var response = request(caller, path).andExpect(status().isOk()).andReturn().getResponse();
        return mapper.readTree(response.getContentAsByteArray());
    }

    private static List<UUID> ids(JsonNode items) {
        return items.valueStream().map(item -> UUID.fromString(item.path("id").asString())).toList();
    }

    private static String chips(UUID title) {
        return "/api/v1/titles/" + title + "/collections";
    }

    private UUID shell() {
        UUID id = UUID.randomUUID();
        DatabaseFixtures.insertTitle(db, id, "Series", "series-" + id, "Synopsis", "PUBLISHED",
                "TV_SEASON", 2026, null, null);
        return id;
    }

    private UUID episode(UUID title, int ordinal) {
        UUID id = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(db, id, title, ordinal, null, "DRAFT", null);
        DatabaseFixtures.insertApproved(db, UUID.randomUUID(), id, 60, null, adminId);
        db.update("UPDATE episodes SET status = 'PUBLISHED' WHERE id = ?", id);
        return id;
    }

    private UUID collection(String name, UUID... titles) {
        UUID id = UUID.randomUUID();
        db.update("""
                INSERT INTO editorial_collections (id, name, description, status, created_by, updated_by)
                VALUES (?, ?, 'Visible description', 'PUBLISHED', ?, ?)
                """, id, name, adminId, adminId);
        for (int i = 0; i < titles.length; i++) {
            db.update("INSERT INTO editorial_members VALUES (?, ?, ?)", id, titles[i], i + 1);
        }
        return id;
    }

    private void pin(UUID id, int position) {
        db.update("INSERT INTO editorial_pins VALUES (?, ?)", id, position);
    }

    private void hero(UUID id, int position) {
        db.update("INSERT INTO editorial_hero VALUES (?, ?)", id, position);
    }

    private UUID art(UUID title, boolean poster) {
        UUID version = UUID.randomUUID();
        String kind = poster ? "poster" : "backdrop";
        String variant = poster ? "p192" : "w320";
        db.update("""
                INSERT INTO title_image_sets (version, title_id, kind, is_current, published_at, selected)
                VALUES (?, ?, ?, true, now(), ARRAY[?])
                """, version, title, kind, variant);
        db.update("""
                INSERT INTO title_image_variants (version, title_id, kind, variant, width, height, byte_length, sha256)
                VALUES (?, ?, ?, ?, ?, ?, 10, sha256('fixture'))
                """, version, title, kind, variant, poster ? 192 : 320, poster ? 288 : 180);
        return version;
    }

    @Test
    void authenticatesEveryReadBeforeBindingAndRejectsOutOfBoundsOrRepeatedNumbers() throws Exception {
        UUID missing = UUID.randomUUID();
        for (String path : List.of(DIRECTORY, DIRECTORY + "/" + missing, chips(missing), PINS, HERO)) {
            mvc.perform(get(path)).andExpect(status().isUnauthorized())
                    .andExpect(header().string("Cache-Control", "private, no-store"));
        }
        for (String path : List.of(DIRECTORY, DIRECTORY + "/" + missing, chips(missing))) {
            for (String suffix : List.of("?page=-1", "?page=10001", "?size=0", "?size=25", "?page=2147483648",
                    "?page=", "?size=1.5", "?size=1&size=2", "?page=1&page=1")) {
                request(viewer, path + suffix).andExpect(status().isBadRequest())
                        .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
            }
        }
        for (String path : List.of(DIRECTORY + "/invalid", "/api/v1/titles/invalid/collections")) {
            mvc.perform(get(path)).andExpect(status().isUnauthorized());
            request(viewer, path).andExpect(status().isBadRequest());
        }
    }

    @Test
    void countsOnlyVisibleMembersBeforeCoversPaginationAndThresholdForBothRoles() throws Exception {
        UUID removed = shell();
        UUID hidden = shell();
        UUID movie = UUID.randomUUID();
        DatabaseFixtures.insertTitle(db, movie, "Movie", "movie-" + movie, "Synopsis", "DRAFT", "MOVIE",
                2026, null, null);
        UUID e = EpisodeFixtures.addFilmEpisode(db, movie);
        DatabaseFixtures.insertApproved(db, UUID.randomUUID(), e, 60, null, adminId);
        db.update("UPDATE titles SET status='PUBLISHED' WHERE id=?", movie);
        db.update("SET CONSTRAINTS title_vietsub, episode_vietsub IMMEDIATE");
        DatabaseFixtures.removeAssets(db, e);
        db.update("UPDATE titles SET status='ARCHIVED' WHERE id=?", removed);
        db.update("UPDATE titles SET status='DRAFT' WHERE id=?", hidden);
        UUID one = shell();
        UUID two = shell();
        UUID three = shell();
        UUID four = shell();
        UUID version = art(two, true);
        art(movie, true);
        UUID empty = collection("Empty", hidden, removed, movie);
        UUID single = collection("À", one);
        UUID small = collection("A", one, two, three);
        UUID full = collection("A", removed, one, movie, two, three, four, shell(), hidden);
        UUID draft = collection("Draft", one);
        UUID archived = collection("Archived", one);
        db.update("UPDATE editorial_collections SET status='DRAFT' WHERE id=?", draft);
        db.update("UPDATE editorial_collections SET status='ARCHIVED' WHERE id=?", archived);
        pin(single, 1);
        pin(full, 2);
        pin(small, 3);
        hero(movie, 1);
        hero(two, 2);
        var order = new ArrayList<>(List.of(small, full));
        order.sort(java.util.Comparator.comparing(UUID::toString));
        order.add(single);
        for (String caller : List.of(viewer, admin)) {
            JsonNode directory = read(caller, DIRECTORY);
            assertThat(directory.path("size").asInt()).isEqualTo(20);
            assertThat(ids(directory.path("items"))).isEqualTo(order);
            assertThat(ids(read(caller, chips(one)).path("items"))).isEqualTo(order);
            assertThat(ids(read(caller, chips(one) + "?size=1&page=1").path("items")))
                    .containsExactly(order.get(1));
            for (String route : List.of(DIRECTORY, chips(one))) {
                var beyond = read(caller, route + "?page=10000&size=24");
                assertThat(beyond.path("totalElements").asInt()).isEqualTo(3);
                assertThat(beyond.path("items")).isEmpty();
            }
            for (UUID id : List.of(draft, archived, empty, UUID.randomUUID())) {
                request(caller, DIRECTORY + "/" + id).andExpect(status().isNotFound())
                        .andExpect(jsonPath("$.code").value("COLLECTION_NOT_FOUND"));
            }
            for (UUID id : List.of(hidden, removed, movie, UUID.randomUUID())) {
                request(caller, chips(id)).andExpect(status().isNotFound())
                        .andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
            }
            var detail = read(caller, DIRECTORY + "/" + full + "?size=2&page=1");
            assertThat(detail.path("visibleCount").asInt()).isEqualTo(5);
            assertThat(detail.at("/members/totalElements").asInt()).isEqualTo(5);
            assertThat(ids(detail.at("/members/items"))).containsExactly(three, four);
            assertThat(detail.at("/members/items/0/episodeCount").asInt()).isZero();
            assertThat(detail.at("/members/items/0/availability").asString()).isEqualTo("UNAVAILABLE");
            assertThat(detail.path("posters")).hasSize(4);
            assertThat(detail.at("/posters/0").isNull()).isTrue();
            assertThat(detail.at("/posters/1/variants/0/path").asString())
                    .isEqualTo("/titles/" + two + "/images/poster/" + version + "/p192");
            assertThat(directory.at("/items/" + order.indexOf(full) + "/posters")).isEqualTo(detail.path("posters"));
            var end = read(caller, DIRECTORY + "/" + full + "?size=1&page=6");
            assertThat(end.at("/members/items")).isEmpty();
            assertThat(end.at("/members/totalElements").asInt()).isEqualTo(5);
            assertThat(end.path("posters")).isEqualTo(detail.path("posters"));
            var pins = read(caller, PINS);
            assertThat(ids(pins)).containsExactly(full);
            assertThat(pins.at("/0/items/1/posterImage")).isEqualTo(detail.at("/posters/1"));
            assertThat(read(caller, HERO)).isEmpty();
        }
        verifyNoInteractions(reads, storage);
    }

    @Test
    void hiddenFranchiseDoesNotHideThePartOrExposeItsNameAndGenresKeepCatalogOrder() throws Exception {
        UUID part = shell();
        UUID series = UUID.randomUUID();
        UUID group = collection("Parts", part);
        db.update("""
                INSERT INTO franchises(id, name, slug, status, created_at, updated_at)
                VALUES (?, 'Hidden franchise', ?, 'DRAFT', now(), now())
                """, series, "franchise-" + series);
        db.update("UPDATE titles SET franchise_id = ?, franchise_order = 1 WHERE id = ?", series, part);
        for (String name : List.of("Z", "A")) {
            UUID genre = UUID.randomUUID();
            db.update("INSERT INTO genres(id, name, slug) VALUES (?, ?, ?)", genre, name, name + "-" + genre);
            db.update("INSERT INTO title_genres (title_id, genre_id) VALUES (?, ?)", part, genre);
        }
        var card = read(admin, DIRECTORY + "/" + group).at("/members/items/0");
        assertThat(card.path("franchise").isMissingNode()).isTrue();
        assertThat(card.path("genres").valueStream().map(JsonNode::asString)).containsExactly("A", "Z");
        db.update("UPDATE franchises SET status = 'PUBLISHED' WHERE id = ?", series);
        assertThat(read(viewer, DIRECTORY + "/" + group).at("/members/items/0/franchise/id").asString())
                .isEqualTo(series.toString());
    }

    @Test
    void previewNeverPublishesADraftOrCreatesViewerSignalsAndWithdrawalInvalidatesArt() throws Exception {
        UUID movie = UUID.randomUUID();
        UUID asset = UUID.randomUUID();
        DatabaseFixtures.insertTitle(db, movie, "Movie", "movie-" + movie, "Draft", "DRAFT", "MOVIE",
                2026, null, null);
        UUID episode = EpisodeFixtures.addFilmEpisode(db, movie);
        DatabaseFixtures.insertAsset(db, asset, episode, "READY", 60, "vod-raw", asset.toString(), "vod-hls",
                "video-assets/" + asset + "/attempt-1/master.m3u8", null, null);
        DatabaseFixtures.readyJob(db, asset, 1);
        UUID version = art(movie, false);
        UUID group = collection("Featured", shell(), shell(), shell(), movie);
        pin(group, 1);
        hero(movie, 1);
        String preview = "/api/v1/admin/video-assets/" + asset + "/preview";
        mvc.perform(get(preview).header("Authorization", admin)).andExpect(status().isOk());
        for (String caller : List.of(viewer, admin)) {
            request(caller, chips(movie)).andExpect(status().isNotFound());
            assertThat(read(caller, DIRECTORY).at("/items/0/visibleCount").asInt()).isEqualTo(3);
            assertThat(read(caller, HERO)).isEmpty();
            assertThat(read(caller, PINS)).isEmpty();
            mvc.perform(get("/api/v1/me/recommendations").header("Authorization", caller))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.seed").isEmpty())
                    .andExpect(jsonPath("$.items").isEmpty());
        }
        for (String table : List.of("playback_progress", "watch_history")) {
            assertThat(db.queryForObject("SELECT count(*) FROM " + table + " WHERE episode_id = ?",
                    Integer.class, episode)).isZero();
        }
        assertThat(db.queryForObject("SELECT first_playable_at FROM titles WHERE id=?", Timestamp.class, movie))
                .isNull();
        DatabaseFixtures.approveHard(db, asset, adminId, 1);
        db.update("UPDATE titles SET status='PUBLISHED' WHERE id=?", movie);
        assertThat(ids(read(viewer, PINS))).containsExactly(group);
        assertThat(ids(read(viewer, chips(movie)).path("items"))).containsExactly(group);
        assertThat(read(viewer, HERO).at("/0/backdrop/variants/0/path").asString())
                .isEqualTo("/titles/" + movie + "/images/backdrop/" + version + "/w320");
        assertGrant(movie, version, true);
        db.update("UPDATE titles SET status='DRAFT' WHERE id=?", movie);
        assertGrant(movie, version, false);
        assertThat(read(viewer, HERO)).isEmpty();
        assertThat(read(viewer, PINS)).isEmpty();
        verifyNoInteractions(reads, storage);
    }

    private void assertGrant(UUID title, UUID version, boolean granted) throws Exception {
        String payload = """
                [{"ownerType":"title","ownerId":"%s","kind":"backdrop","version":"%s"}]
                """.formatted(title, version);
        mvc.perform(post("/api/v1/images/grants").contentType("application/json")
                .content(payload).header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0]").value(granted));
    }

    @Test
    void choosesImmediateSuccessorOnlyWhenPlayableAndNeverJumpsEvenIfAllOtherEpisodesAreDone() throws Exception {
        UUID series = shell();
        UUID e1 = episode(series, 1);
        UUID e2 = episode(series, 3);
        UUID e3 = episode(series, 4);
        hero(series, 1);
        action(viewer, e1, "WATCH");
        progress(e1, 0, false, 2);
        action(viewer, e1, "WATCH");
        progress(e1, 25, false, 2);
        action(viewer, e1, "RESUME");
        progress(e1, 60, false, 2);
        action(viewer, e1, "WATCH");
        progress(e1, 60, true, 2);
        action(viewer, e2, "WATCH");
        progress(e2, 10, false, 1);
        action(viewer, e2, "RESUME");
        action(admin, e1, "WATCH");
        db.update("UPDATE episodes SET status='DRAFT' WHERE id=?", e2);
        action(viewer, e1, "REPLAY");
        db.update("UPDATE episodes SET status='PUBLISHED' WHERE id=?", e2);
        db.update("SET CONSTRAINTS title_vietsub, episode_vietsub IMMEDIATE");
        DatabaseFixtures.removeAssets(db, e2);
        action(viewer, e1, "REPLAY");
        progress(e2, 30, false, 3);
        action(viewer, e1, "REPLAY");
        DatabaseFixtures.insertApproved(db, UUID.randomUUID(), e2, 60, null, adminId);
        progress(e2, 60, true, 4);
        action(viewer, e3, "WATCH");
        db.update("UPDATE episodes SET status='ARCHIVED' WHERE id=?", e3);
        action(viewer, e2, "REPLAY");
        db.update("UPDATE episodes SET status='PUBLISHED' WHERE id=?", e3);
        progress(e3, 60, true, 5);
        action(viewer, e1, "REPLAY");
        progress(e1, 0, false, 1);
        action(viewer, e3, "REPLAY");
        db.update("UPDATE episodes SET status='DRAFT' WHERE id=?", e3);
        action(viewer, e2, "REPLAY");
    }

    private void progress(UUID id, int seconds, boolean finished, long order) {
        var at = Timestamp.from(Instant.parse("2026-01-01T00:00:00Z").plusSeconds(order));
        db.update("DELETE FROM playback_progress WHERE episode_id=? AND user_id=?", id, userId);
        DatabaseFixtures.insertProgress(db, userId, id, seconds, 60, finished, at, at);
    }

    private void action(String caller, UUID id, String action) throws Exception {
        var slides = read(caller, HERO);
        assertThat(slides).hasSize(1);
        assertThat(slides.at("/0/episodeId").asString()).isEqualTo(id.toString());
        assertThat(slides.at("/0/action").asString()).isEqualTo(action);
        assertThat(slides.at("/0/backdrop").isNull()).isTrue();
    }

    @Test
    void orderedPinsAndSlidesKeepSlotsWhenTheMiddleTitleOrRowLosesVisibility() throws Exception {
        var titles = new ArrayList<UUID>();
        var rows = new ArrayList<UUID>();
        for (int i = 1; i <= 5; i++) {
            UUID title = shell();
            episode(title, 1);
            titles.add(title);
            hero(title, i);
            if (i <= 3) {
                UUID group = collection("Row " + (4 - i), shell(), title, shell(), shell());
                rows.add(group);
                pin(group, i);
            }
            assertThat(ids(read(viewer, PINS))).isEqualTo(rows);
            assertSlides(titles);
        }
        UUID middle = titles.remove(1);
        rows.remove(1);
        db.update("UPDATE titles SET status='DRAFT' WHERE id=?", middle);
        assertThat(ids(read(viewer, PINS))).isEqualTo(rows);
        assertSlides(titles);
        assertThat(db.queryForObject("SELECT count(*) FROM editorial_hero", Integer.class)).isEqualTo(5);
        assertThat(db.queryForObject("SELECT count(*) FROM editorial_pins", Integer.class)).isEqualTo(3);
    }

    private void assertSlides(List<UUID> titles) throws Exception {
        assertThat(read(viewer, HERO).valueStream().map(slide -> UUID.fromString(slide.path("titleId").asString())))
                .containsExactlyElementsOf(titles);
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void peerWithdrawalBetweenReadsChangesTheNextSnapshotIncludingTotalAndPage() throws Exception {
        UUID first = shell();
        UUID second = shell();
        UUID group = collection("Race", first, second);
        String page = DIRECTORY + "/" + group + "?size=1";
        try (var peer = Executors.newSingleThreadExecutor()) {
            JsonNode before = read(viewer, page);
            int changes = peer.submit(() -> db.update("UPDATE titles SET status='ARCHIVED' WHERE id=?", first))
                    .get(10, TimeUnit.SECONDS);
            assertThat(changes).isOne();
            JsonNode after = read(viewer, page);
            assertThat(before.at("/members/totalElements").asInt()).isEqualTo(2);
            assertThat(ids(before.at("/members/items"))).containsExactly(first);
            assertThat(after.at("/members/totalElements").asInt()).isOne();
            assertThat(ids(after.at("/members/items"))).containsExactly(second);
            request(viewer, chips(first)).andExpect(status().isNotFound());
        } finally {
            db.update("DELETE FROM editorial_members WHERE collection_id=?", group);
            db.update("DELETE FROM editorial_collections WHERE id=?", group);
            EpisodeFixtures.removeTitle(db, first);
            EpisodeFixtures.removeTitle(db, second);
            DatabaseFixtures.removeUser(db, userId);
            DatabaseFixtures.removeUser(db, adminId);
        }
    }

    @Test
    void oneCatalogStatementPlusOneUncachedSessionReadAtZeroSmallAndFiveHundredTitles() throws Exception {
        var stats = factory.unwrap(SessionFactory.class).getStatistics();
        boolean enabled = stats.isStatisticsEnabled();
        stats.setStatisticsEnabled(true);
        try {
            for (int count : List.of(0, 4, 500)) {
                var sample = fixture(count);
                // Guard the reads against a repeated full release join, independently of seed trigger work.
                db.execute("SET LOCAL statement_timeout = '15s'");
                measure(count, "directory", DIRECTORY, EditorialSql.DIRECTORY, null, 200);
                measure(count, "detail", DIRECTORY + "/" + sample.group(), EditorialSql.DETAIL, sample.group(),
                        count == 0 ? 404 : 200);
                measure(count, "chips", chips(sample.title()), EditorialSql.CHIPS, sample.title(),
                        count == 0 ? 404 : 200);
                measure(count, "pins", PINS, EditorialSql.PINS, null, 200);
                measure(count, "hero", HERO, EditorialSql.HERO, null, 200);
                db.execute("SET LOCAL statement_timeout = DEFAULT");
                if (count == 500) {
                    var pins = read(viewer, PINS);
                    assertThat(pins).hasSize(3);
                    assertThat(pins.at("/0/items")).hasSize(12);
                    assertThat(pins.at("/0/visibleCount").asInt()).isEqualTo(200);
                    assertThat(read(viewer, HERO)).hasSize(5);
                    assertThat(read(viewer, DIRECTORY + "/" + sample.group()).at("/members/items")).hasSize(20);
                }
            }
            verifyNoInteractions(reads, storage);
        } finally {
            stats.setStatisticsEnabled(enabled);
        }
    }

    private record Fixture(UUID group, UUID title) {}

    // The test transaction rolls back. Grow the same set from four to 500 approved movies.
    private Fixture fixture(int count) {
        if (count == 0) return new Fixture(UUID.randomUUID(), UUID.randomUUID());
        if (count == 4) {
            db.execute("""
                    CREATE TEMP TABLE sample ON COMMIT DROP AS
                    SELECT n, gen_random_uuid() AS title, gen_random_uuid() AS episode, gen_random_uuid() AS asset,
                           gen_random_uuid() AS poster
                    FROM generate_series(1, 500) n
                    """);
        }
        int from = count == 4 ? 1 : 5;
        db.update("""
                INSERT INTO titles(id, title, slug, description, content_type, status, created_at, updated_at)
                SELECT title, 'Movie ' || n, 'sample-' || title, 'Synopsis', 'MOVIE', 'DRAFT', now(), now()
                FROM sample WHERE n BETWEEN ? AND ?
                """, from, count);
        db.update("""
                INSERT INTO episodes(id, title_id, ordinal, status, created_at, updated_at)
                SELECT episode, title, 1, 'PUBLISHED', now(), now() FROM sample WHERE n BETWEEN ? AND ?
                """, from, count);
        db.update("""
                INSERT INTO video_assets(id, episode_id, status, duration_seconds, raw_bucket, raw_object_key,
                                         hls_bucket, hls_master_object_key, created_at, updated_at)
                SELECT asset, episode, 'READY', 60, 'fixture', asset::text, 'vod-hls',
                       'video-assets/' || asset || '/attempt-1/master.m3u8', now(), now()
                FROM sample WHERE n BETWEEN ? AND ?
                """, from, count);
        db.update("""
                INSERT INTO encoding_jobs(id, video_asset_id, status, attempt, queued_at, finished_at)
                SELECT gen_random_uuid(), asset, 'READY', 1, now(), now() FROM sample WHERE n BETWEEN ? AND ?
                """, from, count);
        db.update("INSERT INTO subtitle_sets SELECT asset, 0 FROM sample WHERE n BETWEEN ? AND ?", from, count);
        db.update("""
                INSERT INTO vietsub_history(asset_id, revision, episode_id, attempt, set_revision, status, mode,
                                             digests, reviewer, evidence)
                SELECT asset, 1, episode, '1', 0, 'APPROVED', 'HARD', '{}', ?, '{"decision":"APPROVE","mode":"HARD"}'
                FROM sample WHERE n BETWEEN ? AND ?
                """, adminId, from, count);
        db.update("""
                WITH chosen AS (
                    UPDATE video_assets SET timeline_id=gen_random_uuid() FROM sample
                    WHERE id=sample.asset AND n BETWEEN ? AND ? RETURNING video_assets.id, episode_id
                )
                UPDATE episodes e SET active_video_asset_id=c.id, activation_generation=1
                FROM chosen c WHERE e.id=c.episode_id
                """, from, count);
        db.update("""
                UPDATE titles SET status='PUBLISHED' FROM sample WHERE id = sample.title AND n BETWEEN ? AND ?
                """, from, count);
        db.update("""
                INSERT INTO title_image_sets (version, title_id, kind, is_current, published_at, selected)
                SELECT poster, title, 'poster', true, now(), ARRAY['p192'] FROM sample WHERE n BETWEEN ? AND ?
                """, from, count);
        db.update("""
                INSERT INTO title_image_variants (version, title_id, kind, variant, width, height, byte_length, sha256)
                SELECT poster, title, 'poster', 'p192', 192, 288, 1024, sha256('fixture')
                FROM sample WHERE n BETWEEN ? AND ?
                """, from, count);
        db.update("INSERT INTO editorial_hero SELECT title, n FROM sample WHERE n BETWEEN ? AND least(5, ?)",
                from, count);
        for (UUID title : db.queryForList("SELECT title FROM sample WHERE n BETWEEN ? AND least(5, ?)",
                UUID.class, from, count)) {
            art(title, false);
        }
        UUID first = db.queryForObject("SELECT title FROM sample WHERE n=1", UUID.class);
        UUID group;
        if (count == 4) {
            group = collection("Set 1");
            pin(group, 1);
        } else {
            group = db.queryForObject("SELECT collection_id FROM editorial_pins WHERE position=1", UUID.class);
            pin(collection("Set 2"), 2);
            pin(collection("Set 3"), 3);
        }
        db.update("""
                INSERT INTO editorial_members SELECT p.collection_id, s.title, 1 + (s.n - 1) % 200
                FROM sample s JOIN editorial_pins p ON p.position = 1 + (s.n - 1) / 200 WHERE s.n BETWEEN ? AND ?
                """, from, count);
        return new Fixture(group, first);
    }

    private void measure(int count, String name, String path, String sql, UUID id, int statusCode) throws Exception {
        var stats = factory.unwrap(SessionFactory.class).getStatistics();
        clearInvocations(client);
        long statements = stats.getPrepareStatementCount();
        long start = System.nanoTime();
        var result = request(viewer, path).andExpect(status().is(statusCode)).andReturn().getResponse();
        long elapsed = System.nanoTime() - start;
        long session = stats.getPrepareStatementCount() - statements;
        assertThat(session).isOne();
        var queries = mockingDetails(client).getInvocations().stream()
                .filter(call -> call.getMethod().getName().equals("sql"))
                .map(call -> call.getArgument(0, String.class)).toList();
        assertThat(queries).containsExactly(sql);
        var params = Map.of("id", id == null ? userId : id, "offset", 0, "size", 20,
                "visible", List.of("PUBLISHED"), "viewer", userId);
        var plan = new NamedParameterJdbcTemplate(db)
                .queryForList("EXPLAIN (ANALYZE, BUFFERS) " + sql, params, String.class);
        assertThat(plan).anyMatch(line -> line.contains("Execution Time:"));
        LOG.info("Editorial titles={} route={} status={} catalog={} session={} total={} bytes={} mockMvcUs={} {}",
                count, name, statusCode, queries.size(), session, session + queries.size(),
                result.getContentAsByteArray().length, elapsed / 1000, plan.getLast());
        LOG.debug("Editorial plan titles={} route={}\n{}", count, name, String.join("\n", plan));
    }
}
