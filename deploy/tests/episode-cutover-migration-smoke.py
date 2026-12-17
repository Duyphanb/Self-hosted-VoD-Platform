#!/usr/bin/env python3
"""Rehearse populated V7 through V19 upgrades as the restricted Flyway owner."""
from pathlib import Path
import subprocess
import time
import uuid

from first_availability import verify_availability


ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "backend/common/src/main/resources/db/migration"
CALLBACKS = ROOT / "deploy/flyway"
POSTGRES = "postgres:16.15-alpine@sha256:0cefaabd882e42bcb2a2f3dc56d3ce4770560ba62fd7f197f1a2e008fd5731ab"
FLYWAY = "flyway/flyway:12.10.0"


def docker(*args, data=None, check=True):
    result = subprocess.run(["docker", *args], input=data, capture_output=True, text=True, encoding="utf-8",
                            timeout=140)
    if check and result.returncode:
        raise RuntimeError(f"Docker {args[0]} exited {result.returncode}")
    return result


def verify_ledger(sql, migrate):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    migrate(15)
    migrate(15)  # Callback reapplies the same restricted grants even without pending migrations.
    assert sql("""
        SELECT bool_and(has_column_privilege(r, 'disk_domains','updated_at','UPDATE')
          AND NOT has_column_privilege(r,'disk_domains','mode','UPDATE')
          AND NOT has_table_privilege(r,'disk_domains','INSERT,DELETE,TRUNCATE'))
        FROM unnest(ARRAY['fixture_worker','fixture_backend']) r;
    """) == 't'
    backend, worker, job, attempt, session = [uuid.uuid4() for _ in range(5)]

    def invoke(role, expression):
        return sql(f"SET ROLE fixture_{role}; BEGIN; SELECT mode FROM disk_domains WHERE name='media' FOR UPDATE;"
                   f"SELECT {expression}; COMMIT;").split('\n')[-1]

    def register(role, incarnation, headroom=100):
        invoke(role, f"disk_register('{role.upper()}', '{incarnation}', 1000, {headroom})")

    def upload(key, free):
        return invoke("backend", f"disk_reserve('BACKEND','{backend}','{key}',NULL,200,{free},false)")

    def encode(size, free, final=False):
        return invoke("worker", f"disk_reserve('WORKER','{worker}','{attempt}','{job}',{size},{free},{final})")

    register("backend", backend)
    register("worker", worker, 101)
    assert upload(uuid.uuid4(), 1000) == "MISMATCH"
    worker = uuid.uuid4()
    register("worker", worker)
    assert encode(100, 199) == "SHORT"
    assert upload(uuid.uuid4(), 1000) == "SHORT"
    sql("SET ROLE fixture_owner; UPDATE disk_domains SET mode='PAUSED';")
    assert encode(100, 1000) == "PAUSED"
    assert sql("SELECT admission_hold FROM disk_ledger_holders WHERE role='WORKER';") == "f"
    sql("SET ROLE fixture_owner; UPDATE disk_domains SET mode='OPEN';")
    assert encode(100, 1000) == "GRANTED"
    assert upload(uuid.uuid4(), 900) == "SHORT"
    invoke("worker", f"disk_report('WORKER','{worker}','{attempt}',100,NULL)")
    sql("SET ROLE fixture_owner; UPDATE disk_domains SET mode='PAUSED';")
    assert encode(500, 900, True) == "GRANTED"
    assert upload(uuid.uuid4(), 900) == "PAUSED"
    sql("SET ROLE fixture_owner; UPDATE disk_domains SET mode='OPEN';")
    # R-019: without reservations, a third concurrent 200-byte upload could take free
    # below H after the encode writes its remaining 400. Only two fit with the ledger.
    assert 900 - 3 * 200 - 400 < 100
    keys = [uuid.uuid4() for _ in range(6)]
    barrier = Barrier(len(keys))

    def race(key):
        barrier.wait(timeout=15)
        return upload(key, 900)

    with ThreadPoolExecutor(max_workers=len(keys)) as pool:
        results = list(pool.map(race, keys))
    assert results.count("GRANTED") == 2 and results.count("SHORT") == 4
    assert sql("SELECT sum(reserved_bytes-materialized_bytes) FROM disk_reservations;") == "800"
    kept, forgotten = [key for key, result in zip(keys, results) if result == "GRANTED"]
    invoke("backend", f"disk_reconcile('BACKEND','{backend}',ARRAY['{kept}']::uuid[])")
    assert sql(f"SELECT count(*) FROM disk_reservations WHERE id='{forgotten}';") == '0'
    assert sql(f"SELECT count(*) FROM disk_reservations WHERE id IN ('{attempt}','{kept}');") == '2'
    for _ in range(2):
        invoke("worker", f"disk_release('WORKER','{worker}','{attempt}',false)")
    sql(f"""INSERT INTO disk_reservations VALUES ('{session}','media','UPLOAD_SESSION','SESSION',
        '{session}','{session}',20,0,now(),now());""")
    register("backend", uuid.uuid4())
    assert sql("SELECT kind FROM disk_reservations;") == "UPLOAD_SESSION"
    sql(f"""SET ROLE fixture_backend;
        DO $$ BEGIN
            PERFORM disk_reserve('BACKEND','{backend}','{kept}',NULL,200,1000,false);
            RAISE EXCEPTION 'stale holder admitted';
        EXCEPTION WHEN SQLSTATE 'P0190' THEN NULL;
        END $$;""")
    print("V15 grants, pause, R-019, concurrent admissions, reconciliation and fencing passed", flush=True)


