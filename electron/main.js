import { app, BrowserWindow, ipcMain, dialog, Menu, shell, screen, nativeImage, powerSaveBlocker, protocol } from 'electron';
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
const USER_AGENT = `Adiophile/${app.getVersion()} (contact@adiophile.local)`;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const pendingOpenedPaths = [];
let mainWindow = null, isQuitting = false, sleepBlockerId = null, isCheckingUpdate = false, isInstallingUpdate = false, updaterInitialized = false;

const MIME_BY_EXT = {
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'adiophile-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }
]);

let updateState = { status: 'idle', version: null, currentVersion: app.getVersion(), percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' };

function broadcastUpdateState(nextState = {}) {
  updateState = { ...updateState, currentVersion: app.getVersion(), ...nextState };
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) mainWindow.webContents.send('update:status', updateState);
}

async function triggerUpdateCheck() {
  if (!app.isPackaged) { broadcastUpdateState({ status: 'dev-mode', percent: 0, message: '' }); return updateState; }
  if (isCheckingUpdate) return updateState;
  isCheckingUpdate = true;
  broadcastUpdateState({ status: 'checking', percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' });
  try {
    await autoUpdater.checkForUpdates();
    if (updateState.status === 'checking') broadcastUpdateState({ status: 'up-to-date', message: '' });
  } catch (err) {
    log.error('autoUpdater check failed:', err);
    broadcastUpdateState({ status: 'error', message: err?.message || 'Unable to check for updates.' });
  } finally {
    isCheckingUpdate = false;
  }
  return updateState;
}

function setupAutoUpdater() {
  autoUpdater.logger = log;
  if (autoUpdater.logger?.transports?.file) autoUpdater.logger.transports.file.level = 'info';
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  if (!updaterInitialized) {
    updaterInitialized = true;
    autoUpdater.removeAllListeners();

    autoUpdater.on('checking-for-update', () => broadcastUpdateState({ status: 'checking', message: '' }));
    autoUpdater.on('update-available', (info) => broadcastUpdateState({ status: 'available', version: info?.version || null, percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' }));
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
      isInstallingUpdate = false;
      broadcastUpdateState({ status: 'downloaded', version: info?.version || null, percent: 100, message: '' });
    });
    autoUpdater.on('error', (err) => {
      isInstallingUpdate = false;
      log.error('autoUpdater error:', err);
      broadcastUpdateState({ status: 'error', message: err?.message || 'Unable to check for updates.' });
    });
  }

  if (app.isPackaged) triggerUpdateCheck().catch(() => {});
  else broadcastUpdateState({ status: 'dev-mode' });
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

async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try { return await fetch(url, { ...options, signal: ctrl.signal }); }
  finally { clearTimeout(timer); }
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
  const defaults = { width: 1380, height: 880, x: undefined, y: undefined, isFullScreen: false };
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
    return { width, height, x, y, isFullScreen: Boolean(saved?.isFullScreen) };
  } catch (_) { return defaults; }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const isFullScreen = win.isFullScreen(), bounds = isFullScreen && win.getNormalBounds ? win.getNormalBounds() : win.getBounds();
    fs.mkdirSync(path.dirname(getWindowBoundsFile()), { recursive: true });
    fs.writeFileSync(getWindowBoundsFile(), JSON.stringify({ width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, isFullScreen }, null, 2), 'utf8');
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

const remoteCache = new BoundedLruCache(600), albumCache = new BoundedLruCache(250);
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

const cleanTitle = (t = '') => t.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s*-\s*(remaster(ed)?|live|radio edit|acoustic).*$/i, '').trim();
const escapeLucene = (s = '') => s.replace(/([+\-!(){}[\]^"~*?:\\\/]|&&|\|\|)/g, '\\$1').trim();
const isValidArtistTitle = (track) => {
  const artist = (track.artist || '').trim(), title = (track.title || '').trim();
  return Boolean(artist && title && artist.toLowerCase() !== 'unknown artist') ? { artist, title } : null;
};

async function fetchLrclib(track) {
  const info = isValidArtistTitle(track);
  if (!info) return { plainLyrics: null, syncedLyrics: null };
  const album = (track.album || '').trim(), duration = Math.round(Number(track.duration) || 0), headers = { 'User-Agent': USER_AGENT };
  try {
    const exactParams = new URLSearchParams({ track_name: info.title, artist_name: info.artist });
    if (album) exactParams.set('album_name', album);
    if (duration > 0) exactParams.set('duration', String(duration));
    const exactRes = await fetchWithTimeout(`https://lrclib.net/api/get?${exactParams}`, { headers });
    if (exactRes.ok) { const d = await exactRes.json(); return { plainLyrics: d.plainLyrics || null, syncedLyrics: d.syncedLyrics || null }; }

    const searchRes = await fetchWithTimeout(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: cleanTitle(info.title) || info.title, artist_name: info.artist })}`, { headers });
    if (!searchRes.ok) return { plainLyrics: null, syncedLyrics: null };
    const list = await searchRes.json();
    if (!Array.isArray(list) || !list.length) return { plainLyrics: null, syncedLyrics: null };
    const best = duration > 0 ? list.reduce((p, c) => (Math.abs((c.duration || 0) - duration) < Math.abs((p.duration || 0) - duration) ? c : p)) : list[0];
    return { plainLyrics: best.plainLyrics || null, syncedLyrics: best.syncedLyrics || null };
  } catch (_) { return { plainLyrics: null, syncedLyrics: null }; }
}

async function searchMusicBrainzRecording(artist, title) {
  const cleanArtist = escapeLucene(artist), cleanTrack = escapeLucene(cleanTitle(title) || title);
  if (!cleanArtist || !cleanTrack) return null;
  const params = new URLSearchParams({ query: `recording:"${cleanTrack}" AND artist:"${cleanArtist}"`, fmt: 'json', limit: '3' });
  return runMusicBrainzRateLimited(async () => {
    try {
      const res = await fetchWithTimeout(`https://musicbrainz.org/ws/2/recording/?${params}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, 5000);
      if (!res.ok) return null;
      const data = await res.json();
      const rec = Array.isArray(data?.recordings) ? data.recordings[0] : null;
      if (!rec?.id) return null;
      const tags = Array.isArray(rec.tags) ? rec.tags.sort((a, b) => (b.count || 0) - (a.count || 0)).map((t) => t.name).filter(Boolean).slice(0, 5) : [];
      return { mbid: rec.id, tags };
    } catch (_) { return null; }
  });
}

async function fetchListenBrainzPopularity(mbids = []) {
  const validMbids = [...new Set(mbids.filter(Boolean))], resultMap = new Map();
  if (!validMbids.length) return resultMap;
  try {
    const res = await fetchWithTimeout('https://api.listenbrainz.org/1/popularity/recording', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify({ recording_mbids: validMbids })
    }, 5000);
    if (!res.ok) return resultMap;
    const rows = await res.json();
    if (!Array.isArray(rows)) return resultMap;
    for (const row of rows) if (row?.recording_mbid) resultMap.set(row.recording_mbid, { listeners: Number(row.total_user_count) || 0, playcount: Number(row.total_listen_count) || 0 });
  } catch (_) {}
  return resultMap;
}

