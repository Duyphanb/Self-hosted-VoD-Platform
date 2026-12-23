"""Run only pre-gate Newman cases on a fresh V25 -> latest stack with its own users and volumes."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import uuid

TESTS = Path(__file__).resolve().parent
CASES = {
    "vod-platform-sprint-6-streaming.postman_collection.json": (
        ("03 - Register viewer A", "04 - Sign in viewer A"),
        ("08 - Report visible episode without READY video", "12 - Require READY video before saving progress")),
    "vod-platform-sprint-7-catalog-search.postman_collection.json": (
        ("Register a fresh viewer", "Sign in as viewer"),
        ("Exclude unplayable movies from progress", "Omit unplayable matches for a viewer")),
}


def split_cases(data, name):
    """Keep every assertion. Replay the viewer setup on the upgraded DB, never transfer a session."""
    setup, cases = CASES[name]
    selected = {}

    def visit(parent):
        keep = []
        for item in parent["item"]:
            key = item["name"]
            if key in setup + cases:
                if key in selected:
                    raise ValueError("Duplicate upgrade check")
                selected[key] = item
            if "item" in item:
                visit(item)
            if key not in cases:
                keep.append(item)
        parent["item"] = keep

    visit(data)
    requests = [selected[key] for key in setup + cases]
    if name.startswith("vod-platform-sprint-7-"):
        # Prove that neither negative assertion passes just because the catalog is empty.
        requests.insert(len(setup), {
            "name": "Both legacy movies are visible without the progress filter",
            "request": dict(selected[cases[0]]["request"], url="{{baseUrl}}/api/v1/titles?genreId={{browseGenre}}"),
            "event": [{"listen": "test", "script": {"type": "text/javascript", "exec": [
                "pm.test('Both legacy movies are listed', () => {",
                "  pm.response.to.have.status(200);",
                "  const expected = ['visibleTitleId', 'otherVisibleTitleId'].map(k => pm.variables.get(k));",
                "  pm.expect(pm.response.json().items.map(t => t.id).sort()).to.eql(expected.sort());",
                "});",
            ]}}],
        })
    return dict(data, item=requests)


@contextmanager
def upgraded_edge(directory, arguments):
    smoke = runpy.run_path(str(TESTS / "chrome-playback-smoke.py"))
    project = "vod-newman-upgrade-" + uuid.uuid4().hex[:12]
    if smoke["project_resources"](project):
        raise RuntimeError("Project already exists")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env = smoke["environment"](port)
    source = os.environ["COMPOSE_PROJECT_NAME"]
    if not source or source == "vod-platform":
        raise ValueError("Dedicated source project required")
    services = {}
    for service in ("frontend", "backend"):
        image = subprocess.check_output(["docker", "inspect", "--format", "{{.Config.Image}}",
                                         f"{source}-{service}-1"], text=True).strip()
        services[service] = {"image": image}
    override = Path(directory) / "upgrade.json"
    override.write_text(json.dumps({"services": services}), encoding="utf-8")
    compose = ["docker", "compose", "--env-file", os.devnull, "-p", project,
               "-f", str(smoke["COMPOSE"]), "-f", str(override)]

    def run(*args, sql=None):
        result = subprocess.run([*compose, *args], env=env, text=True, input=sql, capture_output=True,
                                encoding="utf-8", timeout=240)
        if result.returncode:
            raise RuntimeError("Upgrade fixture failed at " + args[0])
        return result.stdout.strip()

    def query(statement):
        return run("exec", "-T", "postgres", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                   "-U", "vod_app", "-d", "vod_platform", sql=statement)

    genre, subject, other = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    empty = next((uuid.UUID(a.split("=", 1)[1]) for a in arguments if a.startswith("emptyEpisodeId=")), uuid.uuid4())
    try:
        run("run", "--rm", "-e", "FLYWAY_TARGET=25", "flyway")
        query(f"""
            BEGIN;
            DO $$ BEGIN
              IF (SELECT max(version::int) FROM flyway_schema_history WHERE success) IS DISTINCT FROM 25
                  OR EXISTS (SELECT FROM titles) THEN RAISE EXCEPTION 'expected fresh V25'; END IF;
            END $$;
            INSERT INTO genres(id,name,slug) VALUES ('{genre}','Legacy','legacy');
            INSERT INTO titles(id,title,slug,description,status,content_type,created_at,updated_at)
            VALUES ('{subject}','Legacy A','legacy-a','Fixture','PUBLISHED','MOVIE',now(),now()),
                   ('{other}','Legacy B','legacy-b','Fixture','PUBLISHED','MOVIE',now(),now());
            INSERT INTO franchises(id,name,slug,status,created_at,updated_at)
            VALUES ('{genre}','Old group','old-group','PUBLISHED',now(),now());
            UPDATE titles SET franchise_id='{genre}', franchise_order=CASE WHEN id='{subject}' THEN 1 ELSE 4 END;
            UPDATE franchises SET status='ARCHIVED' WHERE id='{genre}';
            INSERT INTO episodes(id,title_id,ordinal,display_label,status,created_at,updated_at)
            VALUES ('{empty}','{subject}',1,'1','PUBLISHED',now(),now()),
                   (gen_random_uuid(),'{other}',1,'1','PUBLISHED',now(),now());
            INSERT INTO title_genres(title_id,genre_id) SELECT id,'{genre}' FROM titles;
            COMMIT;
        """)
        run("up", "-d", "--wait", "--wait-timeout", "180", "--no-build", "--pull", "never", "nginx")
        if query("SELECT count(*) FROM released_episode_assets") != "0":
            raise RuntimeError("Legacy content was released")
        print("PASS isolated V25 upgrade, two published movies without a released encode", flush=True)
        yield [f"baseUrl=http://127.0.0.1:{port}", f"browseGenre={genre}", f"visibleTitleId={subject}",
               f"otherVisibleTitleId={other}"]
    finally:
        run("down", "--volumes")
        if smoke["project_resources"](project):
            raise RuntimeError("Upgrade resources remain")
