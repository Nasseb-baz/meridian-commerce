#!/usr/bin/env python3
"""Loopback-only runner for the fixed university demonstration workflows."""
import argparse
from datetime import datetime, timezone
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import signal
import sqlite3
import subprocess
import sys
import threading
import time
from urllib.error import URLError
from urllib.request import Request, urlopen
import uuid


ROOT = Path(__file__).resolve().parent.parent
RUNTIME = ROOT / ".demo-runtime"
PORT = 7316
ADDRESS = ("127.0.0.1", PORT)
WORKERS = ("worker1", "worker2", "worker3")
ACTIVE = {"Queued", "Running", "Recovering"}
LOCK = threading.RLock()
STOP = threading.Event()
CANCEL = threading.Event()
ENV = {line.partition("=")[0]: line.partition("=")[2] for line in (ROOT / ".env").read_text().splitlines()
       if line and not line.startswith("#") and "=" in line}
MANIFEST = {entry["id"]: entry for entry in json.loads((ROOT / "resources/demo-tests.json").read_text())}

# No part of an HTTP request is passed as shell source, a filesystem path or command arguments.
JOBS = {
    "rest": (["make", "verify"], 105, (), ()),
    "inventory": (["python3", "scripts/web_checks.py", "inventory"], 95, (), ("inventory-web",)),
    "inventory-outage": (["make", "inventory-outage"], 110, ("inventory",), ()),
    "cache": (["python3", "scripts/web_checks.py", "cache"], 85, (), ("cache-web",)),
    "query-tests": (["make", "test-req6"], 180, (), ("integration",)),
    "messaging": (["make", "backlog"], 170, WORKERS, ()),
    "retry": (["python3", "scripts/requirement6.py", "retry"], 160, ("mailpit",), ("retry-trace",)),
    "failed-job": (["python3", "scripts/phase1.py", "retry-exhausted"], 200, ("mailpit",), ()),
    "realtime": (["make", "realtime"], 75, (), ()),
    "load": (["make", "demo-load"], 110, (), ("k6-normal",)),
    "failover": (["make", "demo-replica-failure"], 180, ("app2",), ("alert-replica",)),
    "replica-alert": (["make", "demo-replica-failure"], 180, ("app2",), ("alert-replica",)),
    "queue-alert": (["make", "demo-queue-alert"], 235, WORKERS, ("alert-queue",)),
    "error-alert": (["make", "demo-error-alert"], 350, ("inventory",), ("alert-errors",)),
    "trace": (["make", "demo-trace"], 160, ("publisher",), ("order-trace",)),
    "security": (["make", "demo-security"], 130, (), ("security",)),
}
ALL = ("query-tests", "load", "replica-alert", "queue-alert", "error-alert", "trace", "security", "retry")
AUTH = hmac.new(ENV.get("APP_KEY", "").encode(), b"commerce-web-runner/v1", hashlib.sha256).hexdigest()
SECRET_VALUES = [value.strip("\"'") for key, value in ENV.items()
                 if re.search(r"password|secret|token|key", key, re.I) and len(value) >= 8]
JWT = re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}")
CREDENTIAL_LINE = re.compile(r"(?i)\b(?:authorization|cookie|password(?:_confirmation)?|jwt_secret|app_key|api_key|access_token|client_secret)\s*[:=]")
COLOR = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def utc():
    return datetime.now(timezone.utc).isoformat()


def child_env(run=None):
    env = {key: os.environ[key] for key in ("HOME", "PATH", "LANG", "TMPDIR", "USER") if key in os.environ}
    env["PATH"] = str(Path.home() / ".local/bin") + ":" + str(Path.home() / ".docker/bin") + ":/usr/local/bin:/usr/bin:/bin:" + env.get("PATH", "")
    env.update(DOCKER_CONTEXT="desktop-linux", COMPOSE_FILE=str(ROOT / "docker-compose.yml"),
               COMPOSE_PROJECT_NAME="distributed-commerce", DEMO_HTTP_EVIDENCE="1", PYTHONUNBUFFERED="1")
    if run:
        env["COMMERCE_EVIDENCE_DIR"] = str(RUNTIME / "evidence" / run)
    return env


