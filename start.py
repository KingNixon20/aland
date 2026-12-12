#!/usr/bin/env python3
"""ALand start script.

Boots server.py after checking GitHub for a newer release. When the local
checkout is behind, the script prompts, pulls the update, installs optional
dependencies, and restarts the server on the new version.

Usage:
    python3 start.py                  # check for updates, then run the server
    python3 start.py --yes            # apply available updates without prompting
    python3 start.py --check-only     # print version status and exit
    python3 start.py --no-check       # skip the GitHub check
    python3 start.py --restart        # stop a running server first
    python3 start.py --host 0.0.0.0 --port 8080 --data ./data
    python3 start.py --tunnel auto    # publish outside the LAN (cloudflared/ngrok/ssh)

Anything else is forwarded to server.py (for example --insecure).
"""

from __future__ import annotations

import argparse
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

# Bump this on every release. It is the single source of truth for the app
# version: the GitHub check compares this line on origin/master with the one
# in this file.
ALAND_VERSION = "0.9.0"

REPO_ROOT = Path(__file__).resolve().parent
SERVER_PY = REPO_ROOT / "server.py"
PID_FILE = REPO_ROOT / ".aland-server.pid"
DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 8080
# Remote copy of this script; the version is read out of its ALAND_VERSION line.
GITHUB_START_URLS = (
    "https://raw.githubusercontent.com/KingNixon20/aland/master/start.py",
    "https://raw.githubusercontent.com/KingNixon20/aland/main/start.py",
)
VERSION_LINE_RE = re.compile(r'ALAND_VERSION\s*=\s*[\'"]([^\'"]+)[\'"]')
CHECK_TIMEOUT = 8
STOP_TIMEOUT = 8


# ---- Version helpers -------------------------------------------------------

def parse_version(raw: str):
    """Turns '0.9.0' or 'v1.2.3-beta' into a comparable int tuple."""
    parts = re.findall(r"\d+", str(raw or ""))
    if not parts:
        return ()
    return tuple(int(part) for part in parts[:4])


def version_text(raw: str) -> str:
    return str(raw or "").strip().lstrip("vV")


def is_up_to_date(local: str, remote: str) -> bool:
    """True when local is current or ahead of remote (never downgrade)."""
    local_v = parse_version(local)
    remote_v = parse_version(remote)
    if not remote_v:
        return True
    if not local_v:
        return False
    return local_v >= remote_v


def fetch_remote_version(timeout: float = CHECK_TIMEOUT) -> str:
    """Reads ALAND_VERSION out of the published start.py on GitHub."""
    last_error = ""
    for url in GITHUB_START_URLS:
        try:
            request = urllib.request.Request(url, headers={"User-Agent": f"aland-start/{ALAND_VERSION}"})
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read(200_000).decode("utf-8", "replace")
            match = VERSION_LINE_RE.search(body)
            if match:
                return match.group(1)
            last_error = f"{url} has no ALAND_VERSION line"
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
            last_error = str(error)
    if last_error:
        print(f"[start] could not read the version from GitHub ({last_error})")
    return ""


# ---- Process helpers -------------------------------------------------------

def read_pid_file() -> int | None:
    try:
        text = PID_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if not text.isdigit():
        return None
    pid = int(text)
    return pid if pid > 0 else None


def process_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except (OSError, ProcessLookupError):
        return False
    return True


def read_proc_argv(pid: int) -> list[str] | None:
    try:
        raw = Path(f"/proc/{pid}/cmdline").read_bytes()
    except OSError:
        return None
    return [chunk.decode("utf-8", "replace") for chunk in raw.split(b"\0") if chunk]


def read_proc_cwd(pid: int) -> Path | None:
    try:
        return Path(f"/proc/{pid}/cwd").resolve()
    except OSError:
        return None


def same_dir(a: Path | None, b: Path | None) -> bool:
    if a is None or b is None:
        return False
    try:
        return a.resolve() == b.resolve() or os.path.samefile(a, b)
    except OSError:
        return False