async function fetchLastFm(track, apiKey) {
  const info = isValidArtistTitle(track);
  if (!apiKey || !info) return null;
  const queryTrack = async (name) => {
    const res = await fetchWithTimeout(`https://ws.audioscrobbler.com/2.0/?${new URLSearchParams({ method: 'track.getInfo', api_key: apiKey, artist: info.artist, track: name, autocorrect: '1', format: 'json' })}`, { headers: { 'User-Agent': USER_AGENT } }, 4500);
    if (!res.ok) return null;
    const data = await res.json();
    return data?.track || null;
  };
  try {
    let t = await queryTrack(info.title);
    if (!t) { const cleaned = cleanTitle(info.title); if (cleaned && cleaned !== info.title) t = await queryTrack(cleaned); }
    if (!t) return null;
    return { listeners: Number(t.listeners) || 0, playcount: Number(t.playcount) || 0, tags: Array.isArray(t.toptags?.tag) ? t.toptags.tag.map((x) => x.name).filter(Boolean).slice(0, 5) : [] };
  } catch (_) { return null; }
}

async function fetchDeezerPopularity(track) {
  const info = isValidArtistTitle(track);
  if (!info) return null;
  const title = (cleanTitle(info.title) || info.title).trim();
  const runSearch = async (qStr) => {
    const res = await fetchWithTimeout(`https://api.deezer.com/search?${new URLSearchParams({ q: qStr, limit: '5' })}`, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' }
    }, 3500);
    if (!res.ok) return null;
    const data = await res.json();
    const items = Array.isArray(data?.data) ? data.data : [];
    if (!items.length) return null;
    const targetArtist = info.artist.toLowerCase();
    const matched = items.find((item) => (item.artist?.name || '').toLowerCase().includes(targetArtist)) || items[0];
    const rank = Number(matched?.rank) || 0;
    return rank > 0 ? { rank, listeners: rank, source: 'deezer' } : null;
  };
  try { return (await runSearch(`${info.artist} ${title}`)) || (await runSearch(title)); } catch (_) { return null; }
}