def main():
    container = "vod-episodes-migration-" + uuid.uuid4().hex[:12]
    docker("run", "-d", "--name", container, "--network", "none", "-e", "POSTGRES_USER=fixture",
           "-e", "POSTGRES_PASSWORD=fixture-only", "-e", "POSTGRES_DB=fixture",
           "-e", "POSTGRES_INITDB_ARGS=--locale-provider=icu --icu-locale=vi", POSTGRES)

    def sql(statement):
        return docker("exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "fixture",
                      "-d", "fixture", data=statement).stdout.strip()

    def migrate(target, check=True, database="fixture"):
        return docker("run", "--rm", "--network", f"container:{container}",
                      "-v", f"{MIGRATIONS}:/flyway/sql:ro", "-v", f"{CALLBACKS}:/flyway/callbacks:ro",
                      "-e", f"FLYWAY_URL=jdbc:postgresql://localhost:5432/{database}",
                      "-e", "FLYWAY_USER=fixture_owner", "-e", "FLYWAY_PASSWORD=owner-fixture-only",
                      "-e", "FLYWAY_PLACEHOLDERS_BACKEND_ROLE=fixture_backend",
                      "-e", "FLYWAY_PLACEHOLDERS_WORKER_ROLE=fixture_worker", FLYWAY,
                      "-locations=filesystem:/flyway/sql,filesystem:/flyway/callbacks",
                      "-validateMigrationNaming=true", f"-target={target}", "migrate", check=check)

    try:
        for _ in range(60):
            ready = docker("exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "fixture", "-d", "fixture",
                           check=False)
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("PostgreSQL fixture did not start")
        sql("""
            CREATE ROLE fixture_owner LOGIN PASSWORD 'owner-fixture-only';
            CREATE ROLE fixture_backend;
            CREATE ROLE fixture_worker;
            REVOKE ALL ON DATABASE fixture FROM PUBLIC;
            GRANT CONNECT ON DATABASE fixture TO fixture_owner, fixture_backend, fixture_worker;
            ALTER SCHEMA public OWNER TO fixture_owner;
            REVOKE ALL ON SCHEMA public FROM PUBLIC;
            GRANT USAGE ON SCHEMA public TO fixture_backend, fixture_worker;
            """)
        migrate(7)
        seed(sql)
        sql("SET ROLE fixture_owner; CREATE VIEW current_episode_assets AS SELECT 1 AS forced_collision;")
        failure = migrate(8, check=False)
        failure_output = failure.stderr + failure.stdout
        assert failure.returncode and 'current_episode_assets' in failure_output, "Missing late failure"
        assert sql("SELECT to_regclass('public.episodes') IS NULL AND "
                   "(SELECT max(version) = '7' FROM flyway_schema_history);") == "t"
        assert sql("SELECT count(*) FROM "
                   "(TABLE public.video_assets EXCEPT ALL TABLE before_v8.video_assets) rows;") == "0"
        sql("SET ROLE fixture_owner; DROP VIEW current_episode_assets;")
        print("Late DDL failure rolled V8 back to V7", flush=True)

        migrate(8)
        for name in ("titles", "video_assets", "playback_progress", "watch_history", "encoding_jobs"):
            compare_rows(sql, name)
        assert sql("""
            SELECT count(*) FROM titles title LEFT JOIN episodes episode ON episode.title_id = title.id
            WHERE episode.id IS NULL OR episode.id = title.id OR NOT (
                episode.ordinal = 1 AND episode.status = 'PUBLISHED' AND title.content_type = 'MOVIE');
            """) == "0"
        assert sql("SELECT string_agg(asset_id::text, ',') FROM current_episode_assets;") == (
            "80000000-0000-0000-0000-000000000000")
        assert sql("SELECT count(*) FROM flyway_schema_history WHERE version = '8' AND success;") == "1"
        assert sql("""
            SELECT count(*) FROM pg_tables tables
            CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                               ('REFERENCES'), ('TRIGGER')) privilege(name)
            WHERE tables.schemaname = 'public' AND (
              has_table_privilege('fixture_backend', format('public.%I', tables.tablename), privilege.name) <>
                (tables.tablename <> 'flyway_schema_history'
                 AND privilege.name IN ('SELECT','INSERT','UPDATE','DELETE'))
              OR has_table_privilege('fixture_worker', format('public.%I', tables.tablename), privilege.name) <>
                (tables.tablename IN ('encoding_jobs','video_assets') AND privilege.name IN ('SELECT','UPDATE')));
            """) == "0"
        assert sql("SELECT has_table_privilege('fixture_backend','public.current_episode_assets','SELECT') "
                   "AND NOT has_table_privilege('fixture_worker','public.current_episode_assets','SELECT');") == "t"
        print("V8 bidirectional EXCEPT ALL, current READY UUID tie, history and grants passed", flush=True)
        verify_search_upgrade(sql, migrate)
        verify_typo_extension_guard(sql, migrate)
        verify_franchise_upgrade(container, sql, migrate)
        verify_library_upgrade(sql, migrate)
        verify_ratings_upgrade(sql, migrate)
        verify_custom_lists(sql, migrate)
        verify_ledger(sql, migrate)
        verify_part_roles(container, sql, migrate)
        verify_availability(container, sql, migrate, docker, verify_expected_count)
    finally:
        docker("rm", "-f", "-v", container)
        assert docker("inspect", container, check=False).returncode != 0


