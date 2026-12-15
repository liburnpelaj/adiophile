import { state, subscribe, persistAdiophileState } from './state/store.js';
import { initAudioEngine, disposeAudioEngine, playTrackById, togglePlayback, nextTrack, prevTrack, scrubBySeconds, preloadNextTrack, setShuffleEnabled, cycleRepeatMode, getRepeatMode, toggleTrackFavorite } from './audio/engine.js';
import { showToast } from './ui/toast.js';
import { toggleShortcutsOverlay, closeShortcutsOverlay, isShortcutsOpen } from './ui/shortcuts.js';
import { renderTracksView, resetTracksPagination } from './features/home/homeView.js';
import { closeTrackContextMenu, renderContextMenuOverlay, renderInspectorModal, renderQueueDrawer, setEnrichHandler } from './features/home/trackOverlays.js';
import { renderAlbumsView } from './features/albums/albumsView.js';
import { renderArtistsView } from './features/library/artistsView.js';
import { renderPlaylistsView, getPlaylistsViewSignature } from './features/playlists/playlistsView.js';
import { renderAllTracksView } from './features/library/allTracksView.js';
import { renderSettingsView, getSettingsViewSignature } from './features/settings/settingsView.js';
import { renderMiniPlayer } from './features/player/miniPlayer.js';
import { renderWavePlayer } from './features/player/wavePlayer.js';
import { perfLog, perfMark, perfMeasure, initLongTaskObserver } from './utils/perfLogger.js';
import { runAllSearch } from './search/searchEngine.js';
import { createIcon } from './ui/icons.js';

const ENRICH_CHUNK_SIZE = 25, ENRICH_CHUNK_TIMEOUT_MS = 300000, ENRICH_RETRY_MS = 7 * 24 * 3600 * 1000, SEARCH_DEBOUNCE_MS = 140, SINGLES_LABEL = 'Singles & Loose Tracks';
let searchInputRef = null, searchClearBtnRef = null, syncStatusElRef = null, railPillRef = null, updatePillElRef = null, updateNotice = { status: 'idle', version: null }, enrichmentInFlight = false, enrichmentActiveCount = 0, queuedEnrichmentTracks = null, lastShellSignature = null, lastLibrarySignature = null, renderRafId = null, searchDebounceId = null, persistTimerId = null, unsubscribeMenuAction = null, unsubscribeFinderOpen = null, bootPromise = null;
const queuedFinderPaths = [], enrichedAttemptedIds = new Set();
const allTracksPool = () => [...state.tracks, ...(state.externalTracks || [])];
const poolHasTrack = (id) => Boolean(id) && allTracksPool().some((t) => t.id === id);