async function enrichTracksBatch(tracks = [], customApiKey = '') {
  if (!Array.isArray(tracks) || !tracks.length) return [];
  const apiKey = (customApiKey || process.env.LASTFM_API_KEY || '').trim();
  const out = new Array(tracks.length), mbidToIndices = new Map();
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < tracks.length) {
      const i = nextIndex++, t = tracks[i];
      const cacheKey = `${(t.artist || '').toLowerCase()}::${(t.title || '').toLowerCase()}::${(t.album || '').toLowerCase()}`;
      let remoteMeta = remoteCache.get(cacheKey);
      const cachedHasPop = remoteMeta && ((Number(remoteMeta.playcount) || 0) > 0 || (Number(remoteMeta.listeners) || 0) > 0);
      if (!remoteMeta || !cachedHasPop) {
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
        if ((!listeners && !playcount) || !mbid) { const mb = await searchMusicBrainzRecording(t.artist, t.title); if (mb) { mbid = mb.mbid; mbTags = mb.tags; } }
        remoteMeta = { mbid, listeners, playcount, popSource, tags: pop && pop.tags.length ? pop.tags : mbTags, plainLyrics: lyrics.plainLyrics, syncedLyrics: lyrics.syncedLyrics, fetchedAt: Date.now() };
        remoteCache.set(cacheKey, remoteMeta);
      }
      if (remoteMeta.mbid && (!remoteMeta.playcount || remoteMeta.popSource === 'deezer')) {
        const list = mbidToIndices.get(remoteMeta.mbid) || []; list.push(i); mbidToIndices.set(remoteMeta.mbid, list);
      }
      out[i] = { id: t.id, remoteMeta };
    }
  }

  await Promise.all(Array.from({ length: Math.min(6, tracks.length) }, () => worker()));
  if (mbidToIndices.size > 0) {
    const lbStats = await fetchListenBrainzPopularity([...mbidToIndices.keys()]);
    for (const [mbid, indices] of mbidToIndices.entries()) {
      const stat = lbStats.get(mbid); if (!stat || (!stat.playcount && !stat.listeners)) continue;
      for (const idx of indices) {
        const currentMeta = out[idx].remoteMeta;
        const updatedMeta = { ...currentMeta, listeners: stat.listeners || currentMeta.listeners || 0, playcount: stat.playcount || currentMeta.playcount || 0, popSource: 'listenbrainz' };
        out[idx] = { id: out[idx].id, remoteMeta: updatedMeta };
        const src = tracks[idx];
        remoteCache.set(`${(src.artist || '').toLowerCase()}::${(src.title || '').toLowerCase()}::${(src.album || '').toLowerCase()}`, updatedMeta);
      }
    }
  }
  return out;
}