def compose(*args, timeout=70):
    return subprocess.run(["docker", "compose", *args], cwd=ROOT, env=child_env(),
                          text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)


def local_stack():
    if ENV.get("APP_ENV", "").strip("\"'") != "local" or len(ENV.get("APP_KEY", "")) < 24:
        return False
    check = subprocess.run(["docker", "info", "--format", "{{.OperatingSystem}}"], cwd=ROOT,
                           env=child_env(), capture_output=True, text=True, timeout=12)
    return check.returncode == 0 and check.stdout.strip() == "Docker Desktop"


def db():
    connection = sqlite3.connect(RUNTIME / "runs.sqlite3", timeout=10)
    connection.execute("CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, record TEXT NOT NULL)")
    return connection


def persist(row):
    with db() as conn:
        conn.execute("INSERT OR REPLACE INTO runs (id, record) VALUES (?, ?)", (row["id"], json.dumps(row)))


def fetch(run_id):
    with db() as conn:
        row = conn.execute("SELECT record FROM runs WHERE id = ?", (run_id,)).fetchone()
        return json.loads(row[0]) if row else None


def history(include_output=False):
    with db() as conn:
        rows = [json.loads(row[0]) for row in conn.execute("SELECT record FROM runs ORDER BY rowid DESC LIMIT 150")]
    for row in rows:
        row.pop("pid", None)
        if not include_output:
            row.pop("output", None)
    return rows


def sanitized(line):
    line = COLOR.sub("", line)
    line = "".join(char for char in line if char.isprintable() or char == "\t")
    if CREDENTIAL_LINE.search(line):
        return "[redacted diagnostic]"
    for value in SECRET_VALUES:
        line = line.replace(value, "[redacted]")
    return JWT.sub("[redacted token]", line)[:950]


def add_line(run_id, line):
    with LOCK:
        row = fetch(run_id)
        row["output"] = (row["output"] + [sanitized(line)])[-600:]
        persist(row)


def update(run_id, **values):
    with LOCK:
        row = fetch(run_id)
        row.update(values)
        persist(row)


def restoration(affected):
    if not affected:
        return True, "No service interruption requested."
    try:
        if not local_stack():
            return False, "Local Docker Desktop verification failed."
        result = compose("start", "--wait", "--wait-timeout", "48", *affected)
        running = compose("ps", "--status", "running", "--services", timeout=12)
        if result.returncode == 0 and running.returncode == 0 and set(affected) <= set(running.stdout.split()):
            return True, "Restored " + ", ".join(affected) + "."
    except (OSError, subprocess.TimeoutExpired):
        pass
    return False, "Service recovery needs attention. Run make demo-reset locally."


def details(run_id, files):
    results = {}
    for name in files:
        path = RUNTIME / "evidence" / run_id / (name + ".json")
        try:
            source = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        if name in {"order-trace", "retry-trace"}:
            if "orders" in source:
                results[name] = {"orders": [{"order_id": row["order_id"], "correlation_id": row["correlation_id"]}
                                            for row in source["orders"]]}
            else:
                results[name] = {key: source[key] for key in ("order_id", "correlation_id") if key in source}
        else:
            results[name] = source
    return results


def stop_group(process):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=12)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=6)
    except ProcessLookupError:
        pass


def run_step(run_id, test):
    argv, timeout, affected, evidence = JOBS[test]
    del argv
    if affected and not local_stack():
        return False, False, "Local Docker Desktop verification failed.", {}
    process = subprocess.Popen([sys.executable, str(Path(__file__)), "step", run_id, test],
                               cwd=ROOT, env=child_env(run_id), stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, text=True, errors="replace", start_new_session=True)
    update(run_id, pid=process.pid)

    def read_output():
        for line in process.stdout:
            add_line(run_id, line.rstrip())

    reader = threading.Thread(target=read_output, daemon=True)
    reader.start()
    deadline = time.monotonic() + timeout
    timed_out = False
    while process.poll() is None:
        if CANCEL.is_set() or STOP.is_set():
            stop_group(process)
            break
        if time.monotonic() > deadline:
            timed_out = True
            stop_group(process)
            break
        time.sleep(.25)
    reader.join(timeout=4)
    if timed_out:
        add_line(run_id, "The fixed execution timeout expired.")
    update(run_id, state="Recovering" if affected else "Running", stage="Checking service recovery", pid=None)
    recovered, recovery = restoration(affected)
    return process.returncode == 0 and not timed_out and recovered, recovered, recovery, details(run_id, evidence)


