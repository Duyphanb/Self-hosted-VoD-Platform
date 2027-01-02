#!/usr/bin/env python3
"""S5 cutover on disposable PostgreSQL only. Synthetic keys never address an object store."""
from pathlib import Path
import runpy
import time

catalog = runpy.run_path(str(Path(__file__).with_name("catalog-revisions-migration-smoke.py")))
if catalog["FLYWAY_IMAGE"] != "flyway/flyway:12.10.0":
    raise RuntimeError("S5 and the catalog fixture must use the same pinned Flyway image")
docker = catalog["docker"]


def assert_runtime(fixture, database):
    assert fixture.sql(database, """
        SELECT NOT has_database_privilege('fixture_owner', current_database(), 'TEMP')
            AND to_regclass('public.s5_winner_check') IS NULL
            AND NOT EXISTS (SELECT FROM pg_proc WHERE proname='finish_ready')
            AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='job_ready')
            AND has_column_privilege('fixture_worker','video_assets','hls_master_object_key','UPDATE')
            AND NOT has_column_privilege('fixture_worker','video_assets','episode_id','UPDATE')
            AND NOT has_column_privilege('fixture_worker','video_assets','timeline_id','UPDATE')
            AND NOT has_column_privilege('fixture_worker','video_assets','retired_at','UPDATE')
            AND NOT has_column_privilege('fixture_worker','encoding_jobs','claim_id','UPDATE')
            AND NOT has_table_privilege('fixture_worker','video_assets','UPDATE,INSERT,DELETE')
            AND NOT has_table_privilege('fixture_worker','encoding_jobs','UPDATE,INSERT,DELETE')
            AND NOT has_any_column_privilege('fixture_worker','subtitle_rights_roots','SELECT,UPDATE')
            AND NOT has_table_privilege('fixture_backend','subtitle_rights_roots','DELETE')
            AND NOT has_column_privilege('fixture_backend','subtitle_rights_roots','episode_id','UPDATE')
            AND NOT has_table_privilege('fixture_backend','studio_editor_drafts','DELETE')
            AND NOT has_table_privilege('fixture_worker','flyway_schema_history','SELECT')
    """) == "t"


def exercise_guards(fixture, database):
    def sql(statement, error=None):
        return fixture.sql(database, "SET ROLE fixture_backend;\n" + statement, error)

    sql("UPDATE episodes SET activation_generation=activation_generation+1", "23514")
    sql("UPDATE episodes SET active_video_asset_id=NULL,activation_generation=0", "23514")
    sql("UPDATE video_assets SET retired_at=now() WHERE timeline_id IS NOT NULL", "23514")
    sql("UPDATE video_assets SET retired_at=NULL WHERE retired_at IS NOT NULL", "23514")
    sql("UPDATE video_assets SET timeline_id=gen_random_uuid() WHERE timeline_id IS NOT NULL", "23514")
    sql("UPDATE video_assets SET hls_bucket='other' WHERE timeline_id IS NOT NULL", "42501")
    sql("UPDATE subtitle_tracks SET rights_root_id=gen_random_uuid()", "23514")
    sql("UPDATE subtitle_rights_roots SET episode_id=episode_id", "42501")
    sql("INSERT INTO video_assets(id, episode_id, raw_bucket, raw_object_key, status, created_at, updated_at) "
        "SELECT gen_random_uuid(), id, 'raw', id::text, 'READY', now(), now() FROM episodes", "42501")
    fixture.sql(database, "SET ROLE fixture_worker; UPDATE video_assets SET hard_cleanup_required=true", "42501")
    fixture.sql(database, "SET ROLE fixture_worker; UPDATE episodes SET activation_generation=5", "42501")
    print("PASS immutable retirement, active selection, timeline, rights and worker/API write boundaries", flush=True)