def verify_search_upgrade(sql, migrate):
    assert sql("""
        SELECT NOT rolsuper AND NOT has_database_privilege(rolname, current_database(), 'CREATE')
        FROM pg_roles WHERE rolname = 'fixture_owner';
        """) == "t"
    extensions = sql("SELECT extname FROM pg_extension ORDER BY extname;")
    sql("""
        CREATE TABLE before_v8.v8_titles AS
        SELECT to_jsonb(entry) - 'search_vector' AS data FROM public.titles entry;
        """)
    migrate(9)
    assert sql("SELECT count(*) FROM flyway_schema_history WHERE version = '9' AND success;") == "1"
    assert sql("SELECT extname FROM pg_extension ORDER BY extname;") == extensions
    assert sql("""
        SELECT to_regclass('public.ix_titles_search_vector') IS NULL AND NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'titles' AND column_name = 'search_vector'
        );
        """) == "t"
    assert sql("""
        WITH after_v9 AS (SELECT to_jsonb(entry) AS data FROM public.titles entry)
        SELECT count(*) FROM (
            (TABLE before_v8.v8_titles EXCEPT ALL TABLE after_v9)
            UNION ALL
            (TABLE after_v9 EXCEPT ALL TABLE before_v8.v8_titles)
        ) differences;
        """) == "0"
    assert sql("""
        SELECT count(*)
        FROM (VALUES ('title_aliases'), ('title_search_names'), ('title_search_documents')) relation(name)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) privilege(name)
        WHERE has_table_privilege('fixture_backend', relation.name, privilege.name)
          AND NOT has_table_privilege('fixture_worker', relation.name, privilege.name);
        """) == "12"
    print("V9 populated upgrade as the restricted owner, title parity, grants and unchanged extensions passed")


def verify_typo_extension_guard(sql, migrate):
    missing = migrate(10, check=False)
    assert missing.returncode and "permission denied to create extension" in missing.stdout + missing.stderr
    assert sql("SELECT count(*) FROM flyway_schema_history WHERE version = '10';") == "0"
    sql("CREATE SCHEMA wrong_schema; CREATE EXTENSION pg_trgm WITH SCHEMA wrong_schema;")
    misplaced = migrate(10, check=False)
    assert misplaced.returncode and "pg_trgm 1.6 must be installed in public" in misplaced.stdout + misplaced.stderr
    assert sql("SELECT count(*) FROM flyway_schema_history WHERE version = '10';") == "0"
    sql("DROP EXTENSION pg_trgm; DROP SCHEMA wrong_schema; CREATE EXTENSION pg_trgm WITH SCHEMA public;")
    migrate(10)
    assert sql("""
        SELECT count(*) FROM flyway_schema_history
        WHERE version = '10' AND success AND installed_by = 'fixture_owner';
        """) == "1"
    assert sql("SET ROLE fixture_backend; SELECT public.similarity('star wars', 'star wars');") == "1"
    assert sql("""
        SELECT count(*) FROM (
            (TABLE before_v8.v8_titles EXCEPT ALL SELECT to_jsonb(titles) FROM titles)
            UNION ALL
            (SELECT to_jsonb(titles) FROM titles EXCEPT ALL TABLE before_v8.v8_titles)
        ) differences;
        """) == "0"
    print("V10 rejected missing and misplaced pg_trgm, then upgraded populated V9 as the restricted owner")


