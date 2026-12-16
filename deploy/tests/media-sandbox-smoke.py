#!/usr/bin/env python3
"""Exercise the opt-in D8 service on an isolated local Docker engine. No application stack or credentials."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
MOUNT = "/media-sandbox"
BOOT = "00000000-0000-0000-0000-000000000000.supervisor"
ENV = {k: v for k, v in os.environ.items() if not k.startswith(
    ("COMPOSE_", "MEDIA_SANDBOX_", "POSTGRES_", "RABBITMQ_", "MINIO_", "SPRING_", "WORKER_"))}


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def docker(*args, expected=0, timeout=60):
    result = subprocess.run(["docker", *args], capture_output=True, text=True, cwd=ROOT, env=ENV, timeout=timeout)
    if result.returncode != expected:
        raise RuntimeError(f"Docker {args[0]} exited {result.returncode}: {result.stderr[-350:]}")
    return result.stdout.strip()


def shell(container, script, *args):
    return docker("exec", "-w", MOUNT, container, "bash", "-euc", script, "fixture", *args)


def inspect(container):
    return json.loads(docker("inspect", container))[0]


def check_isolation(sandbox, volume):
    details = inspect(sandbox)
    host = details["HostConfig"]
    check(host["NetworkMode"] == host["IpcMode"] == "none", "Network or IPC is enabled")
    check(host["Init"] is True, "Orphan reaper disabled")
    check(host["ReadonlyRootfs"] and host["CapDrop"] == ["ALL"] and not host["CapAdd"], "Root or capabilities")
    check(not host["Privileged"] and "no-new-privileges:true" in host["SecurityOpt"], "Privilege escalation")
    check(details["Config"]["User"] == "10002:10001", "Unexpected uid")
    check([(m["Name"], m["Destination"], m["RW"]) for m in details["Mounts"]] == [(volume, MOUNT, True)],
          "Unexpected mounts")
    for entry in details["Config"]["Env"]:
        check(entry.split("=")[0] in {"PATH", "FFPROBE_PATH", "FFMPEG_PATH", "WORKER_CONCURRENCY",
              "WORKER_TEMP_DIR", "SERVER_PORT", "MEDIA_SANDBOX_DIR"}, "Unexpected environment variable")
    shell(sandbox, r"""
        test "$(id -u)" = 10002
        grep -q '^CapEff:[[:space:]]*0000000000000000$' /proc/self/status
        grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status
        test "$(ls /sys/class/net)" = lo
        if (: > /dev/tcp/192.0.2.1/80) 2>/dev/null; then exit 1; fi
        test ! -d /dev/shm
        for file in /tmp/escape /opt/worker/escape /dev/shm/escape /escape; do
            if (: > "$file") 2>/dev/null; then exit 1; fi
        done
        test "$(stat -f -c %T .)" = tmpfs
        test "$(df -B1 --output=size . | tail -1)" -eq 268435456
        : > capacity
        if dd if=/dev/zero of=capacity bs=1M count=257 2>/dev/null; then exit 1; fi
        test "$(stat -c %s capacity)" -le 268435456
        test "$(df -B1 --output=avail . | tail -1)" -eq 0
        rm capacity
    """)
    print("PASS network, /dev/shm, uid, caps, no-new-privileges, root read-only and tmpfs ENOSPC at 256 MiB")


def check_limits(compose, sandbox, project):
    host = inspect(sandbox)["HostConfig"]
    check(host["Memory"] == host["MemorySwap"] == 512 * 1024**2, "Missing memory bound")
    check(host["PidsLimit"] == 64 and host["NanoCpus"] == 500_000_000, "Missing PID/CPU limit")
    counters = shell(sandbox, r"""
        cd /sys/fs/cgroup
        test "$(cat cpu.max)" = "50000 100000"
        test "$(cat memory.max)" = 536870912
        test "$(cat pids.max)" = 64
        before=$(awk '/nr_throttled/ {print $2}' cpu.stat)
        timeout 2 bash -c 'while true; do :; done' || test $? = 124
        after=$(awk '/nr_throttled/ {print $2}' cpu.stat)
        test "$after" -gt "$before"
        echo "$((after-before)) throttled periods, peak $(cat memory.peak) bytes"
    """)
    # Exercise exhaustion only in short-lived copies, with the same enforced cgroup limits.
    docker(*compose, "run", "--rm", "-T", "--no-deps", "media-sandbox", "bash", "-ec", """
        cd /sys/fs/cgroup
        test "$(cat pids.max)" = 64
        perl -e '
            for (1..66) {
                my $child = fork;
                last unless defined $child;
                if (!$child) { sleep 2; exit 0; }
            }
            1 while wait > 0;
        '
        grep -Eq '^max [1-9]' pids.events
    """)
    memory = project + "-memory"
    try:
        docker(*compose, "run", "-T", "--name", memory, "--no-deps", "media-sandbox", "bash", "-ec",
               'test "$(cat /sys/fs/cgroup/memory.max)" = 536870912 && exec perl -e \'$a="x" x (540*1024*1024)\'',
               expected=137)
        check(inspect(memory)["State"]["OOMKilled"], "No cgroup OOM evidence")
    finally:
        docker("rm", "-f", memory)
    print("PASS 0.5 CPU,", counters, "PID rejection at 64, OOM at 512 MiB")


def pause_ffmpeg(sandbox, job):
    # Stop the real D25 child after exec, without a test flag, replacement binary or changed service command.
    return shell(sandbox, r"""
        umask 0007
        head -c 768 /dev/zero > "$1.in-0"
        printf '%s' '{"operation":"CHECK_FRAME"}' > "$1.request.json.tmp"
        mv "$1.request.json.tmp" "$1.request.json"
        while ((SECONDS < 6)); do
            for comm in /proc/[0-9]*/comm; do
                if read -r name < "$comm" && [[ "$name" = ffmpeg ]]; then
                    pid=$(basename "$(dirname "$comm")")
                    kill -STOP "$pid"
                    kill -0 -- "-$pid"
                    grep -Eq '^Max file size +822 +822' "/proc/$pid/limits"
                    grep -Eq '^Max address space +536870912 +536870912' "/proc/$pid/limits"
                    grep -Eq '^Max cpu time +10 +10' "/proc/$pid/limits"
                    test -f "$1.claimed"
                    test ! -e "$1.rerun"
                    echo "$pid"
                    exit 0
                fi
            done
        done
        exit 1
    """, job)


def terminal(worker, job, status):
    shell(worker, r"""
        for i in {1..200}; do
            if [[ -s "$1.status.json" ]]; then
                test "$(cat "$1.status.json")" = "$2"
                exit
            fi
            sleep .1
        done
        exit 1
    """, job, json.dumps({"status": status}, separators=(",", ":")))


def check_reclaim(compose, sandbox, worker):
    job = str(uuid.uuid4())
    pid = pause_ffmpeg(sandbox, job)
    shell(worker, ': > "$1.cancel"', job)
    terminal(worker, job, "CANCELLED")
    shell(sandbox, 'test ! -d "/proc/$1" && ! kill -0 -- "-$1" 2>/dev/null', pid)
    print("PASS prlimit address space, file size and CPU time, cancelled process group gone")

    job = str(uuid.uuid4())
    pause_ffmpeg(sandbox, job)
    old = shell(worker, "cat " + BOOT)
    # An accidental second supervisor must lose the lock even while a claimed job is stalled.
    docker(*compose, "run", "--rm", "-T", "--no-deps", "media-sandbox", expected=1, timeout=15)
    check(shell(worker, "cat " + BOOT) == old, "Concurrent supervisor replaced the generation")
    shell(worker, 'test ! -e "$1.rerun" && test ! -e "$1.status.json"', job)
    docker("kill", sandbox)
    check(not inspect(sandbox)["State"]["Running"], "Original sandbox still running")
    docker("start", sandbox)
    terminal(worker, job, "DONE")
    shell(worker, 'test -f "$1.rerun" && test "$(stat -c %s "$1.out-0")" = 822', job)
    check(shell(worker, "cat " + BOOT) != old, "Supervisor did not change")
    # Recreate the persistent state of a second interruption before terminal rename.
    docker("kill", sandbox)
    shell(worker, 'rm "$1.status.json" "$1.out-0"', job)
    docker("start", sandbox)
    terminal(worker, job, "FAILED")
    shell(worker, 'test ! -e "$1.out-0"', job)
    print("PASS second supervisor refused, stopped original before restart, one rerun, no third run")


def check_full_exchange(sandbox, worker, resource):
    job = str(uuid.uuid4())
    forged = str(uuid.uuid4())

    def client(action):
        docker("exec", worker, "java", "-XX:-UsePerfData", "-Dloader.path=/classes",
               "-Dloader.main=com.vodplatform.worker.queue.SandboxFenceSmoke", "-cp", "/opt/worker/worker.jar",
               "org.springframework.boot.loader.launch.PropertiesLauncher", MOUNT, job, action)

    # Pre-fill outside the client's short deadline. Leave room for the real request, claim and marker.
    shell(sandbox, r"""
        rm -f members
        echo cancel > action
        if [[ "$1" = blocks ]]; then
            dd if=/dev/zero of=fill-base bs=1M count=254 status=none
        else
            for i in {1..960}; do : > "fill-base-$i"; done
        fi
    """, resource)
    with ThreadPoolExecutor(max_workers=1) as pool:
        dispatch = pool.submit(client, "dispatch")
        shell(sandbox, r"""
            trap 'echo "pressure check failed at line $LINENO for $3" >&2' ERR
            for i in {1..600}; do
                if [[ -s members ]]; then break; fi
                sleep .02
            done
            read -r leader descendant supervisor < members
            test "$(cat /proc/$supervisor/comm)" = java
            kill -STOP "$supervisor"
            test ! -e "$1.cancel"
            test "$(stat -c '%u:%a' "$2")" = 10001:640
            if (: > "$2") 2>/dev/null; then exit 1; fi
            if [[ "$3" = inodes ]]; then
                for i in {1..1024}; do
                    if ! : 2>/dev/null > "fill-$i"; then break; fi
                done
                test "$(df --output=iavail . | tail -1)" -eq 0
            else
                if dd if=/dev/zero of=fill-blocks bs=1M count=3 2>/dev/null; then exit 1; fi
                test "$(df -B1 --output=avail . | tail -1)" -eq 0
            fi
            test ! -e "$1.cancel"
        """, job, BOOT.replace(".supervisor", ".fenced"), resource)
        dispatch.result()
    shell(sandbox, r"""
        umask 0007
        test "$(stat -c %s "$2")" -eq 36
        test "$(cat "$4")" = "$(cat "$2")"
        rm fill-*
        read -r leader descendant supervisor < members
        kill -0 -- "-$leader"
        test ! -e "$1.status.json"
        printf '%s' '{"status":"CANCELLED"}' > "$1.status.json"
        printf %s "$3" > "$2"
    """, job, BOOT, forged, BOOT.replace(".supervisor", ".fenced"))
    shell(worker, 'test -w "$1.status.json"', job)
    client("successor")
    docker("kill", sandbox)
    check(not inspect(sandbox)["State"]["Running"], "Old supervisor still running")
    docker("start", sandbox)
    shell(worker, r"""
        for i in {1..200}; do
            if [[ -s "$1" && "$(cat "$1")" != "$2" ]]; then exit 0; fi
            sleep .05
        done
        exit 1
    """, BOOT, forged)
    client("recovered")
    print(f"PASS tmpfs {resource} exhausted, late terminal + forged BOOT, fresh JVM fenced until sandbox restart")


def check_descendants(compose, temp, project, worker):
    # Only this disposable copy substitutes the executable. Production has no arbitrary command option.
    executable = Path(temp) / "child-fixture"
    executable.write_text("""#!/bin/bash