def verify_retention_query(sql):
    guide = (Path(__file__).resolve().parents[2] / "docs/deployment/README.md").read_text(encoding="utf-8")
    query = guide.split("## Media Purge and Orphan Audit", 1)[1].split("```sql", 1)[1].split("```", 1)[0].strip()
    assert query.startswith("SELECT ") and query.endswith(";")
    title, episode, asset = sql("SELECT title_id,id,active_video_asset_id FROM episodes ORDER BY id LIMIT 1").split("|")
    for parameter, value in (("title_id", title), ("episode_id", episode), ("asset_id", asset)):
        query = query.replace(":" + parameter, f"'{value}'::uuid")
    assert sql(query) == ""
    # Keep the migrated rows intact. Model a missing pointer, then a different selection,
    # using an isolated projection over the same episode and the actual READY job.
    def projected(pointer):
        return sql(f"WITH episodes AS (SELECT id,title_id,status,{pointer} AS active_video_asset_id "
                   "FROM public.episodes) " + query)

    assert projected("NULL::uuid") == ""
    retained = projected("gen_random_uuid()")
    assert retained.startswith(asset + "|hls|video-assets/" + asset + "/attempt-1/master.m3u8|")
    assert projected("gen_random_uuid()") == retained
    print("PASS S5 runbook excludes active and missing pointer, selects only the retained attempt", flush=True)


def upgrade(fixture):
    database = "fixture"

    def sql(statement):
        return fixture.sql(database, statement)

    fixture.migrate(database, 33)
    sql(catalog["SEED"])
    fixture.migrate(database, 35)
    fixture.history(database, 35)
    sql("""
        INSERT INTO playback_progress(user_id,episode_id,current_seconds,duration_seconds,finished,
                                      last_played_at,created_at,updated_at)
        SELECT u.id,e.id,12,60,true,now(),now(),now() FROM users u CROSS JOIN episodes e;
        INSERT INTO studio_editor_drafts(user_id,slot,version,saved_at,payload)
        SELECT id,'editorial/new',4,now(),'{"name":"Test"}' FROM users;
        INSERT INTO studio_editor_drafts(user_id,slot,version)
        SELECT id,'title/new',2 FROM users;
        -- An old purged object can never become a candidate. A newer cancellation cannot win either.
        INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at)
        SELECT gen_random_uuid(),e.id,'raw',e.id::text || state,state,
               CASE state WHEN 'READY' THEN now()-interval '1 day' ELSE now() END, now()
        FROM episodes e CROSS JOIN (VALUES ('READY'),('CANCELLED')) s(state);
    """)
    observation = """
        SELECT t.id, t.first_playable_at, t.first_playable_source, t.edit_version, e.id, e.first_playable_at,
            e.first_playable_kind, e.first_playable_group_id, e.edit_version, c.asset_id, r.asset_id,
            to_jsonb(p)-'timeline_id'
        FROM titles t JOIN episodes e ON e.title_id=t.id JOIN current_episode_assets c ON c.episode_id=e.id
        JOIN released_episode_assets r ON r.episode_id=e.id JOIN playback_progress p ON p.episode_id=e.id
        ORDER BY e.id;
        SELECT to_jsonb(d) FROM studio_editor_drafts d ORDER BY slot;
    """
    before = sql(observation)
    assert len(before.splitlines()) == 4
    sql("SET ROLE fixture_owner; CREATE VIEW subtitle_rights_roots AS SELECT 1 AS collision")
    fixture.migrate(database, 36, "already exists")
    fixture.history(database, 35)
    assert sql("""SELECT to_regclass('public.s5_winner_check') IS NULL AND NOT EXISTS (
                  SELECT FROM pg_attribute WHERE attrelid='public.episodes'::regclass
                  AND attname='activation_generation')""") == "t"
    assert sql(observation) == before
    sql("SET ROLE fixture_owner; DROP VIEW subtitle_rights_roots")
    # The normal history must stay fenced between V36 and V37. The callback
    # fails after committed DDL. Resuming Flyway must not reseed the winner.
    fixture.migrate(database, 36, "Missing S5 activation or READY guard")
    fixture.history(database, 36)
    snapshot = sql("SELECT id, timeline_id, retired_at FROM video_assets ORDER BY id")
    sql("SET ROLE fixture_owner; ALTER TABLE titles DISABLE TRIGGER title_published")
    fixture.migrate(database, 37, "Incomplete P24a publication schema")
    fixture.history(database, 36)
    assert sql("SELECT NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='episode_activated')") == "t"
    sql("SET ROLE fixture_owner; ALTER TABLE titles ENABLE TRIGGER title_published; "
        "ALTER TABLE encoding_jobs DISABLE TRIGGER encoding_ready_job")
    fixture.migrate(database, 37, "Missing S5 activation or READY guard")
    fixture.history(database, 37)
    assert sql("SELECT NOT has_table_privilege('fixture_worker','video_assets','UPDATE')") == "t"
    sql("SET ROLE fixture_owner; ALTER TABLE encoding_jobs ENABLE TRIGGER encoding_ready_job")
    fixture.migrate(database, 37)
    fixture.history(database, 37)
    assert sql("SELECT id, timeline_id, retired_at FROM video_assets ORDER BY id") == snapshot
    print("PASS V36/V37 interruption, damaged P24a, incomplete guard and callback recovery", flush=True)
    assert sql(observation) == before
    assert sql("""
        SELECT (SELECT count(*)=2 FROM video_assets WHERE retired_at IS NOT NULL AND timeline_id IS NULL)
            AND (SELECT count(*)=2 FROM episodes WHERE activation_generation=1 AND active_video_asset_id IS NOT NULL)
            AND (SELECT count(*)=2 FROM video_assets WHERE status='CANCELLED' AND retired_at IS NULL)
            AND (SELECT count(*)=2 FROM subtitle_tracks WHERE id=rights_root_id)
            AND NOT EXISTS (SELECT FROM playback_progress p JOIN episodes e ON e.id=p.episode_id
                            JOIN video_assets a ON a.id=e.active_video_asset_id
                            WHERE p.timeline_id IS DISTINCT FROM a.timeline_id)
            AND NOT EXISTS (SELECT FROM video_assets WHERE status='READY' AND retired_at IS NULL AND timeline_id IS NULL)
    """) == "t"
    print("PASS V36 transaction rollback, V33 to S5 winners, visibility, markers, progress and drafts", flush=True)
    assert_runtime(fixture, database)
    exercise_guards(fixture, database)
    verify_retention_query(sql)
    fixture.init(database)
    fixture.migrate(database, 37)
    assert_runtime(fixture, database)


