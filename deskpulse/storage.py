# language: Python 3.8+, file: deskpulse/storage.py, runtime: stdlib + Pillow, target: Windows 10/11
"""Atomic notebook, multi-image slide deck, and timed reminder persistence."""

import base64
import io
import json
import os
import re
import shutil
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None

from .config import APP_DIR, LEGACY_APP_DIR, NOTEBOOK_FILE

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".ico", ".tif", ".tiff"}


def now_utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def make_note(title: str = "Quick Note", text: str = "", pinned: bool = False, note_id: Optional[str] = None) -> Dict[str, Any]:
    blocks: List[Dict[str, Any]] = [{"type": "text", "value": text}]
    return {
        "id": note_id or uuid.uuid4().hex[:10],
        "title": title,
        "pinned": pinned,
        "updated_at": now_utc_iso(),
        "blocks": blocks,
    }


def make_default_notebook() -> Dict[str, Any]:
    quick = make_note(title="Quick Note", text="", pinned=True, note_id="quick")
    return {
        "version": 3,
        "active_tab": "notes",
        "active_note_id": quick["id"],
        "notes": [quick],
        "slides": [],
        "reminders": [],
    }


def format_size(num_bytes: int) -> str:
    size = float(max(0, num_bytes))
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024.0 or unit == "GB":
            return f"{int(size)} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024.0
    return f"{num_bytes} B"


def _safe_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip()
    return cleaned or "attachment"


def compute_next_due_iso(due_iso: str, repeat: str) -> Optional[str]:
    """Return the next local ISO timestamp for repeating reminders, or None for one-shot."""
    if repeat not in ("daily", "weekly"):
        return None
    try:
        dt = datetime.fromisoformat(due_iso)
    except ValueError:
        return None
    delta = timedelta(days=1) if repeat == "daily" else timedelta(days=7)
    now = datetime.now()
    nxt = dt + delta
    while nxt <= now:
        nxt += delta
    return nxt.strftime("%Y-%m-%dT%H:%M:%S")


