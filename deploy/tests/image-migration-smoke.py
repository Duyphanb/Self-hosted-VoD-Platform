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
    old = sql("SELECT version FROM asset_frame_sets LIMIT 1")
    bootstrap = (schema["ROOT"] / "deploy/frame-identity.sql").read_text(encoding="utf-8")
    sql("\\set worker_user fixture_worker\nBEGIN;\n" + bootstrap + "\nCOMMIT;")
    migrate("21")
    assert sql(count) == "0"
    sql("BEGIN; DELETE FROM asset_frame_variants; DELETE FROM asset_frame_sets; COMMIT;")
    sql(f"""INSERT INTO asset_frame_sets
        SELECT '{old}',id,1,0,0,0,1,90000,0,0,'fixture',ARRAY['w320'] FROM video_assets LIMIT 1""", "23505")
    frame_publication()
    migrate("22")
    sandbox_ledger()
    migrate("23")
    sql("SET ROLE fixture_backend; SELECT * FROM admin_image_variants")
    sql("SET ROLE fixture_worker; SELECT * FROM admin_image_variants", "42501")
    for permission in ("INSERT", "UPDATE", "DELETE"):
        assert sql(f"SELECT has_table_privilege('fixture_backend','admin_image_variants','{permission}')") == "f"
    migrate("25")
    artwork_publication()
    print("PASS V23 current admin derivative view, backend read only and worker denied")

    print("PASS V19 to V20, 100 titles, incomplete set, backend/worker isolation and attempt 1 to 10")
    print("PASS immutable live variant on delete and reinsert, complete fixture teardown")


def artwork_publication():
    import hashlib
    import json
    import uuid

    owner, title = sql("""UPDATE disk_ledger_holders SET admission_hold=false;
        SELECT incarnation,(SELECT id FROM titles LIMIT 1) FROM disk_ledger_holders WHERE role='WORKER'""").split("|")
    actor = sql("""INSERT INTO users VALUES(gen_random_uuid(),'art@example.invalid','fixture','Art','ACTIVE',
                   now(),now()) RETURNING id""")
    sql(f"UPDATE titles SET status='DRAFT' WHERE id='{title}'")
    worker = "SET ROLE fixture_worker; "
    backend = "SET ROLE fixture_backend; "
    for role in (backend, worker):
        for table in ("image_promotions", "title_image_sources", "title_image_sets", "title_image_variants"):
            sql(role + "SELECT * FROM " + table, "42501")
        sql(role + "SELECT public.artwork_step('next',NULL,NULL,0,NULL,NULL)", "42501")
    sql(backend + "SELECT frame_api.artwork_step('next',NULL,NULL,0,NULL,NULL)", "42501")
    sql(backend + "UPDATE image_jobs SET fence=7", "42501")
    sql(worker + "UPDATE titles SET status='DRAFT'", "42501")
    sql(worker + "SELECT frame_api.artwork_step('next',gen_random_uuid(),NULL,0,NULL,NULL)", "P0190")
    original = b"fixture"
    digest = hashlib.sha256(original).hexdigest()
    manifest = json.dumps(dict(width=192, height=288, orientation=1, cropWidth=192, cropHeight=288,
                               variants=[dict(id="p192", width=192, height=288, length=7, sha256=digest)]))

    def step(action, token="NULL", data="NULL", fence=1):
        return sql(worker + f"SELECT frame_api.artwork_step('{action}','{owner}','{job}',{fence},{token},{data})")

    for scenario in ("publish", "replace", "archive", "interrupt", "short", "queued"):
        job, rid, version = [str(uuid.uuid4()) for _ in range(3)]
        sql(f"UPDATE titles SET status='DRAFT' WHERE id='{title}'")
        sql(backend + f"""INSERT INTO image_jobs(id,request_key,admin_id,title_id,kind,state,
                upload_reservation_id,writer_incarnation) VALUES('{job}',gen_random_uuid(),'{actor}','{title}',
                'poster','STAGING',gen_random_uuid(),gen_random_uuid());
            UPDATE image_jobs SET state='QUEUED',queued_at=now(),sha256=sha256('fixture'),byte_length=7,
                media_type='image/png' WHERE id='{job}'""")
        assert json.loads(step("next"))["id"] == job
        if scenario == "queued":
            break
        if scenario == "short":
            assert not step("short", fence=1)
            assert step("short", fence=0) == "true"
            assert sql(f"SELECT failure_code FROM image_jobs WHERE id='{job}'") == "INSUFFICIENT_DISK"
            assert json.loads(step("recover"))["state"] == "FAILED"
            assert step("clean", fence=0) == "true"
            continue
        assert not step("claim", f"'{rid}'", fence=0)
        assert sql(worker + f"SELECT disk_reserve_sandbox('{owner}','{rid}','{job}',266247,100000000)") == "GRANTED"
        for _ in range(2):
            assert json.loads(step("claim", f"'{rid}'", fence=0))["fence"] == 1
        assert step("dispatch", "gen_random_uuid()") == "true"
        assert not step("dispatch", "gen_random_uuid()")
        invalid = manifest.replace("p192", "w320")
        assert not step("prepare", f"'{version}'", f"'{invalid}'")
        assert step("prepare", f"'{version}'", f"'{manifest}'") == "true"
        assert not step("finish", f"'{version}'", fence=0)
        if scenario == "archive":
            sql(f"UPDATE titles SET status='ARCHIVED' WHERE id='{title}'")
        if scenario != "interrupt":
            assert step("finish", f"'{version}'") == ("false" if scenario == "archive" else "true")
        assert not step("recover")
        sql(worker + f"SELECT disk_release_sandbox('{owner}','{rid}')")
        result = json.loads(step("recover"))
        if scenario in ("publish", "replace"):
            current = version
            assert result["state"] == "SUCCEEDED"
            assert sql(backend + f"SELECT count(*) FROM viewer_image_variants WHERE version='{version}'") == "0"
            assert sql(backend + f"SELECT count(*) FROM admin_image_variants WHERE version='{version}'") == "1"
        else:
            assert result["state"] == "FAILED"
        assert sql("SELECT version FROM title_image_sets WHERE is_current") == current
        assert not step("finish", f"'{version}'")
        assert step("clean") == "true"
    print("PASS V25 least privilege, DRAFT, replace, stale claim/finish, archive, post-dispatch crash and tail")
    started = time.monotonic()
    inventory = """SELECT object_key,byte_length,encode(sha256,'hex'),version::text FROM title_image_sources
        UNION ALL SELECT object_key,byte_length,encode(sha256,'hex'),version::text FROM title_image_variants
        UNION ALL SELECT staged_key,byte_length,encode(sha256,'hex'),request_key::text FROM image_jobs
        WHERE state='QUEUED' ORDER BY 1"""
    expected = sql(inventory)
    objects = {line.split("|")[0]: original for line in expected.splitlines()}
    assert len(objects) == 5 and f"staging/title-images/{job}/source" in objects
    docker("exec", name, "pg_dump", "-U", "fixture", "-Fc", "-f", "/tmp/art.dump", "fixture")
    docker("exec", name, "createdb", "-U", "fixture", "art")
    docker("exec", name, "pg_restore", "-U", "fixture", "-e", "-d", "art", "/tmp/art.dump")
    restored = docker("exec", name, "psql", "-XqAt", "-U", "fixture", "-d", "art", "-c", inventory)
    assert restored.stdout.strip() == expected

    def complete(copies):
        for line in restored.stdout.splitlines():
            key, length, checksum, binding = line.split("|")
            data = copies.get(key)
            if not binding or not data or len(data) != int(length) or hashlib.sha256(data).hexdigest() != checksum:
                return False
        return True

    assert complete(objects)
    objects[f"staging/title-images/{job}/source"] = b"corrupt"
    assert not complete(objects)
    del objects[f"staging/title-images/{job}/source"]
    assert not complete(objects)
    size = docker("exec", name, "stat", "-c", "%s", "/tmp/art.dump").stdout.strip()
    print(f"PASS DB restore, synthetic bytes, queued binding, corrupt/missing refusal, {size} B, {time.monotonic()-started:.2f}s")