def script_arg_of(argv: list[str]) -> str:
    """The script filename of a python invocation (exact argv item, not a substring)."""
    for item in argv:
        if Path(item).name in {"server.py", "start.py"}:
            return item
    return ""


def process_looks_like_server(pid: int) -> bool:
    """True when the pid is a python process running server.py (or this launcher)."""
    argv = read_proc_argv(pid)
    if argv is None:
        # No /proc (non-Linux): trust the pid file alone.
        return True
    return bool(script_arg_of(argv)) and "python" in argv[0]


def scan_for_server_pid() -> int | None:
    """Finds a running server.py for this repo when the pid file is stale."""
    self_pid = os.getpid()
    try:
        entries = [entry for entry in Path("/proc").iterdir() if entry.name.isdigit()]
    except OSError:
        return None
    candidates: list[tuple[int, str, Path | None]] = []
    for entry in entries:
        pid = int(entry.name)
        if pid == self_pid:
            continue
        argv = read_proc_argv(pid)
        if not argv or "python" not in Path(argv[0]).name:
            continue
        script = script_arg_of(argv)
        if Path(script).name != "server.py":
            continue
        candidates.append((pid, script, read_proc_cwd(pid)))

    preferred = []
    for pid, script, cwd in candidates:
        script_path = Path(script)
        if not script_path.is_absolute():
            script_path = (cwd / script_path) if cwd else script_path
        ours = same_dir(script_path, SERVER_PY) or same_dir(cwd, REPO_ROOT)
        if ours:
            preferred.append(pid)
    if len(preferred) == 1:
        return preferred[0]
    # A lone `python3 server.py` whose cwd is unknown (started from /) is still
    # this repo's server on a one-user install — but only when it is unambiguous.
    if not preferred and len(candidates) == 1:
        return candidates[0][0]
    return None


def port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex((host, port)) == 0


def find_server_pid() -> int | None:
    pid = read_pid_file()
    if pid and process_alive(pid) and process_looks_like_server(pid):
        return pid
    return scan_for_server_pid()


def server_owns_port(pid: int, port: int) -> bool:
    """True when that server process was started for the given port."""
    argv = read_proc_argv(pid) or []
    joined = " ".join(argv)
    if f"--port={port}" in joined or f"--port {port}" in joined:
        return True
    if "--port" not in joined and port == DEFAULT_PORT:
        return True
    return False


def stop_server(pid: int | None = None, *, quiet: bool = False) -> bool:
    """Stops the running ALand server. Returns True when one was stopped."""
    target = pid if pid is not None else find_server_pid()
    if not target:
        if not quiet:
            print("[start] no running server found")
        return False
    if not quiet:
        print(f"[start] stopping server (pid {target})…")
    try:
        os.kill(target, signal.SIGTERM)
    except (OSError, ProcessLookupError):
        if not quiet:
            print("[start] server already stopped")
        try:
            PID_FILE.unlink(missing_ok=True)
        except OSError:
            pass
        return False
    deadline = time.time() + STOP_TIMEOUT
    while time.time() < deadline:
        if not process_alive(target):
            break
        time.sleep(0.15)
    else:
        if not quiet:
            print(f"[start] server did not stop gracefully; killing pid {target}")
        try:
            os.kill(target, signal.SIGKILL)
        except (OSError, ProcessLookupError):
            pass
    try:
        PID_FILE.unlink(missing_ok=True)
    except OSError:
        pass
    return True


def write_pid_file(pid: int) -> None:
    try:
        PID_FILE.write_text(f"{pid}\n", encoding="utf-8")
    except OSError:
        pass


# ---- Update steps ----------------------------------------------------------

