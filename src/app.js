import { state, subscribe, persistAdiophileState } from './state/store.js';
import { initAudioEngine, playTrackById, togglePlayback, nextTrack, prevTrack, scrubBySeconds, preloadNextTrack } from './audio/engine.js';
import { renderTracksView, resetTracksPagination } from './features/home/homeView.js';
import { closeTrackContextMenu, renderContextMenuOverlay, renderInspectorModal, renderQueueDrawer } from './features/home/trackOverlays.js';
import { renderAlbumsView } from './features/albums/albumsView.js';
import { renderArtistsView } from './features/library/artistsView.js';
import { renderPlaylistsView, getPlaylistsViewSignature } from './features/playlists/playlistsView.js';
import { renderAllTracksView } from './features/library/allTracksView.js';
import { renderSettingsView } from './features/settings/settingsView.js';
import { renderMiniPlayer } from './features/player/miniPlayer.js';
import { renderWavePlayer } from './features/player/wavePlayer.js';
import { perfLog, perfMark, perfMeasure, initLongTaskObserver } from './utils/perfLogger.js';
import { runAllSearch } from './search/searchEngine.js';
import { createIcon } from './ui/icons.js';

let searchInputRef = null, searchClearBtnRef = null, syncStatusElRef = null, enrichmentInFlight = false, enrichmentActiveCount = 0, queuedEnrichmentTracks = null, lastShellSignature = null, lastLibrarySignature = null, renderRafId = null, unsubscribeMenuAction = null, unsubscribeFinderOpen = null, bootPromise = null;
const queuedFinderPaths = [], enrichedAttemptedIds = new Set();
const allTracksPool = () => [...state.tracks, ...(state.externalTracks || [])];

