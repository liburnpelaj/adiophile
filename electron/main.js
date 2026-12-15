import { app, BrowserWindow, ipcMain, dialog, Menu, shell, screen, nativeImage, powerSaveBlocker, protocol, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pkg from 'electron-updater';
import log from 'electron-log';
import { loadState, saveState } from './ipc/storage.js';
import { pickAudioFiles, pickMusicFolder, scanFolderPath, parseDroppedPaths, checkFileExists } from './ipc/files.js';

const { autoUpdater } = pkg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isMac = process.platform === 'darwin', isWin = process.platform === 'win32';
const USER_AGENT = `Adiophile/${app.getVersion()} (${process.env.ADIOPHILE_CONTACT || 'contact@adiophile.local'})`;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const pendingOpenedPaths = [];
let mainWindow = null, isQuitting = false, sleepBlockerId = null, isCheckingUpdate = false, isInstallingUpdate = false, isDownloadingUpdate = false, updaterInitialized = false, rendererReady = false, autoUpdateEnabled = true, installWatchdog = null, autoCheckTimer = null;

// Only these extensions are ever served by adiophile-media (audio + cover art). Everything else is refused.
const MIME_BY_EXT = {
  '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.mp2': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/opus', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.m4p': 'audio/mp4', '.mp4': 'audio/mp4', '.aac': 'audio/aac',
  '.alac': 'audio/mp4', '.aif': 'audio/aiff', '.aiff': 'audio/aiff', '.aifc': 'audio/aiff', '.caf': 'audio/x-caf', '.wv': 'audio/x-wavpack', '.ape': 'audio/x-ape',
  '.wma': 'audio/x-ms-wma', '.mka': 'audio/x-matroska', '.mpc': 'audio/x-musepack', '.tta': 'audio/x-tta', '.dsf': 'audio/x-dsf', '.dff': 'audio/x-dff',
  '.amr': 'audio/amr', '.3gp': 'audio/3gpp', '.weba': 'audio/webm', '.webm': 'audio/webm',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif'
};
const AUDIO_EXTS = new Set(Object.keys(MIME_BY_EXT).filter((e) => MIME_BY_EXT[e].startsWith('audio/')));

protocol.registerSchemesAsPrivileged([
  { scheme: 'adiophile-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }
]);

// Single instance: a second launch hands its files to the first instance instead of running a second app on the same state file.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();

let updateState = { status: 'idle', version: null, currentVersion: app.getVersion(), percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' };

function broadcastUpdateState(nextState = {}) {
  updateState = { ...updateState, currentVersion: app.getVersion(), ...nextState };
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) mainWindow.webContents.send('update:status', updateState);
}

const UPDATE_CHECK_TIMEOUT_MS = 60000, AUTO_CHECK_INTERVAL_MS = 6 * 3600 * 1000;

// Skips the broadcast when the identical error is already showing (the check's catch and the updater's 'error' event both report it).
function broadcastUpdateError(err, fallback) {
  const message = err?.message || fallback;
  if (updateState.status === 'error' && updateState.message === message) return;
  broadcastUpdateState({ status: 'error', message });
}

function normalizeReleaseNotes(raw) {
  try {
    const text = Array.isArray(raw) ? raw.map((n) => (typeof n === 'string' ? n : n?.note || n?.body || '')).filter(Boolean).join(' · ') : typeof raw === 'string' ? raw : '';
    return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000);
  } catch (_) { return ''; }
}

// The renderer persists this flag in adiophile-state.json; it is read here so the launch check honours it before any UI exists.
function readAutoUpdatePref() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'adiophile-state.json'), 'utf8'));
    if (typeof saved?.autoUpdateEnabled === 'boolean') return saved.autoUpdateEnabled;
  } catch (_) {}
  return true;
}

function applyAutoUpdatePref(enabled) {
  autoUpdateEnabled = Boolean(enabled);
  try { autoUpdater.autoDownload = autoUpdateEnabled; } catch (_) {}
}

function startAutoCheckTimer() {
  if (autoCheckTimer) return;
  autoCheckTimer = setInterval(() => { if (autoUpdateEnabled && app.isPackaged) triggerUpdateCheck().catch(() => {}); }, AUTO_CHECK_INTERVAL_MS);
  if (typeof autoCheckTimer.unref === 'function') autoCheckTimer.unref();
}