def git_pull() -> bool:
    """Fast-forwards the checkout. Returns True on success."""
    command = ["git", "pull", "--ff-only", "origin"]
    print(f"[start] $ {' '.join(command)}")
    result = subprocess.run(command, cwd=REPO_ROOT)
    if result.returncode == 0:
        return True
    print(f"[start] git pull failed (exit {result.returncode})")
    print("[start] tip: commit, stash, or clean local changes, then run start.py again")
    return False


def install_dependencies() -> None:
    """Best-effort optional dependency install (the server itself is stdlib)."""
    def pip_install(*packages: str) -> bool:
        command = [sys.executable, "-m", "pip", "install", *packages]
        result = subprocess.run(command, cwd=REPO_ROOT)
        if result.returncode == 0:
            return True
        # Modern Debian/Ubuntu mark the system interpreter externally managed.
        result = subprocess.run(command + ["--break-system-packages"], cwd=REPO_ROOT)
        return result.returncode == 0

    requirements = REPO_ROOT / "requirements-web.txt"
    if requirements.is_file():
        print("[start] installing optional web dependencies…")
        if not pip_install("-r", str(requirements)):
            print("[start] optional web dependencies failed to install (continuing)")
    print("[start] installing argon2-cffi…")
    if not pip_install("argon2-cffi"):
        print("[start] argon2-cffi failed to install (ALand falls back to PBKDF2)")
    try:
        import playwright  # noqa: F401
    except Exception:
        return
    print("[start] installing Playwright Chromium…")
    if subprocess.run([sys.executable, "-m", "playwright", "install", "chromium"], cwd=REPO_ROOT).returncode != 0:
        print("[start] Chromium download failed (agent Playwright tools stay on the static reader)")
        return
    subprocess.run([sys.executable, "-m", "playwright", "install-deps", "chromium"], cwd=REPO_ROOT)


def prompt_yes_no(question: str, default: bool = False) -> bool:
    if not sys.stdin.isatty():
        return default
    suffix = "[Y/n]" if default else "[y/N]"
    try:
        answer = input(f"{question} {suffix} ").strip().lower()
    except (EOFError, KeyboardInterrupt):
        print()
        return default
    if not answer:
        return default
    return answer in {"y", "yes"}


def apply_update(remote: str) -> bool:
    """Pull + install. Returns True when the checkout is ready to restart."""
    if not git_pull():
        return False
    install_dependencies()
    print(f"[start] updated to {version_text(remote)}")
    return True


# ---- Server run ------------------------------------------------------------

def build_server_command(host: str, port: int, data: str, passthrough: list[str], tunnel: str = "off") -> list[str]:
    command = [sys.executable, str(SERVER_PY), "--host", host, "--port", str(port), "--data", data]
    if tunnel and str(tunnel).strip().lower() not in ("off", "none", "disable", "disabled", "0", "no", ""):
        command.extend(["--tunnel", str(tunnel).strip()])
    command.extend(passthrough)
    return command


def publish_nodejs_path() -> str:
    """Resolve Node.js for the agent Playwright tools and export its path.

    Playwright needs PLAYWRIGHT_NODEJS_PATH when its bundled driver/node is
    missing. Also puts the node directory on PATH so browser-use / npx children
    launched by the server can find Node.
    """
    try:
        sys.path.insert(0, str(REPO_ROOT))
        import web_tools_service  # noqa: PLC0415
        node_path = web_tools_service.ensure_nodejs_path()
    except Exception:
        node_path = ""
    if node_path:
        print(f"[start] Node.js for Playwright: {node_path}")
        return node_path
    print("[start] warning: Node.js not found — agent Playwright tools will report a clear install error")
    return ""