const normalizePath = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const looksLikeWindowsPath = (p) => /^[a-zA-Z]:[\\/]/.test(p) || p.includes('\\');
function isPathInsideMusicFolder(filePath, musicFolder) {
  if (!filePath || !musicFolder) return false;
  const caseInsensitive = looksLikeWindowsPath(filePath) || looksLikeWindowsPath(musicFolder);
  let nf = normalizePath(filePath), nd = normalizePath(musicFolder);
  if (caseInsensitive) { nf = nf.toLowerCase(); nd = nd.toLowerCase(); }
  return nf === nd || nf.startsWith(`${nd}/`);
}
// Carries user data (favorites, plays, remote metadata, learned duration) from the existing library onto freshly scanned tracks.
function preserveExistingMeta(scannedTracks) {
  const byPath = new Map(state.tracks.filter((t) => t.filePath).map((t) => [t.filePath, t])), byId = new Map(state.tracks.map((t) => [t.id, t]));
  return scannedTracks.map((raw) => {
    const prev = (raw.filePath && byPath.get(raw.filePath)) || byId.get(raw.id);
    if (!prev) return raw;
    const hasFreshDuration = Number(raw.duration) > 0;
    return {
      ...prev, ...raw, id: prev.id || raw.id, favorite: Boolean(prev.favorite), plays: Number(prev.plays) || 0, lastPlayed: prev.lastPlayed || raw.lastPlayed || 0, addedAt: prev.addedAt || raw.addedAt,
      duration: hasFreshDuration ? raw.duration : prev.duration, durationFormatted: hasFreshDuration ? raw.durationFormatted : prev.durationFormatted || raw.durationFormatted, remoteMeta: raw.remoteMeta || prev.remoteMeta || null
    };
  });
}
const toSlimPayload = (tracks) => tracks.map((t) => ({ id: t.id, title: t.title, artist: t.artist, album: t.album, duration: t.duration }));
// If the current track no longer exists after a library change, pause the engine and fall back to the first available track.
// Drops queue/context/shuffle/missing entries that point at tracks no longer in the library (non-string entries are left untouched).
function pruneStaleLibraryState() {
  const validIds = new Set(allTracksPool().map((t) => t.id)), keep = (list) => (Array.isArray(list) ? list.filter((x) => typeof x !== 'string' || validIds.has(x)) : list);
  state.queue = keep(state.queue); state.activeContextTrackIds = keep(state.activeContextTrackIds); state.shuffledOrder = keep(state.shuffledOrder); state.missingTrackIds = keep(state.missingTrackIds);
  if (Array.isArray(state.selectedTrackIds)) state.selectedTrackIds = keep(state.selectedTrackIds);
}
// Same engine reset Settings uses when the current track disappears.
function reconcileCurrentTrack() {
  pruneStaleLibraryState();
  if (poolHasTrack(state.currentTrackId)) return;
  if (state.currentTrackId || state.isPlaying) { try { disposeAudioEngine(); initAudioEngine(); } catch (err) { console.error('[Adiophile] engine reset failed:', err); } }
  state.currentTrackId = state.tracks[0]?.id || (state.externalTracks || [])[0]?.id || null; state.currentTime = 0; state.isPlaying = false;
}
function syncUpdatePill(viewCol = document.getElementById('adiophile-view-col')) {
  const show = Boolean(viewCol) && (updateNotice.status === 'downloaded' || updateNotice.status === 'available');
  if (!show) { if (updatePillElRef) { updatePillElRef.remove(); updatePillElRef = null; } return; }
  if (!updatePillElRef || !updatePillElRef.isConnected) {
    const pill = document.createElement('div'); pill.className = 'update-notice-pill no-drag'; pill.setAttribute('role', 'button'); pill.tabIndex = 0; pill.style.cursor = 'pointer';
    pill.addEventListener('click', () => selectRailTab('settings'));
    pill.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectRailTab('settings'); } });
    const searchWrap = viewCol.querySelector('.search-bar-wrap');
    if (searchWrap?.nextSibling) viewCol.insertBefore(pill, searchWrap.nextSibling); else viewCol.prepend(pill);
    updatePillElRef = pill;
  }
  const v = updateNotice.version ? ` v${updateNotice.version}` : '';
  updatePillElRef.textContent = updateNotice.status === 'downloaded' ? `Update${v} ready · Open Settings to install` : `Update${v} available · Open Settings to download`;
}
function needsEnrichment(track) {
  const meta = track?.remoteMeta;
  if (!meta || !meta.fetchedAt) return true;
  if ((Number(meta.playcount) || 0) > 0 || (Number(meta.listeners) || 0) > 0) return false;
  if (state.lastfmApiKey && !meta.keyed) return true;
  return Date.now() - Number(meta.fetchedAt) > ENRICH_RETRY_MS;
}
function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms); })]).finally(() => clearTimeout(timer));
}
let enrichmentStageLabel = 'Lyrics, Last.fm, Deezer & MusicBrainz';
function syncSyncStatusPill(viewCol = document.getElementById('adiophile-view-col')) {
  if (!viewCol) { syncStatusElRef = null; return; }
  if (enrichmentActiveCount <= 0) {
    if (syncStatusElRef) { syncStatusElRef.remove(); syncStatusElRef = null; }
    return;
  }
  if (!syncStatusElRef || !syncStatusElRef.isConnected) {
    const pill = document.createElement('div'); pill.className = 'sync-status-pill'; pill.setAttribute('role', 'status'); pill.setAttribute('aria-live', 'polite');
    const searchWrap = viewCol.querySelector('.search-bar-wrap');
    if (searchWrap?.nextSibling) viewCol.insertBefore(pill, searchWrap.nextSibling); else viewCol.prepend(pill);
    syncStatusElRef = pill;
  }
  const noun = enrichmentActiveCount === 1 ? 'track' : 'tracks';
  syncStatusElRef.replaceChildren(
    document.createTextNode(`Syncing ${enrichmentActiveCount} ${noun}`),
    Object.assign(document.createElement('span'), { className: 'sync-detail', textContent: ` · ${enrichmentStageLabel}` })
  );
}
function applyEnrichedMeta(updated) {
  if (!Array.isArray(updated) || !updated.length) return;
  const byId = new Map(updated.filter((u) => u && u.id).map((u) => [u.id, u.remoteMeta]));
  if (!byId.size) return;
  const patch = (list) => list.map((t) => (!byId.has(t.id) ? t : { ...t, remoteMeta: { ...(t.remoteMeta || {}), ...(byId.get(t.id) || {}), plainLyrics: byId.get(t.id)?.plainLyrics ?? t.remoteMeta?.plainLyrics ?? null, syncedLyrics: byId.get(t.id)?.syncedLyrics ?? t.remoteMeta?.syncedLyrics ?? null } }));
  state.tracks = patch(state.tracks); state.externalTracks = patch(state.externalTracks || []);
  scheduleRender();
  clearTimeout(persistTimerId);
  persistTimerId = setTimeout(() => { persistTimerId = null; if (state.tracks.length) persistAdiophileState({ includeTracks: true }); }, 1500);
}
async function runEnrichment(batch) {
  enrichmentInFlight = true; enrichmentActiveCount = batch.length; syncSyncStatusPill();
  try {
    for (let i = 0; i < batch.length; i += ENRICH_CHUNK_SIZE) {
      const chunk = batch.slice(i, i + ENRICH_CHUNK_SIZE);
      perfMark('enrichBatch');
      try {
        const updated = await withTimeout(window.adiophile.enrichTracks(toSlimPayload(chunk), state.lastfmApiKey || ''), ENRICH_CHUNK_TIMEOUT_MS);
        perfMeasure('ENRICH', 'enrichBatch', { requested: chunk.length, received: updated?.length || 0 });
        applyEnrichedMeta(updated);
      } catch (err) { perfLog('ENRICH', 'enrichTracks failed', { error: err?.message || String(err) }); }
      enrichmentActiveCount = Math.max(0, enrichmentActiveCount - chunk.length); syncSyncStatusPill();
    }
  } finally {
    enrichmentInFlight = false;
    if (queuedEnrichmentTracks?.length) { const nextBatch = queuedEnrichmentTracks; queuedEnrichmentTracks = null; runEnrichment(nextBatch).catch(() => {}); }
    else { enrichmentActiveCount = 0; syncSyncStatusPill(); }
  }
}
export async function enrichTracksIfNeeded(tracksToCheck, { force = false } = {}) {
  if (!window.adiophile?.enrichTracks || !Array.isArray(tracksToCheck)) return;
  const seen = new Set();
  const pending = tracksToCheck.filter((t) => t && (force || needsEnrichment(t)) && (force || !enrichedAttemptedIds.has(t.id)) && !seen.has(t.id) && seen.add(t.id));
  if (!pending.length) return;
  pending.forEach((t) => enrichedAttemptedIds.add(t.id));
  if (enrichmentInFlight) {
    queuedEnrichmentTracks = [...(queuedEnrichmentTracks || []), ...pending];
    enrichmentActiveCount += pending.length; syncSyncStatusPill();
    return;
  }
  await runEnrichment(pending);
}
setEnrichHandler(enrichTracksIfNeeded);
function registerIncomingTracks(incoming) {
  const libByPath = new Map(state.tracks.filter((t) => t.filePath).map((t) => [t.filePath, t]));
  const extByPath = new Map((state.externalTracks || []).filter((t) => t.filePath).map((t) => [t.filePath, t]));
  const nextLib = [...state.tracks], nextExt = [...(state.externalTracks || [])], addedForEnrich = [], resolvedIds = [];
  let addedToLibrary = false;
  for (const item of incoming) {
    if (!item?.filePath) continue;
    if (libByPath.has(item.filePath)) { resolvedIds.push(libByPath.get(item.filePath).id); continue; }
    if (extByPath.has(item.filePath)) { resolvedIds.push(extByPath.get(item.filePath).id); continue; }
    if (isPathInsideMusicFolder(item.filePath, state.musicFolder)) {
      nextLib.unshift(item); libByPath.set(item.filePath, item); addedForEnrich.push(item); resolvedIds.push(item.id); addedToLibrary = true;
    } else {
      const extTrack = { ...item, isExternal: true };
      nextExt.unshift(extTrack); extByPath.set(item.filePath, extTrack); addedForEnrich.push(extTrack); resolvedIds.push(extTrack.id);
    }
  }
  state.tracks = nextLib; state.externalTracks = nextExt;
  if (addedToLibrary && !state.currentTrackId && nextLib[0]) state.currentTrackId = nextLib[0].id;
  resetTracksPagination(); preloadNextTrack();
  return { resolvedIds, addedForEnrich, addedToLibrary };
}
async function applyImportedTracks(files) {
  if (!Array.isArray(files) || !files.length) return;
  try {
    const { resolvedIds, addedForEnrich, addedToLibrary } = registerIncomingTracks(files);
    if (addedToLibrary) { state.hasCompletedSetup = true; persistAdiophileState({ includeTracks: true }); }
    renderAppNow();
    if (resolvedIds.length) playTrackById(resolvedIds[0], false, resolvedIds.length > 1 ? resolvedIds : null);
    if (addedForEnrich.length) enrichTracksIfNeeded(addedForEnrich);
    if (state.missingTrackIds.length) verifyMissingFilesInBackground(allTracksPool());
  } catch (err) { console.error('[Adiophile] applyImportedTracks failed:', err); }
}
async function handleFinderOpenPaths(filePaths) {
  if (!Array.isArray(filePaths) || !filePaths.length) return;
  try {
    if (bootPromise) await bootPromise;
    if (!window.adiophile?.parseDroppedPaths) return;
    await applyImportedTracks(await window.adiophile.parseDroppedPaths(filePaths));
  } catch (err) { console.error('[Adiophile] handleFinderOpenPaths failed:', err); }
}
async function chooseMusicFolder() {
  try {
    if (!window.adiophile?.pickMusicFolder) return;
    perfMark('chooseMusicFolder'); const res = await window.adiophile.pickMusicFolder(); perfMeasure('SCAN', 'chooseMusicFolder', { tracks: res?.tracks?.length || 0 });
    if (res?.folderPath) {
      state.musicFolder = res.folderPath; state.hasCompletedSetup = true; state.tracks = preserveExistingMeta(res.tracks || []);
      state.externalTracks = (state.externalTracks || []).filter((t) => !isPathInsideMusicFolder(t.filePath, res.folderPath));
      reconcileCurrentTrack();
      enrichedAttemptedIds.clear(); resetTracksPagination(); persistAdiophileState({ includeTracks: true }); preloadNextTrack(); renderAppNow();
      verifyMissingFilesInBackground(allTracksPool());
    }
  } catch (err) { console.error('[Adiophile] chooseMusicFolder failed:', err); }
}
async function importAudioDialog() {
  try {
    if (!window.adiophile?.pickAudioFiles) return;
    perfMark('importAudioDialog'); const files = await window.adiophile.pickAudioFiles(); perfMeasure('SCAN', 'importAudioDialog', { count: files?.length || 0 });
    await applyImportedTracks(files);
  } catch (err) { console.error('[Adiophile] importAudioDialog failed:', err); }
}
async function rescanMusicFolder() {
  if (!state.musicFolder || !window.adiophile?.scanFolder) return;
  try {
    perfMark('rescanMusicFolder'); const scanned = await window.adiophile.scanFolder(state.musicFolder); perfMeasure('SCAN', 'rescanMusicFolder', { count: scanned?.length || 0 });
    if (Array.isArray(scanned)) {
      state.tracks = preserveExistingMeta(scanned);
      state.externalTracks = (state.externalTracks || []).filter((t) => !isPathInsideMusicFolder(t.filePath, state.musicFolder));
      reconcileCurrentTrack();
      enrichedAttemptedIds.clear(); resetTracksPagination(); persistAdiophileState({ includeTracks: true }); preloadNextTrack(); scheduleRender();
      verifyMissingFilesInBackground(allTracksPool());
    }
  } catch (err) { console.error('[Adiophile] rescanMusicFolder failed:', err); }
}
function buildSearchableLibrary() {
  const pool = allTracksPool(), albumMap = new Map();
  for (const track of pool) {
    const albumTitle = (track.album && track.album.trim()) || SINGLES_LABEL;
    if (!albumMap.has(albumTitle)) albumMap.set(albumTitle, { id: albumTitle, title: albumTitle, artist: track.artist || 'Various Artists', cover: track.cover || '', trackCount: 0 });
    albumMap.get(albumTitle).trackCount += 1;
  }
  const playlists = (state.customPlaylists || []).map((pl) => ({ id: pl.id, name: pl.name, description: pl.description || '', cover: (pl.trackIds || []).map((id) => pool.find((t) => t.id === id)?.cover).find(Boolean) || '', trackCount: Array.isArray(pl.trackIds) ? pl.trackIds.length : 0 }));
  return { tracks: pool, albums: [...albumMap.values()], playlists };
}
function getFilteredTracks() {
  const rawQuery = (state.searchQuery || '').trim(), pool = allTracksPool();
  if (!rawQuery) return pool;
  const result = runAllSearch(buildSearchableLibrary(), rawQuery, state.searchScope || 'all');
  if (!result) return [];
  const seenIds = new Set(), combined = [];
  for (const entry of [...result.groups.tracks, ...result.groups.lyrics]) if (entry?.item && !seenIds.has(entry.item.id)) { seenIds.add(entry.item.id); combined.push(entry.item); }
  return combined;
}
function renderOnboardingGate(container) {
  const box = document.createElement('div'); box.className = 'setup-card';
  const eyebrow = document.createElement('div'); eyebrow.className = 'setup-eyebrow'; eyebrow.textContent = 'Local Library';
  const title = document.createElement('div'); title.className = 'setup-title'; title.textContent = 'Start With Your Music';
  const desc = document.createElement('div'); desc.className = 'setup-desc'; desc.textContent = 'Select a music file to start listening right away, or choose a folder to index your local collection.';
  const actions = document.createElement('div'); actions.className = 'setup-actions';
  const pickFileBtn = document.createElement('button'); pickFileBtn.type = 'button'; pickFileBtn.className = 'add-files-btn settings-primary-btn'; pickFileBtn.textContent = 'Select Music File';
  pickFileBtn.addEventListener('click', async (e) => { e.preventDefault(); e.stopPropagation(); pickFileBtn.disabled = true; try { await importAudioDialog(); } finally { pickFileBtn.disabled = false; } });
  const pickFolderBtn = document.createElement('button'); pickFolderBtn.type = 'button'; pickFolderBtn.className = 'add-files-btn'; pickFolderBtn.textContent = 'Choose Music Folder';
  pickFolderBtn.addEventListener('click', async (e) => { e.preventDefault(); e.stopPropagation(); pickFolderBtn.disabled = true; try { await chooseMusicFolder(); } finally { pickFolderBtn.disabled = false; } });
  actions.append(pickFileBtn, pickFolderBtn); box.append(eyebrow, title, desc, actions); container.appendChild(box);
}
// Matches both the legacy '' key and the 'Singles & Loose Tracks' label used for album-less tracks.
const albumKeyMatches = (track, rawKey) => { const key = typeof rawKey === 'string' ? rawKey.split('\u241F')[0] : rawKey, a = (track.album && track.album.trim()) || ''; return a === key || (!a && (key === '' || key === SINGLES_LABEL)); };
function renderActiveContent(viewCol) {
  const filteredTracks = getFilteredTracks(), pool = allTracksPool();
  if (!state.hasCompletedSetup && !pool.length && state.route !== 'settings') renderOnboardingGate(viewCol);
  else if (state.route === 'home') renderTracksView(viewCol, filteredTracks);
  else if (state.route === 'albums') {
    renderAlbumsView(viewCol, filteredTracks);
    if (state.selectedAlbumKey != null && state.selectedAlbumKey !== false) {
      const selectedAlbumTracks = pool.filter((t) => albumKeyMatches(t, state.selectedAlbumKey));
      enrichTracksIfNeeded(selectedAlbumTracks);
    }
  } else if (state.route === 'artists') viewCol.appendChild(renderArtistsView());
  else if (state.route === 'playlists') renderPlaylistsView(viewCol, filteredTracks);
  else if (state.route === 'all-tracks') viewCol.appendChild(renderAllTracksView());
  else if (state.route === 'settings') renderSettingsView(viewCol);
}
function computeLibrarySignature() {
  const pool = allTracksPool();
  return JSON.stringify({
    route: state.route, filterMode: state.filterMode, sortBy: state.sortBy, playlistSortBy: state.playlistSortBy, hasCompletedSetup: state.hasCompletedSetup, playlistsSig: getPlaylistsViewSignature(), settingsSig: state.route === 'settings' ? getSettingsViewSignature() : '',
    selectedAlbumKey: state.selectedAlbumKey, albumSortByPopular: state.albumSortByPopular,
    selectedArtistKey: state.selectedArtistKey, artistSortBy: state.artistSortBy || 'name',
    allTracksFormatFilter: state.allTracksFormatFilter || 'all', allTracksBitrateFilter: state.allTracksBitrateFilter || 'all',
    allTracksFilterQuery: state.allTracksFilterQuery || '', allTracksSortField: state.allTracksSortField || 'title',
    allTracksSortDir: state.allTracksSortDir || 'asc', selectedTrackIds: Array.isArray(state.selectedTrackIds) ? state.selectedTrackIds : [],
    searchQuery: state.searchQuery, searchScope: state.searchScope || 'all', missingCount: state.missingTrackIds.length, trackCount: pool.length,
    trackStamp: pool.map((t) => `${t.id}:${t.favorite ? 1 : 0}:${t.plays || 0}:${t.remoteMeta?.fetchedAt ? 1 : 0}:${t.remoteMeta?.playcount || 0}:${t.remoteMeta?.listeners || 0}:${t.remoteMeta?.popSource || ''}`).join('|')
  });
}
function syncSearchClearButton(hasQuery) {
  if (!searchClearBtnRef) return;
  searchClearBtnRef.style.opacity = hasQuery ? '1' : '0'; searchClearBtnRef.style.pointerEvents = hasQuery ? 'auto' : 'none';
}
function cancelSearchDebounce() { if (searchDebounceId !== null) { clearTimeout(searchDebounceId); searchDebounceId = null; } }
function flushSearchRender() {
  searchDebounceId = null;
  const contentHost = document.getElementById('adiophile-content-host');
  if (contentHost) { lastLibrarySignature = computeLibrarySignature(); rerenderContent(contentHost); } else scheduleRender();
}
function applySearchUpdate(val, immediate = false) {
  state.searchQuery = val; syncSearchClearButton(Boolean(val)); resetTracksPagination(); cancelSearchDebounce();
  if (immediate || !val) flushSearchRender(); else searchDebounceId = setTimeout(flushSearchRender, SEARCH_DEBOUNCE_MS);
}
function syncRailActive() {
  if (!railPillRef || !railPillRef.isConnected) return;
  railPillRef.querySelectorAll('.rail-btn').forEach((b) => {
    const active = b.dataset.route === state.route; b.classList.toggle('active', active); b.setAttribute('aria-pressed', String(active));
    if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    const iconSvg = b.querySelector('svg'); if (iconSvg) iconSvg.setAttribute('stroke-width', active ? '2.15' : '1.8');
  });
}
function selectRailTab(tabId) {
  if (state.route === tabId && !state.selectedAlbumKey && !state.selectedArtistKey) return;
  state.route = tabId; state.selectedAlbumKey = null; state.selectedArtistKey = null; resetTracksPagination();
  try { persistAdiophileState({ includeTracks: false }); } catch (_) {}
  syncRailActive(); scheduleRender();
}
function buildFullShell(root) {
  perfMark('buildFullShell'); root.innerHTML = ''; syncStatusElRef = null; updatePillElRef = null; cancelSearchDebounce();
  const dragBar = document.createElement('div'); dragBar.className = 'drag-region'; root.appendChild(dragBar);
  if (state.waveMode) {
    searchInputRef = null; searchClearBtnRef = null; railPillRef = null;
    root.appendChild(renderWavePlayer());
    [renderQueueDrawer(), renderContextMenuOverlay(), renderInspectorModal()].forEach((el) => { if (el) root.appendChild(el); });
    perfMeasure('RENDER', 'buildFullShell', { waveMode: true }); return;
  }
  const shell = document.createElement('div'); shell.id = 'adiophile-shell'; shell.className = 'shell';
  shell.addEventListener('click', () => { if (state.contextMenu) closeTrackContextMenu(); });
  const workspace = document.createElement('div'); workspace.className = 'workspace';
  const railCol = document.createElement('nav'); railCol.className = 'rail-col no-drag'; railCol.setAttribute('aria-label', 'Primary navigation');
  const railPill = document.createElement('div'); railPill.className = 'rail-pill'; railPill.setAttribute('role', 'tablist'); railPill.setAttribute('aria-label', 'Library sections');
  const tabs = [
    { id: 'home', label: 'Tracks', icon: 'home' }, { id: 'albums', label: 'Albums', icon: 'albums' },
    { id: 'artists', label: 'Artists', icon: 'artists' }, { id: 'playlists', label: 'Playlists', icon: 'playlists' },
    { id: 'all-tracks', label: 'All Tracks', icon: 'tracks' }, { id: 'settings', label: 'Settings', icon: 'settings', dividerBefore: true }
  ].filter((t) => state.visibleTabs[t.id] !== false || t.id === 'settings');
  const railButtons = [];
  tabs.forEach((tab, idx) => {
    if (tab.dividerBefore && idx > 0) { const sep = document.createElement('span'); sep.setAttribute('aria-hidden', 'true'); sep.style.cssText = 'width:22px;height:1px;background:linear-gradient(90deg,transparent,rgba(255,255,255,.16),transparent);margin:-6px 0;'; railPill.appendChild(sep); }
    const isActive = state.route === tab.id, btn = document.createElement('button');
    btn.type = 'button'; btn.dataset.route = tab.id; btn.className = `rail-btn ${isActive ? 'active' : ''}`;
    btn.title = tab.label; btn.setAttribute('aria-label', tab.label); btn.setAttribute('aria-pressed', String(isActive));
    if (isActive) btn.setAttribute('aria-current', 'page');
    btn.appendChild(createIcon(tab.icon, { size: 20, strokeWidth: isActive ? 2.15 : 1.8 }));
    btn.addEventListener('click', (e) => { e.stopPropagation(); selectRailTab(tab.id); });
    railButtons.push(btn); railPill.appendChild(btn);
  });
  railPill.addEventListener('keydown', (e) => {
    const currentIdx = railButtons.indexOf(document.activeElement); if (currentIdx === -1) return;
    let nextIdx = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % railButtons.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + railButtons.length) % railButtons.length;
    if (nextIdx !== -1) { e.preventDefault(); const targetBtn = railButtons[nextIdx]; targetBtn.focus(); selectRailTab(targetBtn.dataset.route); }
  });
  railPillRef = railPill; railCol.appendChild(railPill); workspace.appendChild(railCol);
  const viewCol = document.createElement('div'); viewCol.id = 'adiophile-view-col'; viewCol.className = 'view-col no-drag';
  const searchBarWrap = document.createElement('div'); searchBarWrap.className = 'search-bar-wrap';
  const searchInputShell = document.createElement('div'); searchInputShell.className = 'search-input-shell';
  const magnifier = document.createElement('span'); magnifier.className = 'search-icon-glyph'; magnifier.appendChild(createIcon('search', { size: 15 }));
  const input = document.createElement('input'); input.type = 'text'; input.className = 'search-query-input'; input.placeholder = 'Search title, artist, album, tags, or lyrics...'; input.value = state.searchQuery;
  const clearBtn = document.createElement('button'); clearBtn.type = 'button'; clearBtn.className = 'search-clear-btn'; clearBtn.title = 'Clear search'; clearBtn.setAttribute('aria-label', 'Clear search'); clearBtn.appendChild(createIcon('close', { size: 12, strokeWidth: 2.2 }));
  searchClearBtnRef = clearBtn; syncSearchClearButton(Boolean(state.searchQuery));
  clearBtn.addEventListener('click', () => { input.value = ''; applySearchUpdate('', true); input.focus(); });
  input.addEventListener('input', (e) => applySearchUpdate(e.target.value));
  searchInputRef = input;
  searchInputShell.append(magnifier, input, clearBtn); searchBarWrap.appendChild(searchInputShell); viewCol.appendChild(searchBarWrap);
  syncUpdatePill(viewCol); syncSyncStatusPill(viewCol);
  const contentHost = document.createElement('div'); contentHost.id = 'adiophile-content-host';
  lastLibrarySignature = computeLibrarySignature(); renderActiveContent(contentHost); shownViewKey = currentViewKey(); viewCol.appendChild(contentHost); workspace.appendChild(viewCol);
  const queueHost = document.createElement('div'); queueHost.id = 'adiophile-queue-host'; const drawer = renderQueueDrawer(); if (drawer) queueHost.appendChild(drawer); workspace.appendChild(queueHost);
  shell.appendChild(workspace);
  const miniHost = document.createElement('div'); miniHost.id = 'adiophile-mini-host'; miniHost.appendChild(renderMiniPlayer()); shell.appendChild(miniHost);
  root.appendChild(shell);
  syncSyncStatusPill();
  const overlaysHost = document.createElement('div'); overlaysHost.id = 'adiophile-overlays-host'; [renderContextMenuOverlay(), renderInspectorModal()].forEach((el) => { if (el) overlaysHost.appendChild(el); });
  root.appendChild(overlaysHost);
  perfMeasure('RENDER', 'buildFullShell', { waveMode: false, route: state.route, trackCount: state.tracks.length });
}
function renderAppNow() {
  perfMark('renderAppNow'); const root = document.getElementById('adiophile-root'); if (!root) return;
  // route is intentionally not part of the shell signature: tab changes only update the rail and the content host.
  const shellSignature = JSON.stringify({ waveMode: Boolean(state.waveMode), waveTrackId: state.waveMode ? state.currentTrackId : null, waveShowLyrics: state.waveMode ? Boolean(state.waveShowLyrics) : false, tabs: state.visibleTabs });
  if (shellSignature !== lastShellSignature || !document.getElementById('adiophile-shell')) {
    lastShellSignature = shellSignature; buildFullShell(root); perfMeasure('RENDER', 'renderAppNow', { fullRebuild: true, waveMode: Boolean(state.waveMode), route: state.route, trackCount: state.tracks.length }); return;
  }
  if (searchInputRef && searchInputRef.value !== state.searchQuery) { searchInputRef.value = state.searchQuery; syncSearchClearButton(Boolean(state.searchQuery)); }
  syncRailActive(); syncUpdatePill(); syncSyncStatusPill();
  const librarySignature = computeLibrarySignature(), contentHost = document.getElementById('adiophile-content-host');
  if (contentHost && librarySignature !== lastLibrarySignature) { lastLibrarySignature = librarySignature; rerenderContent(contentHost); }
  const queueHost = document.getElementById('adiophile-queue-host'); if (queueHost) { queueHost.innerHTML = ''; const drawer = renderQueueDrawer(); if (drawer) queueHost.appendChild(drawer); }
  const miniHost = document.getElementById('adiophile-mini-host'); if (miniHost) { miniHost.innerHTML = ''; miniHost.appendChild(renderMiniPlayer()); }
  const overlaysHost = document.getElementById('adiophile-overlays-host'); if (overlaysHost) { overlaysHost.innerHTML = ''; [renderContextMenuOverlay(), renderInspectorModal()].forEach((el) => { if (el) overlaysHost.appendChild(el); }); }
  perfMeasure('RENDER', 'renderAppNow', { fullRebuild: false, route: state.route, trackCount: state.tracks.length });
}
// Per-view scroll memory: rebuilding the content host used to throw the user back to the top.
const scrollMemory = new Map();
let shownViewKey = '';
const currentViewKey = () => [state.route, state.selectedAlbumKey || '', state.selectedArtistKey || ''].join('|');
function rerenderContent(contentHost) {
  const scroller = document.querySelector('.view-col'), nextKey = currentViewKey();
  if (scroller && shownViewKey) scrollMemory.set(shownViewKey, scroller.scrollTop);
  contentHost.innerHTML = ''; renderActiveContent(contentHost); shownViewKey = nextKey;
  if (scroller) { const target = scrollMemory.get(nextKey) || 0; scroller.scrollTop = target; requestAnimationFrame(() => { if (scroller.isConnected) scroller.scrollTop = target; }); }
}
// A re-render mid-scrub would rebuild the slider under the pointer and drop the drag; hold it back (max ~8s) until the scrub ends.
let scrubDeferStart = 0;
function scheduleRender() {
  if (renderRafId) return;
  renderRafId = requestAnimationFrame(() => {
    renderRafId = null;
    if (document.querySelector('.scrub-slider.is-scrubbing')) {
      if (!scrubDeferStart) scrubDeferStart = Date.now();
      if (Date.now() - scrubDeferStart < 8000) { setTimeout(scheduleRender, 120); return; }
    }
    scrubDeferStart = 0;
    renderAppNow();
  });
}
// Keyboard-focused (focus-visible) buttons/links keep their own Space behaviour; mouse-focused ones don't block play/pause.
function isKeyboardActivatableFocus(el) {
  if (!el) return false;
  const tag = el.tagName?.toLowerCase(), role = el.getAttribute?.('role');
  if (!(tag === 'button' || tag === 'a' || tag === 'summary' || role === 'button' || role === 'tab' || role === 'menuitem' || role === 'checkbox' || role === 'switch')) return false;
  try { return el.matches(':focus-visible'); } catch (_) { return true; }
}
function handleKeyDown(e) {
  const active = document.activeElement, tag = active?.tagName?.toLowerCase(), isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(active?.isContentEditable);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); if (!state.waveMode && searchInputRef) { searchInputRef.focus(); searchInputRef.select(); } return; }
  if (e.key === 'Escape') {
    if (isShortcutsOpen()) { closeShortcutsOverlay(); return; }
    if (state.contextMenu) { state.contextMenu = null; scheduleRender(); return; }
    if (state.inspectorTrackId) { state.inspectorTrackId = null; scheduleRender(); return; }
    if (state.queueDrawerOpen) { state.queueDrawerOpen = false; scheduleRender(); return; }
    if (state.waveMode) { state.waveMode = false; scheduleRender(); return; }
    if (state.searchQuery) { cancelSearchDebounce(); state.searchQuery = ''; resetTracksPagination(); scheduleRender(); }
    return;
  }
  if (isTyping) return;
  const altOnly = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
  if (e.code === 'Space') { if (isKeyboardActivatableFocus(active)) return; e.preventDefault(); togglePlayback(); }
  else if (e.key === 'ArrowRight' && altOnly) { e.preventDefault(); scrubBySeconds(5); }
  else if (e.key === 'ArrowLeft' && altOnly) { e.preventDefault(); scrubBySeconds(-5); }
  else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && altOnly) { e.preventDefault(); nudgeVolume(e.key === 'ArrowUp' ? 0.05 : -0.05); }
  else handleShortcutKey(e, active);
}
function nudgeVolume(delta) {
  const s = document.querySelector('.vol-range'); if (!s) return;
  const min = Number(s.min) || 0, max = Number(s.max) || 1, next = Math.max(min, Math.min(max, (Number(s.value) || 0) + (max - min) * delta));
  s.value = String(next); s.dispatchEvent(new Event('input', { bubbles: true }));
  showToast(`Volume ${Math.round((Number(state.volume) || 0) * 100)}%`, { duration: 1100 });
}
function handleShortcutKey(e, active) {
  if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); state.route = 'settings'; state.waveMode = false; scheduleRender(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (isKeyboardActivatableFocus(active) && e.key === 'Enter') return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === '?') { e.preventDefault(); toggleShortcutsOverlay(); return; }
  if (isShortcutsOpen()) return;
  if (k === 'n') { e.preventDefault(); nextTrack(); }
  else if (k === 'p') { e.preventDefault(); prevTrack(); }
  else if (k === 'm') { e.preventDefault(); const mute = document.querySelector('.vol-mute-btn'); if (mute) { mute.click(); showToast((Number(state.volume) || 0) <= 0 ? 'Muted' : 'Unmuted', { duration: 1100 }); } }
  else if (k === 's') { e.preventDefault(); setShuffleEnabled(!state.shuffle); showToast(`Shuffle ${state.shuffle ? 'on' : 'off'}`, { duration: 1300 }); }
  else if (k === 'r') { e.preventDefault(); cycleRepeatMode(); showToast(`Repeat: ${getRepeatMode()}`, { duration: 1300 }); }
  else if (k === 'q') { e.preventDefault(); state.queueDrawerOpen = !state.queueDrawerOpen; scheduleRender(); }
  else if (k === 'w') { e.preventDefault(); state.waveMode = !state.waveMode; scheduleRender(); }
  else if (k === 'l') { if (state.currentTrackId) { e.preventDefault(); toggleTrackFavorite(state.currentTrackId); scheduleRender(); } }
  else if (k === '/') { if (!state.waveMode && searchInputRef) { e.preventDefault(); searchInputRef.focus(); searchInputRef.select(); } }
  else if (/^[1-5]$/.test(k) && !state.waveMode) {
    const id = ['home', 'albums', 'artists', 'playlists', 'all-tracks'][Number(k) - 1];
    if (state.visibleTabs?.[id] !== false) { e.preventDefault(); selectRailTab(id); }
  }
}
async function handleMenuAction(action) {
  try {
    if (action === 'add-files') await importAudioDialog();
    else if (action === 'pick-folder') await chooseMusicFolder();
    else if (action === 'rescan-folder') await rescanMusicFolder();
    else if (action === 'open-settings') { state.route = 'settings'; state.waveMode = false; scheduleRender(); }
    else if (action === 'toggle-queue') { state.queueDrawerOpen = !state.queueDrawerOpen; scheduleRender(); }
    else if (action === 'toggle-play') togglePlayback();
    else if (action === 'next-track') nextTrack();
    else if (action === 'prev-track') prevTrack();
    else if (action === 'show-shortcuts') toggleShortcutsOverlay();
    else if (action === 'toggle-wave') { state.waveMode = !state.waveMode; scheduleRender(); }
    else if (action === 'check-updates') {
      state.route = 'settings'; state.waveMode = false; scheduleRender();
      if (typeof window.adiophile?.checkForUpdates === 'function') Promise.resolve(window.adiophile.checkForUpdates()).catch(() => {});
    }
  } catch (err) { console.error('[Adiophile] menu action failed:', action, err); }
}
async function verifyMissingFilesInBackground(tracks) {
  if (!window.adiophile || !Array.isArray(tracks) || !tracks.length) return;
  try {
    perfMark('checkFileExists'); const withPaths = tracks.filter((t) => Boolean(t.filePath));
    let results = [];
    if (typeof window.adiophile.existsBatch === 'function') results = await window.adiophile.existsBatch(withPaths.map((t) => t.filePath));
    else if (typeof window.adiophile.checkFileExists === 'function') results = await Promise.all(withPaths.map((t) => window.adiophile.checkFileExists(t.filePath)));
    else return;
    const missing = []; for (let i = 0; i < withPaths.length; i++) if (!results[i]) missing.push(withPaths[i].id);
    state.missingTrackIds = missing; perfMeasure('BOOT', 'checkFileExists', { missingCount: missing.length }); scheduleRender();
  } catch (err) { console.error('[Adiophile] verifyMissingFiles failed:', err); }
}
export function disposeRendererBridge() {
  if (typeof unsubscribeMenuAction === 'function') { unsubscribeMenuAction(); unsubscribeMenuAction = null; }
  if (typeof unsubscribeFinderOpen === 'function') { unsubscribeFinderOpen(); unsubscribeFinderOpen = null; }
}
const idsAllExist = (ids) => Array.isArray(ids) && ids.every((id) => state.tracks.some((t) => t.id === id));
function restoreSavedState(saved) {
  if (saved.musicFolder) state.musicFolder = saved.musicFolder;
  if (typeof saved.lastfmApiKey === 'string') state.lastfmApiKey = saved.lastfmApiKey;
  if (typeof saved.hasCompletedSetup === 'boolean') state.hasCompletedSetup = saved.hasCompletedSetup;
  if (Array.isArray(saved.tracks)) state.tracks = saved.tracks.filter((t) => Boolean(t.fileUrl));
  if (Array.isArray(saved.customPlaylists)) state.customPlaylists = saved.customPlaylists;
  if (Array.isArray(saved.queue)) state.queue = saved.queue;
  // A saved current track that was an external (non-persisted) file would dangle, so only restore it if it still exists.
  if (saved.currentTrackId && state.tracks.some((t) => t.id === saved.currentTrackId)) state.currentTrackId = saved.currentTrackId;
  if (typeof saved.volume === 'number') state.volume = saved.volume;
  if (typeof saved.shuffle === 'boolean') state.shuffle = saved.shuffle;
  if (typeof saved.repeat === 'boolean') state.repeat = saved.repeat;
  if (typeof saved.repeatMode === 'string' && saved.repeatMode) state.repeatMode = saved.repeatMode;
  if (Array.isArray(saved.eqBands) && saved.eqBands.length === 5) state.eqBands = saved.eqBands;
  if (typeof saved.timerMode === 'boolean') state.timerMode = saved.timerMode;
  if (typeof saved.timerMinutes === 'number') state.timerMinutes = saved.timerMinutes;
  if (typeof saved.playbackSpeed === 'number') state.playbackSpeed = saved.playbackSpeed;
  if (['home', 'albums', 'artists', 'playlists', 'all-tracks'].includes(saved.route)) state.route = saved.route;
  if (typeof saved.crossfadeSec === 'number') state.crossfadeSec = Math.max(0, Math.min(12, saved.crossfadeSec));
  if (['off', 'track', 'album'].includes(saved.replayGainMode)) state.replayGainMode = saved.replayGainMode;
  if (typeof saved.replayGainPreamp === 'number') state.replayGainPreamp = saved.replayGainPreamp;
  if (typeof saved.audioOutputId === 'string') state.audioOutputId = saved.audioOutputId;
  if (saved.visibleTabs && typeof saved.visibleTabs === 'object') state.visibleTabs = { ...state.visibleTabs, ...saved.visibleTabs };
  for (const key of ['sortBy', 'playlistSortBy', 'artistSortBy', 'allTracksFormatFilter', 'allTracksBitrateFilter', 'allTracksSortField']) if (typeof saved[key] === 'string' && saved[key]) state[key] = saved[key];
  if (saved.allTracksSortDir === 'asc' || saved.allTracksSortDir === 'desc') state.allTracksSortDir = saved.allTracksSortDir;
  if (typeof saved.gaplessEnabled === 'boolean') state.gaplessEnabled = saved.gaplessEnabled;
  if (typeof saved.autoUpdateEnabled === 'boolean') {
    state.autoUpdateEnabled = saved.autoUpdateEnabled; state.autoCheckUpdates = saved.autoUpdateEnabled;
    try { Promise.resolve(window.adiophile?.setAutoUpdate?.(saved.autoUpdateEnabled)).catch(() => {}); } catch (_) {}
  }
  if (idsAllExist(saved.activeContextTrackIds)) state.activeContextTrackIds = saved.activeContextTrackIds;
  if (idsAllExist(saved.shuffledOrder)) state.shuffledOrder = saved.shuffledOrder;
}
async function startAdiophile() {
  initLongTaskObserver(); perfMark('startAdiophile'); perfLog('BOOT', 'Starting Adiophile');
  if (window.adiophile?.loadState) {
    try {
      perfMark('loadState'); const saved = await window.adiophile.loadState(); perfMeasure('BOOT', 'loadState', { hasSaved: Boolean(saved) });
      if (saved) restoreSavedState(saved);
    } catch (err) { console.error('[Adiophile] loadState failed:', err); }
  }
  try { initAudioEngine(); preloadNextTrack(); } catch (err) { console.error('[Adiophile] audio engine init failed:', err); }
  renderAppNow(); perfMeasure('BOOT', 'startAdiophile', { trackCount: state.tracks.length });
  verifyMissingFilesInBackground(allTracksPool());
  if (!state.tracks.length && state.musicFolder && window.adiophile?.scanFolder) {
    try {
      perfMark('initialScanFolder'); const scanned = await window.adiophile.scanFolder(state.musicFolder); perfMeasure('BOOT', 'initialScanFolder', { count: scanned?.length || 0 });
      if (Array.isArray(scanned)) {
        state.tracks = preserveExistingMeta(scanned); state.hasCompletedSetup = true;
        state.externalTracks = (state.externalTracks || []).filter((t) => !isPathInsideMusicFolder(t.filePath, state.musicFolder));
        reconcileCurrentTrack();
        resetTracksPagination(); persistAdiophileState({ includeTracks: true }); preloadNextTrack(); scheduleRender();
      }
    } catch (err) { console.error('[Adiophile] initial scan failed:', err); }
  }
}

