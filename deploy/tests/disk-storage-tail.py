"""Local ADR-016 D4 probe. Runs only against an isolated, loopback Docker fixture."""
import contextlib
import datetime
import hashlib
import hmac
import http.client
import os
import re
import secrets
import socket
import subprocess
import time
import xml.etree.ElementTree as ET

IMAGE = "docker.io/pgsty/silo:RELEASE.2026-11-12T00-00-00Z@sha256:c20d112390b9a9ce8c11b8af95ad35bcaa62f4759663c09c936cd8d2b511f329"
SLOTS = 96
BODY = 5 * 1024 * 1024
BOUND = SLOTS * BODY
WAIT = 15
BUCKET = "/d4-fixture"
NAME = "vod-d4-" + secrets.token_hex(5)
USER = "d4fixture"
PASSWORD = "fixture-" + secrets.token_hex(20)
PAYLOAD = os.urandom(BODY)


def docker(*args, check=True, env=None):
    result = subprocess.run(["docker", *args], env=env, text=True, capture_output=True, timeout=120)
    if check and result.returncode:
        raise RuntimeError(f"Docker {args[0]} failed. Output withheld.")
    return result.stdout.strip()


def sign(key, msg):
    return hmac.digest(key, msg.encode(), "sha256")


def headers(host, method, path):
    now = datetime.datetime.now(datetime.timezone.utc)
    date = now.strftime("%Y%m%d")
    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    scope = f"{date}/us-east-1/s3/aws4_request"
    unsigned = "UNSIGNED-PAYLOAD"
    names = "host;x-amz-content-sha256;x-amz-date"
    canonical = f"{method}\n{path}\n\nhost:{host}\nx-amz-content-sha256:{unsigned}\nx-amz-date:{stamp}\n\n{names}\n{unsigned}"
    digest = hashlib.sha256(canonical.encode()).hexdigest()
    key = sign(sign(sign(sign(("AWS4" + PASSWORD).encode(), date), "us-east-1"), "s3"), "aws4_request")
    signature = sign(key, f"AWS4-HMAC-SHA256\n{stamp}\n{scope}\n{digest}").hex()
    auth = f"AWS4-HMAC-SHA256 Credential={USER}/{scope}, SignedHeaders={names}, Signature={signature}"
    return {"Host": host, "X-Amz-Content-Sha256": unsigned, "X-Amz-Date": stamp, "Authorization": auth}