def rotate(fixture, database):
    def denied(role):
        return fixture.sql(database, f"""
            SELECT NOT has_any_column_privilege('{role}','video_assets','SELECT,UPDATE')
               AND NOT has_any_column_privilege('{role}','encoding_jobs','SELECT,UPDATE')
               AND NOT has_function_privilege('{role}',
                     'encoding_acquire(uuid,uuid,integer,uuid,uuid,boolean)','EXECUTE')
               AND NOT has_table_privilege('{role}','disk_reservations','INSERT,UPDATE,DELETE')
        """) == "t"

    docker("exec", "-e", f"POSTGRES_DB={database}", "-e", "POSTGRES_WORKER_USER=fixture_rotated",
           fixture.container, "sh", "/init/postgres-init.sh")
    fixture.migrate(database, 37, worker="fixture_rotated")
    assert denied("fixture_worker")
    assert fixture.sql(database, """
        SELECT has_column_privilege('fixture_rotated','video_assets','hls_bucket','UPDATE')
           AND NOT has_column_privilege('fixture_rotated','encoding_jobs','claim_id','UPDATE')
           AND NOT has_table_privilege('fixture_rotated','video_assets','UPDATE')
    """) == "t"
    fixture.init(database)
    fixture.migrate(database, 37)
    assert denied("fixture_rotated")
    assert_runtime(fixture, database)
    print("PASS worker role rotation, old column and function rights removed", flush=True)


