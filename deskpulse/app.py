# language: Python 3.8+, file: deskpulse/app.py, runtime: pywebview + WinForms + Edge WebView2, target: Windows 10/11
"""pywebview host, JsApi bridge, Windows DWM styling, and native drag-and-drop."""

import json
import os
import shutil
import subprocess
import webbrowser
from pathlib import Path
from typing import Any, Dict, List, Optional

import webview
from webview.dom import DOMEventHandler

from .clipboard_media import copy_image_to_clipboard, read_clipboard_media
from .config import MIN_H, MIN_W, enable_dpi_awareness, load_raw_config, sanitize_config, save_config
from .server import LocalAssetServer
from .storage import DeskPulseStore, make_default_notebook
from .win_native import apply_rounded_corners, begin_native_resize, play_reminder_chime


def _invoke_ui(window: webview.Window, fn, async_call: bool = False) -> None:
    native = getattr(window, "native", None)
    if native is None:
        return
    try:
        from System import Action

        if getattr(native, "InvokeRequired", False):
            if async_call:
                native.BeginInvoke(Action(fn))
            else:
                native.Invoke(Action(fn))
        else:
            fn()
    except Exception:
        try:
            fn()
        except Exception:
            pass


class DeskPulseApi:
    """JavaScript-to-Python bridge exposed as window.pywebview.api.
    Internal attributes use leading underscores so pywebview never serializes Window/WinForms trees.
    """

    def __init__(self, store: DeskPulseStore, cfg: Dict[str, Any]) -> None:
        self._store = store
        self._cfg = cfg
        self._window: Optional[webview.Window] = None
        self._server: Optional[LocalAssetServer] = None
        self._load_error: Optional[str] = None
        self._notebook, self._load_state = self._safe_load()

    def _safe_load(self):
        try:
            nb, state = self._store.load_notebook()
            self._store.prune_unreferenced_assets(nb)
            return nb, state
        except Exception as ex:
            self._load_error = str(ex)
            return make_default_notebook(), "error"

    def _attach(self, window: webview.Window, server: LocalAssetServer) -> None:
        self._window = window
        self._server = server

    def get_initial_state(self) -> Dict[str, Any]:
        return {
            "config": self._cfg,
            "notebook": self._notebook,
            "load_state": self._load_state,
            "load_error": self._load_error,
            "app_dir": str(self._store.app_dir),
        }

    def save_notebook(self, notebook: Dict[str, Any]) -> Dict[str, Any]:
        try:
            self._store.save_notebook(notebook)
            self._notebook = notebook
            self._load_error = None
            return {"ok": True}
        except Exception as ex:
            return {"ok": False, "error": str(ex)}

    def update_config(self, partial: Dict[str, Any]) -> Dict[str, Any]:
        merged = {**self._cfg, **(partial or {})}
        self._cfg = sanitize_config(merged)
        save_config(self._cfg)
        return {"ok": True, "config": self._cfg}

    def set_topmost(self, flag: bool) -> Dict[str, Any]:
        self._cfg["topmost"] = bool(flag)
        if self._window is not None:
            self._window.on_top = self._cfg["topmost"]
        save_config(self._cfg)
        return {"ok": True, "topmost": self._cfg["topmost"]}

    def set_alpha(self, alpha: float) -> Dict[str, Any]:
        clamped = round(min(1.0, max(0.35, float(alpha))), 2)
        self._cfg["alpha"] = clamped
        if self._window is not None:
            def _apply() -> None:
                if self._window and getattr(self._window, "native", None) is not None:
                    self._window.native.Opacity = clamped

            _invoke_ui(self._window, _apply)
        save_config(self._cfg)
        return {"ok": True, "alpha": clamped}

    def begin_resize(self, edge: str = "bottomright") -> None:
        if self._window is None:
            return

        def _start() -> None:
            native = getattr(self._window, "native", None)
            if native is not None:
                hwnd = native.Handle.ToInt32()
                begin_native_resize(hwnd, edge)

        _invoke_ui(self._window, _start, async_call=True)

    def save_data_url_image(self, data_url: str, prefix: str = "paste") -> Dict[str, Any]:
        try:
            block = self._store.save_data_url_image(data_url, prefix=prefix)
            if not block:
                return {"ok": False, "error": "Unsupported image data"}
            return {"ok": True, "block": block}
        except Exception as ex:
            return {"ok": False, "error": str(ex)}

    def paste_clipboard_media(self) -> Dict[str, Any]:
        png_bytes, pil_img, paths = read_clipboard_media()
        blocks: List[Dict[str, Any]] = []
        try:
            if png_bytes is not None:
                blk = self._store.save_image_bytes(png_bytes, prefix="clip")
                if blk:
                    blocks.append(blk)
            elif pil_img is not None:
                blocks.append(self._store.save_pil_image(pil_img, prefix="clip"))
            elif paths:
                for p in paths:
                    if p.is_file():
                        blocks.append(self._store.import_file(p))
            return {"ok": True, "blocks": blocks}
        except Exception as ex:
            return {"ok": False, "blocks": [], "error": str(ex)}

    def pick_files(self, mode: str = "images") -> Dict[str, Any]:
        if self._window is None:
            return {"ok": False, "blocks": []}
        if mode == "images":
            file_types = ("Images (*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp;*.ico)", "All files (*.*)")
        else:
            file_types = ("All files (*.*)",)

        try:
            selected = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=True,
                file_types=file_types,
            )
            if not selected:
                return {"ok": True, "blocks": []}
            return self.import_paths(list(selected))
        except Exception as ex:
            return {"ok": False, "blocks": [], "error": str(ex)}

    def import_paths(self, paths: List[str]) -> Dict[str, Any]:
        blocks: List[Dict[str, Any]] = []
        errors: List[str] = []
        for raw in paths:
            p = Path(raw)
            if not p.is_file():
                continue
            try:
                blocks.append(self._store.import_file(p))
            except Exception as ex:
                errors.append(f"{p.name}: {ex}")
        return {"ok": not errors, "blocks": blocks, "error": "; ".join(errors) if errors else None}

    def copy_image(self, rel_path: str) -> Dict[str, Any]:
        ok = copy_image_to_clipboard(self._store.resolve_asset(rel_path))
        return {"ok": ok}

    def open_asset(self, rel_path: str) -> Dict[str, Any]:
        path = self._store.resolve_asset(rel_path)
        if not path.exists():
            return {"ok": False, "error": "File not found"}
        os.startfile(path)
        return {"ok": True}

    def reveal_asset(self, rel_path: str) -> Dict[str, Any]:
        path = self._store.resolve_asset(rel_path)
        if path.exists():
            subprocess.Popen(["explorer", "/select,", str(path)])
            return {"ok": True}
        return {"ok": False, "error": "File not found"}

    def save_asset_as(self, rel_path: str, default_name: Optional[str] = None) -> Dict[str, Any]:
        if self._window is None:
            return {"ok": False}
        src = self._store.resolve_asset(rel_path)
        if not src.exists():
            return {"ok": False, "error": "File not found"}
        dest = self._window.create_file_dialog(
            webview.FileDialog.SAVE,
            save_filename=default_name or src.name,
        )
        if not dest:
            return {"ok": True, "saved": False}
        target = dest[0] if isinstance(dest, (list, tuple)) else dest
        shutil.copy2(src, target)
        return {"ok": True, "saved": True}

    def open_data_folder(self) -> Dict[str, Any]:
        self._store.ensure_dirs()
        try:
            os.startfile(self._store.app_dir)
        except Exception:
            subprocess.Popen(["explorer", str(self._store.app_dir)])
        return {"ok": True}

    def open_url(self, url: str) -> Dict[str, Any]:
        if isinstance(url, str) and (url.startswith("http://") or url.startswith("https://")):
            webbrowser.open(url)
            return {"ok": True}
        return {"ok": False}

    def play_chime(self) -> None:
        play_reminder_chime()

    def minimize_app(self) -> None:
        if self._window is not None:
            self._window.minimize()

    def close_app(self) -> None:
        if self._window is not None:
            self._persist_window_bounds()
            self._window.destroy()

    def _persist_window_bounds(self) -> None:
        if self._window is None:
            return
        try:
            self._cfg.update(
                x=int(self._window.x),
                y=int(self._window.y),
                w=max(MIN_W, int(self._window.width)),
                h=max(MIN_H, int(self._window.height)),
            )
            save_config(self._cfg)
        except Exception:
            pass