def verify_franchise_upgrade(container, sql, migrate):
    # The isolated cluster has no runtime writers and retains the source roles for the restore.
    sql("""
        INSERT INTO title_search_names (id, title_id, source, name, exact_key, folded_key, compact_key, index_version)
        SELECT gen_random_uuid(), id, 'DISPLAY_TITLE', title, lower(title), lower(title), lower(title), 1
        FROM titles;
        """)
    tables = sql("""
        SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> 'flyway_schema_history' ORDER BY tablename;
        """).splitlines()

    def capture(run):
        projection = "(to_jsonb(t) - 'franchise_id' - 'franchise_order')"
        return {table: run(f"SELECT {projection} FROM public.{table} t ORDER BY 1;") for table in tables}

    before = capture(sql)
    dump = docker("exec", container, "pg_dump", "-U", "fixture", "-d", "fixture", "--encoding=UTF8").stdout
    sql("CREATE DATABASE fixture_restore;")
    docker("exec", "-i", container, "psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-U", "fixture",
           "-d", "fixture_restore", data=dump)

    def restored(statement):
        return docker("exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "fixture",
                      "-d", "fixture_restore", data=statement).stdout.strip()

    assert capture(restored) == before
    assert restored("SELECT count(*) FROM flyway_schema_history WHERE version = '10' AND success;") == "1"
    print("Restored and compared the populated V10 dump with runtime writers absent", flush=True)

    # ADR-013 D13: a forced late failure rolls V11 back to V10. The last V11 statement creates the index of
    # ux_title_search_names_franchise, so a relation of that name makes it fail after every earlier change.
    sql("SET ROLE fixture_owner; CREATE TABLE ux_title_search_names_franchise (forced_collision integer);")
    failure = migrate(11, check=False)
    failure_output = failure.stderr + failure.stdout
    assert failure.returncode and "ux_title_search_names_franchise" in failure_output, "Missing late V11 failure"
    assert sql("""
        SELECT to_regclass('public.franchises') IS NULL
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_schema = 'public' AND table_name = 'titles'
                             AND column_name IN ('franchise_id', 'franchise_order'))
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_schema = 'public' AND table_name = 'title_search_names'
                             AND column_name = 'franchise_id')
           AND NOT EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '11')
           AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '10' AND success);
        """) == "t", "A failed V11 must leave the V10 schema and history"
    assert capture(sql) == before, "A failed V11 must leave every V10 row unchanged"
    sql("SET ROLE fixture_owner; DROP TABLE ux_title_search_names_franchise;")
    print("Late DDL failure rolled V11 back to V10", flush=True)

    migrate(11)
    assert capture(sql) == before
    assert sql("SELECT count(*) FROM flyway_schema_history WHERE version = '11' AND success "
               "AND installed_by = 'fixture_owner';") == "1"
    assert sql("SELECT NOT EXISTS (SELECT 1 FROM franchises) AND NOT EXISTS "
               "(SELECT 1 FROM titles WHERE franchise_id IS NOT NULL OR franchise_order IS NOT NULL);") == "t"
    assert sql("SELECT count(*) FROM pg_constraint WHERE conname IN "
               "('ux_titles_franchise_order', 'ux_episodes_title_ordinal') "
               "AND condeferrable AND NOT condeferred;") == "2"
    assert sql("""
        SELECT bool_and(has_table_privilege('fixture_backend', 'public.franchises', privilege.name)
                        AND NOT has_table_privilege('fixture_worker', 'public.franchises', privilege.name))
        FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) privilege(name);
        """) == "t"
    print("V11 row parity, default membership, deferrable constraints and grants passed before starting writers",
          flush=True)


def verify_library_upgrade(sql, migrate):
    sql("""
        UPDATE titles SET status = 'ARCHIVED' WHERE slug = 'draft';
        INSERT INTO watchlist_items (id, user_id, title_id, created_at)
        SELECT gen_random_uuid(), users.id, titles.id, TIMESTAMPTZ '2026-12-01T12:00:00Z'
        FROM users CROSS JOIN titles WHERE users.email IN ('first@example.test', 'second@example.test');
        CREATE TABLE before_v8.v11_watchlist AS TABLE public.watchlist_items;
        SET ROLE fixture_owner;
        CREATE TABLE ix_watch_history_user_recent (forced_collision integer);
        """)
    failure = migrate(12, check=False)
    assert failure.returncode and "ix_watch_history_user_recent" in failure.stdout + failure.stderr
    assert sql("""
        SELECT to_regclass('public.library_entries') IS NULL
           AND to_regclass('public.continue_watching_hidden') IS NULL
           AND to_regclass('public.progress_generations') IS NULL
           AND to_regclass('public.ix_watch_history_user_last_watched') IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '12')
           AND NOT EXISTS (
               (TABLE watchlist_items EXCEPT TABLE before_v8.v11_watchlist)
               UNION ALL
               (TABLE before_v8.v11_watchlist EXCEPT TABLE watchlist_items)
           );
        """) == "t", "A failed V12 must leave the V11 rows, table and index"

    sql("SET ROLE fixture_owner; DROP TABLE ix_watch_history_user_recent;")
    migrate(12)
    assert sql("""
        WITH expected AS (
            SELECT user_id, title_id, 'PLANNING'::varchar AS status, created_at, created_at AS updated_at
            FROM before_v8.v11_watchlist
        )
        SELECT to_regclass('public.watchlist_items') IS NULL
           AND to_regclass('public.ix_watch_history_user_recent') IS NOT NULL
           AND (SELECT count(*) FROM library_entries) = 4
           AND NOT EXISTS (
               (TABLE expected EXCEPT TABLE library_entries)
               UNION ALL
               (TABLE library_entries EXCEPT TABLE expected)
           )
           AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '12' AND success);
        """) == "t", "The library must preserve all four entries and both timestamps"
    assert sql("""
        SELECT count(*) = 12
        FROM (VALUES ('library_entries'), ('continue_watching_hidden'), ('progress_generations')) relation(name)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) privilege(name)
        WHERE has_table_privilege('fixture_backend', relation.name, privilege.name)
          AND NOT has_table_privilege('fixture_worker', relation.name, privilege.name);
        """) == "t"
    print("V12 late failure rolled back; the populated upgrade preserved both users, visibility and tied timestamps",
          flush=True)