def sandbox_ledger():
    owner, rid, job = sql("""
        SELECT incarnation,gen_random_uuid(),gen_random_uuid() FROM disk_ledger_holders WHERE role='WORKER'
    """).split("|")
    worker = "SET ROLE fixture_worker; "
    reserve = f"SELECT disk_reserve_sandbox('{owner}','{rid}','{job}',200,10001200)"
    release = f"SELECT disk_release_sandbox('{owner}','{rid}')"
    for statement in (reserve, release):
        sql("SET ROLE fixture_backend; " + statement, "42501")
        sql(worker + statement.replace(owner, job), "P0190")
    assert sql(worker + reserve.replace("10001200", "10001199")) == "SHORT"
    sql("UPDATE disk_domains SET mode='PAUSED'")
    assert sql(worker + reserve) == "PAUSED"
    sql("UPDATE disk_domains SET mode='OPEN'; UPDATE disk_ledger_holders SET admission_hold=true")
    assert sql(worker + reserve) == "SHORT"
    sql("UPDATE disk_ledger_holders SET admission_hold=false")
    assert sql(worker + reserve) == "GRANTED"
    assert sql(worker + reserve) == "GRANTED"
    sql(worker + reserve.replace(job, owner), "23505")
    assert sql(f"SELECT kind,subject_id,reserved_bytes FROM disk_reservations WHERE id='{rid}'") == (
        f"SANDBOX_JOB|{job}|200")
    assert sql("SELECT admission_hold FROM disk_ledger_holders WHERE role='WORKER'") == "f"
    sql("UPDATE disk_ledger_holders SET admission_hold=true")
    sql(worker + release)
    sql(worker + release)
    assert sql("SELECT admission_hold FROM disk_ledger_holders WHERE role='WORKER'") == "t"
    assert sql("SELECT kind FROM disk_reservations") == "ENCODE_JOB"
    print("PASS V22 sandbox grants, fence, pause, hold, exact headroom, replay and independent release")


