#!/usr/bin/env python3
"""Exercise PR10 on synthetic data with real Flyway history and the restricted service roles."""
import difflib
import hashlib
from pathlib import Path
import runpy
import subprocess
import time
import uuid


SCHEMA = runpy.run_path(str(Path(__file__).with_name("schema-snapshot.py")))
DEPLOY = SCHEMA["ROOT"] / "deploy"
FLYWAY_IMAGE = "flyway/flyway:12.10.0"
TABLES = ("franchises", "titles", "episodes", "genres", "people", "title_credits", "title_genres",
          "title_search_names", "video_assets", "encoding_jobs", "subtitle_sets", "subtitle_tracks",
          "subtitle_payloads", "vietsub_history", "editorial_home", "users", "user_roles")
VERSIONS = ("edit_version", "episode_order_version", "title_order_version")


def docker(*args, data=None, check=True):
    result = subprocess.run(["docker", *args], input=data, capture_output=True, encoding="utf-8", timeout=180)
    if check and result.returncode:
        raise RuntimeError(f"Docker {args[0]} failed (output withheld)")
    return result


def normalized_index_cast(sql):
    # PostgreSQL 16 reparses this one ANY predicate on pg_dump restore. Compare the same
    # three varchar values in order, allowing only the cast on the array vs each element.
    states = ("UPLOADED", "QUEUED", "PROCESSING")
    entries = [f"'{state}'::character varying" for state in states]
    array = "ANY ((ARRAY[" + ", ".join(entries) + "])::text[])"
    elements = "ANY (ARRAY[" + ", ".join(f"({value})::text" for value in entries) + "])"
    prefix = "CREATE UNIQUE INDEX ux_video_assets_episode_in_flight ON public.video_assets "
    return "\n".join(line.replace(elements, array) if line.startswith(prefix) else line
                     for line in sql.split("\n"))