def verify_ratings_upgrade(sql, migrate):
    assert sql("SELECT has_database_privilege('fixture_owner', current_database(), 'TEMP')") == "f"
    sql("""
        INSERT INTO titles (id,title,slug,description,status,created_at,updated_at,content_type)
        SELECT gen_random_uuid(), 'Rating', 'score-' || i, 'Score fixture', 'PUBLISHED', now(), now(), 'MOVIE'
        FROM generate_series(1,5) i;
        INSERT INTO ratings (id,user_id,title_id,rating,created_at,updated_at)
        SELECT gen_random_uuid(), u.id, t.id, right(t.slug,1)::int, now() - interval '1 day', now()
        FROM users u CROSS JOIN titles t WHERE t.slug LIKE 'score-%'
          AND u.email IN ('first@example.test','second@example.test');
        CREATE TABLE before_v8.v12_scores AS TABLE ratings;
        SET ROLE fixture_owner;
        ALTER TABLE ratings ADD CONSTRAINT ck_ratings_rating CHECK (true);
    """)
    failure = migrate(13, check=False)
    assert failure.returncode and "ck_ratings_rating" in failure.stdout + failure.stderr
    assert sql("""
        SELECT to_regclass('public.ratings_scale_copy') IS NULL
          AND (SELECT data_type = 'integer' FROM information_schema.columns
               WHERE table_schema='public' AND table_name='ratings' AND column_name='rating')
          AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='ratings'::regclass
                      AND conname='ratings_rating_check')
          AND NOT EXISTS (TABLE before_v8.v12_scores EXCEPT TABLE ratings);
    """) == "t"
    sql("SET ROLE fixture_owner; ALTER TABLE ratings DROP CONSTRAINT ck_ratings_rating;")
    migrate(13)
    assert sql("""
        WITH expected AS (
            SELECT id,user_id,title_id,rating*2,created_at,updated_at FROM before_v8.v12_scores
        )
        SELECT to_regclass('public.ratings_scale_copy') IS NULL AND (SELECT count(*) FROM ratings)=10
          AND NOT EXISTS ((TABLE expected EXCEPT TABLE ratings) UNION ALL (TABLE ratings EXCEPT TABLE expected));
    """) == "t"
    assert sql("""
        SET ROLE fixture_owner;
        DO $$
        DECLARE score numeric;
        BEGIN
            FOREACH score IN ARRAY ARRAY[0.9,10.1] LOOP
                BEGIN
                    UPDATE ratings SET rating=score;
                    RAISE EXCEPTION 'Invalid score accepted';
                EXCEPTION WHEN check_violation THEN NULL;
                END;
            END LOOP;
        END $$;
        UPDATE ratings SET rating=1.0;
        UPDATE ratings SET rating=8.7;
        UPDATE ratings SET rating=10.0;
        WITH removed AS (DELETE FROM ratings RETURNING *)
        INSERT INTO ratings SELECT id,user_id,title_id,8.55,created_at,updated_at FROM removed;
        SELECT count(*) FROM ratings WHERE rating=8.6;
    """) == "10"
    print("V13 rollback, ten scores, keys, timestamps, bounds and numeric rounding passed", flush=True)


def verify_custom_lists(sql, migrate):
    sql("CREATE TABLE before_v8.v13_scores AS TABLE ratings;")
    sql("SET ROLE fixture_owner; CREATE TABLE ux_custom_lists_user_name (collision integer);")
    failure = migrate(14, check=False)
    assert failure.returncode and "ux_custom_lists_user_name" in failure.stdout + failure.stderr
    assert sql("""
        SELECT to_regclass('public.custom_lists') IS NULL AND to_regclass('public.custom_list_items') IS NULL;
    """) == "t"
    sql("SET ROLE fixture_owner; DROP TABLE ux_custom_lists_user_name;")
    migrate(14)
    assert sql("""
        SET ROLE fixture_owner;
        INSERT INTO custom_lists SELECT gen_random_uuid(),id,'Films',now(),now() FROM users
        WHERE email IN ('first@example.test','second@example.test');
        DO $$
        BEGIN
            INSERT INTO custom_lists SELECT gen_random_uuid(),user_id,'FILMS',now(),now() FROM custom_lists;
            RAISE EXCEPTION 'Duplicate list accepted';
        EXCEPTION WHEN unique_violation THEN NULL;
        END $$;
        SELECT count(*)=2 AND has_table_privilege('fixture_backend','custom_lists','INSERT')
            AND has_table_privilege('fixture_backend','custom_list_items','DELETE')
            AND NOT has_table_privilege('fixture_worker','custom_lists','SELECT')
            AND NOT has_table_privilege('fixture_worker','custom_list_items','SELECT')
        FROM custom_lists;
    """) == "t"
    assert sql("""
        SELECT (SELECT count(*) FROM flyway_schema_history WHERE version IN ('13', '14') AND success) = 2
          AND NOT EXISTS ((TABLE before_v8.v13_scores EXCEPT ALL TABLE ratings)
                         UNION ALL (TABLE ratings EXCEPT ALL TABLE before_v8.v13_scores));
    """) == "t"
    print("V14 preserved all migrated V13 ratings, including keys and timestamps", flush=True)
    print("V14 rolled back on collision and enforced case-insensitive per-viewer uniqueness", flush=True)


