# language: Python 3.8+, file: deskpulse/server.py, runtime: stdlib http.server, target: Windows 10/11
"""Localhost-only HTTP server for DeskPulse UI and stored media/file previews."""

import mimetypes
import os
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional
from urllib.parse import unquote

from .storage import DeskPulseStore


def _is_within(child: Path, parent: Path) -> bool:
    try:
        return os.path.commonpath([str(child.resolve()), str(parent.resolve())]) == str(parent.resolve())
    except ValueError:
        return False


class LocalAssetServer:
    """Serves static UI files and managed media assets over 127.0.0.1."""

    def __init__(self, ui_dir: Path, store: DeskPulseStore) -> None:
        self.ui_dir = Path(ui_dir).resolve()
        self.store = store
        self._server: Optional[ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self.port: int = 0

    def start(self) -> str:
        ui_dir = self.ui_dir
        app_dir = self.store.app_dir.resolve()

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args) -> None:  # noqa: A002
                pass

            def do_GET(self) -> None:  # noqa: N802
                raw_path = unquote(self.path.split("?", 1)[0])
                if raw_path == "/" or raw_path == "":
                    raw_path = "/index.html"

                target: Optional[Path] = None
                if raw_path.startswith("/assets/"):
                    rel = raw_path[len("/assets/"):].lstrip("/")
                    candidate = (app_dir / rel).resolve()
                    if _is_within(candidate, app_dir) and candidate.is_file():
                        target = candidate
                else:
                    rel = raw_path.lstrip("/")
                    candidate = (ui_dir / rel).resolve()
                    if _is_within(candidate, ui_dir) and candidate.is_file():
                        target = candidate

                if target is None:
                    self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
                    return

                ctype, _ = mimetypes.guess_type(str(target))
                if not ctype:
                    ctype = "application/octet-stream"
                if ctype.startswith("text/") or ctype == "application/javascript":
                    ctype = f"{ctype}; charset=utf-8"

                data = target.read_bytes()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = int(self._server.server_address[1])
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return f"http://127.0.0.1:{self.port}/"

    def stop(self) -> None:
        if self._server is not None:
            try:
                self._server.shutdown()
                self._server.server_close()
            except Exception:
                pass
            self._server = None
