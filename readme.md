<div align="center">

<br/>

# 🎧 Adiophile

### A local-first music player for people who care how their library sounds — and looks.

<br/>

[![Release](https://img.shields.io/github/v/release/liburnpelaj/adiophile?style=for-the-badge&color=7c3aed&labelColor=1a1030&logo=github&logoColor=white)](https://github.com/liburnpelaj/adiophile/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/liburnpelaj/adiophile/total?style=for-the-badge&color=ec4899&labelColor=1a1030)](https://github.com/liburnpelaj/adiophile/releases)
[![Platforms](https://img.shields.io/badge/macOS%20·%20Windows%20·%20Linux-a855f7?style=for-the-badge&labelColor=1a1030)](#-download)
[![Electron](https://img.shields.io/badge/Electron-45-6366f1?style=for-the-badge&labelColor=1a1030&logo=electron&logoColor=white)](https://www.electronjs.org)

<br/>

**Your files. Your folders. No accounts, no streaming, no tracking.**
<br/>
Just a beautiful, fast player for the music you actually own.

<br/>

[**⬇ Download**](#-download) &nbsp;·&nbsp; [**✨ Features**](#-features) &nbsp;·&nbsp; [**⌨ Shortcuts**](#-keyboard-shortcuts) &nbsp;·&nbsp; [**🛠 Build**](#-build-from-source)

<br/>

</div>

---

<br/>

## ✦ Why Adiophile

Most players make you choose: a clean look, or serious library features. Adiophile is built to do both. Point it at a folder and it turns thousands of files into a living library — albums, artists, playlists, lyrics, format badges — wrapped in a deep-violet interface that stays out of the way while the music plays.

<br/>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🎵 Playback that respects the source
- **Gapless-style transitions** and optional **crossfade**
- **ReplayGain** (track / album) with preamp
- **Sleep timer** with gentle fade-out
- **Output device picker** — send audio to any DAC or interface
- Variable **playback speed**
- Media-key and OS media-session integration

</td>
<td width="50%" valign="top">

### 📚 A library you can actually browse
- **Albums**, **Artists**, **Playlists** and **All Tracks** views
- Fast, typo-tolerant **search** across title, artist, album, tags and lyrics
- **Format badges** and bitrate at a glance — FLAC, ALAC, MP3, AAC…
- Embedded **cover art**, with tasteful placeholders when missing
- Favorites and local **play counts**

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🌊 Wave Player
- Full-screen, immersive now-playing view
- Large artwork, synced **lyrics**, and an Up Next peek
- Ambient colour taken from the current cover

</td>
<td width="50%" valign="top">

### 🧭 A queue that thinks like you
- **Play Next** and **Add to Queue** from anywhere
- Queue drawer with reorder, remove and **Undo**
- Resumes your place in the album or playlist after queued tracks
- **Shuffle** that never repeats until everything has played

</td>
</tr>
</table>

<br/>

### 🎨 Designed, not just themed

| | |
|---|---|
| **Typography** | Inter variable, bundled locally — no network fonts |
| **Surfaces** | One unified translucent-glass card system across every screen |
| **Motion** | Animated equalizer on the playing row, soft fades, reduced-motion respected |
| **Feedback** | Toasts with **Undo** instead of blocking confirm dialogs |
| **Empty states** | Helpful, illustrated, and one click from fixing |
| **Keyboard first** | Everything important has a shortcut — press <kbd>?</kbd> to see them all |

<br/>

### 🔒 Private by design

- Everything runs **on your machine**. Your library, play counts and playlists never leave it.
- A strict **Content-Security-Policy**, a sandboxed renderer and a narrow `contextBridge` API.
- Local files are served through a dedicated `adiophile-media://` protocol — not `file://`.
- Optional online metadata lookups are explicit and user-triggered.

<br/>

## ⬇ Download

Grab the latest build for your system from the **[Releases page](https://github.com/liburnpelaj/adiophile/releases/latest)**.

| Platform | Package |
|---|---|
| 🍎 **macOS** | `.dmg` — Apple Silicon (arm64) and Intel (x64) |
| 🪟 **Windows** | `.exe` installer (x64) |
| 🐧 **Linux** | `.AppImage` and `.deb` (x64) |

Adiophile **updates itself**: when a new release is published, the app notices, downloads it in the background, and offers to restart.

> **First launch on macOS / Windows:** builds are currently unsigned, so your OS may show a warning. On macOS, right-click the app → **Open**. On Windows, choose **More info → Run anyway**.

<br/>

## 🚀 Quick start

1. **Open Adiophile** and choose your music folder.
2. Wait a moment while it reads tags, artwork and lyrics.
3. Hit <kbd>Space</kbd>. That's it.

You can also **double-click** any supported audio file, or drag it onto the window.

**Supported formats:** `mp3` · `flac` · `wav` · `m4a` · `aac` · `ogg` · `oga` · `opus` · `aiff` · `alac`

<br/>

## ⌨ Keyboard shortcuts

| Action | Key | | Action | Key |
|---|---|---|---|---|
| Play / Pause | <kbd>Space</kbd> | | Next / Previous | <kbd>N</kbd> / <kbd>P</kbd> |
| Mute | <kbd>M</kbd> | | Shuffle | <kbd>S</kbd> |
| Repeat | <kbd>R</kbd> | | Up Next queue | <kbd>Q</kbd> |
| Wave Player | <kbd>W</kbd> | | Lyrics | <kbd>L</kbd> |
| Search | <kbd>/</kbd> or <kbd>Ctrl/⌘</kbd>+<kbd>F</kbd> | | Jump to view | <kbd>1</kbd>–<kbd>5</kbd> |
| Volume ± | <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | | Settings | <kbd>Ctrl/⌘</kbd>+<kbd>,</kbd> |
| **All shortcuts** | <kbd>?</kbd> | | Close panel / back | <kbd>Esc</kbd> |

<br/>

## 🛠 Build from source

**Requirements:** Node.js 20+ and npm.

```bash
git clone https://github.com/liburnpelaj/adiophile.git
cd adiophile
npm install
npm start
```

**Package it:**

```bash
npm run build:mac        # macOS  (dmg)
npm run build:win        # Windows (x64)
npm run build:linux      # Linux  (AppImage + deb)
npm run build:all        # everything your host can target
```

Installers land in `dist/<os>/`.

<br/>

## 🧱 Project layout

```text
electron/
├─ main.js            # app lifecycle, protocol, IPC, auto-update
├─ preload.cjs        # sandboxed bridge → window.adiophile
├─ files.js           # scanning, tags, artwork, ReplayGain
└─ storage.js         # persisted library & settings

renderer/
├─ index.html
├─ app.js             # shell, routing, shortcuts, rendering
├─ state/store.js     # single source of truth
├─ audio/engine.js    # playback, queue, crossfade, sleep timer
├─ search/            # search engine
├─ ui/                # icons, toasts, shortcut sheet
├─ features/          # home · albums · library · playlists · settings · player
└─ styles/            # tokens → surfaces → views → design-system
```

<br/>

## 🚢 Releasing

Releases are fully automated. Bump the version, push, then push a tag:

```bash
npm version 1.8.0 --no-git-tag-version
git commit -am "chore: release 1.8.0"
git push origin main
git tag v1.8.0 && git push origin v1.8.0
```

GitHub Actions builds macOS, Windows and Linux in parallel, publishes the assets to a GitHub Release, and installed copies of the app pick it up on their next check.

<br/>

## 🗺 Roadmap

- [ ] Code-signed & notarized builds
- [ ] Folder watching for live library updates
- [ ] In-app tag editing
- [ ] Duplicate detection
- [ ] Drag-to-reorder queue and playlists
- [ ] M3U import / export and smart playlists
- [ ] Virtualized lists for very large libraries
- [ ] Last.fm scrobbling & Discord presence

<br/>

## 🤝 Contributing

Issues and pull requests are welcome. If you're reporting a bug, include your OS, the Adiophile version (Settings → About) and, if you can, the audio format involved.

<br/>

---

<div align="center">

<br/>

**Made with care for people who still own their music.**

<sub>Adiophile · built with Electron · © Adiophile contributors</sub>

<br/>

</div>