def verify_expected_count(container, sql, migrate, copy):
    tables = sql("""SELECT tablename FROM pg_tables WHERE schemaname = 'public'
                    AND tablename <> 'flyway_schema_history' ORDER BY 1;""").splitlines()
    rows = " UNION ALL ".join(
        f"SELECT '{table}', to_jsonb(t) - 'expected_episode_count' FROM public.{table} t" for table in tables
    ) + " ORDER BY 1, 2;"
    indexes = "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1;"
    before = sql(rows)
    previous_indexes = sql(indexes)
    dump = docker("exec", container, "pg_dump", "-U", "fixture", "-d", "fixture", "--encoding=UTF8").stdout
    sql("CREATE DATABASE restore_v18;")
    copy("restore_v18", dump)
    previous = """
        SELECT (SELECT max(version::int) FROM flyway_schema_history WHERE success AND version IS NOT NULL) = 18
           AND NOT EXISTS (SELECT FROM information_schema.columns WHERE table_name = 'titles'
                           AND column_name = 'expected_episode_count');
        """
    assert copy("restore_v18", previous) == "t" and copy("restore_v18", rows) == before
    sql("ALTER TABLE titles ADD CONSTRAINT ck_titles_expected_episode_count CHECK (true);")
    failure = migrate(19, check=False)
    assert failure.returncode and "ck_titles_expected_episode_count" in failure.stdout + failure.stderr
    assert sql(previous) == "t" and sql(rows) == before
    sql("ALTER TABLE titles DROP CONSTRAINT ck_titles_expected_episode_count;")
    migrate(19)
    assert sql(rows) == before and sql(indexes) == previous_indexes
    assert sql("""
        SELECT NOT EXISTS (SELECT FROM titles WHERE expected_episode_count IS NOT NULL)
           AND (SELECT count(*) FROM pg_constraint WHERE convalidated AND conname IN
                ('ck_titles_expected_episode_count', 'ck_titles_franchise_role')) = 2
           AND (SELECT count(*) FROM information_schema.columns WHERE table_name = 'titles'
                AND column_name IN ('expected_episode_count','franchise_role') AND is_nullable = 'YES'
                AND column_default IS NULL
                AND has_column_privilege('fixture_backend','titles',column_name,'UPDATE')
                AND NOT has_column_privilege('fixture_worker','titles',column_name,'SELECT,UPDATE')) = 2;
        """) == "t"
    sql("""
        BEGIN;
        DO $$ BEGIN
            BEGIN
                UPDATE titles SET expected_episode_count = 1 WHERE content_type = 'MOVIE';
                RAISE EXCEPTION 'MOVIE accepted a count';
            EXCEPTION WHEN check_violation THEN NULL; END;
            BEGIN
                UPDATE titles SET expected_episode_count = 0 WHERE content_type <> 'MOVIE';
                RAISE EXCEPTION 'series accepted zero';
            EXCEPTION WHEN check_violation THEN NULL; END;
        END $$;
        ROLLBACK;
        """)
    print("PASS V18 restore, V19 forced rollback, populated rows, indexes, metadata checks and grants", flush=True)