def run_app(store: Optional[DeskPulseStore] = None) -> None:
    enable_dpi_awareness()
    app_store = store or DeskPulseStore()
    app_store.ensure_dirs()
    cfg = sanitize_config(load_raw_config())

    api = DeskPulseApi(app_store, cfg)
    ui_dir = Path(__file__).resolve().parent / "ui"
    server = LocalAssetServer(ui_dir=ui_dir, store=app_store)
    url = server.start()

    window = webview.create_window(
        title="DeskPulse",
        url=url,
        js_api=api,
        width=cfg["w"],
        height=cfg["h"],
        x=cfg["x"],
        y=cfg["y"],
        min_size=(MIN_W, MIN_H),
        frameless=True,
        easy_drag=False,
        shadow=True,
        on_top=cfg["topmost"],
        background_color="#12141c",
        text_select=True,
    )
    api._attach(window, server)

    def _on_shown() -> None:
        def _style_native() -> None:
            native = getattr(window, "native", None)
            if native is not None:
                apply_rounded_corners(native.Handle.ToInt32())
                native.Opacity = cfg["alpha"]

        _invoke_ui(window, _style_native)

    def _on_loaded() -> None:
        def _on_drop(event: Dict[str, Any]) -> None:
            files = (event or {}).get("dataTransfer", {}).get("files") or []
            paths = [f.get("pywebviewFullPath") for f in files if isinstance(f, dict) and f.get("pywebviewFullPath")]
            if paths:
                res = api.import_paths(paths)
                if res.get("blocks"):
                    payload = json.dumps(res["blocks"])
                    window.evaluate_js(f"window.DeskPulseReceiveDropped && window.DeskPulseReceiveDropped({payload});")

        try:
            window.dom.document.events.drop += DOMEventHandler(_on_drop, prevent_default=True, stop_propagation=True)
        except Exception:
            pass

    def _on_moved(x: int, y: int) -> None:
        api._cfg["x"] = int(x)
        api._cfg["y"] = int(y)
        save_config(api._cfg)

    def _on_resized(width: int, height: int) -> None:
        api._cfg["w"] = max(MIN_W, int(width))
        api._cfg["h"] = max(MIN_H, int(height))
        save_config(api._cfg)

    def _on_closing() -> None:
        api._persist_window_bounds()
        server.stop()

    window.events.shown += _on_shown
    window.events.loaded += _on_loaded
    window.events.moved += _on_moved
    window.events.resized += _on_resized
    window.events.closing += _on_closing

    try:
        webview.start(gui="edgechromium", private_mode=False)
    finally:
        server.stop()
