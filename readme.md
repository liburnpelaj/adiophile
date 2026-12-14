<div align="center">

# Adiophile

**A sleek, cross-platform desktop music player built with Electron.**

Local library playback · Smart queue & shuffle · Lyrics & metadata enrichment · Auto-updates

![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-1d142b?style=flat-square)
![Electron](https://img.shields.io/badge/Electron-%5E45.7.0-a855f7?style=flat-square)
![Version](https://img.shields.io/badge/version-1.1.0-c084fc?style=flat-square)

</div>

---

## Features

- **Local Library & Folder Scanning:** Select individual audio files, pick a music folder, rescan on demand, or drag and drop files and directories directly into the player.
- **Supported Formats:** `MP3`, `WAV`, `FLAC`, `M4A`, `AAC`, `OGG`, `Opus`, `AIFF`, and `ALAC`, with embedded tag and cover art extraction via `music-metadata`.
- **Playback Controls & Queue:** Smooth scrubbing, playback speed adjustments, `off` / `all` / `one` repeat modes, cycle-aware shuffle, up-next queue management, favorites, and play-count tracking.
- **Lyrics & Metadata Enrichment:** Fetches lyrics via LRCLIB and enriches track/album metadata and popularity signals via Last.fm (optional API key), Deezer, MusicBrainz, and ListenBrainz.
- **Cross-Platform Desktop Integration:** Saves window bounds and library state under `userData`, extracts cover art to disk, prevents system sleep during active playback, supports Media Session controls, and includes `electron-updater` support.

---

## Quick Start

### Prerequisites

- **Node.js** (v18+ recommended) and **npm**

### Run Locally

```bash
git clone [https://github.com/liburnpelaj/adiophile.git](https://github.com/liburnpelaj/adiophile.git)
cd adiophile
npm install
npm start
```

---

## Build & Release

| Command | Description |
| :--- | :--- |
| `npm start` | Launch Adiophile in development mode |
| `npm run build:win` | Build Windows x64 NSIS installer |
| `npm run build:mac` | Build macOS DMG installer |
| `npm run build:linux` | Build Linux `AppImage` and `.deb` packages |
| `npm run build:all` | Build installers across supported platforms |

> **Platform Icons:** Place `assets/icon.ico` for Windows, `assets/icon.icns` for macOS, and `assets/icon.png` for Linux inside `assets/` before packaging.

---

## Shortcuts & Diagnostics

- **Play / Pause:** `Space`
- **Next / Previous Track:** `CmdOrCtrl + Right` / `CmdOrCtrl + Left`
- **Open Console Log:** `CmdOrCtrl + Shift + J`
- **Log Locations:**
  - **Windows:** `%APPDATA%\Adiophile\logs\main.log`
  - **macOS:** `~/Library/Logs/Adiophile/main.log`
  - **Linux:** `~/.config/Adiophile/logs/main.log`

---

## Project Structure

```text
├── assets/              # App icons (.ico, .icns, .png)
├── electron/
│   ├── ipc/
│   │   ├── files.js     # File picking, folder scanning, metadata & file URLs
│   │   └── storage.js   # State persistence & cover caching
│   ├── main.js          # Main process, window state, menus & updater
│   └── preload.cjs      # Secure contextBridge API
├── src/
│   ├── audio/
│   │   └── engine.js    # Audio playback, queue, shuffle & progress loop
│   ├── styles/          # App shell, library views, player & theme CSS
│   └── index.html       # Renderer entry point
└── package.json
```