def verify_part_roles(container, sql, migrate):
    sql("""
        INSERT INTO franchises (id, name, slug, status, created_at, updated_at)
        VALUES (gen_random_uuid(), 'Legacy', 'legacy', 'ARCHIVED', now(), now());
        UPDATE titles SET franchise_id = (SELECT id FROM franchises WHERE slug = 'legacy'), franchise_order = 7
        WHERE slug = 'title';
        """)
    tables = sql("""SELECT tablename FROM pg_tables WHERE schemaname = 'public'
                    AND tablename <> 'flyway_schema_history' ORDER BY 1;""").splitlines()
    rows = " UNION ALL ".join(
        f"SELECT '{table}', to_jsonb(t) - 'franchise_role' FROM public.{table} t" for table in tables
    ) + " ORDER BY 1, 2;"
    indexes = "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1;"
    before = sql(rows)
    old_indexes = sql(indexes)
    assert sql("SELECT count(*) FROM titles WHERE franchise_order = 7;") == "1"
    dump = docker("exec", container, "pg_dump", "-U", "fixture", "-d", "fixture", "--encoding=UTF8").stdout
    sql("CREATE DATABASE restore_v15;")
    docker("exec", "-i", container, "psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-U", "fixture",
           "-d", "restore_v15", data=dump)

    def restored(statement):
        return docker("exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "fixture",
                      "-d", "restore_v15", data=statement).stdout.strip()

    previous = """
        SELECT (SELECT max(version::int) FROM flyway_schema_history WHERE success AND version IS NOT NULL) = 15
           AND NOT EXISTS (SELECT FROM information_schema.columns WHERE table_name = 'titles'
                           AND column_name = 'franchise_role');
        """
    assert restored(previous) == "t", "V15 version or column mismatch after restore"
    restored_rows = restored(rows)
    assert restored_rows == before, {row.split("|")[0] for row in
                                     set(restored_rows.splitlines()) ^ set(before.splitlines())}
    # pg_dump can move the text[] cast of the in-flight predicate onto each varchar element.
    # Accept only those two representations of exactly the same three statuses on restore.
    statuses = ("UPLOADED", "QUEUED", "PROCESSING")
    array_cast = "(ARRAY[" + ", ".join(f"'{s}'::character varying" for s in statuses) + "])::text[]"
    item_cast = "ARRAY[" + ", ".join(f"('{s}'::character varying)::text" for s in statuses) + "]"
    assert restored(indexes).replace(item_cast, array_cast) == old_indexes.replace(item_cast, array_cast)
    sql("ALTER TABLE titles ADD CONSTRAINT ck_titles_franchise_role CHECK (true);")
    failure = migrate(16, check=False)
    assert failure.returncode and "ck_titles_franchise_role" in failure.stdout + failure.stderr
    assert sql(previous) == "t" and sql(rows) == before
    sql("ALTER TABLE titles DROP CONSTRAINT ck_titles_franchise_role;")
    migrate(16)
    assert sql(rows) == before and sql(indexes) == old_indexes
    assert sql("""
        SELECT EXISTS (SELECT FROM flyway_schema_history WHERE version = '16' AND success
                       AND installed_by = 'fixture_owner')
           AND NOT EXISTS (SELECT FROM titles WHERE franchise_role IS NOT NULL)
           AND EXISTS (SELECT FROM information_schema.columns WHERE table_name = 'titles'
                       AND column_name = 'franchise_role' AND character_maximum_length = 16
                       AND is_nullable = 'YES' AND column_default IS NULL)
           AND EXISTS (SELECT FROM pg_constraint WHERE conname = 'ck_titles_franchise_role' AND convalidated)
           AND has_column_privilege('fixture_backend', 'titles', 'franchise_role', 'UPDATE')
           AND NOT has_column_privilege('fixture_worker', 'titles', 'franchise_role', 'UPDATE')
           AND NOT has_column_privilege('fixture_worker', 'titles', 'franchise_role', 'SELECT');
        """) == "t"
    sql("""
        SET ROLE fixture_backend;
        DO $$
        BEGIN
            BEGIN
                UPDATE titles SET franchise_role = 'MAIN' WHERE franchise_id IS NULL;
                RAISE EXCEPTION 'role without membership accepted';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
            BEGIN
                UPDATE titles SET franchise_role = 'OTHER' WHERE franchise_order = 7;
                RAISE EXCEPTION 'unsupported role accepted';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
            UPDATE titles SET franchise_role = 'SIDE_STORY' WHERE franchise_order = 7;
        END $$;
        """)
    assert sql("SELECT franchise_role FROM titles WHERE franchise_order = 7;") == "SIDE_STORY"
    print("V15 restore, V16 rollback, populated row and index parity, role checks and grants passed", flush=True)

    # V17 must roll back the nullable column too if its constraint cannot be installed.
    previous = """
        SELECT NOT EXISTS (SELECT FROM information_schema.columns WHERE table_name = 'video_assets'
                           AND column_name = 'source_streams')
           AND NOT EXISTS (SELECT FROM flyway_schema_history WHERE version = '17')
           AND EXISTS (SELECT FROM flyway_schema_history WHERE version = '16' AND success);
        """
    assets = "SELECT md5(string_agg((to_jsonb(a) - 'source_streams')::text, ',' ORDER BY id)) FROM video_assets a;"
    original = sql(assets)
    backup = docker("exec", container, "pg_dump", "-U", "fixture", "-d", "fixture", "--encoding=UTF8").stdout
    sql("ALTER TABLE video_assets ADD CONSTRAINT ck_video_assets_source_streams CHECK (true);")
    failure = migrate(17, check=False)
    assert failure.returncode and "ck_video_assets_source_streams" in failure.stdout + failure.stderr
    assert sql(previous) == "t" and sql(assets) == original
    sql("ALTER TABLE video_assets DROP CONSTRAINT ck_video_assets_source_streams;")
    migrate(17)
    assert sql(assets) == original and original
    assert sql("""
        SELECT EXISTS (SELECT FROM flyway_schema_history WHERE version = '17' AND success
                       AND installed_by = 'fixture_owner')
           AND NOT EXISTS (SELECT FROM video_assets WHERE source_streams IS NOT NULL)
           AND has_column_privilege('fixture_backend', 'video_assets', 'source_streams', 'SELECT')
           AND has_column_privilege('fixture_worker', 'video_assets', 'source_streams', 'UPDATE');
        """) == "t"
    sql("""
        SET ROLE fixture_worker;
        UPDATE video_assets SET source_streams = (SELECT jsonb_agg(i) FROM generate_series(1,32) i);
        DO $$ BEGIN
            BEGIN
                UPDATE video_assets SET source_streams = source_streams || '[33]'::jsonb;
                RAISE EXCEPTION '33 streams accepted';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
            BEGIN
                UPDATE video_assets SET source_streams = '{}'::jsonb;
                RAISE EXCEPTION 'non-array report accepted';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
        END $$;
        """)
    sql("CREATE DATABASE restore_v16;")
    docker("exec", "-i", container, "psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-U", "fixture",
           "-d", "restore_v16", data=backup)
    check = docker("exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "fixture",
                   "-d", "restore_v16", data=previous + assets)
    assert check.stdout.splitlines() == ["t", original]
    print("V16 restore, V17 rollback, populated upgrade, grants and stream cap passed", flush=True)