def run_job(run_id, test):
    started = time.monotonic()
    sequence = ALL if test == "all-req6" else (test,)
    ok = True
    recovery_ok = True
    recovery = "No service interruption requested."
    step_results = []
    update(run_id, state="Running", started_at=utc(), total_steps=len(sequence))
    try:
        for index, step in enumerate(sequence, start=1):
            if CANCEL.is_set() or STOP.is_set():
                break
            update(run_id, state="Running", current_step=index, stage=MANIFEST[step]["title"], active_test=step)
            result, recovered, note, evidence = run_step(run_id, step)
            ok = ok and result
            recovery_ok = recovery_ok and recovered
            if JOBS[step][2]:
                recovery = note
            step_results.append({"test": step, "passed": result, "recovery": note, "evidence": evidence})
            update(run_id, steps=step_results, recovery=recovery)
            if not recovered:
                break
    except Exception as error:
        ok = False
        add_line(run_id, "Runner error: " + type(error).__name__ + ".")
        active = fetch(run_id).get("active_test")
        update(run_id, state="Recovering", stage="Restoring affected services")
        recovery_ok, recovery = restoration(JOBS[active][2] if active in JOBS else ())
    cancelled = CANCEL.is_set() or STOP.is_set()
    update(run_id, state="Failed" if not recovery_ok else ("Cancelled" if cancelled else ("Passed" if ok else "Failed")),
           finished_at=utc(), duration_seconds=round(time.monotonic()-started, 2),
           recovery=recovery, active_test=None, pid=None, stage="Complete")


def recover_interrupted():
    for item in history():
        if item["state"] not in ACTIVE:
            continue
        row = fetch(item["id"])
        pid = row.get("pid")
        if isinstance(pid, int) and pid > 1:
            control = subprocess.run(["ps", "-p", str(pid), "-o", "pgid=", "-o", "command="],
                                     text=True, capture_output=True, timeout=5).stdout.strip()
            if control.startswith(str(pid) + " ") and f"demo_runner.py step {row['id']} " in control:
                try:
                    os.killpg(pid, signal.SIGTERM)
                    time.sleep(1)
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        update(row["id"], state="Recovering", stage="Recovering interrupted execution")
        active = row["active_test"]
        ok, note = restoration(JOBS[active][2] if active in JOBS else ())
        update(row["id"], state="Cancelled" if ok else "Failed", stage="Interrupted", finished_at=utc(),
               recovery=note, active_test=None, pid=None)


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(4)
        super().setup()

    def log_message(self, *_):
        pass

    def reply(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        credential = self.headers.get("Authorization", "")
        if not credential.isascii() or not hmac.compare_digest(credential, "Bearer " + AUTH):
            self.reply(401, {"message": "Runner credentials required."})
            return False
        return True

    def do_GET(self):
        if not self.authorized():
            return
        if self.path == "/runs":
            return self.reply(200, {"runs": history()})
        match = re.fullmatch(r"/runs/([0-9a-f-]{36})", self.path)
        row = fetch(match[1]) if match else None
        if row:
            row.pop("pid", None)
            return self.reply(200, row)
        self.reply(404, {"message": "Run not found."})

    def do_POST(self):
        if not self.authorized():
            return
        if STOP.is_set():
            return self.reply(503, {"message": "Runner is shutting down."})
        with LOCK:
            active = next((row for row in history() if row["state"] in ACTIVE), None)
            cancellation = re.fullmatch(r"/runs/([0-9a-f-]{36})/cancel", self.path)
            if cancellation:
                if active is None or active["id"] != cancellation[1]:
                    return self.reply(409, {"message": "This run is no longer active."})
                CANCEL.set()
                update(active["id"], stage="Cancelling and restoring services")
                return self.reply(202, {"id": active["id"], "cancellation_requested": True})
            if self.path != "/runs":
                return self.reply(404, {"message": "Unknown runner operation."})
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 256:
                    raise ValueError
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict) or set(data) != {"test", "confirmed"}:
                    raise ValueError
                test = data["test"]
                if not isinstance(test, str) or test not in MANIFEST or type(data["confirmed"]) is not bool:
                    raise ValueError
            except (ValueError, TimeoutError):
                return self.reply(422, {"message": "Send a known test ID and boolean confirmation only."})
            if MANIFEST[test]["disruptive"] and not data["confirmed"]:
                return self.reply(422, {"message": "Please confirm the controlled interruption."})
            if active:
                return self.reply(409, {"message": "Another demonstration is active.", "active": active["id"]})
            run_id = str(uuid.uuid4())
            (RUNTIME / "evidence" / run_id).mkdir(parents=True)
            row = {"id": run_id, "test": test, "requirement": MANIFEST[test]["requirement"],
                   "state": "Queued", "stage": "Waiting to start", "created_at": utc(),
                   "started_at": None, "finished_at": None, "duration_seconds": None,
                   "current_step": 0, "total_steps": 1, "active_test": None,
                   "output": [], "steps": [], "recovery": None}
            persist(row)
            CANCEL.clear()
            threading.Thread(target=run_job, args=(run_id, test), daemon=True).start()
            return self.reply(202, {"id": run_id, "state": "Queued"})