set -eu
sleep 90 &
echo "$$ $! $PPID" > members
case "$(cat action)" in
    exit) exit 0 ;;
    cancel) wait ;;
    deadline|race) wait ;;
esac
""", encoding="ascii", newline="\n")
    executable.chmod(0o755)
    container = project + "-children"
    docker(*compose, "run", "-d", "--no-deps", "--name", container, "-v", f"{executable}:/usr/bin/ffmpeg:ro",
           "media-sandbox")
    try:
        for resource in ("inodes", "blocks"):
            check_full_exchange(container, worker, resource)
        cases = (("exit", "DONE"), ("cancel", "CANCELLED"), ("deadline", "FAILED"), ("race", "CANCELLED"))
        for action, expected in cases:
            job = str(uuid.uuid4())
            result = shell(container, r"""
                umask 0007
                rm -f members
                echo "$2" > action
                head -c 768 /dev/zero > "$1.in-0"
                printf '%s' '{"operation":"CHECK_FRAME"}' > "$1.request.json.tmp"
                mv "$1.request.json.tmp" "$1.request.json"
                for i in {1..500}; do
                    if [[ -s members ]]; then break; fi
                    sleep .02
                done
                read -r leader descendant supervisor < members
                if [[ "$2" = cancel ]]; then : > "$1.cancel"; fi
                if [[ "$2" = race ]]; then
                    # Make both events observable in one decision, independent of poll timing.
                    test "$(cat /proc/$supervisor/comm)" = java
                    kill -STOP "$supervisor"
                    sleep 21
                    test ! -s "$1.status.json"
                    kill -0 -- "-$leader"
                    : > "$1.cancel"
                    kill -CONT "$supervisor"
                fi
                for i in {1..1500}; do
                    if [[ -s "$1.status.json" ]]; then
                        if kill -0 -- "-$leader" 2>/dev/null || [[ -d "/proc/$descendant" ]]; then
                            echo "group remains at terminal" >&2
                            exit 1
                        fi
                        test "$(cat "$1.status.json")" = "$3"
                        echo "leader=$leader descendant=$descendant"
                        exit 0
                    fi
                    sleep .02
                done
                exit 1
            """, job, action, json.dumps({"status": expected}, separators=(",", ":")))
            print(f"PASS {action} {expected} {result} group absent on first observed terminal")
    finally:
        docker("rm", "-f", container)


def run(image):
    project = "vod-p08-" + uuid.uuid4().hex[:12]
    volume = project + "_media_sandbox"
    worker = project + "-client"
    classes = ROOT / "worker/queue/target/test-classes"
    check((classes / "com/vodplatform/worker/queue/SandboxClientSmoke.class").is_file(), "Compile worker tests first")
    docker("image", "inspect", image)
    base = ["compose", "--env-file", os.devnull, "-p", project, "-f", "deploy/docker-compose.yml"]
    check("media-sandbox" not in docker(*base, "config", "--services"), "Sandbox enabled by default")
    with tempfile.TemporaryDirectory() as temp:
        overlay = Path(temp) / "fixture.json"
        overlay.write_text(json.dumps({"services": {"media-sandbox": {"image": image}}}), encoding="utf-8")
        compose = base + ["-f", "deploy/docker-compose.sandbox.yml", "-f", str(overlay)]
        try:
            docker(*compose, "create", "--no-build", "media-sandbox")
            sandbox = docker(*compose, "ps", "-a", "-q", "media-sandbox")
            check(len(sandbox.splitlines()) == 1, "Expected one sandbox")
            docker("run", "-d", "--name", worker, "--network", "none", "--read-only", "--cap-drop", "ALL",
                   "--security-opt", "no-new-privileges", "--no-healthcheck", "--mount",
                   f"type=volume,src={volume},dst={MOUNT},volume-nocopy", "--mount",
                   f"type=bind,src={classes},dst=/classes,readonly", image, "sleep", "240")
            check_descendants(compose, temp, project, worker)
            docker("start", sandbox)
            check_isolation(sandbox, volume)
            check_limits(compose, sandbox, project)
            docker("exec", worker, "java", "-XX:-UsePerfData", "-Dloader.path=/classes",
                   "-Dloader.main=com.vodplatform.worker.queue.SandboxClientSmoke", "-cp", "/opt/worker/worker.jar",
                   "org.springframework.boot.loader.launch.PropertiesLauncher", MOUNT, "256")
            print("PASS four worker uid 10001 round trips, reused UUID and pixel validation")
            check_reclaim(compose, sandbox, worker)
        finally:
            try:
                docker("rm", "-f", worker)
            finally:
                docker(*compose, "down", "--volumes", "--timeout", "3")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", help="Locally built worker image")
    run(parser.parse_args().image)