def run_server(command: list[str]) -> int:
    print(f"[start] ALand {version_text(ALAND_VERSION)}")
    publish_nodejs_path()
    print(f"[start] $ {' '.join(command)}")
    try:
        PID_FILE.unlink(missing_ok=True)
    except OSError:
        pass
    child = subprocess.Popen(command, cwd=REPO_ROOT, env=os.environ.copy())
    write_pid_file(child.pid)
    try:
        return child.wait()
    except KeyboardInterrupt:
        print("\n[start] stopping…")
        try:
            child.send_signal(signal.SIGTERM)
            child.wait(timeout=STOP_TIMEOUT)
        except (OSError, subprocess.TimeoutExpired):
            try:
                child.kill()
            except OSError:
                pass
        return 0
    finally:
        try:
            PID_FILE.unlink(missing_ok=True)
        except OSError:
            pass


def restart_script(extra: list[str]) -> None:
    """Re-execs this script so the freshly pulled copy (and version) runs."""
    print("[start] restarting into the updated launcher…")
    os.execv(sys.executable, [sys.executable, str(Path(__file__).resolve()), *extra])


# ---- Main ------------------------------------------------------------------

def main() -> int:
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except (AttributeError, OSError):
        pass
    parser = argparse.ArgumentParser(description="ALand start script (update check + server launcher)")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"bind address for server.py (default {DEFAULT_HOST})")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"port for server.py (default {DEFAULT_PORT})")
    parser.add_argument("--data", default=str(REPO_ROOT / "data"), help="data directory for server.py")
    parser.add_argument("--yes", "-y", action="store_true", help="apply updates without prompting")
    parser.add_argument("--no-check", action="store_true", help="skip the GitHub version check")
    parser.add_argument("--check-only", action="store_true", help="print version status and exit")
    parser.add_argument("--restart", action="store_true", help="stop a running server before starting")
    parser.add_argument("--tunnel", default="off",
                        help="publish outside the LAN: auto, cloudflared, ngrok, ssh, or off")
    args, passthrough = parser.parse_known_args()

    if not SERVER_PY.is_file():
        print(f"[start] server.py not found at {SERVER_PY}", file=sys.stderr)
        return 1

    local = version_text(ALAND_VERSION)
    print(f"[start] ALand start script · local version {local}")

    remote = ""
    if args.no_check:
        print("[start] update check skipped (--no-check)")
    else:
        print("[start] checking GitHub for updates…")
        remote = version_text(fetch_remote_version())
        if not remote:
            print("[start] continuing with the local version")
        elif is_up_to_date(local, remote):
            print(f"[start] up to date (GitHub: {remote})")
        else:
            print(f"[start] update available: {local} → {remote}")
            if args.check_only:
                return 2
            if args.yes:
                accept = True
            elif not sys.stdin.isatty():
                print("[start] not a terminal — skipping the update (pass --yes to apply it)")
                accept = False
            else:
                accept = prompt_yes_no(f"Pull and install ALand {remote} now?", default=True)
            if not accept:
                print("[start] keeping the local version")
            else:
                running = find_server_pid()
                if running and server_owns_port(running, args.port):
                    stop_server(running)
                if not apply_update(remote):
                    return 1
                # Fresh launcher + fresh server on the new version.
                restart_script([
                    "--host", args.host,
                    "--port", str(args.port),
                    "--data", args.data,
                    "--tunnel", args.tunnel,
                    "--no-check",
                    *passthrough,
                ])

    if args.check_only:
        return 0 if is_up_to_date(local, remote or local) else 2

    if args.restart:
        running = find_server_pid()
        if running and server_owns_port(running, args.port):
            stop_server(running)
    else:
        existing = find_server_pid()
        if existing and server_owns_port(existing, args.port) and port_in_use(args.host, args.port):
            print(f"[start] ALand is already running (pid {existing}) on http://{args.host}:{args.port}")
            print("[start] run again with --restart to stop and start it")
            return 0

    if port_in_use(args.host, args.port):
        print(f"[start] http://{args.host}:{args.port} is already in use")
        print("[start] stop whatever is bound there, or pass a different --port")
        return 1

    return run_server(build_server_command(args.host, args.port, args.data, passthrough, args.tunnel))


if __name__ == "__main__":
    sys.exit(main())