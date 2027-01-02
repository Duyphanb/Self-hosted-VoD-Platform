#!/usr/bin/env python3
"""Seed and measure a local VoD fixture using the public and admin HTTP APIs."""

import argparse
from collections import defaultdict
from datetime import datetime, timezone
from getpass import getpass
from http.client import HTTPConnection, HTTPException
import json
import math
import os
import re
import subprocess
import time
from typing import NamedTuple
from urllib.parse import urlsplit

if __package__:
    from .first_admin import documented_first_admin_procedure
else:
    from first_admin import documented_first_admin_procedure


ADMIN_GENRES_PATH = "/api/v1/admin/genres"
ADMIN_TITLES_PATH = "/api/v1/admin/titles"
PAGE_SIZE = 100
TIMED_OPERATIONS = (
    ("list", "GET", "/api/v1/titles?page=0&size=20", None),
    ("search", "POST", "/api/v1/search?page=0&size=20", {"q": "mocphieudemo"}),
    ("suggestions", "POST", "/api/v1/search/suggestions", {"q": "ben may tu lieu"}),
)


class FixtureTitle(NamedTuple):
    title: str
    alternate: str
    locale: str
    romaji: str
    genre: str


CURATED = (
    FixtureTitle("Đêm Trên Sông", "川の夜", "ja", "Kawa no Yoru", "Điện ảnh"),
    FixtureTitle("Vườn Ánh Sao", "星の庭", "ja", "Hoshi no Niwa", "Phiêu lưu"),
    FixtureTitle("夏の図書館", "Thư Viện Mùa Hè", "vi", "Natsu no Toshokan", "Gia đình"),
    FixtureTitle("Gió Qua Bến Cũ", "古い港の風", "ja", "Furui Minato no Kaze", "Điện ảnh"),
)


class FixtureError(RuntimeError):
    pass


class CatalogClient:
    def __init__(self, base_url):
        url = urlsplit(base_url)
        http_loopback = url.scheme == "http" and url.hostname in ("127.0.0.1", "localhost")
        has_userinfo = url.username is not None or url.password is not None
        origin_only = url.path in ("", "/") and not url.query and not url.fragment
        if not http_loopback or has_userinfo or not origin_only:
            raise FixtureError("Use an HTTP loopback origin with no path, such as http://127.0.0.1:8080")
        # Compose binds IPv4 only. Keep the configured auth origin while avoiding an IPv6 connection timeout.
        self.host = "127.0.0.1"
        self.port = url.port if url.port is not None else 80
        self.origin = f"http://{url.netloc}"
        self.token = None
        self.last_ms = 0

    def request(self, method, path, body=None, expected=200):
        headers = {"Origin": self.origin}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if body is not None:
            headers["Content-Type"] = "application/json"
        payload = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        connection = HTTPConnection(self.host, self.port, timeout=10)
        try:
            started = time.perf_counter()
            connection.request(method, path, body=payload, headers=headers)
            response = connection.getresponse()
            data = response.read()
            self.last_ms = (time.perf_counter() - started) * 1000
        finally:
            connection.close()
        if response.status != expected:
            raise FixtureError(f"{method} {path}: expected HTTP {expected}, got {response.status}")
        return json.loads(data)

    def login(self, email, password):
        self.token = None
        result = self.request("POST", "/api/v1/auth/login", {"email": email, "password": password})
        self.token = result["accessToken"]
        return result["user"]["roles"]


def fixture_titles(count):
    for number in range(1, count + 1):
        curated = CURATED[(number - 1) % len(CURATED)]
        if number <= len(CURATED):
            entry = curated
        else:
            vietnamese = f"Đèn Bên Sông {number:03}"
            japanese = f"川辺の灯 {number:03}"
            romaji = f"Kawabe no Akari {number:03}"
            if number % 2 == 0:
                entry = FixtureTitle(vietnamese, japanese, "ja", romaji, curated.genre)
            else:
                entry = FixtureTitle(japanese, vietnamese, "vi", romaji, curated.genre)
        title = {
            "title": entry.title, "slug": f"vod-fixture-{number:03}",
            "description": "Hồ sơ catalog thử nghiệm. mocphieudemo",
            "contentType": "TV_SEASON", "status": "PUBLISHED", "releaseYear": 2000 + number % 26,
            "people": [],
        }
        aliases = [
            {"name": entry.alternate, "locale": entry.locale, "kind": "LOCALIZED"},
            {"name": entry.romaji, "locale": "ja-Latn", "kind": "ROMAJI"},
            {"name": f"Bến Mây Tư Liệu {number:03}", "locale": "vi", "kind": "SYNONYM"},
        ]
        yield title, aliases, entry.genre


def admin_titles(client):
    page = 0
    while True:
        result = client.request("GET", f"{ADMIN_TITLES_PATH}?page={page}&size={PAGE_SIZE}&sort=title")
        yield from result["items"]
        page += 1
        if page >= result["page"]["totalPages"]:
            break


