"""P24a PostgreSQL 16 rehearsal. Called only on episode-cutover's disposable cluster."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
import subprocess
import time
import uuid


ROOT = Path(__file__).resolve().parents[2]
SIGNATURE = "public.finish_ready(uuid,uuid,integer,text,text,integer,integer,integer,text,integer,jsonb)"
BACKEND = "SET ROLE fixture_backend; "
WORKER = "SET ROLE fixture_worker; "
OWNER = "SET ROLE fixture_owner; "


def deny(sql, role, command, state="42501"):
    sql(f"""{role} DO $$ BEGIN
        {command.rstrip(";")};
        RAISE EXCEPTION 'forbidden operation succeeded';
    EXCEPTION WHEN SQLSTATE '{state}' THEN NULL;
    END $$;""")


@contextmanager
def held(container, command, rollback=False):
    """Leave the first transaction open until the second session has reached the expected blocker."""
    with subprocess.Popen(["docker", "exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                           "-U", "fixture", "-d", "fixture"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, encoding="utf-8") as session:
        session.stdin.write("BEGIN; SET LOCAL idle_in_transaction_session_timeout='45s'; "
                            "SELECT pg_backend_pid();\n" + command + "\n\\echo held\n")
        session.stdin.flush()
        pid = int(session.stdout.readline())
        for line in session.stdout:
            if line.strip() == "held":
                break
        else:
            raise AssertionError(session.stderr.read())
        try:
            yield pid
        finally:
            session.stdin.write("ROLLBACK;\n" if rollback else "COMMIT;\n")
            session.stdin.close()
            assert session.wait(timeout=10) == 0, session.stderr.read()


def overlap(container, sql, first, second, rollback=False, probe=None):
    with ThreadPoolExecutor(max_workers=1) as pool:
        with held(container, first, rollback) as pid:
            result = pool.submit(sql, "SET statement_timeout='25s'; " + second)
            deadline = time.monotonic() + 15
            while sql(f"SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted "
                      f"AND {pid} = ANY(pg_blocking_pids(pid)));") != "t":
                assert not result.done() and time.monotonic() < deadline, "expected a blocked writer"
            if probe:
                probe()
        return result.result(timeout=25)


def seed(sql, title_status="DRAFT", episode_status="PUBLISHED", parent=None, ordinal=1, state="PROCESSING"):
    title = parent or uuid.uuid4()
    episode, asset, job = [uuid.uuid4() for _ in range(3)]
    create = "" if parent else f"""
        INSERT INTO titles(id,title,slug,description,status,created_at,updated_at,content_type)
        VALUES ('{title}','P24a','{title}','fixture','{title_status}',now(),now(),'TV_SEASON');
        """
    sql(BACKEND + create + f"""
        INSERT INTO episodes(id,title_id,ordinal,status,created_at,updated_at)
        VALUES ('{episode}','{title}',{ordinal},'{episode_status}',now(),now());
        INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at)
        VALUES ('{asset}','{episode}','vod-raw','{asset}.mp4','{state}',now(),now());
        INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
        VALUES ('{job}','{asset}','{state}',1,now());
        """)
    return title, episode, asset, job


def ready(ids, attempt=1):
    _, _, asset, job = ids
    return f"""SELECT outcome FROM public.finish_ready('{asset}','{job}',{attempt},'vod-hls',
        'video-assets/{asset}/attempt-{attempt}/master.m3u8',60,640,360,'h264',NULL,'[]');"""


def publish(ids, episode=False):
    title, member, _, _ = ids
    target = f"episodes SET status='PUBLISHED' WHERE id='{member}'" if episode else (
        f"titles SET status='PUBLISHED' WHERE id='{title}'")
    advisory = "" if episode else "SELECT pg_advisory_xact_lock(261);"
    return BACKEND + f"""BEGIN; {advisory}
        SELECT id FROM titles WHERE id='{title}' FOR NO KEY UPDATE;
        UPDATE {target}; COMMIT;"""


def markers(title):
    return f"""SELECT t.first_playable_at,t.first_playable_source,e.id,e.first_playable_at,
        e.first_playable_kind,e.first_playable_group_id
        FROM titles t JOIN episodes e ON e.title_id=t.id WHERE t.id='{title}' ORDER BY e.id;"""


def assert_launch(sql, title, expected=1):
    assert sql(f"""SELECT count(*) FROM titles t JOIN episodes e ON t.id=e.title_id
        JOIN current_episode_assets a ON a.episode_id=e.id
        WHERE t.id='{title}' AND t.first_playable_at=e.first_playable_at AND t.first_playable_source='LIVE'
          AND e.first_playable_kind='LAUNCH' AND e.first_playable_group_id IS NULL;""") == str(expected)


def races(container, sql, activation=False):
    for episode in (False, True):
        for media_first in (False, True):
            for rollback in (False, True):
                ids = seed(sql, "PUBLISHED", "DRAFT") if episode else seed(sql)
                title, member, asset, _ = ids
                media = WORKER + ready(ids)
                if activation:
                    candidate(sql, ids)
                    media = activate(ids)
                first, second = media, publish(ids, episode)
                if not media_first:
                    first, second = second, first

                def probe():
                    # Even while the loser is blocked, the winner's updates must be invisible.
                    assert sql(f"SELECT first_playable_at IS NULL FROM titles WHERE id='{title}';") == "t"
                    if not media_first:
                        # A waiting READY/activation holds no asset or job locks.
                        sql(BACKEND + f"SELECT id FROM video_assets WHERE id='{asset}' FOR UPDATE NOWAIT;"
                            f"SELECT id FROM encoding_jobs WHERE video_asset_id='{asset}' FOR UPDATE NOWAIT;")
                    else:
                        sql(BACKEND + "BEGIN; SELECT pg_advisory_xact_lock(261); COMMIT;" if episode else
                            BACKEND + f"SELECT id FROM titles WHERE id='{title}' FOR KEY SHARE NOWAIT;")

                held_sql = first.replace("BEGIN;", "").replace("COMMIT;", "")
                overlap(container, sql, held_sql, second, rollback, probe)
                if rollback:
                    assert sql(f"""SELECT t.first_playable_at IS NULL AND e.first_playable_at IS NULL
                        FROM episodes e JOIN titles t ON t.id=e.title_id WHERE e.id='{member}';""") == "t"
                    sql(first)
                assert_launch(sql, title)
                if activation:
                    assert sql(activate(ids)).splitlines()[-1] == "0"  # stale expected generation
                    assert sql(f"SELECT activation_generation FROM episodes WHERE id='{member}'") == "1"
                else:
                    before = sql(markers(title))
                    assert sql(media) == "COMPLETED" and sql(markers(title)) == before


def verify_attempts(sql):
    ids = seed(sql, "PUBLISHED")
    title, episode, asset, job = ids
    assert sql(WORKER + ready(ids, 2)) == "UNRESOLVED"
    assert sql(WORKER + ready((*ids[:3], uuid.uuid4()))) == "UNRESOLVED"
    deny(sql, WORKER, "PERFORM " + ready(ids).removeprefix("SELECT ").replace(
        f"video-assets/{asset}", f"video-assets/{uuid.uuid4()}"), "22023")
    sql(BACKEND + f"""INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
        VALUES (gen_random_uuid(),'{asset}','PROCESSING',2,now());""")
    assert sql(WORKER + ready(ids)) == "LOST"
    assert sql(f"SELECT first_playable_at IS NULL FROM episodes WHERE id='{episode}'") == "t"
    current = sql(f"SELECT id FROM encoding_jobs WHERE video_asset_id='{asset}' AND attempt=2;")
    finish = ready((*ids[:3], current), 2)
    # Late failure after the parent update must undo both READY rows and both markers.
    sql(OWNER + f"""ALTER TABLE episodes ADD CONSTRAINT reject_stamp
        CHECK (id <> '{episode}' OR first_playable_at IS NULL);""")
    deny(sql, WORKER, "PERFORM " + finish.removeprefix("SELECT "), "23514")
    assert sql(f"""SELECT t.first_playable_at IS NULL AND e.first_playable_at IS NULL AND
        a.status='PROCESSING' AND j.status='PROCESSING' AND a.hls_bucket IS NULL
        FROM titles t JOIN episodes e ON t.id=e.title_id JOIN video_assets a ON e.id=a.episode_id
        JOIN encoding_jobs j ON j.video_asset_id=a.id WHERE j.id='{current}';""") == "t"
    sql(OWNER + "ALTER TABLE episodes DROP CONSTRAINT reject_stamp;")
    assert sql(WORKER + finish) == "COMPLETED"
    assert_launch(sql, title)
    before = sql(markers(title))
    assert sql(WORKER + ready(ids)) == "LOST"
    assert sql(WORKER + finish.replace("'vod-hls'", "'other'")) == "LOST"
    assert sql(markers(title)) == before
    deny(sql, WORKER, f"UPDATE video_assets SET status='FAILED' WHERE id='{asset}'")
    deny(sql, WORKER, f"UPDATE encoding_jobs SET finished_at=now() WHERE id='{current}'")
    deny(sql, BACKEND, f"UPDATE episodes SET first_playable_group_id=gen_random_uuid() WHERE id='{episode}'", "23514")
    deny(sql, BACKEND, f"UPDATE titles SET first_playable_source=NULL WHERE id='{title}'", "23514")


def verify_groups(sql):
    first = seed(sql)
    title, episode, _, _ = first
    second = seed(sql, parent=title, ordinal=2)
    hidden = seed(sql, parent=title, ordinal=3, episode_status="DRAFT")
    pending = seed(sql, parent=title, ordinal=4)
    for ids in (first, second, hidden):
        assert sql(WORKER + ready(ids)) == "COMPLETED"
    sql(publish(first))
    assert_launch(sql, title, 2)
    launch = sql(markers(title))
    assert sql(f"SELECT count(first_playable_at) FROM episodes WHERE title_id='{title}'") == "2"
    sql(BACKEND + f"UPDATE titles SET status='ARCHIVED' WHERE id='{title}';")
    sql(publish(hidden, True))
    assert sql(WORKER + ready(pending)) == "COMPLETED"
    assert sql(markers(title)) == launch
    sql(publish(first))
    later = seed(sql, parent=title, ordinal=5)
    assert sql(WORKER + ready(later)) == "COMPLETED"
    assert sql(f"""SELECT count(*),count(DISTINCT first_playable_group_id),
            count(DISTINCT (first_playable_at,first_playable_group_id))
        FROM episodes WHERE title_id='{title}' AND first_playable_kind='UPDATE'""") == "3|2|2"
    before = sql(markers(title))
    sql(BACKEND + f"""UPDATE episodes SET name='edited',status='ARCHIVED' WHERE id='{episode}';
        UPDATE titles SET description='changed',status='DRAFT' WHERE id='{title}';""")
    sql(publish(first, True))
    sql(publish(first))
    replacement, job = uuid.uuid4(), uuid.uuid4()
    sql(BACKEND + f"""INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at)
        VALUES ('{replacement}','{episode}','vod-raw','{replacement}','PROCESSING',now(),now());
        INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
        VALUES ('{job}','{replacement}','PROCESSING',1,now());""")
    assert sql(WORKER + ready((title, episode, replacement, job))) == "COMPLETED"
    assert sql(f"SELECT asset_id FROM current_episode_assets WHERE episode_id='{episode}'") == str(replacement)
    assert sql(markers(title)) == before
    # Retry the same asset with a new attempt and verify both FAILED and READY keep the original markers.
    sql(BACKEND + f"""UPDATE video_assets SET status='QUEUED' WHERE id='{replacement}';
        INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
        VALUES (gen_random_uuid(),'{replacement}','QUEUED',2,now());""")
    sql(WORKER + f"""BEGIN;
        UPDATE video_assets SET status='FAILED' WHERE id='{replacement}';
        UPDATE encoding_jobs SET status='FAILED' WHERE video_asset_id='{replacement}' AND attempt=2;
        COMMIT;""")
    assert sql(markers(title)) == before
    retry = uuid.uuid4()
    sql(BACKEND + f"""UPDATE video_assets SET status='QUEUED' WHERE id='{replacement}';
        INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
        VALUES ('{retry}','{replacement}','QUEUED',3,now());""")
    sql(WORKER + f"""BEGIN;
        UPDATE video_assets SET status='PROCESSING' WHERE id='{replacement}';
        UPDATE encoding_jobs SET status='PROCESSING' WHERE id='{retry}'; COMMIT;""")
    assert sql(WORKER + ready((title, episode, replacement, retry), 3)) == "COMPLETED"
    assert sql(markers(title)) == before
    return title


def verify_lock_graph(container, sql):
    ids = seed(sql, "PUBLISHED")
    title, episode, asset, job = ids
    other = seed(sql, parent=title, ordinal=2)
    # An upload/retry holds the episode before either media row. READY waits there with the title held.
    upload = BACKEND + f"SELECT id FROM episodes WHERE id='{episode}' FOR NO KEY UPDATE;"

    def check_order():
        deny(sql, BACKEND, f"PERFORM id FROM titles WHERE id='{title}' FOR NO KEY UPDATE NOWAIT", "55P03")
        sql(BACKEND + f"""BEGIN;
            SELECT id FROM video_assets WHERE id='{asset}' FOR UPDATE NOWAIT;
            SELECT id FROM encoding_jobs WHERE id='{job}' FOR UPDATE NOWAIT;
            SELECT id FROM episodes WHERE id='{episode}' FOR KEY SHARE NOWAIT;
            ROLLBACK;""")

    assert overlap(container, sql, upload, WORKER + ready(ids), probe=check_order) == "COMPLETED"
    # A new upload on a different episode needs no title lock. Include its real FK writes.
    upload_episode = uuid.uuid4()
    upload_asset = uuid.uuid4()
    sql(BACKEND + f"""INSERT INTO episodes(id,title_id,ordinal,status,created_at,updated_at)
        VALUES ('{upload_episode}','{title}',10,'DRAFT',now(),now());""")
    # Hold a real READY through independent progress, D4 reporting and a blocked catalog reorder.
    def progress_and_ledger():
        sql(BACKEND + f"""BEGIN; SET LOCAL lock_timeout='1s';
            SELECT id FROM episodes WHERE id='{upload_episode}' FOR NO KEY UPDATE;
            INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at)
            VALUES ('{upload_asset}','{upload_episode}','vod-raw','{upload_asset}','QUEUED',now(),now());
            INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
            VALUES (gen_random_uuid(),'{upload_asset}','QUEUED',1,now()); COMMIT;""")
        assert sql(BACKEND + f"""SET lock_timeout='1s';
            INSERT INTO playback_progress(user_id,episode_id,current_seconds,duration_seconds,finished,
                                          last_played_at,created_at,updated_at)
            SELECT id,episode_id,5,duration_seconds,false,now(),now(),now() FROM users, current_episode_assets
            WHERE episode_id='{episode}' LIMIT 1 RETURNING current_seconds;""") == "5"
        sql(WORKER + """BEGIN; SET LOCAL lock_timeout='1s';
            SELECT mode FROM disk_domains WHERE name='media' FOR UPDATE;
            SELECT disk_reconcile('WORKER',incarnation,ARRAY[]::uuid[]) FROM disk_ledger_holders
            WHERE role='WORKER'; COMMIT;""")
        deny(sql, BACKEND, f"PERFORM id FROM video_assets WHERE id='{other[2]}' FOR UPDATE NOWAIT", "55P03")
        # FK insert on the same asset cannot pass READY's FOR UPDATE fence.
        deny(sql, BACKEND, f"""SET LOCAL lock_timeout='300ms';
            INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
            VALUES (gen_random_uuid(),'{other[2]}','QUEUED',2,now())""", "55P03")

    reorder = BACKEND + f"""BEGIN; SELECT id FROM titles WHERE id='{title}' FOR NO KEY UPDATE;
        SET CONSTRAINTS ux_episodes_title_ordinal DEFERRED;
        UPDATE episodes SET ordinal=3-ordinal WHERE title_id='{title}' AND ordinal<=2; COMMIT;"""
    overlap(container, sql, WORKER + ready(other), reorder, probe=progress_and_ledger)
    assert sql(f"SELECT ordinal FROM episodes WHERE id='{episode}'") == "2"
    # Inverse direction: an open progress FK key-share permits READY; a reorder blocks it at the title.
    third = seed(sql, parent=title, ordinal=3)
    with held(container, BACKEND + f"SELECT id FROM episodes WHERE id='{third[1]}' FOR KEY SHARE;"):
        assert sql(WORKER + "SET lock_timeout='1s';" + ready(third)) == "COMPLETED"
    fourth = seed(sql, parent=title, ordinal=4)
    overlap(container, sql, BACKEND + f"SELECT id FROM titles WHERE id='{title}' FOR NO KEY UPDATE;"
            f"UPDATE episodes SET ordinal=5 WHERE id='{fourth[1]}';", WORKER + ready(fourth))
    assert sql(f"SELECT count(first_playable_at) FROM episodes WHERE title_id='{title}'") == "4"


def verify_availability(container, sql, migrate, docker, verify_expected_count):
    def copy(database, command):
        return docker("exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                      "-U", "fixture", "-d", database, data=command).stdout.strip()

    old = seed(sql, "PUBLISHED", state="READY")
    hidden = seed(sql, "ARCHIVED", state="READY")
    unready = seed(sql, "PUBLISHED", state="FAILED")
    draft = seed(sql, "PUBLISHED", "DRAFT", state="READY")
    sql("ALTER ROLE fixture_backend LOGIN; ALTER ROLE fixture_worker LOGIN;")
    # Fixture writers are stopped. Prove the DDL interlock refuses a remaining session before backup.
    with held(container, BACKEND + "SELECT id FROM titles LIMIT 1 FOR NO KEY UPDATE;"):
        blocked = migrate(18, check=False)
        assert blocked.returncode and "could not obtain lock" in blocked.stdout + blocked.stderr
    # Fence both runtime logins, including reconnection. Superuser SET ROLE below simulates each writer.
    sql("ALTER ROLE fixture_backend NOLOGIN; ALTER ROLE fixture_worker NOLOGIN;")
    assert sql("""SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
               AND usename IN ('fixture_backend','fixture_worker');""") == "0"
    for role in ("fixture_worker", "fixture_backend"):
        refused = docker("exec", container, "psql", "-XqAt", "-U", role, "-d", "fixture", "-c",
                         "SELECT 1", check=False)
        assert refused.returncode and "not permitted to log in" in refused.stderr
    backup = docker("exec", container, "pg_dump", "-U", "fixture", "-d", "fixture", "--encoding=UTF8").stdout
    sql("CREATE DATABASE restore_v17;")
    copy("restore_v17", backup)
    previous = """SELECT max(version::int)=17 AND to_regprocedure('public.record_first_playable()') IS NULL
        AND has_table_privilege('fixture_worker','video_assets','UPDATE')
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='titles'::regclass AND attname='first_playable_at')
        FROM flyway_schema_history WHERE success;"""
    assert copy("restore_v17", previous) == "t"
    sql(OWNER + "CREATE FUNCTION guard_encoding_transition() RETURNS trigger LANGUAGE plpgsql AS "
        "$$ BEGIN RETURN NEW; END $$;")
    failure = migrate(18, check=False)
    assert failure.returncode and "guard_encoding_transition" in failure.stdout + failure.stderr
    assert sql(previous) == "t" and copy("restore_v17", previous) == "t"
    sql(OWNER + "DROP FUNCTION guard_encoding_transition();")
    migrate(18)
    # Even a previous column grant or PUBLIC execute must be reset on a callback-only run.
    sql(OWNER + f"""GRANT UPDATE(attempt) ON encoding_jobs TO fixture_worker;
        GRANT EXECUTE ON FUNCTION {SIGNATURE} TO PUBLIC,fixture_backend;""")
    migrate(18)
    assert sql(f"""SELECT NOT has_column_privilege('fixture_worker','encoding_jobs','attempt','UPDATE')
        AND NOT has_function_privilege('fixture_backend','{SIGNATURE}','EXECUTE')
        AND has_function_privilege('fixture_worker','{SIGNATURE}','EXECUTE');""") == "t"
    assert sql("""SELECT count(DISTINCT t.first_playable_at),count(*) FROM titles t JOIN episodes e ON e.title_id=t.id
        WHERE t.first_playable_source='LEGACY' AND e.first_playable_kind='LEGACY'
          AND t.first_playable_at=e.first_playable_at AND e.first_playable_group_id IS NULL;""") == "1|2"
    for title, episode, _, _ in (hidden, unready, draft):
        assert sql(f"""SELECT t.first_playable_at IS NULL AND e.first_playable_at IS NULL
            FROM titles t JOIN episodes e ON t.id=e.title_id WHERE e.id='{episode}';""") == "t"

    # Freeze the historical V18 audit here. The live runbook requires the V36 activation
    # pointer and retirement fields and must never recommend this legacy classification.
    query = """
        WITH ranked AS (
            SELECT a.*, row_number() OVER (
                PARTITION BY episode_id ORDER BY created_at DESC, id DESC
            ) AS newest_rank
            FROM video_assets a
        )
        SELECT a.id, e.title_id, a.episode_id, a.status, a.raw_bucket, a.raw_object_key,
               a.hls_bucket, a.hls_master_object_key
        FROM ranked a
        JOIN episodes e ON e.id = a.episode_id
        JOIN titles t ON t.id = e.title_id
        LEFT JOIN current_episode_assets c ON c.episode_id = a.episode_id
        WHERE t.status <> 'ARCHIVED' AND e.status <> 'ARCHIVED'
          AND ((a.status = 'READY' AND a.id IS DISTINCT FROM c.asset_id)
               OR (a.status = 'FAILED' AND a.newest_rank > 1))
        ORDER BY a.episode_id, a.created_at, a.id;
    """
    candidates = sql(query)
    assert candidates == sql(query) and "7fffffff-ffff-ffff-ffff-ffffffffffff" in candidates
    assert str(old[2]) not in candidates and "80000000-0000-0000-0000-000000000000" not in candidates
    print("PASS V18 writer interlock, backup restore, forced rollback, fixed LEGACY ties, exclusions and purge", flush=True)

    sql("ALTER ROLE fixture_backend LOGIN; ALTER ROLE fixture_worker LOGIN;")
    for role in ("fixture_worker", "fixture_backend"):
        assert docker("exec", container, "psql", "-XqAt", "-U", role, "-d", "fixture", "-c",
                      "SELECT current_user").stdout.strip() == role
    sql(publish(hidden))
    assert_launch(sql, hidden[0])
    legacy = seed(sql, parent=old[0], ordinal=2)
    sql(WORKER + ready(legacy))
    assert sql(f"SELECT first_playable_kind FROM episodes WHERE id='{legacy[1]}'") == "UPDATE"
    verify_attempts(sql)
    grouped = verify_groups(sql)
    races(container, sql)
    verify_lock_graph(container, sql)
    print("PASS READY/publish barriers, rollbacks, attempt fence, groups, replay and lock graph", flush=True)
    before = sql(markers(grouped))
    sql("ALTER ROLE fixture_backend NOLOGIN; ALTER ROLE fixture_worker NOLOGIN;")
    migrate(18)
    assert sql(markers(grouped)) == before
    verify_expected_count(container, sql, migrate, copy)
    verify_s5(container, sql, copy, grouped, before, old, migrate)
    print("PASS marker-preserving rerun and simulated S5 release orders, activation races and grants", flush=True)


# TEST ONLY. No S5 release exists. Model only the pointer, generation and role boundary, never serve activation.
def candidate(sql, ids):
    _, _, asset, job = ids
    sql(WORKER + f"""BEGIN;
        UPDATE video_assets SET status='READY', duration_seconds=60, hls_bucket='vod-hls',
            hls_master_object_key='video-assets/{asset}/attempt-1/master.m3u8' WHERE id='{asset}';
        UPDATE encoding_jobs SET status='READY',finished_at=now() WHERE id='{job}'; COMMIT;""")
    assert sql(f"SELECT count(*) FROM current_episode_assets WHERE asset_id='{asset}';") == "0"


def activate(ids, expected=0):
    title, episode, asset, _ = ids
    return BACKEND + f"""BEGIN;
        SELECT id FROM titles WHERE id='{title}' AND EXISTS (
            SELECT FROM episodes WHERE id='{episode}' AND first_playable_at IS NULL) FOR NO KEY UPDATE;
        SELECT id FROM episodes WHERE id='{episode}' FOR NO KEY UPDATE;
        WITH switched AS (
            UPDATE episodes SET active_video_asset_id='{asset}',activation_generation=activation_generation+1
            WHERE id='{episode}' AND activation_generation={expected}
              AND active_video_asset_id IS DISTINCT FROM '{asset}'
              AND EXISTS (SELECT FROM video_assets WHERE id='{asset}' AND episode_id='{episode}'
                          AND status='READY' AND retired_at IS NULL) RETURNING id
        ) SELECT count(*) FROM switched; COMMIT;"""


def simulate_s5(sql, after):
    retire = f"""DROP TRIGGER job_ready ON encoding_jobs;
        DROP FUNCTION {SIGNATURE};
        DROP TRIGGER asset_transition ON video_assets;
        DROP TRIGGER job_transition ON encoding_jobs;
        DROP FUNCTION guard_encoding_transition();""" if after else ""
    sql(OWNER + f"""BEGIN;
        {retire}
        ALTER TABLE episodes ADD COLUMN active_video_asset_id uuid, ADD COLUMN activation_generation bigint DEFAULT 0;
        ALTER TABLE video_assets ADD COLUMN retired_at timestamptz, ADD COLUMN timeline_id uuid,
            ADD UNIQUE (episode_id,id);
        ALTER TABLE episodes ADD FOREIGN KEY (id,active_video_asset_id) REFERENCES video_assets(episode_id,id);
        UPDATE episodes e SET active_video_asset_id=a.asset_id FROM current_episode_assets a WHERE e.id=a.episode_id;
        CREATE OR REPLACE VIEW current_episode_assets AS
            SELECT e.id AS episode_id,a.id AS asset_id,a.duration_seconds FROM episodes e
            JOIN video_assets a ON a.id=e.active_video_asset_id AND a.episode_id=e.id
            WHERE a.status='READY' AND a.retired_at IS NULL;
        REVOKE UPDATE ON video_assets,encoding_jobs FROM fixture_worker;
        GRANT UPDATE(status,failure_reason,updated_at,hls_bucket,hls_master_object_key,duration_seconds,
                     width,height,codec,bitrate,source_streams) ON video_assets TO fixture_worker;
        GRANT UPDATE(status,started_at,finished_at,error_message) ON encoding_jobs TO fixture_worker;
        CREATE FUNCTION simulated_transition() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF current_user='fixture_worker' AND NOT (OLD.status='PROCESSING' AND NEW.status='READY') THEN
                RAISE EXCEPTION 'not a candidate finish' USING ERRCODE='42501';
            END IF;
            RETURN NEW;
        END $$;
        CREATE TRIGGER candidate_guard BEFORE UPDATE ON video_assets FOR EACH ROW EXECUTE FUNCTION simulated_transition();
        CREATE TRIGGER job_guard BEFORE UPDATE ON encoding_jobs FOR EACH ROW EXECUTE FUNCTION simulated_transition();
        COMMIT;""")
    if not after:
        # Preview the catalog-only part of V18 against an already-active reader. No pre-S5 function or grant.
        migration = (ROOT / "backend/common/src/main/resources/db/migration/V18__first_availability.sql").read_text()
        catalog, separator, _ = migration.partition("CREATE TRIGGER job_ready")
        assert separator
        sql(OWNER + "BEGIN;\n" + catalog + "COMMIT;")
    sql(OWNER + """CREATE TRIGGER simulated_activation AFTER UPDATE OF active_video_asset_id ON episodes
        FOR EACH ROW WHEN (OLD.active_video_asset_id IS DISTINCT FROM NEW.active_video_asset_id
                           AND NEW.first_playable_at IS NULL)
        EXECUTE FUNCTION public.record_first_playable();""")
    assert sql(f"SELECT to_regprocedure('{SIGNATURE}') IS NULL;") == "t"
    ids = seed(sql, "PUBLISHED")
    title, episode, asset, job = ids
    candidate(sql, ids)
    assert sql(f"SELECT first_playable_at IS NULL FROM titles WHERE id='{title}'") == "t"
    for command in (f"UPDATE video_assets SET duration_seconds=1 WHERE id='{asset}'",
                    f"UPDATE video_assets SET timeline_id=gen_random_uuid() WHERE id='{asset}'",
                    f"UPDATE video_assets SET retired_at=now() WHERE id='{asset}'",
                    f"UPDATE video_assets SET episode_id=episode_id WHERE id='{asset}'",
                    f"UPDATE encoding_jobs SET attempt=attempt WHERE id='{job}'",
                    f"UPDATE episodes SET activation_generation=2 WHERE id='{episode}'"):
        deny(sql, WORKER, command)
    assert sql(activate(ids)).splitlines()[-1] == '1'
    assert_launch(sql, title)
    before = sql(markers(title))
    # Matching generation cannot activate the asset that is already active (D7 step 3).
    assert sql(activate(ids, 1)).splitlines()[-1] == '0'
    assert sql(f"SELECT activation_generation FROM episodes WHERE id='{episode}'") == "1"
    new = uuid.uuid4()
    sql(BACKEND + f"""INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at)
        VALUES ('{new}','{episode}','vod-raw','{new}','READY',now(),now());""")
    assert sql(activate((title, episode, new, None), 1)).splitlines()[-1] == '1'
    assert sql(activate(ids, 2)).splitlines()[-1] == '1'
    assert sql(markers(title)) == before


def verify_s5(container, sql, copy, grouped, before, old, migrate):
    def previous(statement):
        return copy("restore_v17", statement)

    # Keep the V17 copy independent from the P24a-first database. Also exercise an empty catalog.
    sql("CREATE DATABASE fresh_s5;")

    def empty(statement):
        return copy("fresh_s5", statement)

    empty("""CREATE EXTENSION pg_trgm WITH SCHEMA public;
        ALTER SCHEMA public OWNER TO fixture_owner;
        REVOKE ALL ON SCHEMA public FROM PUBLIC;
        GRANT USAGE ON SCHEMA public TO fixture_backend, fixture_worker;""")
    migrate(17, database="fresh_s5")
    simulate_s5(empty, False)
    simulate_s5(previous, False)
    assert previous(f"SELECT first_playable_source FROM titles WHERE id='{old[0]}'") == "LEGACY"
    simulate_s5(sql, True)
    assert sql(markers(grouped)) == before
    races(container, sql, activation=True)
    # Model a deadlock after pointer and marker writes. Each iteration is a new session/transaction.
    ids = seed(sql, "PUBLISHED")
    candidate(sql, ids)
    inject = """DO $$ BEGIN RAISE EXCEPTION 'fixture deadlock' USING ERRCODE='40P01'; END $$;"""
    for _ in range(3):
        result = subprocess.run(["docker", "exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                                 "-v", "VERBOSITY=verbose", "-U", "fixture", "-d", "fixture"],
                                input=activate(ids).replace("COMMIT;", inject), capture_output=True, text=True,
                                timeout=10)
        assert result.returncode and "40P01" in result.stderr
        assert sql(f"""SELECT activation_generation=0 AND active_video_asset_id IS NULL AND first_playable_at IS NULL
            FROM episodes WHERE id='{ids[1]}';""") == "t"
    # Discard the successful reply and recover by reading the pointer and generation, without resubmission.
    sql(activate(ids))
    assert sql(f"""SELECT active_video_asset_id='{ids[2]}' AND activation_generation=1
        FROM episodes WHERE id='{ids[1]}';""") == "t"
    assert_launch(sql, ids[0])
