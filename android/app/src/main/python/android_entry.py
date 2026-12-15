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
    import server  # noqa: PLC0415 — path is staged above
    return server


def start(root, host, port, data) -> bool:
    """Start the HTTP server on a daemon thread. Returns True on success."""
    global _server_thread
    root_path = Path(str(root)).resolve()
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