def serve():
    if set(MANIFEST) != {*JOBS, "all-req6"} or not local_stack():
        raise SystemExit("Runner requires the local Compose project on Docker Desktop.")
    signal.signal(signal.SIGTERM, lambda *_: STOP.set())
    signal.signal(signal.SIGINT, lambda *_: STOP.set())
    with ThreadingHTTPServer(ADDRESS, Handler) as server:
        recover_interrupted()
        (RUNTIME / "runner.pid").write_text(str(os.getpid()))
        server.timeout = .5
        while not STOP.is_set():
            server.handle_request()
        while any(row["state"] in ACTIVE for row in history()):
            time.sleep(.5)


def running():
    try:
        with urlopen(Request(f"http://{ADDRESS[0]}:{PORT}/runs",
                             headers={"Authorization": "Bearer " + AUTH}), timeout=1) as response:
            return response.status == 200
    except (URLError, TimeoutError):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("start", "stop", "serve", "step"))
    parser.add_argument("run", nargs="?")
    parser.add_argument("test", nargs="?")
    args = parser.parse_args()
    os.umask(0o077)
    RUNTIME.mkdir(exist_ok=True)
    if args.action == "step":
        if not args.run or not re.fullmatch(r"[0-9a-f-]{36}", args.run) or args.test not in JOBS:
            raise SystemExit(2)
        raise SystemExit(subprocess.run(JOBS[args.test][0], cwd=ROOT, env=child_env(args.run)).returncode)
    if args.action == "serve":
        return serve()
    if args.action == "stop":
        if running():
            pid = int((RUNTIME / "runner.pid").read_text())
            os.kill(pid, signal.SIGTERM)
            print("Stopping runner and waiting for active service recovery.", flush=True)
            for _ in range(180):
                status = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True)
                if status.returncode != 0 or status.stdout.strip().startswith("Z"):
                    print("Local demonstration runner stopped.")
                    return
                time.sleep(.5)
            raise SystemExit("Runner recovery is still in progress. Check .demo-runtime/runner.log.")
        return
    if not running():
        with (RUNTIME / "runner.log").open("ab") as output:
            process = subprocess.Popen([sys.executable, str(Path(__file__)), "serve"], cwd=ROOT,
                                       stdout=output, stderr=output, start_new_session=True)
        for _ in range(32):
            if running():
                break
            if process.poll() is not None:
                raise SystemExit("Runner did not start. Check .demo-runtime/runner.log.")
            time.sleep(.5)
        else:
            raise SystemExit("Runner is not ready. Check .demo-runtime/runner.log.")
    print(f"Local demonstration runner ready on {ADDRESS[0]}:{PORT}.")


if __name__ == "__main__":
    main()