async function fetchAlbumInfo(albumName = '', artistName = '') {
  const cleanAlbum = (albumName || '').trim(), cleanArtist = (artistName || '').trim();
  if (!cleanAlbum || cleanAlbum.toLowerCase() === 'singles & loose tracks') return null;
  const key = `${cleanAlbum.toLowerCase()}::${cleanArtist.toLowerCase()}`;
  if (albumCache.has(key)) return albumCache.get(key);
  const q = cleanArtist ? `releasegroup:"${escapeLucene(cleanAlbum)}" AND artist:"${escapeLucene(cleanArtist)}"` : `releasegroup:"${escapeLucene(cleanAlbum)}"`;
  return runMusicBrainzRateLimited(async () => {
    try {
      const res = await fetchWithTimeout(`https://musicbrainz.org/ws/2/release-group/?${new URLSearchParams({ query: q, fmt: 'json', limit: '1' })}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, 5000);
      if (!res.ok) return null;
      const data = await res.json();
      const rg = Array.isArray(data?.['release-groups']) ? data['release-groups'][0] : null;
      if (!rg) return null;
      const info = { mbid: rg.id, year: (rg['first-release-date'] || '').slice(0, 4) || null, primaryType: rg['primary-type'] || null, tags: Array.isArray(rg.tags) ? rg.tags.sort((a, b) => (b.count || 0) - (a.count || 0)).map((t) => t.name).filter(Boolean).slice(0, 4) : [] };
      albumCache.set(key, info); return info;
    } catch (_) { return null; }
  });
}

const sendMenuAction = (action) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu:action', action); };
function flushPendingOpenedPaths() {
  if (!pendingOpenedPaths.length || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('files:openedFromFinder', pendingOpenedPaths.splice(0, pendingOpenedPaths.length));
}

function buildAppMenu() {
  const toggleFs = () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setFullScreen(!mainWindow.isFullScreen()); };
  const toggleDev = () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.toggleDevTools(); };
  const template = [
    ...(isMac ? [{ label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { label: 'Playback Settings...', accelerator: 'CmdOrCtrl+,', click: () => sendMenuAction('open-settings') }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [{ label: 'Select Music File...', accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('add-files') }, { label: 'Select Music Folder...', accelerator: 'CmdOrCtrl+Shift+O', click: () => sendMenuAction('pick-folder') }, { label: 'Rescan Music Folder', accelerator: 'CmdOrCtrl+R', click: () => sendMenuAction('rescan-folder') }, ...(!isMac ? [{ type: 'separator' }, { label: 'Playback Settings...', accelerator: 'Ctrl+,', click: () => sendMenuAction('open-settings') }, { type: 'separator' }, { role: 'quit' }] : [])] },
    { label: 'View', submenu: [{ label: 'Toggle Full Screen', accelerator: isMac ? 'Control+Command+F' : 'F11', click: toggleFs }, { label: 'Open Console Log', accelerator: 'CmdOrCtrl+Shift+J', click: () => openDevToolsConsole(mainWindow) }, { label: 'Toggle Developer Tools', accelerator: 'CmdOrCtrl+Alt+I', click: toggleDev }] },
    { label: 'Controls', submenu: [{ label: 'Play / Pause', accelerator: 'Space', click: () => sendMenuAction('toggle-play') }, { label: 'Next Track', accelerator: 'CmdOrCtrl+Right', click: () => sendMenuAction('next-track') }, { label: 'Previous Track', accelerator: 'CmdOrCtrl+Left', click: () => sendMenuAction('prev-track') }, { label: 'Toggle Up-Next Queue', accelerator: 'CmdOrCtrl+Shift+Q', click: () => sendMenuAction('toggle-queue') }, { type: 'separator' }, { label: 'Toggle Wave View', accelerator: 'CmdOrCtrl+W', click: () => sendMenuAction('toggle-wave') }] },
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
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) flushPendingOpenedPaths();
  });
}

function createWindow() {
  const saved = loadSavedWindowState(), appIcon = getAppIconNativeImage();
  if (isMac && app.dock && appIcon) app.dock.setIcon(appIcon);

  mainWindow = new BrowserWindow({
    width: saved.width, height: saved.height, x: saved.x, y: saved.y, minWidth: 960, minHeight: 640, show: false, resizable: true, fullscreenable: true,
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } } : {}),
    backgroundColor: '#2c1246', icon: appIcon || getAppIconPath(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, webSecurity: true }
  });

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    if (saved.isFullScreen) mainWindow.setFullScreen(true);
  });
  mainWindow.webContents.once('did-finish-load', () => { flushPendingOpenedPaths(); broadcastUpdateState(updateState); });

  let boundsSaveTimer = null;
  const scheduleSaveBounds = () => { clearTimeout(boundsSaveTimer); boundsSaveTimer = setTimeout(() => { boundsSaveTimer = null; saveWindowState(mainWindow); }, 250); };
  ['resize', 'move'].forEach((ev) => mainWindow.on(ev, scheduleSaveBounds));
  ['enter-full-screen', 'leave-full-screen', 'close'].forEach((ev) => mainWindow.on(ev, () => saveWindowState(mainWindow)));
  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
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

function serveLocalFileResponse(request, filePath) {
  const stat = fs.statSync(filePath);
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
        'Accept-Ranges': 'bytes'
      }
    });
  }

  const nodeStream = fs.createReadStream(filePath);
  return new Response(toWebStream(nodeStream), {
    status: 200,
    headers: {
      'Content-Type': mimeType,
      'Content-Length': String(totalSize),
      'Accept-Ranges': 'bytes'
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
ipcMain.handle('store:load', () => loadState(app));
ipcMain.handle('store:save', (_e, payload) => saveState(app, payload));

ipcMain.handle('update:getState', () => updateState);
ipcMain.handle('update:check', () => triggerUpdateCheck());
ipcMain.handle('update:install', () => {
  if (!app.isPackaged || updateState.status !== 'downloaded' || isInstallingUpdate) return false;
  isInstallingUpdate = true;
  isQuitting = true;
  setSleepBlocker(false);
  try {
    autoUpdater.quitAndInstall(false, true);
    return true;
  } catch (err) {
    isInstallingUpdate = false;
    isQuitting = false;
    log.error('quitAndInstall failed:', err);
    broadcastUpdateState({ status: 'error', message: err?.message || 'Unable to launch installer.' });
    return false;
  }
});

app.whenReady().then(() => {
  protocol.handle('adiophile-media', (request) => {
    try {
      const targetFileUrl = resolveMediaRequestToFileUrl(request.url);
      const resolvedPath = fileURLToPath(targetFileUrl);
      if (!fs.existsSync(resolvedPath)) return new Response('Not found', { status: 404 });
      return serveLocalFileResponse(request, resolvedPath);
    } catch (err) {
      log.error('adiophile-media protocol error:', err);
      return new Response('Bad request', { status: 400 });
    }
  });
  configureMacAboutPanel(); buildAppMenu(); createWindow(); setupAutoUpdater();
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