function isPathInsideMusicFolder(filePath, musicFolder) {
  if (!filePath || !musicFolder) return false;
  const nf = filePath.replace(/\/+$/, ''), nd = musicFolder.replace(/\/+$/, '');
  return nf === nd || nf.startsWith(`${nd}/`);
}
function preserveExistingMeta(scannedTracks) {
  const byPath = new Map(state.tracks.filter((t) => t.filePath && t.remoteMeta).map((t) => [t.filePath, t.remoteMeta]));
  return scannedTracks.map((t) => (!t.remoteMeta && t.filePath && byPath.has(t.filePath) ? { ...t, remoteMeta: byPath.get(t.filePath) } : t));
}
const toSlimPayload = (tracks) => tracks.map((t) => ({ id: t.id, title: t.title, artist: t.artist, album: t.album, duration: t.duration }));
function needsEnrichment(track) {
  const meta = track?.remoteMeta;
  return !meta || !meta.fetchedAt || !((Number(meta.playcount) || 0) > 0 || (Number(meta.listeners) || 0) > 0);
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
export async function enrichTracksIfNeeded(tracksToCheck, { force = false } = {}) {
  if (!window.adiophile?.enrichTracks || !Array.isArray(tracksToCheck)) return;
  const pending = tracksToCheck.filter((t) => t && needsEnrichment(t) && (force || !enrichedAttemptedIds.has(t.id)));
  if (!pending.length) return;
  pending.forEach((t) => enrichedAttemptedIds.add(t.id));
  if (enrichmentInFlight) {
    queuedEnrichmentTracks = [...(queuedEnrichmentTracks || []), ...pending];
    enrichmentActiveCount = Math.max(enrichmentActiveCount, pending.length);
    syncSyncStatusPill();
    return;
  }
  enrichmentInFlight = true; enrichmentActiveCount = pending.length; syncSyncStatusPill(); perfMark('enrichBatch');
  try {
    const updated = await window.adiophile.enrichTracks(toSlimPayload(pending), state.lastfmApiKey || '');
    perfMeasure('ENRICH', 'enrichBatch', { requested: pending.length, received: updated?.length || 0 });
    if (Array.isArray(updated) && updated.length) {
      const byId = new Map(updated.map((u) => [u.id, u.remoteMeta]));
      const patch = (list) => list.map((t) => (!byId.has(t.id) ? t : { ...t, remoteMeta: { ...(t.remoteMeta || {}), ...(byId.get(t.id) || {}), plainLyrics: byId.get(t.id)?.plainLyrics ?? t.remoteMeta?.plainLyrics ?? null, syncedLyrics: byId.get(t.id)?.syncedLyrics ?? t.remoteMeta?.syncedLyrics ?? null } }));
      state.tracks = patch(state.tracks); state.externalTracks = patch(state.externalTracks || []);
      scheduleRender();
      setTimeout(() => { if (state.tracks.length) persistAdiophileState({ includeTracks: true }); }, 1500);
    }
  } catch (err) { perfLog('ENRICH', 'enrichTracks failed', { error: err?.message || String(err) }); }
  finally {
    enrichmentInFlight = false;
    if (queuedEnrichmentTracks?.length) { const nextBatch = queuedEnrichmentTracks; queuedEnrichmentTracks = null; enrichTracksIfNeeded(nextBatch); }
    else { enrichmentActiveCount = 0; syncSyncStatusPill(); }
  }
}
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
  const { resolvedIds, addedForEnrich, addedToLibrary } = registerIncomingTracks(files);
  if (addedToLibrary) { state.hasCompletedSetup = true; persistAdiophileState({ includeTracks: true }); }
  renderAppNow();
  if (resolvedIds.length) playTrackById(resolvedIds[0], false, resolvedIds.length > 1 ? resolvedIds : null);
  if (addedForEnrich.length) enrichTracksIfNeeded(addedForEnrich);
}
async function handleFinderOpenPaths(filePaths) {
  if (!Array.isArray(filePaths) || !filePaths.length) return;
  if (bootPromise) await bootPromise;
  if (!window.adiophile?.parseDroppedPaths) return;
  await applyImportedTracks(await window.adiophile.parseDroppedPaths(filePaths));
}
async function chooseMusicFolder() {
  try {
    if (!window.adiophile?.pickMusicFolder) return;
    perfMark('chooseMusicFolder'); const res = await window.adiophile.pickMusicFolder(); perfMeasure('SCAN', 'chooseMusicFolder', { tracks: res?.tracks?.length || 0 });
    if (res?.folderPath) {
      state.musicFolder = res.folderPath; state.hasCompletedSetup = true; state.tracks = preserveExistingMeta(res.tracks || []);
      state.externalTracks = (state.externalTracks || []).filter((t) => !isPathInsideMusicFolder(t.filePath, res.folderPath));
      state.currentTrackId = state.tracks[0]?.id || state.externalTracks[0]?.id || null; state.currentTime = 0; state.isPlaying = false;
      enrichedAttemptedIds.clear(); resetTracksPagination(); persistAdiophileState({ includeTracks: true }); preloadNextTrack(); renderAppNow();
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
  perfMark('rescanMusicFolder'); const scanned = await window.adiophile.scanFolder(state.musicFolder); perfMeasure('SCAN', 'rescanMusicFolder', { count: scanned?.length || 0 });
  if (Array.isArray(scanned)) {
    state.tracks = preserveExistingMeta(scanned);
    if (!state.tracks.some((t) => t.id === state.currentTrackId) && !(state.externalTracks || []).some((t) => t.id === state.currentTrackId)) state.currentTrackId = state.tracks[0]?.id || null;
    enrichedAttemptedIds.clear(); resetTracksPagination(); persistAdiophileState({ includeTracks: true }); preloadNextTrack(); scheduleRender();
  }
}
function buildSearchableLibrary() {
  const pool = allTracksPool(), albumMap = new Map();
  for (const track of pool) {
    const albumTitle = (track.album && track.album.trim()) || 'Singles & Loose Tracks';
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
function renderActiveContent(viewCol) {
  const filteredTracks = getFilteredTracks(), pool = allTracksPool();
  if (!state.hasCompletedSetup && !pool.length && state.route !== 'settings') renderOnboardingGate(viewCol);
  else if (state.route === 'home') renderTracksView(viewCol, filteredTracks);
  else if (state.route === 'albums') {
    renderAlbumsView(viewCol, filteredTracks);
    if (state.selectedAlbumKey) {
      const selectedAlbumTracks = pool.filter((t) => ((t.album && t.album.trim()) || '') === state.selectedAlbumKey);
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
    route: state.route, filterMode: state.filterMode, playlistsSig: getPlaylistsViewSignature(),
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
function selectRailTab(tabId, railPillEl) {
  if (state.route === tabId && !state.selectedAlbumKey && !state.selectedArtistKey) return;
  state.route = tabId; state.selectedAlbumKey = null; state.selectedArtistKey = null; resetTracksPagination();
  if (railPillEl) {
    railPillEl.querySelectorAll('.rail-btn').forEach((b) => {
      const active = b.dataset.route === tabId; b.classList.toggle('active', active); b.setAttribute('aria-pressed', String(active));
      if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      const iconSvg = b.querySelector('svg'); if (iconSvg) iconSvg.setAttribute('stroke-width', active ? '2.15' : '1.8');
    });
  }
  scheduleRender();
}
function buildFullShell(root) {
  perfMark('buildFullShell'); root.innerHTML = ''; syncStatusElRef = null;
  const dragBar = document.createElement('div'); dragBar.className = 'drag-region'; root.appendChild(dragBar);
  if (state.waveMode) {
    root.appendChild(renderWavePlayer());
    [renderQueueDrawer(), renderContextMenuOverlay(), renderInspectorModal()].forEach((el) => { if (el) root.appendChild(el); });
    perfMeasure('RENDER', 'buildFullShell', { waveMode: true }); return;
  }
  const shell = document.createElement('div'); shell.id = 'adiophile-shell'; shell.className = 'shell';
  shell.addEventListener('click', () => { if (state.contextMenu) closeTrackContextMenu(); });
  shell.addEventListener('dragover', (e) => e.preventDefault());
  shell.addEventListener('drop', async (e) => {
    e.preventDefault();
    if (!window.adiophile?.parseDroppedPaths || !e.dataTransfer?.files) return;
    const paths = Array.from(e.dataTransfer.files).map((f) => window.adiophile.getPathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    await applyImportedTracks(await window.adiophile.parseDroppedPaths(paths));
  });
  const workspace = document.createElement('div'); workspace.className = 'workspace';
  const railCol = document.createElement('nav'); railCol.className = 'rail-col no-drag'; railCol.setAttribute('aria-label', 'Primary navigation');
  const railPill = document.createElement('div'); railPill.className = 'rail-pill'; railPill.setAttribute('role', 'tablist'); railPill.setAttribute('aria-label', 'Library sections');
  const tabs = [
    { id: 'home', label: 'Tracks', icon: 'home' }, { id: 'albums', label: 'Albums', icon: 'albums' },
    { id: 'artists', label: 'Artists', icon: 'artists' }, { id: 'playlists', label: 'Playlists', icon: 'playlists' },
    { id: 'all-tracks', label: 'All Tracks', icon: 'tracks' }, { id: 'settings', label: 'Parameters', icon: 'settings', dividerBefore: true }
  ].filter((t) => state.visibleTabs[t.id] !== false || t.id === 'settings');
  const railButtons = [];
  tabs.forEach((tab, idx) => {
    if (tab.dividerBefore && idx > 0) { const sep = document.createElement('span'); sep.setAttribute('aria-hidden', 'true'); sep.style.cssText = 'width:22px;height:1px;background:linear-gradient(90deg,transparent,rgba(255,255,255,.16),transparent);margin:-6px 0;'; railPill.appendChild(sep); }
    const isActive = state.route === tab.id, btn = document.createElement('button');
    btn.type = 'button'; btn.dataset.route = tab.id; btn.className = `rail-btn ${isActive ? 'active' : ''}`;
    btn.title = tab.label; btn.setAttribute('aria-label', tab.label); btn.setAttribute('aria-pressed', String(isActive));
    if (isActive) btn.setAttribute('aria-current', 'page');
    btn.appendChild(createIcon(tab.icon, { size: 20, strokeWidth: isActive ? 2.15 : 1.8 }));
    btn.addEventListener('click', (e) => { e.stopPropagation(); selectRailTab(tab.id, railPill); });
    railButtons.push(btn); railPill.appendChild(btn);
  });
  railPill.addEventListener('keydown', (e) => {
    const currentIdx = railButtons.indexOf(document.activeElement); if (currentIdx === -1) return;
    let nextIdx = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % railButtons.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + railButtons.length) % railButtons.length;
    if (nextIdx !== -1) { e.preventDefault(); const targetBtn = railButtons[nextIdx]; targetBtn.focus(); selectRailTab(targetBtn.dataset.route, railPill); }
  });
  railCol.appendChild(railPill); workspace.appendChild(railCol);
  const viewCol = document.createElement('div'); viewCol.id = 'adiophile-view-col'; viewCol.className = 'view-col no-drag';
  const searchBarWrap = document.createElement('div'); searchBarWrap.className = 'search-bar-wrap';
  const searchInputShell = document.createElement('div'); searchInputShell.className = 'search-input-shell';
  const magnifier = document.createElement('span'); magnifier.className = 'search-icon-glyph'; magnifier.appendChild(createIcon('search', { size: 15 }));
  const input = document.createElement('input'); input.type = 'text'; input.className = 'search-query-input'; input.placeholder = 'Search title, artist, album, tags, or lyrics...'; input.value = state.searchQuery;
  const clearBtn = document.createElement('button'); clearBtn.type = 'button'; clearBtn.className = 'search-clear-btn'; clearBtn.title = 'Clear search'; clearBtn.setAttribute('aria-label', 'Clear search'); clearBtn.appendChild(createIcon('close', { size: 12, strokeWidth: 2.2 }));
  syncSearchClearButton(Boolean(state.searchQuery));
  const applySearchUpdate = (val) => {
    state.searchQuery = val; syncSearchClearButton(Boolean(val)); resetTracksPagination();
    const contentHost = document.getElementById('adiophile-content-host');
    if (contentHost) { lastLibrarySignature = computeLibrarySignature(); contentHost.innerHTML = ''; renderActiveContent(contentHost); } else scheduleRender();
  };
  clearBtn.addEventListener('click', () => { input.value = ''; applySearchUpdate(''); input.focus(); });
  input.addEventListener('input', (e) => applySearchUpdate(e.target.value));
  searchInputRef = input; searchClearBtnRef = clearBtn;
  searchInputShell.append(magnifier, input, clearBtn); searchBarWrap.appendChild(searchInputShell); viewCol.appendChild(searchBarWrap);
  syncSyncStatusPill(viewCol);
  const contentHost = document.createElement('div'); contentHost.id = 'adiophile-content-host';
  lastLibrarySignature = computeLibrarySignature(); renderActiveContent(contentHost); viewCol.appendChild(contentHost); workspace.appendChild(viewCol);
  const queueHost = document.createElement('div'); queueHost.id = 'adiophile-queue-host'; const drawer = renderQueueDrawer(); if (drawer) queueHost.appendChild(drawer); workspace.appendChild(queueHost);
  shell.appendChild(workspace);
  const miniHost = document.createElement('div'); miniHost.id = 'adiophile-mini-host'; miniHost.appendChild(renderMiniPlayer()); shell.appendChild(miniHost);
  root.appendChild(shell);
  const overlaysHost = document.createElement('div'); overlaysHost.id = 'adiophile-overlays-host'; [renderContextMenuOverlay(), renderInspectorModal()].forEach((el) => { if (el) overlaysHost.appendChild(el); });
  root.appendChild(overlaysHost);
  perfMeasure('RENDER', 'buildFullShell', { waveMode: false, route: state.route, trackCount: state.tracks.length });
}
function renderAppNow() {
  perfMark('renderAppNow'); const root = document.getElementById('adiophile-root'); if (!root) return;
  const shellSignature = JSON.stringify({ waveMode: Boolean(state.waveMode), waveTrackId: state.waveMode ? state.currentTrackId : null, waveShowLyrics: state.waveMode ? Boolean(state.waveShowLyrics) : false, route: state.route, tabs: state.visibleTabs });
  if (shellSignature !== lastShellSignature || !document.getElementById('adiophile-shell')) {
    lastShellSignature = shellSignature; buildFullShell(root); perfMeasure('RENDER', 'renderAppNow', { fullRebuild: true, waveMode: Boolean(state.waveMode), route: state.route, trackCount: state.tracks.length }); return;
  }
  if (searchInputRef && searchInputRef.value !== state.searchQuery) { searchInputRef.value = state.searchQuery; syncSearchClearButton(Boolean(state.searchQuery)); }
  syncSyncStatusPill();
  const librarySignature = computeLibrarySignature(), contentHost = document.getElementById('adiophile-content-host');
  if (contentHost && librarySignature !== lastLibrarySignature) { lastLibrarySignature = librarySignature; contentHost.innerHTML = ''; renderActiveContent(contentHost); }
  const queueHost = document.getElementById('adiophile-queue-host'); if (queueHost) { queueHost.innerHTML = ''; const drawer = renderQueueDrawer(); if (drawer) queueHost.appendChild(drawer); }
  const miniHost = document.getElementById('adiophile-mini-host'); if (miniHost) { miniHost.innerHTML = ''; miniHost.appendChild(renderMiniPlayer()); }
  const overlaysHost = document.getElementById('adiophile-overlays-host'); if (overlaysHost) { overlaysHost.innerHTML = ''; [renderContextMenuOverlay(), renderInspectorModal()].forEach((el) => { if (el) overlaysHost.appendChild(el); }); }
  perfMeasure('RENDER', 'renderAppNow', { fullRebuild: false, route: state.route, trackCount: state.tracks.length });
}
function scheduleRender() { if (renderRafId) return; renderRafId = requestAnimationFrame(() => { renderRafId = null; renderAppNow(); }); }
function handleKeyDown(e) {
  const tag = document.activeElement?.tagName?.toLowerCase(), isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); if (!state.waveMode && searchInputRef) { searchInputRef.focus(); searchInputRef.select(); } return; }
  if (e.key === 'Escape') {
    if (state.contextMenu) { state.contextMenu = null; scheduleRender(); return; }
    if (state.inspectorTrackId) { state.inspectorTrackId = null; scheduleRender(); return; }
    if (state.queueDrawerOpen) { state.queueDrawerOpen = false; scheduleRender(); return; }
    if (state.waveMode) { state.waveMode = false; scheduleRender(); return; }
    if (state.searchQuery) { state.searchQuery = ''; resetTracksPagination(); scheduleRender(); }
    return;
  }
  if (isTyping) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlayback(); }
  else if (e.key === 'ArrowRight' && e.altKey) { e.preventDefault(); scrubBySeconds(5); }
  else if (e.key === 'ArrowLeft' && e.altKey) { e.preventDefault(); scrubBySeconds(-5); }
}
async function handleMenuAction(action) {
  if (action === 'add-files') await importAudioDialog();
  else if (action === 'pick-folder') await chooseMusicFolder();
  else if (action === 'rescan-folder') await rescanMusicFolder();
  else if (action === 'open-settings') { state.route = 'settings'; state.waveMode = false; scheduleRender(); }
  else if (action === 'toggle-queue') { state.queueDrawerOpen = !state.queueDrawerOpen; scheduleRender(); }
  else if (action === 'toggle-play') togglePlayback();
  else if (action === 'next-track') nextTrack();
  else if (action === 'prev-track') prevTrack();
  else if (action === 'toggle-wave') { state.waveMode = !state.waveMode; scheduleRender(); }
}
async function verifyMissingFilesInBackground(tracks) {
  if (!window.adiophile || !Array.isArray(tracks) || !tracks.length) return;
  perfMark('checkFileExists'); const withPaths = tracks.filter((t) => Boolean(t.filePath));
  let results = [];
  if (typeof window.adiophile.existsBatch === 'function') results = await window.adiophile.existsBatch(withPaths.map((t) => t.filePath));
  else if (typeof window.adiophile.checkFileExists === 'function') results = await Promise.all(withPaths.map((t) => window.adiophile.checkFileExists(t.filePath)));
  else return;
  const missing = []; for (let i = 0; i < withPaths.length; i++) if (!results[i]) missing.push(withPaths[i].id);
  state.missingTrackIds = missing; perfMeasure('BOOT', 'checkFileExists', { missingCount: missing.length }); scheduleRender();
}
export function disposeRendererBridge() {
  if (typeof unsubscribeMenuAction === 'function') { unsubscribeMenuAction(); unsubscribeMenuAction = null; }
  if (typeof unsubscribeFinderOpen === 'function') { unsubscribeFinderOpen(); unsubscribeFinderOpen = null; }
}
async function startAdiophile() {
  initLongTaskObserver(); perfMark('startAdiophile'); perfLog('BOOT', 'Starting Adiophile');
  if (window.adiophile?.loadState) {
    perfMark('loadState'); const saved = await window.adiophile.loadState(); perfMeasure('BOOT', 'loadState', { hasSaved: Boolean(saved) });
    if (saved) {
      if (saved.musicFolder) state.musicFolder = saved.musicFolder;
      if (typeof saved.lastfmApiKey === 'string') state.lastfmApiKey = saved.lastfmApiKey;
      if (typeof saved.hasCompletedSetup === 'boolean') state.hasCompletedSetup = saved.hasCompletedSetup;
      if (Array.isArray(saved.tracks)) state.tracks = saved.tracks.filter((t) => Boolean(t.fileUrl));
      if (Array.isArray(saved.customPlaylists)) state.customPlaylists = saved.customPlaylists;
      if (Array.isArray(saved.queue)) state.queue = saved.queue;
      if (saved.currentTrackId) state.currentTrackId = saved.currentTrackId;
      if (typeof saved.volume === 'number') state.volume = saved.volume;
      if (typeof saved.shuffle === 'boolean') state.shuffle = saved.shuffle;
      if (typeof saved.repeat === 'boolean') state.repeat = saved.repeat;
      if (Array.isArray(saved.eqBands) && saved.eqBands.length === 5) state.eqBands = saved.eqBands;
      if (typeof saved.timerMode === 'boolean') state.timerMode = saved.timerMode;
      if (typeof saved.timerMinutes === 'number') state.timerMinutes = saved.timerMinutes;
      if (typeof saved.playbackSpeed === 'number') state.playbackSpeed = saved.playbackSpeed;
      if (saved.visibleTabs && typeof saved.visibleTabs === 'object') state.visibleTabs = { ...state.visibleTabs, ...saved.visibleTabs };
    }
  }
  initAudioEngine(); preloadNextTrack(); renderAppNow(); perfMeasure('BOOT', 'startAdiophile', { trackCount: state.tracks.length });
  verifyMissingFilesInBackground(state.tracks);
  if (!state.tracks.length && state.musicFolder && window.adiophile?.scanFolder) {
    perfMark('initialScanFolder'); const scanned = await window.adiophile.scanFolder(state.musicFolder); perfMeasure('BOOT', 'initialScanFolder', { count: scanned?.length || 0 });
    if (Array.isArray(scanned)) {
      state.tracks = preserveExistingMeta(scanned); state.hasCompletedSetup = true;
      if (!state.tracks.some((t) => t.id === state.currentTrackId)) state.currentTrackId = state.tracks[0]?.id || null;
      resetTracksPagination(); persistAdiophileState({ includeTracks: true }); preloadNextTrack(); scheduleRender();
    }
  }
}
window.addEventListener('keydown', handleKeyDown);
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
bootPromise = startAdiophile().then(async () => {
  if (queuedFinderPaths.length) await handleFinderOpenPaths(queuedFinderPaths.splice(0, queuedFinderPaths.length));
});