class Fixture:
    def __init__(self):
        name = "vod-catalog-migration-" + uuid.uuid4().hex[:12]
        self.container = docker(
            "run", "-d", "--name", name, "--network", "none", "--tmpfs", "/var/lib/postgresql/data:size=512m",
            "-v", f"{DEPLOY / 'postgres-init.sh'}:/init/postgres-init.sh:ro",
            "-v", f"{DEPLOY / 'frame-identity.sql'}:/init/frame-identity.sql:ro",
            "-e", "POSTGRES_INITDB_ARGS=--locale-provider=icu --icu-locale=vi",
            "-e", "POSTGRES_HOST=127.0.0.1", "-e", "POSTGRES_USER=fixture", "-e", "POSTGRES_PASSWORD=fixture-only",
            "-e", "POSTGRES_OWNER_USER=fixture_owner", "-e", "POSTGRES_OWNER_PASSWORD=owner-fixture-only",
            "-e", "POSTGRES_BACKEND_USER=fixture_backend", "-e", "POSTGRES_BACKEND_PASSWORD=backend-fixture-only",
            "-e", "POSTGRES_WORKER_USER=fixture_worker", "-e", "POSTGRES_WORKER_PASSWORD=worker-fixture-only",
            SCHEMA["POSTGRES_IMAGE"]).stdout.strip()
        print("Isolated PostgreSQL fixture", name, flush=True)

    def init(self, database):
        docker("exec", "-e", f"POSTGRES_DB={database}", self.container, "sh", "/init/postgres-init.sh")
        assert self.sql(database, """SELECT bool_and(NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb
            AND NOT has_database_privilege(rolname, current_database(), 'CREATE,TEMP'))
            FROM pg_roles WHERE rolname IN ('fixture_owner', 'fixture_backend', 'fixture_worker')""") == "t"

    def psql(self, database):
        return ["exec", "-i", self.container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
                "-U", "fixture", "-d", database]

    def sql(self, database, statement, error=None):
        result = docker(*self.psql(database), data=statement, check=False)
        if error:
            assert result.returncode and error in result.stderr, f"Expected SQLSTATE {error}"
        elif result.returncode:
            # The input can contain a complete dump. Never print a query or row in a failure.
            failure = next((line for line in result.stderr.splitlines() if "ERROR:" in line), "")
            raise RuntimeError(f"SQL failed on {database}: " + failure[:120])
        return result.stdout.strip()

    def restore(self, source, destination):
        dump = docker("exec", self.container, "pg_dump", "-U", "fixture", "-d", source, "--encoding=UTF8").stdout
        self.sql(source, f"CREATE DATABASE {destination}")
        self.sql(destination, dump)
        self.init(destination)
        print("PASS isolated restore", destination, "bytes", len(dump.encode()), flush=True)

    def migrate(self, database, target, failure=None, *, worker="fixture_worker"):
        start = time.monotonic()
        result = docker("run", "--rm", "--network", "container:" + self.container,
                        "-v", f"{SCHEMA['MIGRATIONS']}:/flyway/sql:ro", "-v", f"{DEPLOY / 'flyway'}:/flyway/callbacks:ro",
                        "-e", f"FLYWAY_URL=jdbc:postgresql://localhost:5432/{database}",
                        "-e", "FLYWAY_USER=fixture_owner", "-e", "FLYWAY_PASSWORD=owner-fixture-only",
                        FLYWAY_IMAGE, "-locations=filesystem:/flyway/sql,filesystem:/flyway/callbacks",
                        "-placeholders.backend_role=fixture_backend", f"-placeholders.worker_role={worker}",
                        "-validateMigrationNaming=true", f"-target={target}", "migrate", check=False)
        output = result.stdout + result.stderr
        if failure:
            assert result.returncode and failure in output, f"Missing expected V{target} failure"
        elif result.returncode:
            raise RuntimeError(f"Flyway V{target} failed: " +
                               next((line[:120] for line in output.splitlines() if "ERROR:" in line), "unknown"))
        print(f"Flyway {database} to V{target}, {failure or 'success'}, {time.monotonic() - start:.2f}s", flush=True)

    def history(self, database, version):
        assert self.sql(database, f"""
            SELECT count(*)={version} AND max(version::int)={version} AND
                   bool_and(success AND installed_by='fixture_owner' AND checksum IS NOT NULL)
            FROM flyway_schema_history WHERE version IS NOT NULL;
        """) == "t"

    def fingerprint(self, database):
        # Include every stored value of the populated tables except the seven added counters.
        parts = [f"""SELECT '{table}', count(*), jsonb_agg(data ORDER BY data)
                     FROM (SELECT to_jsonb(r) - ARRAY{list(VERSIONS)} AS data FROM {table} r) rows"""
                 for table in TABLES]
        rows = self.sql(database, " UNION ALL ".join(parts) + " ORDER BY 1;")
        counts = [int(line.split("|", 2)[1]) for line in rows.splitlines()]
        assert len(counts) == len(TABLES) and all(counts)
        definitions = self.sql(database, """
            SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename <> 'studio_editor_drafts'
            UNION ALL SELECT conrelid::regclass::text||' '||pg_get_constraintdef(oid)
            FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype IN ('f','u','p')
              AND conrelid::regclass::text <> 'studio_editor_drafts' ORDER BY 1;
        """)
        definitions = normalized_index_cast(definitions)
        hashes = {line.split("|", 1)[0]: hashlib.sha256(line.encode()).hexdigest() for line in rows.splitlines()}
        if hasattr(self, "base_rows"):
            assert hashes == self.base_rows, [table for table in TABLES if hashes[table] != self.base_rows[table]]
            difference = self.base_definitions.symmetric_difference(definitions.splitlines())
            assert not difference, sorted(difference)[:2]
        else:
            self.base_rows = hashes
            self.base_definitions = set(definitions.splitlines())
        return sum(counts), hashlib.sha256(rows.encode()).hexdigest(), hashlib.sha256(definitions.encode()).hexdigest()

    def hold_people(self, database):
        # V34 reaches people after its other DDL. Hold this transaction until the real lock timeout.
        holder = subprocess.Popen(["docker", *self.psql(database)], stdin=subprocess.PIPE,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, encoding="utf-8")
        try:
            holder.stdin.write("BEGIN; LOCK TABLE people IN ACCESS SHARE MODE;\n")
            holder.stdin.flush()
            for _ in range(30):
                if self.sql(database, """SELECT EXISTS(SELECT FROM pg_locks WHERE relation='people'::regclass
                            AND granted AND mode='AccessShareLock')""") == "t":
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError("The DDL blocker never acquired its lock")
            self.migrate(database, 34, "lock timeout")
        finally:
            holder.communicate("ROLLBACK;\n", timeout=30)

    def grants(self, database):
        assert self.sql(database, """
            SELECT pg_get_userbyid(relowner)='fixture_owner' AND
              (SELECT string_agg(pg_get_userbyid(a.grantee)||'='||a.privilege_type, ',' ORDER BY a.privilege_type)
                 FROM aclexplode(relacl) a WHERE a.grantee <> relowner)
                 = 'fixture_backend=INSERT,fixture_backend=SELECT,fixture_backend=UPDATE'
              AND NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid=c.oid AND attacl IS NOT NULL)
              AND NOT has_any_column_privilege('fixture_worker', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
            FROM pg_class c WHERE c.oid='studio_editor_drafts'::regclass;
        """) == "t"
        self.sql(database, "SET ROLE fixture_worker; SELECT payload FROM studio_editor_drafts", "42501")
        self.sql(database, "SET ROLE fixture_backend; DELETE FROM studio_editor_drafts WHERE false", "42501")

    def upgraded(self, database, expected):
        self.history(database, 35)
        self.grants(database)
        assert self.fingerprint(database) == expected
        assert self.sql(database, """
            SELECT count(*)=7 AND bool_and(data_type='bigint' AND is_nullable='NO' AND column_default='0'
                AND has_column_privilege('fixture_backend',table_name,column_name,'UPDATE')
                AND NOT has_column_privilege('fixture_worker',table_name,column_name,'SELECT,UPDATE'))
            FROM information_schema.columns WHERE table_schema='public'
                AND column_name IN ('edit_version','episode_order_version','title_order_version');
            SELECT bool_and(edit_version=0 AND title_order_version=0) FROM franchises;
            SELECT bool_and(edit_version=0 AND episode_order_version=0) FROM titles;
            SELECT bool_and(edit_version=0) FROM episodes;
            SELECT bool_and(edit_version=0) FROM people;
            SELECT bool_and(edit_version=0) FROM genres;
        """).splitlines() == ["t"] * 6
        self.sql(database, "DELETE FROM genres", "23503")
        self.sql(database, "UPDATE franchises SET title_order_version=-1", "23514")
        self.sql(database, "UPDATE titles SET episode_order_version=-1", "23514")
        for table in ("titles", "franchises", "episodes", "genres", "people"):
            self.sql(database, f"UPDATE {table} SET edit_version=-1", "23514")
        print("PASS V35 data, FK and index hashes, seven initial checks and restricted runtime roles", flush=True)