def seed_catalog(client, count):
    existing = {item["slug"]: item for item in admin_titles(client)}
    created_titles = 0
    updated_aliases = 0
    genre_ids = None
    for body, aliases, genre_name in fixture_titles(count):
        title = existing.get(body["slug"])
        if title is None:
            if genre_ids is None:
                genre_ids = {row["name"]: row["id"] for row in client.request("GET", ADMIN_GENRES_PATH)}
            if genre_name not in genre_ids:
                genre = client.request("POST", ADMIN_GENRES_PATH, {"name": genre_name}, expected=201)
                genre_ids[genre_name] = genre["id"]
            title = client.request("POST", ADMIN_TITLES_PATH, dict(body, status="DRAFT", genreIds=[genre_ids[genre_name]]),
                                   expected=201)
            created_titles += 1
        # Keep existing pre-ADR-019 movies. New metadata-only titles cannot publish a movie.
        for field in ("title", "description"):
            if title[field] != body[field]:
                raise FixtureError(f"Fixture slug conflict at {body['slug']}: {field} differs")
        if title["status"] != body["status"] and not (
                title["status"] == "DRAFT" and title["contentType"] == "TV_SEASON"):
            raise FixtureError(f"Fixture slug conflict at {body['slug']}: status differs")
        if title["contentType"] not in ("MOVIE", "TV_SEASON"):
            raise FixtureError(f"Fixture slug conflict at {body['slug']}: contentType differs")
        if title["contentType"] == "TV_SEASON" and title["episodeCount"] == 0:
            path = f"{ADMIN_TITLES_PATH}/{title['id']}/episodes"
            page = client.request("GET", path)
            if page["page"]["totalElements"] != 0:
                raise FixtureError(f"{body['slug']} changed during seed")
            client.request("POST", path, {"name": "Fixture", "status": "DRAFT",
                                          "expectedOrderVersion": page["orderVersion"]}, expected=201)
        elif title["episodeCount"] != 1:
            raise FixtureError(f"{body['slug']} must have the one episode of the fixture")
        if title["status"] == "DRAFT":
            # Only metadata-only synthetic series qualify. Never expose another editor's episode.
            path = f"{ADMIN_TITLES_PATH}/{title['id']}"
            plan = client.request("GET", path + "/publication?scope=TITLE")
            if (plan["titleId"] != title["id"] or plan["titleStatus"] != "DRAFT"
                    or plan["type"] != "TV_SEASON" or plan["episodes"] or plan["reasons"]
                    or plan["titleVersion"] != title["version"]):
                raise FixtureError("Series changed during fixture setup")
            result = client.request("POST", path + "/publish", {
                "scope": "TITLE", "expectedStatus": "DRAFT", "expectedTitleVersion": plan["titleVersion"],
                "expectedOrderVersion": plan["orderVersion"], "publicationSnapshot": plan["publicationSnapshot"]})
            if result["id"] != title["id"] or result["status"] != "PUBLISHED":
                raise FixtureError("Fixture publication was not confirmed")
        path = f"{ADMIN_TITLES_PATH}/{title['id']}/aliases"
        current = client.request("GET", path)
        existing_names = {item["name"] for item in current}
        missing = [item for item in aliases if item["name"] not in existing_names]
        if missing:
            keep = [{field: item[field] for field in ("name", "locale", "kind")} for item in current]
            client.request("PUT", path, {"aliases": keep + missing})
            updated_aliases += 1
    return {"requested_titles": count, "created_titles": created_titles, "updated_alias_sets": updated_aliases}


def docker(*args, **kwargs):
    result = subprocess.run(["docker", *args], text=True, encoding="utf-8",
                            capture_output=True, timeout=90, **kwargs)
    if result.returncode:
        raise FixtureError(f"docker {args[0]} failed")
    return result.stdout.strip()


def local_service(project, service):
    if not re.fullmatch("[a-z0-9][a-z0-9_-]*", project):
        raise FixtureError("Invalid Compose project name")
    endpoint = None if os.environ.get("DOCKER_CONTEXT") else os.environ.get("DOCKER_HOST")
    if not endpoint:
        endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    if not endpoint.startswith(("unix://", "npipe://")):
        raise FixtureError("Use a local Docker daemon")
    ids = docker("ps", "--filter", f"label=com.docker.compose.project={project}", "--filter",
                 f"label=com.docker.compose.service={service}", "--format", "{{.ID}}").splitlines()
    if len(ids) != 1:
        raise FixtureError(f"Expected one running {service} container for {project}")
    label = docker("inspect", "--format", '{{index .Config.Labels "com.docker.compose.project.config_files"}}', ids[0])
    if "," in label or not label.replace("\\", "/").endswith("/deploy/docker-compose.yml"):
        raise FixtureError("Use the development Compose file alone")
    return ids[0]


