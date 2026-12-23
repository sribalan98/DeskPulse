# language: Python 3.8+, file: deskpulse/win_native.py, runtime: ctypes + winsound, target: Windows 10/11
"""Windows 11 DWM rounded corners, native edge resizing, opacity control, and reminder chime."""

import ctypes
import threading

try:
    import winsound
except ImportError:  # pragma: no cover
    winsound = None

DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_ROUND = 2
WM_NCLBUTTONDOWN = 0x00A1

EDGE_HIT_MAP = {
    "left": 10,        # HTLEFT
    "right": 11,       # HTRIGHT
    "top": 12,         # HTTOP
    "topleft": 13,     # HTTOPLEFT
    "topright": 14,    # HTTOPRIGHT
    "bottom": 15,      # HTBOTTOM
    "bottomleft": 16,  # HTBOTTOMLEFT
    "bottomright": 17, # HTBOTTOMRIGHT
}


def apply_rounded_corners(hwnd: int) -> bool:
    """Apply Windows 11 native DWM rounded corners to a frameless HWND."""
    if not hwnd or not hasattr(ctypes, "windll"):
        return False
    try:
        dwmapi = ctypes.windll.dwmapi
        pref = ctypes.c_int(DWMWCP_ROUND)
        res = dwmapi.DwmSetWindowAttribute(
            ctypes.c_void_p(hwnd),
            ctypes.c_uint(DWMWA_WINDOW_CORNER_PREFERENCE),
            ctypes.byref(pref),
            ctypes.sizeof(pref),
        )
        return res == 0
    except Exception:
        return False


def begin_native_resize(hwnd: int, edge: str = "bottomright") -> bool:
    """Hand edge/corner resizing directly to Windows DWM for smooth dragging."""
    if not hwnd or not hasattr(ctypes, "windll"):
        return False
    hit_code = EDGE_HIT_MAP.get(edge.lower(), 17)
    try:
        user32 = ctypes.windll.user32
        user32.ReleaseCapture()
        user32.SendMessageW(ctypes.c_void_p(hwnd), WM_NCLBUTTONDOWN, hit_code, 0)
        return True
    except Exception:
        return False


def play_reminder_chime() -> None:
    """Play a gentle two-tone reminder chime without blocking the UI thread."""
    if winsound is None:
        return

    def _worker() -> None:
        try:
            winsound.Beep(880, 120)
            winsound.Beep(1175, 180)
        except Exception:
            try:
                winsound.MessageBeep(winsound.MB_ICONASTERISK)
            except Exception:
                pass

    threading.Thread(target=_worker, daemon=True).start()