SEED = """
    BEGIN;
    SET LOCAL ROLE fixture_backend;
    INSERT INTO users(id,email,password_hash,display_name,status,created_at,updated_at)
    VALUES(gen_random_uuid(),'admin@example.test','unused','Fixture','ACTIVE',now(),now());
    INSERT INTO user_roles SELECT u.id,r.id FROM users u CROSS JOIN roles r WHERE r.name='ROLE_ADMIN';
    INSERT INTO franchises(id,name,slug,status,created_at,updated_at)
    VALUES(gen_random_uuid(),'Nhóm','nhom','PUBLISHED',now(),now());
    INSERT INTO titles(id,title,slug,description,content_type,status,created_at,updated_at,
                       franchise_id,franchise_order,franchise_role)
    SELECT gen_random_uuid(),'Part '||i,'part-'||i,'Fixture',kind,'DRAFT',now(),now(),f.id,i,role
    FROM franchises f CROSS JOIN (VALUES(1,'MOVIE',NULL),(4,'TV_SEASON','SIDE_STORY')) p(i,kind,role);
    INSERT INTO episodes(id,title_id,ordinal,display_label,status,created_at,updated_at)
    SELECT gen_random_uuid(),id,1,'1','PUBLISHED',now(),now() FROM titles;
    INSERT INTO genres SELECT gen_random_uuid(),'Hài','hai' UNION ALL SELECT gen_random_uuid(),'Tình cảm','tinh-cam';
    INSERT INTO people SELECT gen_random_uuid(),'Actor '||i,'actor-'||i FROM generate_series(1,2) i;
    INSERT INTO title_genres SELECT t.id,g.id FROM titles t CROSS JOIN genres g;
    INSERT INTO title_credits SELECT t.id,p.id,'ACTOR',row_number() OVER (PARTITION BY t.id ORDER BY p.slug)
        FROM titles t CROSS JOIN people p;
    INSERT INTO title_search_names(id,title_id,source,name,exact_key,folded_key,compact_key,index_version)
    SELECT gen_random_uuid(),id,'DISPLAY_TITLE',title,title,lower(title),slug,1 FROM titles;
    INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,hls_bucket,hls_master_object_key,status,
                             duration_seconds,created_at,updated_at)
    SELECT asset,id,'raw',asset::text,'hls','video-assets/'||asset||'/attempt-1/master.m3u8','READY',60,now(),now()
    FROM (SELECT id,gen_random_uuid() asset FROM episodes) src;
    INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
    SELECT gen_random_uuid(),id,'READY',1,now() FROM video_assets;
    INSERT INTO subtitle_sets SELECT id,1 FROM video_assets;
    INSERT INTO subtitle_tracks(id,asset_id,language,label,is_default,forced,source_format,rights_note,uploader,
                                end_ms,byte_length,digest)
    SELECT gen_random_uuid(),a.id,'vi','Fixture',true,false,'VTT','Fixture',u.id,5000,4,sha256('text'::bytea)
    FROM video_assets a CROSS JOIN users u;
    INSERT INTO subtitle_payloads(id,body) SELECT id,'text'::bytea FROM subtitle_tracks;
    INSERT INTO vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,mode,digests,reviewer)
    SELECT a.id,1,a.episode_id,'1',1,'APPROVED','SIDECAR',s.digests,u.id
    FROM video_assets a JOIN subtitle_integrity s ON s.asset_id=a.id CROSS JOIN users u;
    UPDATE titles SET status='PUBLISHED';
    COMMIT;
"""