async function triggerUpdateCheck() {
  if (!app.isPackaged) { broadcastUpdateState({ status: 'dev-mode', percent: 0, message: '' }); return updateState; }
  if (isCheckingUpdate || isInstallingUpdate || isDownloadingUpdate || updateState.status === 'downloading' || updateState.status === 'downloaded') return updateState;
  isCheckingUpdate = true;
  broadcastUpdateState({ status: 'checking', percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' });
  let timer = null;
  try {
    const checkPromise = autoUpdater.checkForUpdates();
    Promise.resolve(checkPromise).catch(() => {});
    await Promise.race([checkPromise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Update check timed out.')), UPDATE_CHECK_TIMEOUT_MS); })]);
    if (updateState.status === 'checking') broadcastUpdateState({ status: 'up-to-date', message: '' });
  } catch (err) {
    log.error('autoUpdater check failed:', err);
    broadcastUpdateError(err, 'Unable to check for updates.');
  } finally {
    clearTimeout(timer);
    isCheckingUpdate = false;
  }
  return updateState;
}

function setupAutoUpdater() {
  autoUpdater.logger = log;
  if (autoUpdater.logger?.transports?.file) autoUpdater.logger.transports.file.level = 'info';
  autoUpdateEnabled = readAutoUpdatePref();
  autoUpdater.autoDownload = autoUpdateEnabled;
  autoUpdater.autoInstallOnAppQuit = true;

  if (!updaterInitialized) {
    updaterInitialized = true;

    autoUpdater.on('checking-for-update', () => broadcastUpdateState({ status: 'checking', message: '' }));
    // With automatic download on, the download starts immediately, so report 'downloading' instead of a misleading 'available'.
    autoUpdater.on('update-available', (info) => broadcastUpdateState({ status: autoUpdater.autoDownload ? 'downloading' : 'available', version: info?.version || null, percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '', releaseNotes: normalizeReleaseNotes(info?.releaseNotes) }));
    autoUpdater.on('update-not-available', (info) => broadcastUpdateState({ status: 'up-to-date', version: info?.version || app.getVersion(), percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' }));
    autoUpdater.on('download-progress', (progress) => broadcastUpdateState({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Math.round(progress?.percent || 0))),
      bytesPerSecond: Number(progress?.bytesPerSecond) || 0,
      transferred: Number(progress?.transferred) || 0,
      total: Number(progress?.total) || 0,
      message: ''
    }));
    autoUpdater.on('update-downloaded', (info) => {
      isInstallingUpdate = false; isDownloadingUpdate = false;
      broadcastUpdateState({ status: 'downloaded', version: info?.version || null, percent: 100, message: '', releaseNotes: normalizeReleaseNotes(info?.releaseNotes) });
    });
    autoUpdater.on('update-cancelled', () => {
      isDownloadingUpdate = false;
      broadcastUpdateState({ status: 'idle', percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' });
    });
    autoUpdater.on('error', (err) => {
      isInstallingUpdate = false; isDownloadingUpdate = false;
      log.error('autoUpdater error:', err);
      broadcastUpdateError(err, 'Unable to check for updates.');
    });
  }

  if (!app.isPackaged) { broadcastUpdateState({ status: 'dev-mode' }); return; }
  startAutoCheckTimer();
  if (autoUpdateEnabled) triggerUpdateCheck().catch(() => {});
  else broadcastUpdateState({ status: 'idle', message: '' });
}

const getAppIconPath = () => {
  const candidates = isWin ? ['icon.ico', 'icon.png', 'icon.icns'] : isMac ? ['icon.icns', 'icon.png', 'icon.ico'] : ['icon.png', 'icon.ico', 'icon.icns'];
  for (const name of candidates) {
    const p = path.join(__dirname, '..', 'assets', name);
    if (fs.existsSync(p)) return p;
  }
  return path.join(__dirname, '..', 'assets', isWin ? 'icon.ico' : 'icon.icns');
};

function getAppIconNativeImage() {
  try { const img = nativeImage.createFromPath(getAppIconPath()); return img && !img.isEmpty() ? img : null; } catch (_) { return null; }
}

function setSleepBlocker(active) {
  try {
    if (active && (sleepBlockerId === null || !powerSaveBlocker.isStarted(sleepBlockerId))) sleepBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    else if (!active && sleepBlockerId !== null) {
      if (powerSaveBlocker.isStarted(sleepBlockerId)) powerSaveBlocker.stop(sleepBlockerId);
      sleepBlockerId = null;
    }
  } catch (_) {}
}

// Timer stays armed until the body is fully read, so a stalled body cannot hang a worker forever.
async function fetchJson(url, options = {}, timeoutMs = 4500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    return { ok: true, status: res.status, data: await res.json() };
  } finally { clearTimeout(timer); }
}

function openDevToolsConsole(win = mainWindow) {
  if (!win || win.isDestroyed()) return;
  const showConsole = () => win.webContents.devToolsWebContents?.executeJavaScript(`typeof UI !== 'undefined' && UI.inspectorView?.showPanel('console')`).catch(() => {});
  const openNow = () => {
    if (!win || win.isDestroyed()) return;
    if (win.webContents.isDevToolsOpened()) return void showConsole();
    win.webContents.once('devtools-opened', () => setTimeout(showConsole, 100));
    win.webContents.openDevTools({ mode: 'detach', activate: true });
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', openNow);
  else openNow();
}

const getWindowBoundsFile = () => path.join(app.getPath('userData'), 'window-bounds.json');

function loadSavedWindowState() {
  const defaults = { width: 1380, height: 880, x: undefined, y: undefined, isFullScreen: false, isMaximized: false };
  try {
    const saved = JSON.parse(fs.readFileSync(getWindowBoundsFile(), 'utf8'));
    const width = Number.isFinite(saved?.width) ? Math.max(960, Math.round(saved.width)) : defaults.width;
    const height = Number.isFinite(saved?.height) ? Math.max(640, Math.round(saved.height)) : defaults.height;
    let x = Number.isFinite(saved?.x) ? Math.round(saved.x) : undefined;
    let y = Number.isFinite(saved?.y) ? Math.round(saved.y) : undefined;
    if (typeof x === 'number' && typeof y === 'number') {
      const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
      const visibleWidth = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
      const visibleHeight = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
      if (visibleWidth < 120 || visibleHeight < 120) { x = undefined; y = undefined; }
    }
    return { width, height, x, y, isFullScreen: Boolean(saved?.isFullScreen), isMaximized: Boolean(saved?.isMaximized) };
  } catch (_) { return defaults; }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const isFullScreen = win.isFullScreen(), isMaximized = win.isMaximized();
    const bounds = (isFullScreen || isMaximized) && win.getNormalBounds ? win.getNormalBounds() : win.getBounds();
    fs.mkdirSync(path.dirname(getWindowBoundsFile()), { recursive: true });
    fs.writeFileSync(getWindowBoundsFile(), JSON.stringify({ width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, isFullScreen, isMaximized }, null, 2), 'utf8');
  } catch (_) {}
}

class BoundedLruCache {
  constructor(maxSize = 600) { this.maxSize = maxSize; this.map = new Map(); }
  has(k) { return this.map.has(k); }
  get(k) {
    if (!this.map.has(k)) return undefined;
    const v = this.map.get(k); this.map.delete(k); this.map.set(k, v); return v;
  }
  set(k, v) {
    if (this.map.has(k)) this.map.delete(k);
    else if (this.map.size >= this.maxSize) { const oldest = this.map.keys().next().value; if (oldest !== undefined) this.map.delete(oldest); }
    this.map.set(k, v);
  }
}

const remoteCache = new BoundedLruCache(600), albumCache = new BoundedLruCache(250), albumInflight = new Map();
let musicBrainzQueue = Promise.resolve(), lastMusicBrainzCallAt = 0;

function runMusicBrainzRateLimited(fn) {
  const task = musicBrainzQueue.then(async () => {
    const waitMs = Math.max(0, lastMusicBrainzCallAt + 1100 - Date.now());
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    lastMusicBrainzCallAt = Date.now();
    return fn();
  });
  musicBrainzQueue = task.catch(() => {});
  return task;
}

const cleanTitle = (t) => String(t ?? '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s*-\s*(remaster(ed)?|live|radio edit|acoustic).*$/i, '').trim();
const escapeLucene = (s) => String(s ?? '').replace(/([+\-!(){}[\]^"~*?:\\\/]|&&|\|\|)/g, '\\$1').trim();
const normalizeForMatch = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const looselyMatches = (a, b) => Boolean(a && b) && (a === b || a.includes(b) || b.includes(a));
const isValidArtistTitle = (track) => {
  const artist = String(track?.artist ?? '').trim(), title = String(track?.title ?? '').trim();
  return Boolean(artist && title && artist.toLowerCase() !== 'unknown artist') ? { artist, title } : null;
};

async function fetchLrclib(track) {
  const empty = { plainLyrics: null, syncedLyrics: null };
  const info = isValidArtistTitle(track);
  if (!info) return empty;
  const album = String(track.album ?? '').trim(), duration = Math.round(Number(track.duration) || 0), headers = { 'User-Agent': USER_AGENT };
  try {
    const exactParams = new URLSearchParams({ track_name: info.title, artist_name: info.artist });
    if (album) exactParams.set('album_name', album);
    if (duration > 0) exactParams.set('duration', String(duration));
    const exact = await fetchJson(`https://lrclib.net/api/get?${exactParams}`, { headers });
    if (exact.ok && exact.data) return { plainLyrics: exact.data.plainLyrics || null, syncedLyrics: exact.data.syncedLyrics || null };

    const search = await fetchJson(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: cleanTitle(info.title) || info.title, artist_name: info.artist })}`, { headers });
    if (!search.ok || !Array.isArray(search.data) || !search.data.length) return empty;
    const withLyrics = search.data.filter((c) => c && (c.plainLyrics || c.syncedLyrics));
    const candidates = duration > 0 ? withLyrics.filter((c) => Math.abs((Number(c.duration) || 0) - duration) <= 3) : withLyrics;
    if (!candidates.length) return empty;
    const best = duration > 0 ? candidates.reduce((p, c) => (Math.abs((c.duration || 0) - duration) < Math.abs((p.duration || 0) - duration) ? c : p)) : candidates[0];
    return { plainLyrics: best.plainLyrics || null, syncedLyrics: best.syncedLyrics || null };
  } catch (_) { return empty; }
}

async function searchMusicBrainzRecording(artist, title) {
  const cleanArtist = escapeLucene(artist), cleanTrack = escapeLucene(cleanTitle(title) || title);
  if (!cleanArtist || !cleanTrack) return null;
  const params = new URLSearchParams({ query: `recording:"${cleanTrack}" AND artist:"${cleanArtist}"`, fmt: 'json', limit: '3' });
  return runMusicBrainzRateLimited(async () => {
    try {
      const { ok, data } = await fetchJson(`https://musicbrainz.org/ws/2/recording/?${params}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, 5000);
      if (!ok) return null;
      const rec = Array.isArray(data?.recordings) ? data.recordings.find((r) => r?.id && (r.score === undefined || Number(r.score) >= 85)) : null;
      if (!rec) return null;
      const tags = Array.isArray(rec.tags) ? [...rec.tags].sort((a, b) => (b.count || 0) - (a.count || 0)).map((t) => t.name).filter(Boolean).slice(0, 5) : [];
      return { mbid: rec.id, tags };
    } catch (_) { return null; }
  });
}

async function fetchListenBrainzPopularity(mbids = []) {
  const validMbids = [...new Set(mbids.filter(Boolean))], resultMap = new Map();
  if (!validMbids.length) return resultMap;
  try {
    const { ok, data: rows } = await fetchJson('https://api.listenbrainz.org/1/popularity/recording', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify({ recording_mbids: validMbids })
    }, 5000);
    if (!ok || !Array.isArray(rows)) return resultMap;
    for (const row of rows) if (row?.recording_mbid) resultMap.set(row.recording_mbid, { listeners: Number(row.total_user_count) || 0, playcount: Number(row.total_listen_count) || 0 });
  } catch (_) {}
  return resultMap;
}

async function fetchLastFm(track, apiKey) {
  const info = isValidArtistTitle(track);
  if (!apiKey || !info) return null;
  const queryTrack = async (name) => {
    const { ok, data } = await fetchJson(`https://ws.audioscrobbler.com/2.0/?${new URLSearchParams({ method: 'track.getInfo', api_key: apiKey, artist: info.artist, track: name, autocorrect: '1', format: 'json' })}`, { headers: { 'User-Agent': USER_AGENT } }, 4500);
    return ok ? data?.track || null : null;
  };
  try {
    let t = await queryTrack(info.title);
    if (!t) { const cleaned = cleanTitle(info.title); if (cleaned && cleaned !== info.title) t = await queryTrack(cleaned); }
    if (!t) return null;
    return { listeners: Number(t.listeners) || 0, playcount: Number(t.playcount) || 0, tags: Array.isArray(t.toptags?.tag) ? t.toptags.tag.map((x) => x.name).filter(Boolean).slice(0, 5) : [] };
  } catch (_) { return null; }
}

// Deezer: only accept a result whose artist actually matches (no blind items[0] / title-only fallbacks).
async function fetchDeezerPopularity(track) {
  const info = isValidArtistTitle(track);
  if (!info) return null;
  const title = (cleanTitle(info.title) || info.title).trim(), targetArtist = normalizeForMatch(info.artist), targetTitle = normalizeForMatch(title);
  try {
    const { ok, data } = await fetchJson(`https://api.deezer.com/search?${new URLSearchParams({ q: `${info.artist} ${title}`, limit: '5' })}`, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' }
    }, 3500);
    if (!ok) return null;
    const items = Array.isArray(data?.data) ? data.data : [];
    const artistMatches = items.filter((item) => looselyMatches(normalizeForMatch(item?.artist?.name), targetArtist));
    const matched = artistMatches.find((item) => looselyMatches(normalizeForMatch(item?.title), targetTitle)) || artistMatches[0];
    const rank = Number(matched?.rank) || 0;
    return rank > 0 ? { rank, listeners: rank, source: 'deezer' } : null;
  } catch (_) { return null; }
}

async function enrichTracksBatch(tracks = [], customApiKey = '') {
  if (!Array.isArray(tracks) || !tracks.length) return [];
  const apiKey = String(customApiKey || process.env.LASTFM_API_KEY || '').trim(), keyed = Boolean(apiKey);
  const out = new Array(tracks.length), mbidToIndices = new Map();
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < tracks.length) {
      const i = nextIndex++, t = tracks[i];
      if (!t) continue;
      try {
        const cacheKey = `${String(t.artist ?? '').toLowerCase()}::${String(t.title ?? '').toLowerCase()}::${String(t.album ?? '').toLowerCase()}`;
        let remoteMeta = remoteCache.get(cacheKey);
        const cachedHasPop = remoteMeta && ((Number(remoteMeta.playcount) || 0) > 0 || (Number(remoteMeta.listeners) || 0) > 0);
        if (!remoteMeta || (!cachedHasPop && remoteMeta.keyed !== keyed)) {
          const [lyrics, pop, dz] = await Promise.all([
            remoteMeta?.plainLyrics || remoteMeta?.syncedLyrics ? Promise.resolve({ plainLyrics: remoteMeta.plainLyrics || null, syncedLyrics: remoteMeta.syncedLyrics || null }) : fetchLrclib(t),
            apiKey ? fetchLastFm(t, apiKey) : Promise.resolve(null),
            fetchDeezerPopularity(t)
          ]);
          let listeners = pop ? pop.listeners : Number(remoteMeta?.listeners) || 0;
          let playcount = pop ? pop.playcount : Number(remoteMeta?.playcount) || 0;
          let popSource = pop ? 'lastfm' : remoteMeta?.popSource || null;
          if (!listeners && !playcount && dz) { listeners = dz.listeners; playcount = dz.rank; popSource = 'deezer'; }
          let mbid = remoteMeta?.mbid || null, mbTags = Array.isArray(remoteMeta?.tags) ? remoteMeta.tags : [];
          if (((!listeners && !playcount) || !mbid) && isValidArtistTitle(t)) { const mb = await searchMusicBrainzRecording(t.artist, t.title); if (mb) { mbid = mb.mbid; mbTags = mb.tags; } }
          remoteMeta = { mbid, listeners, playcount, popSource, tags: pop && pop.tags.length ? pop.tags : mbTags, plainLyrics: lyrics.plainLyrics, syncedLyrics: lyrics.syncedLyrics, fetchedAt: Date.now(), keyed };
          remoteCache.set(cacheKey, remoteMeta);
        }
        if (remoteMeta.mbid && (!remoteMeta.playcount || remoteMeta.popSource === 'deezer')) {
          const list = mbidToIndices.get(remoteMeta.mbid) || []; list.push(i); mbidToIndices.set(remoteMeta.mbid, list);
        }
        out[i] = { id: t.id, remoteMeta };
      } catch (err) { log.warn('enrich track failed:', err?.message || err); }
    }
  }

  await Promise.all(Array.from({ length: Math.min(6, tracks.length) }, () => worker()));
  if (mbidToIndices.size > 0) {
    const lbStats = await fetchListenBrainzPopularity([...mbidToIndices.keys()]);
    for (const [mbid, indices] of mbidToIndices.entries()) {
      const stat = lbStats.get(mbid); if (!stat || (!stat.playcount && !stat.listeners)) continue;
      for (const idx of indices) {
        if (!out[idx]) continue;
        const currentMeta = out[idx].remoteMeta;
        const updatedMeta = { ...currentMeta, listeners: stat.listeners || currentMeta.listeners || 0, playcount: stat.playcount || currentMeta.playcount || 0, popSource: 'listenbrainz' };
        out[idx] = { id: out[idx].id, remoteMeta: updatedMeta };
        const src = tracks[idx];
        remoteCache.set(`${String(src.artist ?? '').toLowerCase()}::${String(src.title ?? '').toLowerCase()}::${String(src.album ?? '').toLowerCase()}`, updatedMeta);
      }
    }
  }
  return out.filter(Boolean);
}

async function fetchAlbumInfo(albumName = '', artistName = '') {
  const cleanAlbum = String(albumName ?? '').trim(), cleanArtist = String(artistName ?? '').trim();
  if (!cleanAlbum || cleanAlbum.toLowerCase() === 'singles & loose tracks') return null;
  const key = `${cleanAlbum.toLowerCase()}::${cleanArtist.toLowerCase()}`;
  if (albumCache.has(key)) return albumCache.get(key);
  if (albumInflight.has(key)) return albumInflight.get(key);
  const q = cleanArtist ? `releasegroup:"${escapeLucene(cleanAlbum)}" AND artist:"${escapeLucene(cleanArtist)}"` : `releasegroup:"${escapeLucene(cleanAlbum)}"`;
  const promise = runMusicBrainzRateLimited(async () => {
    try {
      const { ok, data } = await fetchJson(`https://musicbrainz.org/ws/2/release-group/?${new URLSearchParams({ query: q, fmt: 'json', limit: '1' })}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, 5000);
      if (!ok) return null;
      const rg = Array.isArray(data?.['release-groups']) ? data['release-groups'][0] : null;
      if (!rg) { albumCache.set(key, null); return null; }
      const info = { mbid: rg.id, year: (rg['first-release-date'] || '').slice(0, 4) || null, primaryType: rg['primary-type'] || null, tags: Array.isArray(rg.tags) ? [...rg.tags].sort((a, b) => (b.count || 0) - (a.count || 0)).map((t) => t.name).filter(Boolean).slice(0, 4) : [] };
      albumCache.set(key, info); return info;
    } catch (_) { return null; }
  }).finally(() => albumInflight.delete(key));
  albumInflight.set(key, promise);
  return promise;
}

// Last.fm key is encrypted at rest (OS keychain via safeStorage) when available; the renderer always sees plaintext.
const KEY_PREFIX = 'enc:v1:';
function protectPayload(payload) {
  if (!payload || typeof payload !== 'object' || typeof payload.lastfmApiKey !== 'string' || !payload.lastfmApiKey || payload.lastfmApiKey.startsWith(KEY_PREFIX)) return payload;
  try {
    if (!safeStorage.isEncryptionAvailable()) return payload;
    return { ...payload, lastfmApiKey: KEY_PREFIX + safeStorage.encryptString(payload.lastfmApiKey).toString('base64') };
  } catch (_) { return payload; }
}
function revealState(saved) {
  if (!saved || typeof saved.lastfmApiKey !== 'string' || !saved.lastfmApiKey.startsWith(KEY_PREFIX)) return saved;
  let key = '';
  try { key = safeStorage.decryptString(Buffer.from(saved.lastfmApiKey.slice(KEY_PREFIX.length), 'base64')); } catch (_) {}
  return { ...saved, lastfmApiKey: key };
}

function extractAudioPathsFromArgv(argv = [], cwd = process.cwd()) {
  return argv.slice(1)
    .filter((a) => typeof a === 'string' && a && !a.startsWith('-'))
    .map((a) => (path.isAbsolute(a) ? a : path.resolve(cwd, a)))
    .filter((p) => AUDIO_EXTS.has(path.extname(p).toLowerCase()) && fs.existsSync(p));
}

const sendMenuAction = (action) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu:action', action); };
function flushPendingOpenedPaths() {
  if (!rendererReady || !pendingOpenedPaths.length || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('files:openedFromFinder', pendingOpenedPaths.splice(0, pendingOpenedPaths.length));
}

function buildAppMenu() {
  const toggleFs = () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setFullScreen(!mainWindow.isFullScreen()); };
  const toggleDev = () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.toggleDevTools(); };
  const template = [
    ...(isMac ? [{ label: app.name, submenu: [{ role: 'about' }, { label: 'Check for Updates...', click: () => sendMenuAction('check-updates') }, { type: 'separator' }, { label: 'Playback Settings...', accelerator: 'CmdOrCtrl+,', click: () => sendMenuAction('open-settings') }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [{ label: 'Select Music File...', accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('add-files') }, { label: 'Select Music Folder...', accelerator: 'CmdOrCtrl+Shift+O', click: () => sendMenuAction('pick-folder') }, { label: 'Rescan Music Folder', accelerator: 'CmdOrCtrl+R', click: () => sendMenuAction('rescan-folder') }, ...(!isMac ? [{ type: 'separator' }, { label: 'Check for Updates...', click: () => sendMenuAction('check-updates') }, { label: 'Playback Settings...', accelerator: 'Ctrl+,', click: () => sendMenuAction('open-settings') }, { type: 'separator' }, { role: 'quit' }] : [])] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ label: 'Toggle Full Screen', accelerator: isMac ? 'Control+Command+F' : 'F11', click: toggleFs }, { label: 'Open Console Log', accelerator: 'CmdOrCtrl+Shift+J', click: () => openDevToolsConsole(mainWindow) }, ...(!app.isPackaged ? [{ label: 'Toggle Developer Tools', accelerator: 'CmdOrCtrl+Alt+I', click: toggleDev }] : [])] },
    // Play/Pause has no accelerator (a bare Space accelerator swallows typing); the renderer handles Space. Next/Prev avoid Cmd+Left/Right, which move the text cursor.
    { label: 'Controls', submenu: [{ label: 'Play / Pause', click: () => sendMenuAction('toggle-play') }, { label: 'Next Track', accelerator: 'CmdOrCtrl+Alt+Right', click: () => sendMenuAction('next-track') }, { label: 'Previous Track', accelerator: 'CmdOrCtrl+Alt+Left', click: () => sendMenuAction('prev-track') }, { label: 'Toggle Up-Next Queue', accelerator: 'CmdOrCtrl+Shift+Q', click: () => sendMenuAction('toggle-queue') }, { type: 'separator' }, { label: 'Toggle Wave View', accelerator: isMac ? 'CmdOrCtrl+W' : 'Ctrl+Shift+W', click: () => sendMenuAction('toggle-wave') }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, ...(isMac ? [{ role: 'zoom' }, { type: 'separator' }, { role: 'front' }] : [{ role: 'close' }])] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function configureMacAboutPanel() {
  if (isMac && typeof app.setAboutPanelOptions === 'function') {
    app.setAboutPanelOptions({ applicationName: app.name || 'Adiophile', applicationVersion: app.getVersion(), copyright: `Copyright © ${new Date().getFullYear()} Adiophile` });
  }
}

if (isMac) {
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (!filePath) return;
    pendingOpenedPaths.push(filePath);
    flushPendingOpenedPaths();
  });
}

if (hasSingleInstanceLock) {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    const paths = extractAudioPathsFromArgv(argv, workingDirectory || process.cwd());
    if (paths.length) pendingOpenedPaths.push(...paths);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show(); mainWindow.focus();
      flushPendingOpenedPaths();
    }
  });
}

function createWindow() {
  const saved = loadSavedWindowState(), appIcon = getAppIconNativeImage();
  rendererReady = false;
  if (isMac && app.dock && appIcon) app.dock.setIcon(appIcon);

  mainWindow = new BrowserWindow({
    width: saved.width, height: saved.height, x: saved.x, y: saved.y, minWidth: 960, minHeight: 640, show: false, resizable: true, fullscreenable: true,
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } } : {}),
    backgroundColor: '#2c1246', icon: appIcon || getAppIconPath(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, webSecurity: true }
  });

  // The window must never navigate away from the app (e.g. a file dropped outside a drop zone) or spawn new windows.
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    if (saved.isFullScreen) mainWindow.setFullScreen(true);
    else if (saved.isMaximized) mainWindow.maximize();
  });
  mainWindow.webContents.on('did-start-loading', () => { rendererReady = false; });
  mainWindow.webContents.on('did-finish-load', () => { rendererReady = true; flushPendingOpenedPaths(); broadcastUpdateState(updateState); });

  let boundsSaveTimer = null;
  const scheduleSaveBounds = () => { clearTimeout(boundsSaveTimer); boundsSaveTimer = setTimeout(() => { boundsSaveTimer = null; saveWindowState(mainWindow); }, 250); };
  ['resize', 'move', 'maximize', 'unmaximize'].forEach((ev) => mainWindow.on(ev, scheduleSaveBounds));
  ['enter-full-screen', 'leave-full-screen', 'close'].forEach((ev) => mainWindow.on(ev, () => saveWindowState(mainWindow)));
  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  mainWindow.on('closed', () => { clearTimeout(boundsSaveTimer); setSleepBlocker(false); rendererReady = false; mainWindow = null; });
}

function getMimeType(filePath) {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function resolveMediaRequestToFileUrl(requestUrl) {
  const incoming = new URL(requestUrl);
  const paramPath = incoming.searchParams.get('path');
  if (paramPath) {
    const cleanedParam = paramPath.replace(/\\/g, '/').replace(/^\/+([a-zA-Z]:\/)/, '$1');
    return pathToFileURL(cleanedParam).href;
  }

  let rawPath = decodeURIComponent(incoming.pathname || '/').replace(/\\/g, '/');
  if (incoming.hostname && incoming.hostname !== 'local' && incoming.hostname !== '.') {
    if (/^[a-zA-Z]:$/.test(incoming.hostname)) {
      rawPath = `${incoming.hostname}/${rawPath.replace(/^\/+/, '')}`;
    } else if (!rawPath.startsWith(`/${incoming.hostname}/`) && rawPath !== `/${incoming.hostname}`) {
      rawPath = `/${incoming.hostname}${rawPath.startsWith('/') ? '' : '/'}${rawPath.replace(/^\/+/, '')}`;
    }
  }

  rawPath = rawPath.replace(/\/+/g, '/').replace(/^\/+([a-zA-Z]:\/)/, '$1');
  if (!isWin && !rawPath.startsWith('/')) {
    rawPath = `/${rawPath}`;
  }

  return pathToFileURL(rawPath).href;
}

function toWebStream(nodeStream) {
  nodeStream.on('error', (err) => {
    log.error('adiophile-media stream error:', err);
  });
  return Readable.toWeb(nodeStream);
}

function serveLocalFileResponse(request, filePath, stat) {
  const totalSize = stat.size;
  const mimeType = getMimeType(filePath);
  const rangeHeader = request.headers.get('range');

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) {
      return new Response('Invalid Range', {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` }
      });
    }

    let start = match[1] ? Number.parseInt(match[1], 10) : 0;
    let end = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;

    if (!match[1] && match[2]) {
      const suffixLen = Number.parseInt(match[2], 10);
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` }
      });
    }

    end = Math.min(end, totalSize - 1);
    const chunkSize = end - start + 1;
    const nodeStream = fs.createReadStream(filePath, { start, end });

    return new Response(toWebStream(nodeStream), {
      status: 206,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(chunkSize),
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      }
    });
  }

  const nodeStream = fs.createReadStream(filePath);
  return new Response(toWebStream(nodeStream), {
    status: 200,
    headers: {
      'Content-Type': mimeType,
      'Content-Length': String(totalSize),
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*'
    }
  });
}

ipcMain.handle('debug:openConsole', () => openDevToolsConsole(mainWindow));
ipcMain.handle('debug:openLogFile', (_e, revealInFinder = false) => {
  const filePath = log.transports.file.getFile()?.path;
  if (!filePath) return;
  if (revealInFinder) shell.showItemInFolder(filePath);
  else shell.openPath(filePath);
});
ipcMain.handle('app:getIconDataUrl', () => {
  const img = getAppIconNativeImage();
  if (!img) return '';
  try { return img.resize({ width: 128, height: 128 }).toDataURL(); } catch (_) { return ''; }
});
ipcMain.handle('app:setSleepBlocker', (_e, active) => setSleepBlocker(Boolean(active)));
ipcMain.handle('files:pickAudio', () => pickAudioFiles(dialog, mainWindow));
ipcMain.handle('files:pickFolder', () => pickMusicFolder(dialog, mainWindow));
ipcMain.handle('files:scanFolder', (_e, folderPath) => scanFolderPath(folderPath));
ipcMain.handle('files:parseDropped', (_e, filePaths) => parseDroppedPaths(filePaths));
ipcMain.handle('files:exists', (_e, filePath) => checkFileExists(filePath));
ipcMain.handle('files:existsBatch', async (_e, filePaths = []) => (Array.isArray(filePaths) ? Promise.all(filePaths.map((p) => checkFileExists(p))) : []));
ipcMain.handle('metadata:enrichTracks', (_e, tracks, apiKey) => enrichTracksBatch(tracks, apiKey));
ipcMain.handle('metadata:fetchAlbumInfo', (_e, albumName, artistName) => fetchAlbumInfo(albumName, artistName));
ipcMain.handle('shell:revealInFinder', (_e, filePath) => { if (filePath) shell.showItemInFolder(filePath); });
ipcMain.handle('store:load', async () => revealState(await loadState(app)));
ipcMain.handle('store:save', (_e, payload) => saveState(app, protectPayload(payload)));

ipcMain.handle('update:getState', () => updateState);
ipcMain.handle('update:check', () => triggerUpdateCheck());
ipcMain.handle('update:download', async () => {
  if (!app.isPackaged || updateState.status !== 'available' || isDownloadingUpdate || isInstallingUpdate) return updateState;
  isDownloadingUpdate = true;
  broadcastUpdateState({ status: 'downloading', percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' });
  try { await autoUpdater.downloadUpdate(); }
  catch (err) { log.error('downloadUpdate failed:', err); broadcastUpdateError(err, 'Download failed.'); }
  finally { isDownloadingUpdate = false; }
  return updateState;
});
ipcMain.handle('update:setAuto', (_e, enabled) => { applyAutoUpdatePref(enabled); return autoUpdateEnabled; });
ipcMain.handle('update:install', () => {
  if (!app.isPackaged || updateState.status !== 'downloaded' || isInstallingUpdate) return false;
  const restoreAfterFailedInstall = () => {
    isInstallingUpdate = false; isQuitting = false;
    if (hasSingleInstanceLock) { try { app.requestSingleInstanceLock(); } catch (_) {} }
  };
  isInstallingUpdate = true;
  isQuitting = true;
  setSleepBlocker(false);
  // Release the lock so the relaunched app is never mistaken for a second instance of the one that is quitting.
  try { app.releaseSingleInstanceLock(); } catch (_) {}
  clearTimeout(installWatchdog);
  installWatchdog = setTimeout(() => {
    if (!isInstallingUpdate) return;
    restoreAfterFailedInstall();
    log.error('quitAndInstall did not exit the app');
    broadcastUpdateState({ status: 'downloaded', message: 'Installer did not start. Try again.' });
  }, 20000);
  try {
    autoUpdater.quitAndInstall(false, true);
    return true;
  } catch (err) {
    clearTimeout(installWatchdog);
    restoreAfterFailedInstall();
    log.error('quitAndInstall failed:', err);
    broadcastUpdateError(err, 'Unable to launch installer.');
    return false;
  }
});

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  protocol.handle('adiophile-media', async (request) => {
    try {
      const resolvedPath = fileURLToPath(resolveMediaRequestToFileUrl(request.url));
      if (!MIME_BY_EXT[path.extname(resolvedPath).toLowerCase()]) return new Response('Forbidden', { status: 403 });
      let stat;
      try { stat = await fs.promises.stat(resolvedPath); } catch (_) { return new Response('Not found', { status: 404 }); }
      if (!stat.isFile()) return new Response('Forbidden', { status: 403 });
      return serveLocalFileResponse(request, resolvedPath, stat);
    } catch (err) {
      log.error('adiophile-media protocol error:', err);
      return new Response('Bad request', { status: 400 });
    }
  });
  configureMacAboutPanel(); buildAppMenu(); createWindow(); setupAutoUpdater();
  if (!isMac) pendingOpenedPaths.push(...extractAudioPathsFromArgv(process.argv, process.cwd()));
  if (isMac && app.dock) {
    app.dock.setMenu(Menu.buildFromTemplate([
      { label: 'Play / Pause', click: () => sendMenuAction('toggle-play') },
      { label: 'Next Track', click: () => sendMenuAction('next-track') },
      { label: 'Previous Track', click: () => sendMenuAction('prev-track') },
      { label: 'Up-Next Queue', click: () => sendMenuAction('toggle-queue') }
    ]));
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
});

app.on('before-quit', () => { isQuitting = true; setSleepBlocker(false); if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow); });
app.on('window-all-closed', () => { if (!isMac || isQuitting) app.quit(); });