def markers(fixture):
    # Both restores use distinct databases in this fixture's private tmpfs. No real bucket is contacted.
    db = "fixture"
    binding = """
        SELECT e.id,e.active_video_asset_id,e.activation_generation,a.timeline_id,a.hls_master_object_key,j.attempt
        FROM episodes e JOIN video_assets a ON a.id=e.active_video_asset_id
        JOIN encoding_jobs j ON j.video_asset_id=a.id WHERE j.status='READY' ORDER BY e.id
    """
    original = fixture.sql(db, binding)
    assert len(original.splitlines()) == 2
    fixture.restore(db, "before_markers")
    fixture.history("before_markers", 37)
    assert fixture.sql("before_markers", binding) == original
    # Provisioning grants CONNECT only to the one current database.
    fixture.init(db)
    fixture.migrate(db, 38)
    fixture.history(db, 38)
    assert_runtime(fixture, db)
    assert fixture.sql(db, binding) == original
    assert fixture.sql(db, """SELECT NOT EXISTS (SELECT FROM video_marker_sets)
        AND NOT EXISTS (SELECT FROM video_assets WHERE chapter_candidates IS NOT NULL)""") == "t"
    fixture.sql(db, "SET ROLE fixture_owner; ALTER TABLE video_marker_sets DISABLE TRIGGER marker_edit")
    fixture.migrate(db, 38, "Missing chapter or marker guard")
    fixture.sql(db, "SET ROLE fixture_owner; ALTER TABLE video_marker_sets ENABLE TRIGGER marker_edit")
    fixture.migrate(db, 38)
    fixture.sql(db, """SET ROLE fixture_backend;
        INSERT INTO video_marker_sets(asset_id,attempt,revision,confirmed_revision,draft)
        SELECT active_video_asset_id,1,1,0,'{"chapters":[]}' FROM episodes;
        UPDATE video_marker_sets SET revision=2,confirmed_revision=1,own=draft,draft=NULL
            WHERE asset_id=(SELECT active_video_asset_id FROM episodes ORDER BY id LIMIT 1);
    """)
    snapshot = "SELECT to_jsonb(m) FROM video_marker_sets m ORDER BY asset_id"
    sets = fixture.sql(db, snapshot)
    assert len(sets.splitlines()) == 2
    fixture.restore(db, "after_markers")
    fixture.migrate("after_markers", 38)
    for target in (db, "after_markers"):
        fixture.history(target, 38)
        assert_runtime(fixture, target)
        for stmt in ("SELECT * FROM video_marker_sets", "UPDATE video_marker_sets SET revision=revision+1"):
            fixture.sql(target, "SET ROLE fixture_worker; " + stmt, "42501")
        for role in ("fixture_backend", "fixture_worker"):
            fixture.sql(target, f"SET ROLE {role}; UPDATE video_assets SET chapter_candidates='{{}}' "
                                "WHERE status='READY'", "42501")
        fixture.sql(target, "SET ROLE fixture_backend; DELETE FROM video_marker_sets", "42501")
        fixture.sql(target, "SET ROLE fixture_backend; UPDATE video_marker_sets SET attempt=2", "42501")
        fixture.sql(target, "SET ROLE fixture_backend; UPDATE video_marker_sets SET revision=revision+2", "23514")
        assert fixture.sql(target, "SET ROLE fixture_backend; " + snapshot) == sets
        assert fixture.sql(target, binding) == original
    print("PASS V37 restore, V38 cutover, callback guard, least privilege, draft and confirmed empty restore", flush=True)


def main():
    fixture = catalog["Fixture"]()
    try:
        for _ in range(60):
            if not docker("exec", fixture.container, "pg_isready", "-h", "127.0.0.1", "-U", "fixture",
                          check=False).returncode:
                break
            time.sleep(1)
        else:
            raise RuntimeError("PostgreSQL did not start")
        fixture.init("fixture")
        upgrade(fixture)
        fixture.sql("fixture", "CREATE DATABASE fresh")
        fixture.init("fresh")
        fixture.migrate("fresh", 37)
        fixture.history("fresh", 37)
        assert_runtime(fixture, "fresh")
        rotate(fixture, "fresh")
        markers(fixture)
        fixture.init("fresh")
        fixture.migrate("fresh", 38)
        fixture.history("fresh", 38)
        assert_runtime(fixture, "fresh")
        print("PASS fresh S5 and repeated grants", flush=True)
    finally:
        docker("rm", "-f", "-v", fixture.container)


if __name__ == "__main__":
    main()