def make_admin(project, email):
    command, statements = documented_first_admin_procedure()
    postgres = local_service(project, "postgres")
    output = docker("exec", "-i", postgres, "sh", "-c", command, "sh", email, input=statements + "\n")
    if not re.search(r"admin_role_granted\s*\n[-+ ]+\n\s*1\s*\n", output):
        raise FixtureError("No registered account matches that email")


def wait_for_backend(client):
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            if client.request("GET", "/actuator/health")["status"] == "UP":
                return
        except (FixtureError, OSError, HTTPException):
            pass
        time.sleep(0.25)
    raise FixtureError("Backend did not become ready after restart")


def percentile(samples, percent):
    return round(sorted(samples)[math.ceil(len(samples) * percent / 100) - 1], 2)


def probe(client, operation):
    name, method, path, body = operation
    result = client.request(method, path, body)
    if name == "suggestions":
        if len(result["items"]) != 5:
            raise FixtureError("Expected five suggestions in the 500-title fixture")
        return
    first_page = result["page"]["totalElements"] == 500 and len(result["items"]) == 20
    if not first_page or result.get("approximate"):
        raise FixtureError(f"Expected the first page of 500 strict matches from {name}")


def measure(client, project, email, password, cold_samples, warm_samples, endpoints=()):
    if not project.startswith("vod-sr4-"):
        raise FixtureError("Measure only on a disposable vod-sr4-* project")
    nginx = local_service(project, "nginx")
    binding = docker("port", nginx, "80/tcp")
    if binding != f"127.0.0.1:{client.port}":
        raise FixtureError("The benchmark URL must be the selected project's loopback edge")
    backend = local_service(project, "backend")
    health = CatalogClient(client.origin)
    operations = [operation for operation in TIMED_OPERATIONS if not endpoints or operation[0] in endpoints]
    samples = defaultdict(list)

    def record(mode, trial, operation):
        started_at = datetime.now(timezone.utc).isoformat()
        probe(client, operation)
        endpoint = operation[0]
        elapsed = client.last_ms
        samples[endpoint, mode].append(elapsed)
        sample = dict(type="sample", endpoint=endpoint, mode=mode, trial=trial,
                      started_at_utc=started_at, elapsed_ms=elapsed)
        print(json.dumps(sample), flush=True)

    client.login(email, password)
    for operation in operations:
        probe(client, operation)
    for trial in range(1, cold_samples + 1):
        for operation in operations:
            # Renew before restart so the measured endpoint is the first catalog request in that JVM.
            client.login(email, password)
            docker("restart", backend)
            wait_for_backend(health)
            record("cold", trial, operation)
    client.login(email, password)
    for _ in range(5):
        for operation in operations:
            probe(client, operation)
    for trial in range(1, warm_samples + 1):
        for operation in operations:
            record("warm", trial, operation)
    for (name, mode), timings in samples.items():
        summary = dict(type="summary", endpoint=name, mode=mode, samples=len(timings),
                       p50_ms=percentile(timings, 50), max_ms=round(max(timings), 2))
        # With fewer samples, these nearest ranks are necessarily just the observed maximum.
        if len(timings) >= 20:
            summary["p95_ms"] = percentile(timings, 95)
        if len(timings) >= 100:
            summary["p99_ms"] = percentile(timings, 99)
        print(json.dumps(summary))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    seed = commands.add_parser("seed", help="populate the curated or 500-title fixture")
    seed.add_argument("--count", type=int, choices=(4, 500), default=4)
    admin = commands.add_parser("make-admin", help="promote a registered local account")
    benchmark = commands.add_parser("measure", help="measure a disposable 500-title stack")
    benchmark.add_argument("--cold-samples", type=int, default=10)
    benchmark.add_argument("--warm-samples", type=int, default=100)
    benchmark.add_argument("--endpoint", action="append", choices=[op[0] for op in TIMED_OPERATIONS],
                           help="select an endpoint, repeat for more endpoints (default: all)")
    for command in (seed, admin, benchmark):
        command.add_argument("--email", required=True)
    for command in (admin, benchmark):
        command.add_argument("--project", required=True)
    for command in (seed, benchmark):
        command.add_argument("--base-url", required=True)
    args = parser.parse_args()
    try:
        if args.command == "make-admin":
            make_admin(args.project, args.email)
            print("ROLE_ADMIN verified. Sign in again to use the role.")
            return
        client = CatalogClient(args.base_url)
        password = getpass("Local account password: ")
        if args.command == "seed":
            if "ROLE_ADMIN" not in client.login(args.email, password):
                raise FixtureError("The seed account must have ROLE_ADMIN")
            print(json.dumps(seed_catalog(client, args.count)))
        else:
            if args.cold_samples < 1 or args.warm_samples < 1:
                raise FixtureError("Sample counts must be positive")
            measure(client, args.project, args.email, password, args.cold_samples, args.warm_samples, args.endpoint)
    except (FixtureError, ValueError, OSError, HTTPException, subprocess.SubprocessError) as error:
        parser.exit(1, f"Fixture failed: {error}\n")


if __name__ == "__main__":
    main()
