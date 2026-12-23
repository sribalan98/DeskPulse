# DeskPulse

Vibrant macOS-inspired always-on-top Windows desktop companion for **Quick Notes**, **Multi-Image Slideshows**, and **Date & Time Reminders**.

## Features
- **Vibrant Apple Glass UI**: Frosted translucent dark & light themes, macOS traffic-light window controls (`Close`, `Minimize`, `Pin Always-On-Top`), native Windows 11 rounded corners, and adjustable window opacity.
- **Quick Note & Rich Mixed Notes**: Pinned `⚡ Quick Note` plus unlimited tabs (`+` / `Ctrl+N`), checklists (`Ctrl+L`), clickable URL chips, inline images, and clickable file attachments stored atomically in `%APPDATA%\DeskPulse\notebook.json`.
- **Multi-Image Viewer & Auto-Slideshow (`Slides`)**: Load multiple images at once, import images from notes, drag-and-drop photos, or paste screenshots (`Ctrl+V`). Slide manually (`‹` / `›`, arrow keys, thumbnail strip), run automatic slideshows (`2s`, `4s`, `7s`, `15s`, shuffle), or expand into a full-size lightbox carousel.
- **Date & Time Reminders (`Remind`)**: Schedule reminders with exact date, time, quick presets (`+5m`, `+15m`, `+1h`, `Tonight 8p`, `Tmrw 9a`), daily/weekly repeat, optional chime alerts, snooze controls, and a persistent top alert banner across all tabs.
- **Automatic Migration**: Seamlessly imports prior `%APPDATA%\LiveNotesWidget` notes, images, and attachments on first run.

## Launch
Double-click [DeskPulse.pyw](DeskPulse.pyw) (runs without a console window) or run:
```powershell
python main.py
```

## Shortcuts
- `Ctrl+V` — Smart paste (text, clipboard image/screenshot, or copied files)
- `Ctrl+S` — Force save immediately
- `Ctrl+I` — Insert images
- `Ctrl+N` — Create new note tab
- `Ctrl+L` — Toggle checklist box (`☐` / `☑`)
- `ArrowLeft` / `ArrowRight` / `Space` — Navigate and toggle Auto-Slide in Slides or Lightbox
- `Ctrl+Q` — Save & close DeskPulse

## Requirements
- Windows 10/11
- Python 3.10+

## License
MIT — see [LICENSE](LICENSE).