def exercise_drafts(fixture, database):
    fixture.sql(database, """
        SET ROLE fixture_backend;
        INSERT INTO studio_editor_drafts(user_id,slot,version,payload,saved_at)
        SELECT id,'editorial/new',1,'{"item":null,"name":"Sample","description":"","titleIds":[]}',now() FROM users;
        INSERT INTO studio_editor_drafts(user_id,slot,version) SELECT id,'title/new',2 FROM users;
        UPDATE studio_editor_drafts SET version=version+1 WHERE slot='title/new' AND version=2;
    """)
    for invalid in ("version=-1", "payload=NULL", "saved_at=NULL", "payload='[]'", "version=0"):
        fixture.sql(database, f"UPDATE studio_editor_drafts SET {invalid} WHERE slot='editorial/new'", "23514")
    fixture.sql(database, """BEGIN;
        UPDATE studio_editor_drafts SET version=9223372036854775807;
        UPDATE studio_editor_drafts SET version=version+1;""", "22003")
    draft_hash = """SELECT count(*)=2 AND count(payload)=1 AND sum(version)=4, encode(sha256(
        convert_to(jsonb_agg(to_jsonb(d) ORDER BY slot)::text,'UTF8')),'hex') FROM studio_editor_drafts d"""
    before = fixture.sql(database, draft_hash)
    assert before.startswith("t|")
    fixture.restore(database, "restored_drafts")
    fixture.grants("restored_drafts")
    fixture.history("restored_drafts", 35)
    assert fixture.sql("restored_drafts", draft_hash) == before
    print("PASS V35 populated and empty slots, constraints, overflow rollback and restore SHA256", before[2:], flush=True)


