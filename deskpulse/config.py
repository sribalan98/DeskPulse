# language: Python 3.8+, file: deskpulse/config.py, runtime: stdlib + ctypes, target: Windows 10/11
"""Application paths, legacy migration paths, DPI helpers, and validated window settings."""

import ctypes
import json
import os
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

APP_NAME = "DeskPulse"
_APPDATA_ROOT = Path(os.environ.get("APPDATA") or Path.home())
APP_DIR = _APPDATA_ROOT / APP_NAME
LEGACY_APP_DIR = _APPDATA_ROOT / "LiveNotesWidget"

NOTEBOOK_FILE = APP_DIR / "notebook.json"
CONFIG_FILE = APP_DIR / "config.json"
MEDIA_DIR = APP_DIR / "media"
FILES_DIR = APP_DIR / "files"

MIN_W, MIN_H = 340, 400
SLIDE_INTERVALS_MS = (2000, 3000, 5000, 10000, 30000)

DEFAULTS: Dict[str, Any] = {
    "x": 110,
    "y": 90,
    "w": 420,
    "h": 580,
    "alpha": 0.96,
    "topmost": True,
    "theme": "dark",
    "slide_interval_ms": 4000,
    "slide_shuffle": False,
}


def enable_dpi_awareness() -> None:
    """Enable per-monitor DPI awareness on Windows before GUI creation."""
    if not hasattr(ctypes, "windll"):
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def get_virtual_screen_bounds(fallback_w: int = 1920, fallback_h: int = 1080) -> Tuple[int, int, int, int]:
    """Return (vx, vy, vw, vh) spanning all connected monitors."""
    if hasattr(ctypes, "windll"):
        try:
            user32 = ctypes.windll.user32
            vw = user32.GetSystemMetrics(78)  # SM_CXVIRTUALSCREEN
            vh = user32.GetSystemMetrics(79)  # SM_CYVIRTUALSCREEN
            if vw > 0 and vh > 0:
                vx = user32.GetSystemMetrics(76)  # SM_XVIRTUALSCREEN
                vy = user32.GetSystemMetrics(77)  # SM_YVIRTUALSCREEN
                return int(vx), int(vy), int(vw), int(vh)
        except Exception:
            pass
    return 0, 0, fallback_w, fallback_h


def load_raw_config(config_path: Path = CONFIG_FILE, legacy_path: Path = LEGACY_APP_DIR / "config.json") -> Dict[str, Any]:
    target = config_path if config_path.exists() else legacy_path
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def sanitize_config(raw: Dict[str, Any], screen_bounds: Optional[Tuple[int, int, int, int]] = None) -> Dict[str, Any]:
    cfg: Dict[str, Any] = dict(DEFAULTS)
    for key in ("x", "y", "w", "h"):
        val = raw.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            cfg[key] = int(val)

    cfg["w"] = max(MIN_W, int(cfg["w"]))
    cfg["h"] = max(MIN_H, int(cfg["h"]))

    alpha = raw.get("alpha")
    if isinstance(alpha, (int, float)) and not isinstance(alpha, bool):
        cfg["alpha"] = round(min(1.0, max(0.35, float(alpha))), 2)

    if isinstance(raw.get("topmost"), bool):
        cfg["topmost"] = raw["topmost"]

    theme = raw.get("theme")
    if theme in ("dark", "light", "system"):
        cfg["theme"] = theme

    interval = raw.get("slide_interval_ms")
    if isinstance(interval, (int, float)) and not isinstance(interval, bool):
        cfg["slide_interval_ms"] = max(1000, min(60000, int(interval)))

    if isinstance(raw.get("slide_shuffle"), bool):
        cfg["slide_shuffle"] = raw["slide_shuffle"]

    vx, vy, vw, vh = screen_bounds if screen_bounds else get_virtual_screen_bounds()
    cfg["w"] = min(cfg["w"], max(MIN_W, vw))
    cfg["h"] = min(cfg["h"], max(MIN_H, vh))
    cfg["x"] = max(vx, min(vx + vw - 90, cfg["x"]))
    cfg["y"] = max(vy, min(vy + vh - 50, cfg["y"]))
    return cfg


def save_config(cfg: Dict[str, Any], config_path: Path = CONFIG_FILE) -> None:
    config_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = config_path.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
        os.replace(tmp, config_path)
    except Exception:
        tmp.unlink(missing_ok=True)