window.addEventListener('keydown', handleKeyDown);
let swallowClickUntil = 0;
window.addEventListener('pointerdown', (e) => {
  if (!state.queueDrawerOpen || e.button > 0) return;
  const t = e.target; if (!(t instanceof Element) || t.closest('.shared-queue-drawer, [data-queue-toggle]')) return;
  state.queueDrawerOpen = false; swallowClickUntil = Date.now() + 450; scheduleRender();
}, true);
window.addEventListener('click', (e) => { if (Date.now() < swallowClickUntil) { swallowClickUntil = 0; e.stopPropagation(); e.preventDefault(); } }, true);
try { if (!localStorage.getItem('adiophile.shortcutHint')) { localStorage.setItem('adiophile.shortcutHint', '1'); setTimeout(() => showToast('Tip: press ? to see keyboard shortcuts', { duration: 6000 }), 3000); } } catch (_) {}
// Drag & drop lives on window (registered once) so it works in every mode and a drop can never navigate the window to the file.
const dragHasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
window.addEventListener('dragover', (e) => { if (dragHasFiles(e)) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('drop', async (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  try {
    if (!window.adiophile?.parseDroppedPaths || typeof window.adiophile.getPathForFile !== 'function' || !e.dataTransfer?.files?.length) return;
    const paths = Array.from(e.dataTransfer.files).map((f) => { try { return window.adiophile.getPathForFile(f); } catch (_) { return null; } }).filter(Boolean);
    if (!paths.length) return;
    if (bootPromise) await bootPromise;
    await applyImportedTracks(await window.adiophile.parseDroppedPaths(paths));
  } catch (err) { console.error('[Adiophile] drop failed:', err); }
});
if (window.adiophile) {
  if (typeof unsubscribeMenuAction === 'function') unsubscribeMenuAction();
  if (typeof unsubscribeFinderOpen === 'function') unsubscribeFinderOpen();
  if (typeof window.adiophile.onMenuAction === 'function') unsubscribeMenuAction = window.adiophile.onMenuAction(handleMenuAction);
  if (typeof window.adiophile.onOpenedFromFinder === 'function') {
    unsubscribeFinderOpen = window.adiophile.onOpenedFromFinder((paths) => {
      if (!bootPromise) queuedFinderPaths.push(...(paths || []));
      else handleFinderOpenPaths(paths);
    });
  }
}
subscribe(scheduleRender);
// Global update notice (settingsView only listens while Settings is open).
if (window.adiophile) {
  const applyUpdateNotice = (p) => { if (!p || typeof p !== 'object') return; updateNotice = { status: p.status || updateNotice.status, version: p.version ?? updateNotice.version }; syncUpdatePill(); };
  try { if (typeof window.adiophile.getUpdateState === 'function') Promise.resolve(window.adiophile.getUpdateState()).then(applyUpdateNotice).catch(() => {}); } catch (_) {}
  try { if (typeof window.adiophile.onUpdateStatus === 'function') window.adiophile.onUpdateStatus(applyUpdateNotice); } catch (_) {}
}
// bootPromise must be the boot itself (not the drain below), otherwise handleFinderOpenPaths would await a promise that is waiting on it.
bootPromise = startAdiophile().catch((err) => { console.error('[Adiophile] boot failed:', err); try { renderAppNow(); } catch (_) {} });
bootPromise.then(async () => {
  if (queuedFinderPaths.length) await handleFinderOpenPaths(queuedFinderPaths.splice(0, queuedFinderPaths.length));
});