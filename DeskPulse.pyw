#!python3.14
# language: Python 3.8+, file: DeskPulse.pyw, runtime: pythonw 3.14, target: Windows 10/11
"""No-console Windows launcher for DeskPulse. Double-click to run."""

import ctypes
import importlib.util
import os
import subprocess
import sys
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _ensure_python314_with_webview() -> None:
    """Re-launch under a Python runtime that has pywebview if pyw.exe picked another version."""
    if importlib.util.find_spec("webview") is not None:
        return
    if os.environ.get("DESKPULSE_REEXEC") == "1":
        raise RuntimeError("pywebview is not installed in any detected Python runtime.")

    candidates = [
        Path(r"C:\Python314\pythonw.exe"),
        Path(os.environ.get("LOCALAPPDATA", "")) / "Python" / "pythoncore-3.14-64" / "pythonw.exe",
        Path(r"C:\Python314\python.exe"),
    ]
    for exe in candidates:
        if exe.is_file() and str(exe).lower() != str(Path(sys.executable)).lower():
            env = dict(os.environ)
            env["DESKPULSE_REEXEC"] = "1"
            flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
            subprocess.Popen([str(exe), str(Path(__file__).resolve()), *sys.argv[1:]], env=env, creationflags=flags)
            sys.exit(0)

    raise RuntimeError("Missing 'pywebview' in current Python and no Python 3.14 runtime was found.")


def _attach_safe_stdio() -> None:
    """Ensure stdout/stderr are never None under pythonw.exe."""
    log_dir = Path(os.environ.get("APPDATA") or Path.home()) / "DeskPulse"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "deskpulse.log"
    if sys.stdout is None:
        sys.stdout = open(log_file, "a", encoding="utf-8", buffering=1)
    if sys.stderr is None:
        sys.stderr = sys.stdout


def _show_error(message: str) -> None:
    try:
        log_dir = Path(os.environ.get("APPDATA") or Path.home()) / "DeskPulse"
        log_dir.mkdir(parents=True, exist_ok=True)
        (log_dir / "startup_error.log").write_text(message, encoding="utf-8")
    except Exception:
        pass
    try:
        ctypes.windll.user32.MessageBoxW(None, message[:1500], "DeskPulse Startup Error", 0x10)
    except Exception:
        pass


if __name__ == "__main__":
    try:
        _attach_safe_stdio()
        _ensure_python314_with_webview()
        from deskpulse.app import run_app

        run_app()
    except Exception:
        _show_error(traceback.format_exc())
        sys.exit(1)