def compare_rows(sql, name):
    expression = "to_jsonb(entry)"
    source = f"public.{name} entry"
    if name == "titles":
        expression += " - 'content_type' - 'part_label'"
    if name in ("video_assets", "playback_progress", "watch_history"):
        expression = "(to_jsonb(entry) - 'episode_id') || jsonb_build_object('movie_id', episode.title_id)"
        source += " JOIN episodes episode ON episode.id = entry.episode_id"
    difference = sql(f"""
        WITH before_rows AS (SELECT to_jsonb(entry) AS data FROM before_v8.{name} entry),
             after_rows AS (SELECT {expression} AS data FROM {source})
        SELECT count(*) FROM (
          (TABLE before_rows EXCEPT ALL TABLE after_rows)
          UNION ALL
          (TABLE after_rows EXCEPT ALL TABLE before_rows)
        ) differences;
        """)
    assert difference == "0", f"{name} differs after re-key"


def seed(sql):
    sql(r"""
        SELECT gen_random_uuid() AS first_user, gen_random_uuid() AS second_user,
               gen_random_uuid() AS title, gen_random_uuid() AS draft, gen_random_uuid() AS queued \gset
        INSERT INTO users (id,email,password_hash,display_name,status,created_at,updated_at)
        VALUES (:'first_user','first@example.test','placeholder','First','ACTIVE',now(),now()),
               (:'second_user','second@example.test','placeholder','Second','ACTIVE',now(),now());
        INSERT INTO titles (id,title,slug,description,status,created_at,updated_at)
        VALUES (:'title','Title','title','Published fixture','PUBLISHED',now(),now()),
               (:'draft','Draft','draft','Hidden fixture','DRAFT',now(),now());
        INSERT INTO video_assets (id,movie_id,raw_bucket,raw_object_key,hls_bucket,hls_master_object_key,status,
                                  duration_seconds,created_at,updated_at)
        VALUES ('7fffffff-ffff-ffff-ffff-ffffffffffff',:'title','vod-raw','older.mp4','vod-hls',
                'video-assets/7fffffff-ffff-ffff-ffff-ffffffffffff/attempt-1/master.m3u8','READY',120,now(),now()),
               ('80000000-0000-0000-0000-000000000000',:'title','vod-raw','current.mp4','vod-hls',
                'video-assets/80000000-0000-0000-0000-000000000000/attempt-2/master.m3u8','READY',120,now(),now()),
               (:'queued',:'title','vod-raw','queued.mp4',NULL,NULL,'QUEUED',NULL,now(),now()),
               (gen_random_uuid(),:'draft','vod-raw','failed.mp4',NULL,NULL,'FAILED',NULL,now(),now());
        INSERT INTO encoding_jobs (id,video_asset_id,status,attempt,queued_at,published_at)
        VALUES (gen_random_uuid(),:'queued','QUEUED',1,now(),NULL),
               (gen_random_uuid(),'80000000-0000-0000-0000-000000000000','READY',1,now(),now());
        INSERT INTO playback_progress
             (user_id,movie_id,current_seconds,duration_seconds,finished,last_played_at,created_at,updated_at)
        VALUES (:'first_user',:'title',108,120,true,now(),now(),now()),
               (:'second_user',:'title',24,120,false,now(),now(),now());
        INSERT INTO watch_history (id,user_id,movie_id,started_at,last_watched_at,completed_at)
        VALUES (gen_random_uuid(),:'first_user',:'title',now(),now(),now()),
               (gen_random_uuid(),:'second_user',:'title',now(),now(),NULL);
        CREATE SCHEMA before_v8;
        CREATE TABLE before_v8.titles AS TABLE public.titles;
        CREATE TABLE before_v8.video_assets AS TABLE public.video_assets;
        CREATE TABLE before_v8.encoding_jobs AS TABLE public.encoding_jobs;
        CREATE TABLE before_v8.playback_progress AS TABLE public.playback_progress;
        CREATE TABLE before_v8.watch_history AS TABLE public.watch_history;
        """)


if __name__ == "__main__":
    main()
