# language: Python 3.8+, file: deskpulse/clipboard_media.py, runtime: Pillow + pywin32, target: Windows 10/11
"""Extract clipboard images (PNG/DIB) and Explorer copied files, and write CF_DIB images back."""

import io
from pathlib import Path
from typing import Any, List, Optional, Tuple

try:
    from PIL import Image, ImageGrab
except ImportError:  # pragma: no cover
    Image = None
    ImageGrab = None

try:
    import win32clipboard
except ImportError:  # pragma: no cover
    win32clipboard = None


def _read_png_clipboard() -> Optional[bytes]:
    if win32clipboard is None:
        return None
    try:
        png_fmt = win32clipboard.RegisterClipboardFormat("PNG")
        win32clipboard.OpenClipboard()
        try:
            if win32clipboard.IsClipboardFormatAvailable(png_fmt):
                data = win32clipboard.GetClipboardData(png_fmt)
                if isinstance(data, (bytes, bytearray)):
                    return bytes(data)
        finally:
            win32clipboard.CloseClipboard()
    except Exception:
        pass
    return None


def _read_hdrop_clipboard() -> List[Path]:
    if win32clipboard is None:
        return []
    try:
        win32clipboard.OpenClipboard()
        try:
            if win32clipboard.IsClipboardFormatAvailable(win32clipboard.CF_HDROP):
                items = win32clipboard.GetClipboardData(win32clipboard.CF_HDROP)
                return [Path(p) for p in items if isinstance(p, str) and Path(p).exists()]
        finally:
            win32clipboard.CloseClipboard()
    except Exception:
        pass
    return []


def read_clipboard_media() -> Tuple[Optional[bytes], Optional[Any], List[Path]]:
    """Return (png_bytes, pil_image, file_paths) from the Windows clipboard."""
    png_bytes = _read_png_clipboard()
    if png_bytes:
        return png_bytes, None, []

    if ImageGrab is not None:
        try:
            grabbed = ImageGrab.grabclipboard()
        except Exception:
            grabbed = None

        if Image is not None and isinstance(grabbed, Image.Image):
            return None, grabbed, []

        if isinstance(grabbed, list):
            paths = [Path(p) for p in grabbed if isinstance(p, str) and Path(p).exists()]
            if paths:
                return None, None, paths

    hdrop_paths = _read_hdrop_clipboard()
    if hdrop_paths:
        return None, None, hdrop_paths

    return None, None, []


def copy_image_to_clipboard(image_path: Path) -> bool:
    """Copy an image file onto the Windows clipboard as CF_DIB."""
    if Image is None or win32clipboard is None or not image_path.exists():
        return False
    try:
        with Image.open(image_path) as img:
            rgb = img.convert("RGB")
            buf = io.BytesIO()
            rgb.save(buf, "BMP")
            dib_data = buf.getvalue()[14:]

        win32clipboard.OpenClipboard()
        try:
            win32clipboard.EmptyClipboard()
            win32clipboard.SetClipboardData(win32clipboard.CF_DIB, dib_data)
        finally:
            win32clipboard.CloseClipboard()
        return True
    except Exception:
        return False