def main():
    fixture = Fixture()
    try:
        for _ in range(60):
            if not docker("exec", fixture.container, "pg_isready", "-h", "127.0.0.1", "-U", "fixture",
                          check=False).returncode:
                break
            time.sleep(1)
        else:
            raise RuntimeError("PostgreSQL not ready")
        fixture.init("fixture")
        fixture.migrate("fixture", 33)
        fixture.history("fixture", 33)
        fixture.sql("fixture", SEED)
        assert fixture.sql("fixture", "SELECT count(*) FROM episodes WHERE first_playable_kind='LAUNCH'") == "2"
        expected = fixture.fingerprint("fixture")
        print("V33 rows, data and definitions SHA256", *expected, flush=True)
        fixture.restore("fixture", "upgrade")
        fixture.history("upgrade", 33)
        assert fixture.fingerprint("upgrade") == expected
        fixture.hold_people("upgrade")
        fixture.history("upgrade", 33)
        assert fixture.sql("upgrade", """SELECT count(*) FROM information_schema.columns
            WHERE column_name IN ('edit_version','title_order_version','episode_order_version')""") == "0"
        assert fixture.fingerprint("upgrade") == expected
        print("PASS V34 DDL timeout rolled back to V33", flush=True)
        fixture.migrate("upgrade", 34)
        fixture.history("upgrade", 34)
        assert fixture.fingerprint("upgrade") == expected
        fixture.sql("upgrade", "SET ROLE fixture_owner; CREATE VIEW studio_editor_drafts AS SELECT 1 AS collision")
        fixture.migrate("upgrade", 35, "already exists")
        fixture.history("upgrade", 34)
        fixture.sql("upgrade", "SET ROLE fixture_owner; DROP VIEW studio_editor_drafts")
        fixture.migrate("upgrade", 35)
        fixture.upgraded("upgrade", expected)
        fixture.sql("upgrade", """GRANT DELETE ON studio_editor_drafts TO fixture_backend;
            GRANT SELECT (payload) ON studio_editor_drafts TO fixture_worker, PUBLIC;""")
        fixture.migrate("upgrade", 35)
        fixture.grants("upgrade")
        exercise_drafts(fixture, "upgrade")
        assert fixture.fingerprint("restored_drafts") == expected
        fixture.sql("restored_drafts", "SET ROLE fixture_backend; DELETE FROM subtitle_payloads")
        assert fixture.sql("restored_drafts", """
            SELECT count(*) FROM titles WHERE content_type='MOVIE' AND status='DRAFT' AND edit_version=1;
            SELECT count(*) FROM episodes WHERE status='DRAFT' AND edit_version=1;
            SELECT count(*) FROM episodes WHERE first_playable_at IS NOT NULL;
            SELECT count(*) FROM vietsub_history WHERE reason='PAYLOAD_INTEGRITY';
        """).splitlines() == ["1", "1", "2", "2"]
        print("PASS V27 withdrawal increments film and series episode separately, preserves first availability", flush=True)
        fixture.sql("fixture", "CREATE DATABASE fresh")
        fixture.init("fresh")
        fixture.migrate("fresh", 35)
        fixture.history("fresh", 35)
        fixture.grants("fresh")
        # Compare both schemas after PostgreSQL has re-parsed their DDL. A fresh database
        # still has array casts where pg_dump restore casts each element of a CHECK instead.
        # Keep the whole pg_dump including all predicates, constraints and function bodies.
        fixture.restore("fresh", "restored_fresh")
        fixture.history("restored_fresh", 35)
        fixture.grants("restored_fresh")
        schemas = [SCHEMA["normalize"](SCHEMA["dump"](fixture.container, "fixture", db))
                   for db in ("restored_drafts", "restored_fresh")]
        if schemas[0] != schemas[1]:
            diff = difflib.unified_diff(schemas[0].splitlines(), schemas[1].splitlines(), n=0)
            changes = [line[:220] for line in diff if line.startswith(("+", "-"))]
            raise AssertionError(changes[:12])
        print("PASS fresh and upgraded schema SHA256", hashlib.sha256(schemas[0].encode()).hexdigest(), flush=True)
    finally:
        docker("rm", "-f", "-v", fixture.container)
        assert docker("inspect", fixture.container, check=False).returncode != 0
        print("Removed disposable PostgreSQL fixture", flush=True)


if __name__ == "__main__":
    main()
