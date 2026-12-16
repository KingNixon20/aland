"""In-process ALand runner for Android (Chaquopy).

The app extracts the ALand tree (server.py + web UI) to filesDir/aland-app and
starts it here so we never need Termux or a system python3 binary.
"""
from __future__ import annotations

import sys
import threading
from pathlib import Path

_log_bridge = None
_server_thread = None
_start_lock = threading.Lock()


class _Stream:
    def __init__(self, level: str) -> None:
        self.level = level
        self._buf = ""

    def write(self, text: str) -> int:
        if not text:
            return 0
        self._buf += text
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            self._emit(line)
        return len(text)

    def flush(self) -> None:
        if self._buf:
            self._emit(self._buf)
            self._buf = ""

    def _emit(self, line: str) -> None:
        line = line.rstrip()
        if not line:
            return
        if _log_bridge is not None:
            try:
                _log_bridge.log(self.level, line)
            except Exception:
                pass


def bind_log(bridge) -> None:
    """Accept a Java object with .log(level, line)."""
    global _log_bridge
    _log_bridge = bridge
    sys.stdout = _Stream("out")
    sys.stderr = _Stream("err")


def _import_server(root: Path):
    root_str = str(root)
    if root_str not in sys.path:
        sys.path.insert(0, root_str)
    # Drop any previously imported ALand modules so ROOT resolves to `root`.
    doomed = [
        name for name in list(sys.modules)
        if name == "server" or name.endswith("_service") or name in (
            "peer_agent", "browser_use_mcp", "guard-edits",
        )
    ]
    for name in doomed:
        sys.modules.pop(name, None)
    # Load server.py by absolute file path. Plain `import server` can miss the
    # tree on Android even when the file is readable (sys.path vs FUSE/sdcardfs).
    import importlib.util
    server_py = root / "server.py"
    spec = importlib.util.spec_from_file_location("server", server_py)
    if spec is None or spec.loader is None:
        raise ImportError("cannot load server.py from %s" % server_py)
    module = importlib.util.module_from_spec(spec)
    sys.modules["server"] = module
    spec.loader.exec_module(module)
    return module


def start(root, host, port, data) -> bool:
    """Start the HTTP server on a daemon thread. Returns True on success."""
    global _server_thread
    # Do NOT Path.resolve() the root: on Android that rewrites
    # /storage/emulated/0/... to /data/media/0/... which the app cannot read,
    # and `import server` then fails with "No module named server".
    root_path = Path(str(root).strip())
    if not root_path.is_absolute():
        root_path = root_path.absolute()
    server_py = root_path / "server.py"
    if not server_py.is_file():
        message = "server.py not found at %s" % root_path
        if _log_bridge is not None:
            _log_bridge.log("err", message)
        else:
            print(message, file=sys.stderr)
        return False
    data_path = str(data) if data else str(root_path / "data")
    with _start_lock:
        try:
            server = _import_server(root_path)
            # run_server returns (http_server, tunnel_or_none); older callers
            # sometimes see the bare server — accept either shape.
            result = server.run_server(host=str(host), port=int(port), data=data_path)
            srv = result[0] if isinstance(result, tuple) else result
            if _log_bridge is not None:
                _log_bridge.log("out", "bundled server bound (%s)" % type(srv).__name__)
        except Exception as exc:  # pragma: no cover - surfaced to Java logs
            message = "failed to start bundled server: %s" % exc
            if _log_bridge is not None:
                _log_bridge.log("err", message)
                try:
                    listing = sorted(p.name for p in root_path.iterdir())[:30]
                    _log_bridge.log("err", "root listing: %s" % listing)
                except Exception:
                    pass
            else:
                print(message, file=sys.stderr)
            return False

        def _serve() -> None:
            try:
                srv.serve_forever()
            except Exception as exc:
                if _log_bridge is not None:
                    _log_bridge.log("err", "server stopped: %s" % exc)

        _server_thread = threading.Thread(target=_serve, name="aland-http", daemon=True)
        _server_thread.start()
        return True


def stop() -> None:
    try:
        import server  # noqa: PLC0415
        server.shutdown_server()
    except Exception as exc:
        if _log_bridge is not None:
            _log_bridge.log("err", "shutdown error: %s" % exc)


def is_running() -> bool:
    thread = _server_thread
    return bool(thread and thread.is_alive())


def version() -> str:
    return "chaquopy"
