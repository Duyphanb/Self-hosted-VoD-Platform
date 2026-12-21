#!/usr/bin/env python3
"""Verify ADR-015 D15 through an isolated running Compose stack.

Run last: the caller owns and tears down the stack after this test stops its backend.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[2]
SEARCH = "/api/v1/search"
SUGGESTIONS = SEARCH + "/suggestions"
TITLES = "/api/v1/titles"


def docker(*args, include_stderr=False):
    result = subprocess.run(["docker", *args], cwd=ROOT, capture_output=True, encoding="utf-8",
                            errors="replace", timeout=60)
    assert result.returncode == 0, "Docker check failed; output withheld to protect fixture data"
    return result.stdout + result.stderr if include_stderr else result.stdout


def request(port, path, *, body=None, token=None, timeout=15):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    headers = {"X-Request-ID": "spoofed-client-id", "Cookie": "fixture=private-cookie-139"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if path.startswith("/api/v1/auth/"):
        headers["Origin"] = f"http://127.0.0.1:{port}"
    try:
        connection.request("POST" if body is not None else "GET", path, body, headers)
        response = connection.getresponse()
        ids = response.headers.get_all("X-Request-ID", [])
        assert len(ids) == 1 and re.fullmatch(r"[a-f0-9]{32}", ids[0]), "Missing or duplicate public ID"
        payload = response.read()
        data = json.loads(payload) if response.headers.get_content_type() == "application/json" else None
        if data and response.status >= 400:
            assert data.get("requestId") == ids[0], "Error and public header disagree"
        return response.status, data
    finally:
        connection.close()


def rejected_header(port, target):
    # Nginx rejects duplicate Host before choosing any location.
    with socket.create_connection(("127.0.0.1", port), timeout=10) as connection:
        connection.sendall(f"GET {target} HTTP/1.1\r\nHost: localhost\r\nHost: localhost\r\n"
                           "Connection: close\r\n\r\n".encode("ascii"))
        response = http.client.HTTPResponse(connection)
        response.begin()
        return response.status


def verify_configuration(container, *, frontend):
    config = docker("exec", container, "nginx", "-T")
    assert re.findall(r"(?m)^\s*error_log\s+([^;]+);", config) in (
        ["/dev/null"], ["/var/log/nginx/error.log notice", "/dev/null"]
    ), "Effective Nginx configuration contains a request error log"
    assert re.search(r"\bserver\s*\{[^{}]*\berror_log /dev/null;", config), "Server must discard request errors"
    if frontend:
        assert "access_log off;" in config, "Static server must discard its access log"
    else:
        assert re.findall(r"(?m)^\s*access_log\s+([^;]+);", config) == ["/var/log/nginx/access.log vod_edge"]
        format_match = re.search(r"log_format vod_edge\s+([^;]+);", config)
        assert format_match, "Edge must declare its access log format"
        redaction = re.findall(r"map\s+\$uri\s+\$logged_uri\s*\{([^}]+)\}", config)
        assert len(redaction) == 1
        assert redaction[0].split() == [
            "default", "$uri;", "~^/api/v1/admin/titles/[^/]+/images/[^/]+/jobs/by-request/",
            "/api/v1/admin/titles/images/jobs/by-request;",
        ], "Only the normalized URI or a fixed job lookup label may enter the access log"
        fields = set(re.findall(r"\$\w+", format_match[1]))
        assert fields == {"$time_iso8601", "$request_method", "$logged_uri", "$status", "$body_bytes_sent",
                          "$request_time", "$request_id", "$upstream_addr", "$upstream_status",
                          "$upstream_connect_time", "$upstream_response_time"}, "Unsafe edge log format"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--base-url", required=True)
    args = parser.parse_args()
    assert re.fullmatch(r"vod-auth-audit-[a-z0-9][a-z0-9_-]*", args.project), "Use a disposable audit stack"
    url = urlsplit(args.base_url)
    assert url.scheme == "http" and url.hostname == "127.0.0.1" and url.port and url.path in ("", "/")
    compose = ("compose", "--env-file", os.devnull, "-p", args.project, "-f", "deploy/docker-compose.yml")
    containers = {}
    for service in ("nginx", "frontend", "backend"):
        container = docker(*compose, "ps", "-q", service).strip()
        assert re.fullmatch(r"[0-9a-f]{64}", container), "Disposable service is missing"
        owner = docker("inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}',
                       container).strip()
        assert owner == args.project, "Service belongs to a different Compose project"
        containers[service] = container
    assert docker("port", containers["nginx"], "80/tcp").strip() == f"127.0.0.1:{url.port}"
    verify_configuration(containers["nginx"], frontend=False)
    verify_configuration(containers["frontend"], frontend=True)

    marker = "srprivacy" + secrets.token_hex(12)
    credentials = {"email": f"{secrets.token_hex(12)}@example.test", "password": "Audit-" + secrets.token_urlsafe(24)}
    port = url.port
    assert request(port, "/api/v1/auth/register", body=json.dumps({
        **credentials, "displayName": "Search Privacy Fixture"
    }))[0] == 201, "Fixture registration failed"
    status, login = request(port, "/api/v1/auth/login", body=json.dumps(credentials))
    assert status == 200, "Fixture login failed"
    token = login["accessToken"]
    body = json.dumps({"q": marker})
    rejected_ids = []
    for path in (SEARCH, SUGGESTIONS):
        status, search = request(port, path, body=body, token=token)
        assert status == 200 and search["query"] == marker and search["items"] == [], f"Expected empty {path}"
        status, invalid = request(port, path, body='{"q":"' + marker, token=token)
        assert status == 400 and invalid["code"] == "MALFORMED_REQUEST", f"Malformed JSON did not reach {path}"
        rejected_ids.append(invalid["requestId"])
    assert request(port, TITLES + "?genre=" + marker, token=token)[0] == 200, "Catalog filter failed"
    assert request(port, "/?q=" + marker)[0] == 200, "Static server check failed"
    assert rejected_header(port, SEARCH + "?probe=" + marker) == 400, "Nginx did not reject invalid headers"
    assert request(port, TITLES + "?genre=" + marker + "{", token=token)[0] == 400, "Tomcat did not reject target"

    docker(*compose, "stop", "backend")
    # Network drivers can either refuse the connect or let the edge's 60 s connect timeout expire.
    with ThreadPoolExecutor(max_workers=3) as clients:
        requests = [
            clients.submit(request, port, SEARCH, body=body, token=token, timeout=80),
            clients.submit(request, port, SEARCH + "/?probe=" + marker, body=body, token=token, timeout=80),
            clients.submit(request, port, TITLES + "?genre=" + marker, token=token, timeout=80),
        ]
        for pending in requests:
            status, error = pending.result()
            assert status in (502, 504), "Expected an unavailable upstream"
            code = "UPSTREAM_UNAVAILABLE" if status == 502 else "UPSTREAM_TIMEOUT"
            assert error["code"] == code, "Edge must keep the matching ApiError"
        print("PASS D15 stopped backend search, trailing slash and catalog routes", flush=True)
    assert request(port, "/?q=" + marker)[0] == 200, "Static server must remain reachable"

    logs = docker(*compose, "logs", "--no-color", include_stderr=True)
    for value in (marker, token, credentials["password"], credentials["email"],
                  "private-cookie-139", "spoofed-client-id"):
        assert value not in logs, "Sensitive fixture data reached a container log"
    assert len(set(rejected_ids)) == 2
    for identifier in rejected_ids:
        assert any(" POST " in line and identifier in line for line in logs.splitlines()), "Missing edge ID"
        assert any(f"[requestId={identifier}]" in line and "code=MALFORMED_REQUEST" in line
                   for line in logs.splitlines()), "Missing correlated application rejection"
    # Assert request origin for each parser failure using the access log's upstream status field.
    assert re.search(r" GET /api/v1/titles 400 \d+ \S+ \S+ \S+ 400 ", logs), "Missing Tomcat 400 access record"
    assert re.search(r" GET /api/v1/search 400 \d+ \S+ \S+ - - ", logs), "Missing Nginx 400 access record"
    assert re.search(r" POST /api/v1/search/ (502|504) \d+ \S+ \S+ \S+ \1 ", logs), "Missing failed upstream record"
    print("PASS D15: running and stopped backend, both parsers, both Nginx servers, no query markers in logs")


if __name__ == "__main__":
    main()
