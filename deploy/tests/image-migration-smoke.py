"""Rehearse a populated V19 upgrade, real runtime grants and exact frame attempt binding."""
import runpy
import secrets
import subprocess
import time
from pathlib import Path

schema = runpy.run_path(str(Path(__file__).with_name("schema-snapshot.py")))
docker = schema["docker"]
name = "vod-image-check-" + secrets.token_hex(6)


def sql(statement, expect_error=None):
    result = subprocess.run(["docker", "exec", "-i", name, "psql", "-XqAt", "-U", "fixture",
                             "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"],
                            input=statement, capture_output=True, encoding="utf-8")
    if expect_error:
        assert result.returncode and expect_error in result.stderr, result.stderr
    else:
        assert not result.returncode, result.stderr
    return result.stdout.strip()


def migrate(target):
    docker("run", "--rm", "--network", "container:" + name, "-v", str(schema["MIGRATIONS"]) + ":/flyway/sql:ro",
           "-v", str(schema["ROOT"] / "deploy/flyway") + ":/flyway/callbacks:ro",
           "-e", "FLYWAY_URL=jdbc:postgresql://localhost:5432/fixture", "-e", "FLYWAY_USER=fixture",
           "-e", "FLYWAY_PASSWORD=fixture-only", "flyway/flyway:12.10.0",
           "-locations=filesystem:/flyway/sql,filesystem:/flyway/callbacks",
           "-placeholders.backend_role=fixture_backend", "-placeholders.worker_role=fixture_worker",
           "-validateMigrationNaming=true", "-target=" + target, "migrate")


def check():
    sql("CREATE ROLE fixture_backend; CREATE ROLE fixture_worker;")
    migrate("19")
    sql("""
        INSERT INTO titles(id,title,slug,description,status,content_type,created_at,updated_at)
        SELECT gen_random_uuid(),'Fixture','p11-'||i,'Test','PUBLISHED','TV_SEASON',now(),now()
        FROM generate_series(1,100) i;
        INSERT INTO episodes(id,title_id,ordinal,status,created_at,updated_at)
        SELECT gen_random_uuid(),id,1,'PUBLISHED',now(),now() FROM titles;
        INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at)
        SELECT gen_random_uuid(),id,'raw',id::text,'READY',now(),now() FROM episodes;
        UPDATE video_assets SET hls_master_object_key='video-assets/'||id||'/attempt-1/master.m3u8';
        INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
        SELECT gen_random_uuid(),id,'READY',n,now() FROM video_assets CROSS JOIN (VALUES(1),(10)) a(n);
    """)
    migrate("20")
    assert sql("SET ROLE fixture_backend; SELECT count(*) FROM viewer_image_variants") == "0"
    for table in ("asset_frame_sets", "asset_frame_variants", "title_image_sets", "title_image_variants"):
        for role in ("fixture_backend", "fixture_worker"):
            sql(f"SET ROLE {role}; SELECT * FROM {table}", "42501")
            sql(f"SET ROLE {role}; DELETE FROM {table}", "42501")
    sql("SET ROLE fixture_worker; SELECT * FROM viewer_image_variants", "42501")
    sql("""
        INSERT INTO title_image_sets(version,title_id,kind,is_current,published_at,selected)
        SELECT gen_random_uuid(),id,'poster',true,now(),ARRAY['p192'] FROM titles LIMIT 1
    """, "23514")
    sql("""
        BEGIN;
        INSERT INTO asset_frame_sets
        SELECT gen_random_uuid(),id,1,0,0,0,1,90000,0,0,'fixture',ARRAY['w320'] FROM video_assets;
        INSERT INTO asset_frame_variants(version,video_asset_id,attempt,variant,width,height,byte_length,sha256)
        SELECT version,video_asset_id,attempt,'w320',320,180,32,sha256('test') FROM asset_frame_sets;
        COMMIT;
    """)
    count = "SET ROLE fixture_backend; SELECT count(*) FROM viewer_image_variants"
    assert sql(count) == "100"
    sql("UPDATE asset_frame_variants SET sha256=sha256('changed')", "23514")
    sql("""
        BEGIN;
        WITH removed AS (DELETE FROM asset_frame_variants RETURNING *)
        INSERT INTO asset_frame_variants(version,video_asset_id,attempt,variant,width,height,byte_length,sha256)
        SELECT version,video_asset_id,attempt,variant,width,height,byte_length,sha256('changed') FROM removed;
        COMMIT;
    """, "23514")
    assert sql(count) == "100"
    sql("UPDATE asset_frame_sets SET selected=ARRAY['w320','w640']", "23514")
    sql("UPDATE video_assets SET hls_master_object_key='video-assets/'||id||'/attempt-10/master.m3u8'")
    assert sql(count) == "0"
    sql("BEGIN; DELETE FROM asset_frame_variants; DELETE FROM asset_frame_sets; COMMIT;")
    print("PASS V19 to V20, 100 titles, incomplete set, backend/worker isolation and attempt 1 to 10")
    print("PASS immutable live variant on delete and reinsert, complete fixture teardown")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions required")
    docker("run", "-d", "--name", name, "--network", "none", "-e", "POSTGRES_USER=fixture",
           "-e", "POSTGRES_PASSWORD=fixture-only", "-e", "POSTGRES_INITDB_ARGS=--locale-provider=icu --icu-locale=vi",
           schema["POSTGRES_IMAGE"])
    try:
        for _ in range(60):
            if not subprocess.run(["docker", "exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "fixture"],
                                  capture_output=True).returncode:
                break
            time.sleep(1)
        check()
    finally:
        docker("rm", "-fv", name)
