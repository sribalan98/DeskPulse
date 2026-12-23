# language: Python 3.8+, file: tests/test_deskpulse.py, runtime: unittest + stdlib + Pillow, target: Windows 10/11
"""Automated unit and integration tests for DeskPulse storage, config, API, and asset server."""

import base64
import io
import json
import sys
import tempfile
import unittest
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from deskpulse.app import DeskPulseApi
from deskpulse.config import DEFAULTS, MIN_H, load_raw_config, sanitize_config, save_config
from deskpulse.server import LocalAssetServer
from deskpulse.storage import DeskPulseStore, compute_next_due_iso, format_size


class TestConfig(unittest.TestCase):
    def test_sanitize_handles_corrupt_types_and_clamps(self) -> None:
        raw = {
            "x": -5000,
            "y": 99999,
            "w": True,
            "h": 10,
            "alpha": 0.0,
            "topmost": "yes",
            "theme": "invalid",
            "slide_interval_ms": 999999,
        }
        cfg = sanitize_config(raw, screen_bounds=(0, 0, 1920, 1080))
        self.assertEqual(cfg["x"], 0)
        self.assertEqual(cfg["y"], 1080 - 50)
        self.assertEqual(cfg["w"], DEFAULTS["w"])
        self.assertEqual(cfg["h"], MIN_H)
        self.assertEqual(cfg["alpha"], 0.35)
        self.assertEqual(cfg["topmost"], DEFAULTS["topmost"])
        self.assertEqual(cfg["theme"], "dark")
        self.assertEqual(cfg["slide_interval_ms"], 60000)

    def test_save_and_load_config_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "config.json"
            payload = {"x": 180, "y": 120, "w": 440, "h": 600, "alpha": 0.9, "topmost": False, "theme": "light"}
            save_config(payload, config_path=cfg_path)
            self.assertEqual(load_raw_config(config_path=cfg_path), payload)


class TestStorageAndMigration(unittest.TestCase):
    def test_migrates_legacy_live_notes_widget_with_media(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            legacy_dir = root / "LiveNotesWidget"
            (legacy_dir / "media").mkdir(parents=True)
            img_path = legacy_dir / "media" / "old.png"
            Image.new("RGB", (32, 32), (10, 132, 255)).save(img_path)

            (legacy_dir / "notes.json").write_text(
                json.dumps(
                    {
                        "version": 2,
                        "active_note_id": "n1",
                        "notes": [
                            {
                                "id": "n1",
                                "title": "My Old Note",
                                "blocks": [{"type": "text", "value": "migrated text"}, {"type": "image", "file": "media/old.png"}],
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )

            app_dir = root / "DeskPulse"
            store = DeskPulseStore(app_dir=app_dir, legacy_dir=legacy_dir)
            nb, state = store.load_notebook()
            self.assertEqual(state, "migrated")
            self.assertTrue(nb["notes"][0]["pinned"])
            self.assertEqual(nb["notes"][0]["blocks"][0]["value"], "migrated text")
            self.assertTrue((app_dir / "media" / "old.png").exists())
            self.assertIn("slides", nb)
            self.assertIn("reminders", nb)

    def test_prune_keeps_both_note_and_slide_assets(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            app_dir = root / "DeskPulse"
            store = DeskPulseStore(app_dir=app_dir, legacy_dir=root / "MissingLegacy")

            note_img = store.save_pil_image(Image.new("RGB", (20, 20), (255, 0, 0)), prefix="note")
            slide_img = store.save_pil_image(Image.new("RGB", (20, 20), (0, 255, 0)), prefix="slide")
            orphan = store.save_pil_image(Image.new("RGB", (20, 20), (0, 0, 255)), prefix="orphan")

            nb = {
                "version": 3,
                "active_tab": "slides",
                "active_note_id": "quick",
                "notes": [{"id": "quick", "title": "Quick Note", "pinned": True, "blocks": [note_img]}],
                "slides": [{"id": "s1", "file": slide_img["file"], "name": "slide.png"}],
                "reminders": [],
            }
            removed = store.prune_unreferenced_assets(nb)
            self.assertEqual(removed, 1)
            self.assertTrue(store.resolve_asset(note_img["file"]).exists())
            self.assertTrue(store.resolve_asset(slide_img["file"]).exists())
            self.assertFalse(store.resolve_asset(orphan["file"]).exists())

    def test_compute_next_due_iso_daily_and_weekly(self) -> None:
        past = (datetime.now() - timedelta(days=2, hours=1)).strftime("%Y-%m-%dT%H:%M:%S")
        next_daily = compute_next_due_iso(past, "daily")
        next_weekly = compute_next_due_iso(past, "weekly")
        self.assertIsNotNone(next_daily)
        self.assertIsNotNone(next_weekly)
        self.assertGreater(datetime.fromisoformat(next_daily), datetime.now())
        self.assertGreater(datetime.fromisoformat(next_weekly), datetime.now())
        self.assertIsNone(compute_next_due_iso(past, "none"))

    def test_format_size(self) -> None:
        self.assertEqual(format_size(400), "400 B")
        self.assertEqual(format_size(4096), "4.0 KB")


class TestApiAndServer(unittest.TestCase):
    def test_api_bridge_data_url_import_and_local_server(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            app_dir = root / "DeskPulse"
            store = DeskPulseStore(app_dir=app_dir, legacy_dir=root / "NoLegacy")
            cfg = sanitize_config({}, screen_bounds=(0, 0, 1920, 1080))
            api = DeskPulseApi(store, cfg)

            init_state = api.get_initial_state()
            self.assertEqual(init_state["notebook"]["notes"][0]["title"], "Quick Note")

            buf = io.BytesIO()
            Image.new("RGBA", (48, 32), (64, 156, 255, 255)).save(buf, format="PNG")
            data_url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
            res = api.save_data_url_image(data_url, prefix="clip")
            self.assertTrue(res["ok"])
            rel_img = res["block"]["file"]

            nb = init_state["notebook"]
            nb["slides"].append({"id": "s1", "file": rel_img, "name": "clip.png"})
            nb["reminders"].append(
                {
                    "id": "r1",
                    "title": "Test Reminder",
                    "due_at": "2026-11-28T09:00:00",
                    "repeat": "daily",
                    "sound": True,
                    "completed": False,
                    "notified": False,
                }
            )
            save_res = api.save_notebook(nb)
            self.assertTrue(save_res["ok"])

            ui_dir = ROOT / "deskpulse" / "ui"
            server = LocalAssetServer(ui_dir=ui_dir, store=store)
            base_url = server.start()
            try:
                with urllib.request.urlopen(base_url + "index.html", timeout=3) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn(b"DeskPulse", resp.read())

                with urllib.request.urlopen(base_url + "assets/" + rel_img, timeout=3) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Content-Type"), "image/png")

                # Verify path traversal outside ui/app_dir is blocked
                try:
                    urllib.request.urlopen(base_url + "../config.py", timeout=3)
                    self.fail("Expected HTTP 404 for path traversal")
                except urllib.error.HTTPError as err:
                    self.assertEqual(err.code, 404)
                    err.close()
            finally:
                server.stop()


if __name__ == "__main__":
    unittest.main(verbosity=2)