def frame_publication():
    import hashlib
    import json

    for role in ("fixture_backend", "fixture_worker"):
        sql(f"SET ROLE {role}; SELECT * FROM image_version_history", "42501")
        sql(f"SET ROLE {role}; INSERT INTO asset_frame_sets DEFAULT VALUES", "42501")
        sql(f"SET ROLE {role}; SELECT public.reserve_frame(NULL,NULL,1,NULL)", "42501")
    sql("SET ROLE fixture_backend; SELECT frame_api.reserve_frame(NULL,NULL,1,NULL)", "42501")
    asset, job, reservation = sql("""
        SELECT video_asset_id, id, gen_random_uuid() FROM encoding_jobs WHERE attempt=10 LIMIT 1
    """).split("|")
    sql(f"""
        UPDATE video_assets SET status='PROCESSING',hls_master_object_key=NULL WHERE id='{asset}';
        UPDATE encoding_jobs SET status='PROCESSING' WHERE id='{job}';
        INSERT INTO disk_ledger_holders VALUES ('WORKER','media',gen_random_uuid(),1000000000,1000,false,now());
        INSERT INTO disk_reservations
        SELECT '{reservation}','media','ENCODE_JOB','WORKER',incarnation,'{job}',10000000,0,now(),now()
        FROM disk_ledger_holders WHERE role='WORKER';
    """)
    worker = "SET ROLE fixture_worker; "
    reserve = f"SELECT frame_api.reserve_frame('{asset}','{job}',10,'{reservation}')"
    assert sql(worker + reserve.replace(",10,", ",1,")) == ""
    assert sql(worker + reserve.replace(job, asset)) == ""
    token = sql(worker + reserve)
    assert token
    abandoned = f"SELECT * FROM frame_api.abandoned_frames('{asset}','{job}',10)"
    sql("SET ROLE fixture_backend; " + abandoned, "42501")
    assert sql(worker + abandoned) == ""
    # The database stores inventory only. The offline restore rehearsal verifies the corresponding bytes.
    import os
    path = os.getenv("P12_RESTORE_WEBP")
    payload = Path(path).read_bytes() if path else b"fixture-frame-inventory"
    variant = dict(id="w320", width=320, height=180, length=len(payload), sha256=hashlib.sha256(payload).hexdigest())
    body = json.dumps(dict(segment=1, anchor=126000, pts=129600, requestedUs=6040000, actualUs=6040000,
                           variants=[variant]))
    publish = f"SELECT frame_api.publish_frame('{asset}','{job}',10,'{token}','{body}'::jsonb);"
    finish = f"""SELECT outcome FROM finish_ready('{asset}','{job}',10,'vod-hls',
        'video-assets/{asset}/attempt-10/master.m3u8',60,640,360,'h264',NULL,NULL);"""
    sql(worker + publish, "23514")
    sql(worker + "BEGIN;" + finish + publish.replace(job, asset), "23514")
    sql(worker + "BEGIN;" + finish + publish.replace('"width": 320', '"width": 321'), "23514")
    assert sql(worker + "BEGIN;" + finish + publish + "COMMIT;").strip() == "COMPLETED"
    assert sql(worker + f"SELECT frame_api.frame_discardable('{job}','{token}')") == "f"
    sql(worker + publish, "23514")
    assert sql(worker + reserve) == ""
    assert sql(worker + abandoned) == ""
    inventory = "SELECT object_key,byte_length,encode(sha256,'hex') FROM viewer_image_variants WHERE kind='frame'"
    expected = f"video-assets/{asset}/attempt-10/frames/{token}/w320.webp|{len(payload)}|{variant['sha256']}"
    assert sql(inventory) == expected
    print("PASS V20 to V21, deleted UUID rejected, fenced claim, cross-job denial, exact READY manifest")
    started = time.monotonic()
    docker("exec", name, "pg_dump", "-U", "fixture", "-Fc", "-f", "/tmp/cut.dump", "fixture")
    docker("exec", name, "createdb", "-U", "fixture", "restored")
    docker("exec", name, "pg_restore", "-U", "fixture", "-e", "-d", "restored", "/tmp/cut.dump")
    restored = docker("exec", name, "psql", "-XqAt", "-U", "fixture", "-d", "restored", "-c", inventory)
    assert restored.stdout.strip() == expected
    size = docker("exec", name, "stat", "-c", "%s", "/tmp/cut.dump").stdout.strip()
    print(f"PASS isolated DB restore and inventory, dump {size} bytes, {time.monotonic()-started:.2f}s")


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