class DeskPulseStore:
    """Manages notes, multi-image slideshow items, reminders, and media/file assets."""

    def __init__(
        self,
        app_dir: Path = APP_DIR,
        notebook_file: Optional[Path] = None,
        legacy_dir: Path = LEGACY_APP_DIR,
    ) -> None:
        self.app_dir = Path(app_dir)
        self.notebook_file = Path(notebook_file) if notebook_file else (self.app_dir / "notebook.json")
        self.legacy_dir = Path(legacy_dir)
        self.media_dir = self.app_dir / "media"
        self.files_dir = self.app_dir / "files"

    def ensure_dirs(self) -> None:
        self.app_dir.mkdir(parents=True, exist_ok=True)
        self.media_dir.mkdir(parents=True, exist_ok=True)
        self.files_dir.mkdir(parents=True, exist_ok=True)

    def _copy_legacy_assets(self) -> None:
        for folder in ("media", "files"):
            src_folder = self.legacy_dir / folder
            dst_folder = self.app_dir / folder
            if src_folder.is_dir():
                for item in src_folder.iterdir():
                    if item.is_file():
                        target = dst_folder / item.name
                        if not target.exists():
                            shutil.copy2(item, target)

    def _normalize_notebook(self, raw: Any) -> Dict[str, Any]:
        if not isinstance(raw, dict):
            return make_default_notebook()

        raw_notes = raw.get("notes")
        notes: List[Dict[str, Any]] = []
        if isinstance(raw_notes, list):
            for n in raw_notes:
                if not isinstance(n, dict):
                    continue
                blocks = n.get("blocks")
                if not isinstance(blocks, list) or not blocks:
                    blocks = [{"type": "text", "value": ""}]
                notes.append(
                    {
                        "id": str(n.get("id") or uuid.uuid4().hex[:10]),
                        "title": str(n.get("title") or "Note")[:32],
                        "pinned": bool(n.get("pinned", False)),
                        "updated_at": str(n.get("updated_at") or now_utc_iso()),
                        "blocks": blocks,
                    }
                )

        if not notes:
            notes = [make_note(title="Quick Note", text="", pinned=True, note_id="quick")]
        else:
            notes[0]["pinned"] = True

        active_note_id = raw.get("active_note_id")
        if not any(n["id"] == active_note_id for n in notes):
            active_note_id = notes[0]["id"]

        active_tab = raw.get("active_tab")
        if active_tab not in ("notes", "slides", "reminders"):
            active_tab = "notes"

        slides = [s for s in (raw.get("slides") or []) if isinstance(s, dict) and isinstance(s.get("file"), str)]
        reminders = [r for r in (raw.get("reminders") or []) if isinstance(r, dict) and isinstance(r.get("title"), str)]

        return {
            "version": 3,
            "active_tab": active_tab,
            "active_note_id": active_note_id,
            "notes": notes,
            "slides": slides,
            "reminders": reminders,
        }

    def load_notebook(self) -> Tuple[Dict[str, Any], str]:
        """Load notebook JSON, migrating from LiveNotesWidget if DeskPulse has no notebook yet."""
        self.ensure_dirs()

        if self.notebook_file.exists():
            raw = json.loads(self.notebook_file.read_text(encoding="utf-8"))
            return self._normalize_notebook(raw), "loaded"

        legacy_json = self.legacy_dir / "notes.json"
        if legacy_json.exists():
            self._copy_legacy_assets()
            raw = json.loads(legacy_json.read_text(encoding="utf-8"))
            nb = self._normalize_notebook(raw)
            self.save_notebook(nb)
            return nb, "migrated"

        for txt_candidate in (self.app_dir / "notes.txt", self.legacy_dir / "notes.txt"):
            if txt_candidate.exists():
                content = txt_candidate.read_text(encoding="utf-8")
                nb = make_default_notebook()
                nb["notes"][0]["blocks"] = [{"type": "text", "value": content}]
                self.save_notebook(nb)
                return nb, "migrated"

        return make_default_notebook(), "new"

    def save_notebook(self, notebook: Dict[str, Any]) -> None:
        self.ensure_dirs()
        normalized = self._normalize_notebook(notebook)
        tmp = self.notebook_file.with_suffix(".tmp")
        try:
            tmp.write_text(json.dumps(normalized, indent=2, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, self.notebook_file)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise

    def save_pil_image(self, image: Any, prefix: str = "img", display_name: Optional[str] = None) -> Dict[str, Any]:
        self.ensure_dirs()
        stem = f"{_safe_filename(prefix)}_{uuid.uuid4().hex[:10]}.png"
        rel = f"media/{stem}"
        target = self.app_dir / rel
        if image.mode not in ("RGB", "RGBA"):
            image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
        image.save(target, format="PNG", optimize=True)
        return {
            "id": uuid.uuid4().hex[:10],
            "type": "image",
            "file": rel,
            "name": display_name or stem,
            "width": image.width,
            "height": image.height,
        }

    def save_image_bytes(self, raw_bytes: bytes, prefix: str = "clip", display_name: Optional[str] = None) -> Optional[Dict[str, Any]]:
        if Image is None:
            return None
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img.load()
            return self.save_pil_image(img, prefix=prefix, display_name=display_name)

    def save_data_url_image(self, data_url: str, prefix: str = "paste") -> Optional[Dict[str, Any]]:
        if not isinstance(data_url, str) or "," not in data_url:
            return None
        _header, b64 = data_url.split(",", 1)
        raw = base64.b64decode(b64)
        return self.save_image_bytes(raw, prefix=prefix)

    def import_file(self, src_path: Path) -> Dict[str, Any]:
        self.ensure_dirs()
        src_path = Path(src_path)
        ext = src_path.suffix.lower()

        if ext in IMAGE_EXTENSIONS and Image is not None:
            try:
                with Image.open(src_path) as img:
                    img.load()
                    return self.save_pil_image(img, prefix=src_path.stem, display_name=src_path.name)
            except Exception:
                pass

        unique_name = f"{uuid.uuid4().hex[:8]}_{_safe_filename(src_path.name)}"
        rel = f"files/{unique_name}"
        dest = self.app_dir / rel
        shutil.copy2(src_path, dest)
        return {
            "id": uuid.uuid4().hex[:10],
            "type": "file",
            "file": rel,
            "name": src_path.name,
            "size": dest.stat().st_size,
        }

    def resolve_asset(self, rel_path: str) -> Path:
        return self.app_dir / rel_path

    def prune_unreferenced_assets(self, notebook: Dict[str, Any]) -> int:
        """Delete media/files not referenced by any note block or slideshow item."""
        referenced = set()
        for note in notebook.get("notes", []):
            for block in note.get("blocks", []):
                rel = block.get("file")
                if isinstance(rel, str) and rel:
                    referenced.add(Path(rel).as_posix())
        for slide in notebook.get("slides", []):
            rel = slide.get("file")
            if isinstance(rel, str) and rel:
                referenced.add(Path(rel).as_posix())

        removed = 0
        for folder_name, folder_path in (("media", self.media_dir), ("files", self.files_dir)):
            if not folder_path.exists():
                continue
            for item in folder_path.iterdir():
                if item.is_file():
                    rel = f"{folder_name}/{item.name}"
                    if rel not in referenced:
                        try:
                            item.unlink()
                            removed += 1
                        except OSError:
                            pass
        return removed