def call(port, method, path, data=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        conn.request(method, path, data, headers(f"127.0.0.1:{port}", method, path))
        response = conn.getresponse()
        return response.status, response.read()
    finally:
        conn.close()


def objects(port):
    status, data = call(port, "GET", BUCKET)
    assert status == 200, f"Cannot list fixture bucket, status {status}"
    return {item.findtext("{*}Key"): int(item.findtext("{*}Size"))
            for item in ET.fromstring(data).findall("{*}Contents")}


def allocation():
    for _ in range(8):
        result = subprocess.run(["docker", "exec", NAME, "du", "-sk", "/data"],
                                text=True, capture_output=True, timeout=10)
        if result.returncode == 0:
            return int(result.stdout.split()[0]) * 1024
        # A committed object can rename its temporary file during tree traversal.
        if not result.stderr or any("No such file or directory" not in line
                                    for line in result.stderr.strip().splitlines()):
            raise RuntimeError("Cannot measure fixture allocation")
        time.sleep(0.15)
    raise RuntimeError("Allocation traversal did not stabilize")


def open_put(port, key, partial_headers=False, first_chunk=None):
    path = f"{BUCKET}/{key}"
    head = headers(f"127.0.0.1:{port}", "PUT", path)
    head.update({"Content-Length": str(BODY), "Expect": "100-continue", "Connection": "close"})
    request = (f"PUT {path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in head.items())).encode()
    conn = socket.create_connection(("127.0.0.1", port), timeout=15)
    try:
        start = time.monotonic()
        conn.sendall(request if partial_headers else request + b"\r\n")
        if partial_headers:
            conn.close()
            return
        if first_chunk:
            try:
                conn.sendall(first_chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass
        raw = b""
        while b"\r\n\r\n" not in raw and len(raw) < 8192:
            new = conn.recv(4096)
            if not new:
                break
            raw += new
        status = re.match(rb"HTTP/1\.[01] (\d{3}) ", raw)
        assert status is not None, "Silo did not return a valid status"
        return conn, int(status[1]), (time.monotonic() - start) * 1000
    except BaseException:
        conn.close()
        raise


def saturation(port, mode):
    before = allocation()
    prefix = f"{mode}-"
    with contextlib.ExitStack() as stack:
        active = []
        for i in range(SLOTS):
            conn, status, _ = open_put(port, f"{prefix}{i:03d}")
            stack.callback(conn.close)
            assert status == 100, f"Slot {i} returned {status}, expected admission"
            active.append(conn)

        settled = allocation()
        conn, status, ms = open_put(port, f"refused-{mode}", first_chunk=PAYLOAD[:65536])
        conn.close()
        assert status == 429, f"Extra PUT returned {status}"
        open_put(port, f"partial-header-{mode}", partial_headers=True)
        time.sleep(1)
        after_refusal = allocation()
        print(f"{mode}: 96 admitted, extra PUT with body prefix returned 429 in {ms:.1f} ms. "
              f"Allocation change with admitted writers held idle: {after_refusal - settled} bytes", flush=True)
        assert after_refusal <= settled, "Refusal increased allocated data"

        # Full bodies may commit without a response. Partial bodies must not commit.
        size = BODY if mode == "full" else BODY // 2
        for conn in active:
            conn.sendall(memoryview(PAYLOAD)[:size])
            conn.close()

    stopped = time.monotonic()
    trace = []
    offsets = (0, 1, 5, *range(WAIT, WAIT + 21))
    if mode == "full":
        offsets += (45, 60, 90, 120)
    for offset in offsets:
        time.sleep(max(0, stopped + offset - time.monotonic()))
        trace.append((offset, allocation()))
    at_release = dict(trace)[WAIT]
    late = max(0, *(allocated - at_release for offset, allocated in trace if offset >= WAIT))
    listed = objects(port)
    assert not any(k.startswith(("refused-", "partial-header-")) for k in listed), "Rejected object present"
    committed = {k: v for k, v in listed.items() if k.startswith(prefix)}
    assert all(v == BODY for v in committed.values())
    if mode == "partial":
        assert not committed, "Incomplete object was committed"
    print(f"{mode}: admitted objects committed {len(committed)}, logical bytes {sum(committed.values())}; "
          f"allocated before {before}; samples (seconds, bytes) {trace}; "
          f"post-release peak observed growth {late} bytes (bound {BOUND})", flush=True)
    if mode == "full":
        for path in ("/data/d4-fixture", "/data/.minio.sys/tmp", "/data/.minio.sys/tmp/.trash"):
            try:
                print(f"final fixture allocation {path}: {docker('exec', NAME, 'du', '-sk', path)}", flush=True)
            except RuntimeError:
                print(f"fixture allocation unavailable for {path}", flush=True)
    assert late <= BOUND, "Observed post-release allocation surpassed D4 bound"


def before_dispatch(port):
    # Establish live keep-alive connections before freezing only this disposable server.
    with contextlib.ExitStack() as stack:
        clients = []
        for _ in range(3):
            client = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
            stack.callback(client.close)
            client.request("GET", "/minio/health/live")
            response = client.getresponse()
            assert response.status == 200
            response.read()
            assert client.sock
            clients.append(client)
        docker("pause", NAME)
        try:
            for index, client in enumerate(clients):
                path = f"{BUCKET}/held-{index}"
                head = headers(f"127.0.0.1:{port}", "PUT", path)
                head["Content-Length"] = str(131072 if index == 1 else 65536)
                client.request("PUT", path, PAYLOAD[:65536], head)
                if index != 2:
                    client.close()
            time.sleep(WAIT + 2)
        finally:
            docker("unpause", NAME)
        assert clients[2].getresponse().status == 200
    time.sleep(3)
    assert objects(port) == {"sanity": 5, "held-2": 65536}
    print("Only the connected control committed after delayed dispatch", flush=True)


def main():
    if not __debug__:
        raise RuntimeError("Assertions required")
    docker("image", "inspect", IMAGE)
    fixture_env = dict(os.environ, MINIO_ROOT_USER=USER, MINIO_ROOT_PASSWORD=PASSWORD)
    docker("run", "-d", "--name", NAME, "--label", "vod.audit=d4", "--publish", "127.0.0.1::9000",
           "-e", "MINIO_ROOT_USER", "-e", "MINIO_ROOT_PASSWORD",
           "-e", f"MINIO_API_REQUESTS_MAX={SLOTS}",
           IMAGE, "server", "/data", "--address", ":9000", env=fixture_env)
    try:
        port = int(docker("port", NAME, "9000/tcp").rsplit(":", 1)[1])
        for _ in range(45):
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
                try:
                    conn.request("GET", "/minio/health/live")
                    if conn.getresponse().status == 200:
                        break
                finally:
                    conn.close()
            except OSError:
                pass
            time.sleep(1)
        else:
            raise RuntimeError("Isolated Silo fixture did not start")
        status, _ = call(port, "PUT", BUCKET)
        assert status == 200, f"Bucket fixture creation failed ({status})"
        status, _ = call(port, "PUT", f"{BUCKET}/sanity", b"probe")
        assert status == 200 and objects(port) == {"sanity": 5}, "Signing sanity check failed"
        before_dispatch(port)
        saturation(port, "partial")
        saturation(port, "full")
    finally:
        docker("rm", "-f", "-v", NAME, check=False)
        assert not docker("ps", "-aq", "--filter", f"name=^{NAME}$"), "D4 fixture cleanup failed"


if __name__ == "__main__":
    main()
