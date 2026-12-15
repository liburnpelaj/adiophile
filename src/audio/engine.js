import { state, notify, getCurrentTrack, findTrackById, formatClock, persistAdiophileState, persistPlaybackState } from '../state/store.js';
import { createIcon } from '../ui/icons.js';
import { showToast, showError, showUndoToast } from '../ui/toast.js';
import { perfLog, perfMark, perfMeasure, perfClearOp, attachPerfTargets } from '../utils/perfLogger.js';

export const audioEl = new Audio(); audioEl.preload = 'auto';
const preloadAudioEl = new Audio(); preloadAudioEl.preload = 'auto';
const MAX_CONSECUTIVE_SKIPS = 8, MAX_HISTORY_SIZE = 100;

let isInitialized = false, audioListenersAttached = false, preloadedTrackId = null, preloadedSrc = '', currentLoadedSrc = '';
let activeLoadId = 0, activeLoadTrackId = null, pendingSeekSeconds = null, pendingPlaybackRate = null, isScrubbingSeek = false;
let seekRafId = null, progressRafId = null, smoothLoopRafId = null, persistTimer = null, pendingIncludeTracks = false;
let activePlaySeq = 0, lastPlayLabel = null, consecutiveSkipCount = 0, playbackHistory = [];
let shufflePlayedInCycle = new Set(), failedTrackIdsThisPass = new Set();
let countedPlayForTrackId = null, accumulatedListenedSec = 0, lastListenSampleTime = null, preloadTriggerTrackId = null, mediaSessionHandlersBound = false;
// Never throws on a missing/NaN volume (assigning a non-finite value to audio.volume throws).
// Effective volume = user volume x ReplayGain factor x transition fade-in x sleep-timer fade-out (clamped to the 0..1 range elements allow).
let fadeInStart = 0, fadeInDur = 0, sleepFade = 1, pendingFade = 0;
const clamp01 = (n) => Math.max(0, Math.min(1, n));
function getReplayGainFactor(track) {
  const mode = state.replayGainMode || 'off', rg = track?.replayGain;
  if (mode === 'off' || !rg) return 1;
  const db = mode === 'album' ? (Number.isFinite(rg.albumGain) ? rg.albumGain : rg.trackGain) : (Number.isFinite(rg.trackGain) ? rg.trackGain : rg.albumGain);
  if (!Number.isFinite(db)) return 1;
  let f = Math.pow(10, (db + (Number(state.replayGainPreamp) || 0)) / 20);
  const peak = mode === 'album' ? (rg.albumPeak || rg.trackPeak) : (rg.trackPeak || rg.albumPeak);
  if (peak > 0) f = Math.min(f, 1 / peak); // never push past clipping
  return f;
}
const fadeInFactor = () => (fadeInDur > 0 ? clamp01((Date.now() - fadeInStart) / (fadeInDur * 1000)) : 1);
const applyVolume = () => { const v = Number(state.volume), base = Number.isFinite(v) ? clamp01(v) : 1; try { audioEl.volume = clamp01(base * getReplayGainFactor(getCurrentTrack()) * fadeInFactor() * sleepFade); } catch (_) {} };

const allKnownTracks = () => [...state.tracks, ...(state.externalTracks || [])];

function normalizePathSlashes(p = '') {
  const cleaned = String(p).replace(/\\/g, '/').replace(/\/+/g, '/');
  if (/^[a-zA-Z]:\//.test(cleaned)) {
    return `/${cleaned[0].toUpperCase()}${cleaned.slice(1)}`;
  }
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function encodeNormalizedPath(p = '') {
  const clean = normalizePathSlashes(p);
  return clean
    .split('/')
    .map((seg, idx) => {
      if (idx === 0) return '';
      if (idx === 1 && /^[a-zA-Z]:$/.test(seg)) return seg.toUpperCase();
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch (_) {
        return encodeURIComponent(seg);
      }
    })
    .join('/');
}

function resolveMediaSrc(val, isAudio = false) {
  if (typeof val !== 'string' || !val.trim()) return '';
  const raw = val.trim();

  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;

  if (/^adiophile-media:/i.test(raw)) {
    const cleaned = raw.replace(/\\/g, '/');
    try {
      const parsed = new URL(cleaned);
      const paramPath = parsed.searchParams.get('path');
      if (paramPath) {
        return `adiophile-media://local${encodeNormalizedPath(paramPath)}`;
      }
      const hostPrefix = parsed.hostname && parsed.hostname !== 'local' && parsed.hostname !== '.'
        ? (/^[a-zA-Z]:$/.test(parsed.hostname) ? `/${parsed.hostname}/` : `/${parsed.hostname}/`)
        : '/';
      const combined = `${hostPrefix}${(parsed.pathname || '/').replace(/^\/+/, '')}`;
      return `adiophile-media://local${encodeNormalizedPath(combined)}`;
    } catch (_) {
      return cleaned;
    }
  }

  if (/^file:\/\//i.test(raw)) {
    const fixed = raw.replace(/\\/g, '/').replace(/^file:\/+/i, 'file:///');
    try {
      const u = new URL(fixed);
      const decodedPath = decodeURIComponent(u.pathname || '/');
      return `adiophile-media://local${encodeNormalizedPath(decodedPath)}`;
    } catch (_) {
      const stripped = fixed.replace(/^file:\/+/i, '/');
      return `adiophile-media://local${encodeNormalizedPath(stripped)}`;
    }
  }

  const normalized = raw.replace(/\\/g, '/');
  if (/^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/')) {
    return `adiophile-media://local${encodeNormalizedPath(normalized)}`;
  }
  return isAudio ? encodeNormalizedPath(normalized).replace(/^\/+/, '') : '';
}

export const resolveMediaImageSrc = (cover) => resolveMediaSrc(cover, false);
const resolveAudioSrc = (trackOrUrl) => {
  if (!trackOrUrl) return '';
  if (typeof trackOrUrl === 'string') return resolveMediaSrc(trackOrUrl, true);
  return resolveMediaSrc(trackOrUrl.fileUrl || trackOrUrl.filePath || '', true);
};

function toMediaSessionArtworkSrc(cover) {
  const resolved = resolveMediaImageSrc(cover);
  if (!resolved || /^file:\/\//i.test(resolved)) return null;
  if (/^data:/i.test(resolved) && resolved.length >= 32768) return null;
  return /^https?:|^blob:|^data:|^adiophile-media:/i.test(resolved) ? resolved : null;
}
function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}
const normalizeRepeatMode = (mode) => (mode === 'one' || mode === 'all' || mode === 'off' ? mode : typeof mode === 'boolean' && mode ? 'all' : 'off');
export function getRepeatMode() { return (state.repeatMode = normalizeRepeatMode(state.repeatMode ?? state.repeat)); }
export function setRepeatMode(mode, { syncUi = true } = {}) {
  const normalized = normalizeRepeatMode(mode);
  state.repeatMode = normalized; state.repeat = normalized !== 'off';
  if (state.shuffle) syncShuffleCycleState({ refillIfEmpty: normalized === 'all' });
  schedulePersist(300, false); if (syncUi) notify();
}
export function cycleRepeatMode({ syncUi = true } = {}) {
  const next = getRepeatMode() === 'off' ? 'all' : getRepeatMode() === 'all' ? 'one' : 'off';
  setRepeatMode(next, { syncUi }); return next;
}
export function getNavigationPool() {
  const poolSource = allKnownTracks(), validIds = new Set(poolSource.map((t) => t.id));
  if (Array.isArray(state.activeContextTrackIds) && state.activeContextTrackIds.length > 0) {
    const map = new Map(poolSource.map((t) => [t.id, t]));
    const scoped = state.activeContextTrackIds.filter((id) => validIds.has(id)).map((id) => map.get(id)).filter(Boolean);
    if (scoped.length > 0) return scoped;
  }
  return state.tracks.length ? state.tracks : poolSource;
}
function resetShuffleCycle(excludeCurrent = true, currentId = state.currentTrackId) {
  const validIds = getNavigationPool().map((t) => t.id);
  shufflePlayedInCycle = new Set();
  if (excludeCurrent && currentId && validIds.includes(currentId)) shufflePlayedInCycle.add(currentId);
  return (state.shuffledOrder = shuffleArray(validIds.filter((id) => !shufflePlayedInCycle.has(id))));
}
function syncShuffleCycleState({ refillIfEmpty = false, currentId = state.currentTrackId } = {}) {
  const validIds = getNavigationPool().map((t) => t.id), validSet = new Set(validIds), nextPlayed = new Set();
  for (const id of shufflePlayedInCycle) if (validSet.has(id)) nextPlayed.add(id);
  if (currentId && validSet.has(currentId)) nextPlayed.add(currentId);
  const seenOrder = new Set(), cleanedOrder = [];
  for (const id of state.shuffledOrder || []) if (validSet.has(id) && !nextPlayed.has(id) && !seenOrder.has(id)) { seenOrder.add(id); cleanedOrder.push(id); }
  let mergedOrder = [...cleanedOrder, ...shuffleArray(validIds.filter((id) => !nextPlayed.has(id) && !seenOrder.has(id)))];
  if (mergedOrder.length === 0 && refillIfEmpty && validIds.length > 0) {
    nextPlayed.clear();
    if (currentId && validSet.has(currentId) && validIds.length > 1) nextPlayed.add(currentId);
    mergedOrder = shuffleArray(validIds.filter((id) => !nextPlayed.has(id)));
  }
  shufflePlayedInCycle = nextPlayed; return (state.shuffledOrder = mergedOrder);
}
export function rebuildShuffleOrder(excludeCurrent = true, currentId = state.currentTrackId) { resetShuffleCycle(excludeCurrent, currentId); clearPreloadState(); preloadNextTrack(); }
export function setShuffleEnabled(enabled, { syncUi = true } = {}) {
  state.shuffle = Boolean(enabled);
  if (state.shuffle) rebuildShuffleOrder(true, state.currentTrackId);
  else { state.shuffledOrder = []; shufflePlayedInCycle.clear(); clearPreloadState(); preloadNextTrack(); }
  schedulePersist(300, false); if (syncUi) notify();
}
export function setPlaybackContext(trackIds = [], { preserveShuffle = true, currentId = state.currentTrackId } = {}) {
  const validSet = new Set(allKnownTracks().map((t) => t.id));
  state.activeContextTrackIds = Array.isArray(trackIds) ? trackIds.filter((id, idx, arr) => validSet.has(id) && arr.indexOf(id) === idx) : [];
  if (state.shuffle && preserveShuffle) rebuildShuffleOrder(true, currentId);
  else { state.shuffledOrder = []; shufflePlayedInCycle.clear(); clearPreloadState(); preloadNextTrack(); }
}
export function clearPlaybackContext() { state.activeContextTrackIds = []; state.shuffledOrder = []; shufflePlayedInCycle.clear(); clearPreloadState(); preloadNextTrack(); }
function recordHistory(trackId) {
  if (!trackId || playbackHistory[playbackHistory.length - 1] === trackId) return;
  playbackHistory.push(trackId); if (playbackHistory.length > MAX_HISTORY_SIZE) playbackHistory.shift();
}
function popPreviousHistoryTrackId(poolSet) {
  while (playbackHistory.length > 0) { const id = playbackHistory.pop(); if (id && id !== state.currentTrackId && poolSet.has(id) && findTrackById(id)) return id; }
  return null;
}
const isSelectableCandidate = (trackId, explicitSet) => Boolean(trackId) && !explicitSet.has(trackId) && !failedTrackIdsThisPass.has(trackId);
let contextAnchorId = null;
const anchorIndexIn = (ids) => { const a = contextAnchorId ? ids.indexOf(contextAnchorId) : -1; return a >= 0 ? a : ids.indexOf(state.currentTrackId); };
export function getUpcomingPlan() {
  const trackById = new Map(allKnownTracks().map((t) => [t.id, t])), repeatMode = getRepeatMode();
  const explicit = (state.queue || []).map((id, queueIndex) => ({ id, queueIndex, source: 'queued', track: trackById.get(id) || null })).filter((item) => Boolean(item.track));
  const explicitSet = new Set(explicit.map((item) => item.id)), poolIds = getNavigationPool().map((t) => t.id);
  let contextUpcomingIds = [];
  if (state.shuffle) contextUpcomingIds = syncShuffleCycleState({ refillIfEmpty: repeatMode === 'all' }).filter((id) => isSelectableCandidate(id, explicitSet));
  else if (poolIds.length > 0) {
    const curIdx = anchorIndexIn(poolIds);
    if (curIdx >= 0) {
      for (let i = curIdx + 1; i < poolIds.length; i++) if (poolIds[i] !== state.currentTrackId && isSelectableCandidate(poolIds[i], explicitSet)) contextUpcomingIds.push(poolIds[i]);
      if (repeatMode === 'all') for (let i = 0; i <= curIdx; i++) if (poolIds[i] !== state.currentTrackId && isSelectableCandidate(poolIds[i], explicitSet)) contextUpcomingIds.push(poolIds[i]);
    } else contextUpcomingIds = poolIds.filter((id) => isSelectableCandidate(id, explicitSet));
  }
  return { explicit, upcoming: contextUpcomingIds.map((id, idx) => ({ id, contextIndex: idx, source: state.shuffle ? 'shuffle' : 'context', track: trackById.get(id) })) };
}
function runDeferredPersist(includeTracks) {
  const exec = () => {
    const label = includeTracks ? 'persistState:full' : 'persistState:light';
    perfMark(label);
    try { (!includeTracks ? persistPlaybackState() : persistAdiophileState({ includeTracks: true })); perfMeasure('PERSIST', label, { tracks: includeTracks ? state.tracks.length : 0 }); }
    catch (err) { perfLog('PERSIST_ERR', err?.message || 'persist failed'); }
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(exec, { timeout: 1500 }); else setTimeout(exec, 0);
}
function schedulePersist(delayMs = 900, includeTracks = false) {
  pendingIncludeTracks = pendingIncludeTracks || Boolean(includeTracks);
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => { const inc = pendingIncludeTracks; pendingIncludeTracks = false; persistTimer = null; runDeferredPersist(inc); }, delayMs);
}
function clearPreloadState() { preloadedTrackId = null; preloadedSrc = ''; try { preloadAudioEl.pause(); preloadAudioEl.removeAttribute('src'); } catch (_) {} }
export function preloadNextTrack() {
  const { explicit, upcoming } = getUpcomingPlan(), upcomingTrack = explicit[0]?.track || upcoming[0]?.track || null, resolvedUpcomingSrc = resolveAudioSrc(upcomingTrack);
  if (!upcomingTrack || !resolvedUpcomingSrc || upcomingTrack.id === state.currentTrackId) return;
  if (preloadedTrackId === upcomingTrack.id && preloadedSrc === resolvedUpcomingSrc) return;
  preloadedTrackId = upcomingTrack.id; preloadedSrc = resolvedUpcomingSrc; preloadAudioEl.src = resolvedUpcomingSrc; preloadAudioEl.load();
}
function resetPlayCountTracking(trackId) { countedPlayForTrackId = null; accumulatedListenedSec = 0; lastListenSampleTime = trackId && !audioEl.paused && !audioEl.ended ? audioEl.currentTime || 0 : null; }
function maybeCommitPlayCount(track) {
  if (!track || countedPlayForTrackId === track.id) return;
  const duration = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : track.duration || 0;
  if (accumulatedListenedSec >= (duration > 0 ? Math.min(30, duration * 0.5) : 30)) {
    countedPlayForTrackId = track.id; track.plays = (track.plays || 0) + 1; track.lastPlayed = Date.now();
    if (!track.isExternal) schedulePersist(600, true);
  }
}
function recordListenedProgress() {
  const track = getCurrentTrack();
  if (!track || !state.isPlaying || audioEl.paused || audioEl.ended) { lastListenSampleTime = null; return; }
  const nowPos = Math.max(0, audioEl.currentTime || 0);
  if (typeof lastListenSampleTime === 'number' && Number.isFinite(lastListenSampleTime)) { const delta = nowPos - lastListenSampleTime; if (delta > 0 && delta <= 5) { accumulatedListenedSec += delta; maybeCommitPlayCount(track); } }
  lastListenSampleTime = nowPos;
}
function applyPlaybackSpeed(el, speed) {
  const targetRate = Number.isFinite(Number(speed)) && Number(speed) > 0 ? Number(speed) : 1;
  pendingPlaybackRate = targetRate; try { el.defaultPlaybackRate = targetRate; el.playbackRate = targetRate; } catch (_) {}
}
function loadAudioSource(resolvedSrc, { seekSeconds = null, speed = state.playbackSpeed, trackId = null } = {}) {
  const loadId = ++activeLoadId; activeLoadTrackId = trackId;
  const srcChanged = currentLoadedSrc !== resolvedSrc;
  pendingSeekSeconds = typeof seekSeconds === 'number' && Number.isFinite(seekSeconds) ? Math.max(0, seekSeconds) : null;
  if (srcChanged) { currentLoadedSrc = resolvedSrc; audioEl.src = resolvedSrc; audioEl.load(); }
  applyPlaybackSpeed(audioEl, speed);
  if (!srcChanged && pendingSeekSeconds !== null) {
    const dur = audioEl.duration;
    if (Number.isFinite(dur) && dur > 0) { const clamped = Math.max(0, Math.min(dur, pendingSeekSeconds)); pendingSeekSeconds = null; try { audioEl.currentTime = clamped; } catch (_) {} state.currentTime = clamped; }
    else if (audioEl.readyState >= 1) { const target = pendingSeekSeconds; pendingSeekSeconds = null; try { audioEl.currentTime = target; } catch (_) {} state.currentTime = target; }
  }
  return loadId;
}
function syncMediaSessionPositionState() {
  if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
  const track = getCurrentTrack(), duration = track && Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : track?.duration || 0;
  if (!(duration > 0)) return;
  try { navigator.mediaSession.setPositionState({ duration, playbackRate: state.isPlaying ? audioEl.playbackRate || state.playbackSpeed || 1 : 0, position: Math.max(0, Math.min(duration, audioEl.currentTime || 0)) }); } catch (_) {}
}
function setPlaybackError(message, trackId = null) {
  state.lastPlaybackError = message || 'Unable to play audio track.'; state.playbackErrorTrackId = trackId; state.isPlaying = false;
  stopSmoothProgressLoop(); try { audioEl.pause(); } catch (_) {} syncActiveTrackUI(); syncMediaSession(getCurrentTrack()); notify();
}
function clearPlaybackError() { if (state.lastPlaybackError || state.playbackErrorTrackId) { state.lastPlaybackError = null; state.playbackErrorTrackId = null; } }
export function syncActiveTrackUI() {
  perfMark('syncActiveTrackUI');
  try { document.body.classList.toggle('is-audio-playing', Boolean(state.isPlaying)); } catch (_) {}
  const track = getCurrentTrack();
  document.querySelectorAll('.track-item.active[data-track-id]').forEach((el) => { if (!track || el.dataset.trackId !== track.id) el.classList.remove('active'); });
  if (track) {
    const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(track.id) : track.id.replace(/"/g, '\\"');
    document.querySelector(`.track-item[data-track-id="${escapedId}"]`)?.classList.add('active');
  }
  const dockTitle = document.querySelector('.dock-title'); if (dockTitle) dockTitle.textContent = track ? track.title : 'No Track Selected';
  const dockArtist = document.querySelector('.dock-artist'); if (dockArtist) dockArtist.textContent = track ? `${track.artist || 'Unknown Artist'}${track.album ? ` · ${track.album}` : ''}` : 'Select a music folder in Settings';
  const dockCover = document.querySelector('.dock-cover');
  if (dockCover) { const safeCover = resolveMediaImageSrc(track?.cover); if (safeCover) { dockCover.src = safeCover; dockCover.style.visibility = 'visible'; } else { dockCover.removeAttribute('src'); dockCover.style.visibility = 'hidden'; } }
  document.querySelectorAll('.play-disc').forEach((btn) => { btn.replaceChildren(state.isPlaying ? createIcon('pause', { size: 16, strokeWidth: 2 }) : createIcon('play', { size: 16, fill: 'currentColor', strokeWidth: 1.8 })); btn.title = state.isPlaying ? 'Pause' : 'Play'; });
  const waveTitle = document.querySelector('.wave-song-title'); if (waveTitle) waveTitle.textContent = track ? track.title : '';
  const waveArtist = document.querySelector('.wave-song-artist'); if (waveArtist) waveArtist.textContent = track ? track.artist || '' : '';
  syncProgressWidgets(true); perfMeasure('UI_PATCH', 'syncActiveTrackUI', { trackId: track?.id || null });
}
function syncMediaSession(track = getCurrentTrack()) {
  if (!('mediaSession' in navigator)) return;
  try {
    if (track) {
      const safeCover = toMediaSessionArtworkSrc(track.cover);
      navigator.mediaSession.metadata = new MediaMetadata({ title: track.title, artist: track.artist || '', album: track.album || '', artwork: safeCover ? [{ src: safeCover, sizes: '300x300' }] : [] });
    }
    navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
    if (!mediaSessionHandlersBound) { mediaSessionHandlersBound = true;
    navigator.mediaSession.setActionHandler('play', () => { if (!state.isPlaying) togglePlayback(); });
    navigator.mediaSession.setActionHandler('pause', () => { if (state.isPlaying) togglePlayback(); });
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack());
    navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
    navigator.mediaSession.setActionHandler('seekbackward', (d) => scrubBySeconds(-Math.abs(typeof d?.seekOffset === 'number' ? d.seekOffset : 10)));
    navigator.mediaSession.setActionHandler('seekforward', (d) => scrubBySeconds(Math.abs(typeof d?.seekOffset === 'number' ? d.seekOffset : 10)));
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      if (typeof d?.seekTime !== 'number' || !Number.isFinite(d.seekTime)) return;
      if (d.fastSeek && typeof audioEl.fastSeek === 'function') { try { audioEl.fastSeek(d.seekTime); state.currentTime = d.seekTime; syncProgressWidgets(true); syncMediaSessionPositionState(); return; } catch (_) {} }
      commitSeekSeconds(d.seekTime);
    });
    }
    syncMediaSessionPositionState();
  } catch (_) {}
}
function setSliderVisualProgress(slider, value, duration, containerSelector = null) {
  if (!slider) return;
  const safeMax = Number.isFinite(duration) && duration > 0 ? duration : 1, clamped = Math.max(0, Math.min(safeMax, Number.isFinite(value) ? value : 0));
  const pctStr = `${(duration > 0 ? Math.max(0, Math.min(100, (clamped / duration) * 100)) : 0).toFixed(3)}%`;
  if (slider.max !== String(safeMax)) slider.max = String(safeMax);
  if (slider.value !== String(clamped)) slider.value = String(clamped);
  slider.style.setProperty('--prog-pct', pctStr);
  if (containerSelector) slider.closest(containerSelector)?.style.setProperty('--prog-pct', pctStr);
}
function stopSmoothProgressLoop() { if (smoothLoopRafId !== null) { cancelAnimationFrame(smoothLoopRafId); smoothLoopRafId = null; } }
function stepSmoothProgressLoop() {
  smoothLoopRafId = null;
  if (isScrubbingSeek || audioEl.paused || audioEl.ended) return;
  state.currentTime = audioEl.currentTime || 0; recordListenedProgress(); applyProgressWidgetsNow();
  smoothLoopRafId = requestAnimationFrame(stepSmoothProgressLoop);
}
function syncSmoothProgressLoop() { stopSmoothProgressLoop(); if (!isScrubbingSeek && !audioEl.paused && !audioEl.ended) smoothLoopRafId = requestAnimationFrame(stepSmoothProgressLoop); }
export function setScrubbingState(scrubbing, previewSeconds = null) {
  isScrubbingSeek = Boolean(scrubbing); if (isScrubbingSeek) stopSmoothProgressLoop();
  if (typeof previewSeconds === 'number' && Number.isFinite(previewSeconds)) {
    const track = getCurrentTrack(), duration = track && Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : track?.duration || 0;
    setSliderVisualProgress(document.getElementById('dock-scrub'), previewSeconds, duration, '.dock-player');
    setSliderVisualProgress(document.getElementById('wave-seek'), previewSeconds, duration, '.wave-screen');
    const dockElapsedP = document.getElementById('dock-elapsed'); if (dockElapsedP) dockElapsedP.textContent = formatClock(previewSeconds);
    const waveElapsed = document.getElementById('wave-elapsed'); if (waveElapsed) waveElapsed.textContent = formatClock(previewSeconds);
    const waveTotal = document.getElementById('wave-total'); if (waveTotal) waveTotal.textContent = formatClock(duration);
  }
  if (!isScrubbingSeek) { lastListenSampleTime = audioEl.currentTime || 0; syncSmoothProgressLoop(); }
}
export function commitSeekSeconds(targetSeconds) {
  const track = getCurrentTrack(), resolvedSrc = resolveAudioSrc(track);
  if (!track || !resolvedSrc) return;
  const duration = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : track.duration || 0, clamped = Math.max(0, Math.min(duration || targetSeconds, Number(targetSeconds) || 0));
  if (seekRafId) cancelAnimationFrame(seekRafId);
  seekRafId = requestAnimationFrame(() => {
    seekRafId = null;
    if (currentLoadedSrc !== resolvedSrc) loadAudioSource(resolvedSrc, { seekSeconds: clamped, speed: state.playbackSpeed, trackId: track.id });
    else if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) { try { audioEl.currentTime = clamped; } catch (_) {} }
    else pendingSeekSeconds = clamped;
    state.currentTime = clamped; lastListenSampleTime = clamped; isScrubbingSeek = false;
    syncProgressWidgets(true); syncMediaSessionPositionState(); syncSmoothProgressLoop(); schedulePersist(400, false);
  });
}
function applyProgressWidgetsNow() {
  if (isScrubbingSeek) return;
  const track = getCurrentTrack(), duration = track && Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : track?.duration || 0, current = track ? (pendingSeekSeconds ?? audioEl.currentTime) || 0 : 0, roundedSec = Math.floor(current);
  setSliderVisualProgress(document.getElementById('dock-scrub'), current, duration, '.dock-player');
  setSliderVisualProgress(document.getElementById('wave-seek'), current, duration, '.wave-screen');
  const dockElapsed = document.getElementById('dock-elapsed'); if (dockElapsed && dockElapsed.dataset.sec !== String(roundedSec)) { dockElapsed.dataset.sec = String(roundedSec); dockElapsed.textContent = formatClock(current); }
  const dockTotal = document.getElementById('dock-total'); if (dockTotal && dockTotal.dataset.sec !== String(Math.floor(duration))) { dockTotal.dataset.sec = String(Math.floor(duration)); dockTotal.textContent = formatClock(duration); }
  const waveElapsed = document.getElementById('wave-elapsed'); if (waveElapsed && waveElapsed.dataset.sec !== String(roundedSec)) { waveElapsed.dataset.sec = String(roundedSec); waveElapsed.textContent = formatClock(current); }
  const waveTotal = document.getElementById('wave-total'); if (waveTotal && waveTotal.dataset.sec !== String(Math.floor(duration))) { waveTotal.dataset.sec = String(Math.floor(duration)); waveTotal.textContent = formatClock(duration); }
  const remSec = Math.max(0, Math.ceil(duration - current)), waveRemaining = document.getElementById('wave-remaining');
  if (waveRemaining && duration > 0 && waveRemaining.dataset.sec !== String(remSec)) { waveRemaining.dataset.sec = String(remSec); waveRemaining.textContent = `-${formatClock(Math.max(0, duration - current))} left`; }
  if (duration > 0 && duration - current <= 12 && track && preloadTriggerTrackId !== track.id) { preloadTriggerTrackId = track.id; preloadNextTrack(); } // once per track, not once per frame
}
export function syncProgressWidgets(force = false) {
  if (isScrubbingSeek && !force) return;
  if (force) { if (progressRafId) { cancelAnimationFrame(progressRafId); progressRafId = null; } applyProgressWidgetsNow(); return; }
  if (progressRafId) return;
  progressRafId = requestAnimationFrame(() => { progressRafId = null; applyProgressWidgetsNow(); });
}
const poolSizeExceedsOne = () => getNavigationPool().length > 1 || (Array.isArray(state.queue) && state.queue.length > 0);
function handlePlaybackFailure(reason, track, seq, loadId, { autoSkip = true } = {}) {
  if (seq !== activePlaySeq || (loadId !== null && loadId !== activeLoadId)) return;
  activeLoadId += 1; currentLoadedSrc = ''; pendingSeekSeconds = null;
  if (track?.id) failedTrackIdsThisPass.add(track.id);
  const msg = reason || 'Playback error'; perfLog('PLAY_ERR', msg, { seq, loadId, trackId: track?.id || null });
  consecutiveSkipCount += 1;
  showError(`${autoSkip && poolSizeExceedsOne() ? 'Skipped' : "Can't play"} "${track?.title || 'track'}": ${msg}`);
  if (autoSkip && consecutiveSkipCount <= MAX_CONSECUTIVE_SKIPS && poolSizeExceedsOne()) { nextTrack({ isAutoSkip: true, fallbackError: msg }); return; }
  const stoppedAfterSkips = consecutiveSkipCount > MAX_CONSECUTIVE_SKIPS; consecutiveSkipCount = 0; failedTrackIdsThisPass.clear();
  setPlaybackError(autoSkip && stoppedAfterSkips && poolSizeExceedsOne() ? `Stopped after ${MAX_CONSECUTIVE_SKIPS} consecutive playback failures: ${msg}` : msg, track?.id || null);
}
function runAudioPlay(track, seq, loadId, { startSec = 0, label = null, autoSkipOnFail = true } = {}) {
  const playPromise = audioEl.play();
  if (!playPromise || typeof playPromise.then !== 'function') {
    if (label) perfClearOp(label);
    if (seq === activePlaySeq && loadId === activeLoadId) {
      state.isPlaying = !audioEl.paused; applyPlaybackSpeed(audioEl, state.playbackSpeed); lastListenSampleTime = audioEl.currentTime || startSec;
      syncActiveTrackUI(); syncMediaSession(track); preloadNextTrack(); syncSmoothProgressLoop(); notify();
    }
    return;
  }
  playPromise.then(() => {
    if (seq !== activePlaySeq || loadId !== activeLoadId) { if (label) perfClearOp(label); return; }
    consecutiveSkipCount = 0; failedTrackIdsThisPass.clear(); clearPlaybackError();
    state.isPlaying = true; applyPlaybackSpeed(audioEl, state.playbackSpeed); lastListenSampleTime = audioEl.currentTime || startSec;
    if (label) perfMeasure('PLAY_PROMISE', label, { seq, title: track.title });
    syncActiveTrackUI(); syncMediaSession(track); preloadNextTrack(); syncSmoothProgressLoop(); notify();
  }).catch((err) => {
    if (label) perfClearOp(label);
    if (seq !== activePlaySeq || loadId !== activeLoadId || err?.name === 'AbortError') return;
    handlePlaybackFailure(err?.message || 'Playback start failed', track, seq, loadId, { autoSkip: autoSkipOnFail });
  });
}
export function playTrackById(trackId, toggleIfCurrent = true, contextTrackIds = null, options = {}) {
  const { isAutoSkip = false, restoreTime = null, recordHistory: shouldRecordHistory = true, previousTrackIdOverride = undefined, fromQueue = false } = options;
  if (!isAutoSkip) { consecutiveSkipCount = 0; failedTrackIdsThisPass.clear(); }
  clearPlaybackError();
  const track = findTrackById(trackId), resolvedSrc = resolveAudioSrc(track);
  if (!track || !resolvedSrc) {
    perfLog('PLAY_SKIP', 'Missing track or fileUrl', { trackId, fileUrl: track?.fileUrl, filePath: track?.filePath });
    if (trackId) state.currentTrackId = trackId;
    if (isAutoSkip) handlePlaybackFailure('Track source is unavailable.', { id: trackId || null }, ++activePlaySeq, null, { autoSkip: true });
    else setPlaybackError('Track source is unavailable.', trackId || null);
    return;
  }
  if (state.currentTrackId === track.id && toggleIfCurrent) {
    if (Array.isArray(contextTrackIds) && contextTrackIds.length > 0) setPlaybackContext(contextTrackIds, { preserveShuffle: true, currentId: track.id });
    togglePlayback(); return;
  }
  if (lastPlayLabel) perfClearOp(lastPlayLabel);
  const seq = ++activePlaySeq, label = `playSeq_${seq}`; lastPlayLabel = label; perfMark(label, { title: track.title, trackId: track.id });
  const prevId = previousTrackIdOverride !== undefined ? previousTrackIdOverride : state.currentTrackId;
  if (shouldRecordHistory && !isAutoSkip && prevId && prevId !== track.id) recordHistory(prevId);
  const startSec = typeof restoreTime === 'number' && Number.isFinite(restoreTime) && restoreTime > 0 ? restoreTime : 0;
  if (!fromQueue || !contextAnchorId) contextAnchorId = track.id;
  state.currentTrackId = track.id; state.currentTime = startSec; preloadTriggerTrackId = null; transitionFiredFor = null; if (pendingFade > 0) { fadeInStart = Date.now(); fadeInDur = pendingFade; pendingFade = 0; } else fadeInDur = 0; isScrubbingSeek = false; stopSmoothProgressLoop(); resetPlayCountTracking(track.id);
  if (Array.isArray(contextTrackIds) && contextTrackIds.length > 0) setPlaybackContext(contextTrackIds, { preserveShuffle: true, currentId: track.id });
  else if (state.shuffle) { shufflePlayedInCycle.add(track.id); state.shuffledOrder = (state.shuffledOrder || []).filter((id) => id !== track.id); syncShuffleCycleState({ refillIfEmpty: false, currentId: track.id }); }
  try { audioEl.pause(); } catch (_) {}
  const loadId = loadAudioSource(resolvedSrc, { seekSeconds: startSec, speed: state.playbackSpeed, trackId: track.id });
  applyVolume(); syncActiveTrackUI(); notify();
  runAudioPlay(track, seq, loadId, { startSec, label, autoSkipOnFail: true });
  if (!track.isExternal) schedulePersist(900, false);
}
export function playCollectionTracks(trackIds = [], shuffle = false, startTrackId = null) {
  const validIds = Array.isArray(trackIds) ? trackIds.filter((id) => Boolean(findTrackById(id))) : [];
  if (!validIds.length) return;
  const priorTrackId = state.currentTrackId; consecutiveSkipCount = 0; failedTrackIdsThisPass.clear(); clearPlaybackError();
  state.activeContextTrackIds = validIds; state.shuffle = Boolean(shuffle);
  const chosenId = startTrackId && validIds.includes(startTrackId) ? startTrackId : shuffle ? validIds[Math.floor(Math.random() * validIds.length)] : validIds[0];
  if (state.shuffle) { shufflePlayedInCycle = new Set([chosenId]); state.shuffledOrder = shuffleArray(validIds.filter((id) => id !== chosenId)); }
  else { state.shuffledOrder = []; shufflePlayedInCycle.clear(); }
  playTrackById(chosenId, false, validIds, { recordHistory: true, previousTrackIdOverride: priorTrackId });
}
export const enqueueTrackId = (trackId) => appendTrackToQueue(trackId);
let qToast = { n: 0, title: '', t: null };
function queueAddedToast(title) {
  qToast.n++; qToast.title = title; if (qToast.t) clearTimeout(qToast.t);
  qToast.t = setTimeout(() => { const { n, title: tt } = qToast; qToast = { n: 0, title: '', t: null }; showToast(n === 1 ? `Added to queue: ${tt}` : `Added ${n} tracks to queue`, { duration: 2200 }); }, 300);
}
export function queueTrackNext(trackId) {
  if (!trackId) return;
  state.queue = [trackId, ...(state.queue || []).filter((id) => id !== trackId)];
  state.shuffledOrder = (state.shuffledOrder || []).filter((id) => id !== trackId);
  clearPreloadState(); preloadNextTrack(); schedulePersist(400, false); notify();
  showToast(`Playing next: ${findTrackById(trackId)?.title || 'track'}`, { duration: 2200 });
}
export function appendTrackToQueue(trackId) {
  if (!trackId) return;
  state.queue = [...(state.queue || []), trackId];
  state.shuffledOrder = (state.shuffledOrder || []).filter((id) => id !== trackId);
  preloadNextTrack(); schedulePersist(400, false); notify();
  queueAddedToast(findTrackById(trackId)?.title || 'track');
}
function updateQueueAndPreload(nextQueue, persist = true) { state.queue = nextQueue; clearPreloadState(); preloadNextTrack(); if (persist) schedulePersist(400, false); notify(); }
export function moveQueueItem(index, delta) {
  const queue = state.queue || [], target = index + delta;
  if (index < 0 || index >= queue.length || target < 0 || target >= queue.length) return;
  const copy = [...queue], [item] = copy.splice(index, 1); copy.splice(target, 0, item); updateQueueAndPreload(copy);
}
export function removeQueueItem(index) { const queue = state.queue || []; if (index < 0 || index >= queue.length) return; updateQueueAndPreload(queue.filter((_, idx) => idx !== index)); }
export function playQueuedTrackAt(index) {
  const queue = state.queue || []; if (index < 0 || index >= queue.length) return;
  const copy = [...queue], [targetId] = copy.splice(index, 1); state.queue = copy; clearPreloadState(); schedulePersist(400, false);
  if (targetId && findTrackById(targetId)) playTrackById(targetId, false, null, { fromQueue: true }); else { preloadNextTrack(); notify(); }
}
export const clearQueue = ({ silent = false } = {}) => {
  const prev = Array.isArray(state.queue) ? [...state.queue] : [];
  state.queue = []; clearPreloadState(); schedulePersist(400, false); notify();
  if (!silent && prev.length) showUndoToast(`Cleared ${prev.length} queued ${prev.length === 1 ? 'track' : 'tracks'}`, () => { state.queue = [...prev, ...(state.queue || [])]; preloadNextTrack(); schedulePersist(400, false); notify(); });
};
export const toggleQueueDrawer = () => { state.queueDrawerOpen = !state.queueDrawerOpen; notify(); };
export function setQueueDrawerOpen(open) { const next = Boolean(open); if (state.queueDrawerOpen !== next) { state.queueDrawerOpen = next; notify(); } }
export function togglePlayback() {
  const track = getCurrentTrack(), resolvedSrc = resolveAudioSrc(track);
  if (!track || !resolvedSrc) return;
  clearPlaybackError(); applyVolume();
  const isRestoringUnloaded = currentLoadedSrc !== resolvedSrc, restorePos = isRestoringUnloaded && typeof state.currentTime === 'number' && state.currentTime > 0 ? state.currentTime : null;
  let loadId = activeLoadId;
  if (isRestoringUnloaded) { resetPlayCountTracking(track.id); loadId = loadAudioSource(resolvedSrc, { seekSeconds: restorePos, speed: state.playbackSpeed, trackId: track.id }); }
  else applyPlaybackSpeed(audioEl, state.playbackSpeed);
  if (audioEl.paused) runAudioPlay(track, ++activePlaySeq, loadId, { startSec: restorePos || 0, autoSkipOnFail: false });
  else { recordListenedProgress(); audioEl.pause(); lastListenSampleTime = null; state.isPlaying = false; stopSmoothProgressLoop(); syncActiveTrackUI(); syncMediaSession(track); notify(); }
}
function consumeNextValidQueuedTrackId() {
  if (!Array.isArray(state.queue) || !state.queue.length) return null;
  const remaining = [...state.queue]; let chosenId = null;
  while (remaining.length > 0) { const id = remaining.shift(); if (id && findTrackById(id) && !failedTrackIdsThisPass.has(id)) { chosenId = id; break; } }
  state.queue = remaining; schedulePersist(400, false); return chosenId;
}
function stopAtListEnd({ isAutoSkip = false, fallbackError = null } = {}) {
  consecutiveSkipCount = 0; failedTrackIdsThisPass.clear(); try { audioEl.pause(); } catch (_) {}
  state.isPlaying = false; stopSmoothProgressLoop();
  if (isAutoSkip && fallbackError) { state.lastPlaybackError = fallbackError; state.playbackErrorTrackId = state.currentTrackId || null; }
  syncActiveTrackUI(); syncMediaSession(getCurrentTrack()); notify();
}
export function nextTrack(options = {}) {
  const { isAutoSkip = false, fallbackError = null } = options, repeatMode = getRepeatMode();
  const queuedId = consumeNextValidQueuedTrackId();
  if (queuedId) { clearPreloadState(); playTrackById(queuedId, false, null, { isAutoSkip, fallbackError, fromQueue: true }); return; }
  const pool = getNavigationPool(); if (!pool.length) return void stopAtListEnd({ isAutoSkip, fallbackError });
  if (state.shuffle) {
    const ordered = syncShuffleCycleState({ refillIfEmpty: repeatMode === 'all' }).filter((id) => id !== state.currentTrackId && !failedTrackIdsThisPass.has(id));
    if (ordered.length > 0) { const nextId = ordered.shift(); state.shuffledOrder = ordered; syncShuffleCycleState({ refillIfEmpty: false }); playTrackById(nextId, false, null, { isAutoSkip, fallbackError }); return; }
    if (repeatMode === 'all') {
      failedTrackIdsThisPass.clear(); shufflePlayedInCycle = new Set(state.currentTrackId ? [state.currentTrackId] : []);
      const refilled = shuffleArray(pool.map((t) => t.id).filter((id) => id !== state.currentTrackId)); state.shuffledOrder = refilled;
      playTrackById(refilled.shift() || state.currentTrackId || pool[0].id, false, null, { isAutoSkip, fallbackError }); return;
    }
    stopAtListEnd({ isAutoSkip, fallbackError }); return;
  }
  const safeIdx = Math.max(-1, anchorIndexIn(pool.map((t) => t.id)));
  for (let i = safeIdx + 1; i < pool.length; i++) if (pool[i].id !== state.currentTrackId && !failedTrackIdsThisPass.has(pool[i].id)) return void playTrackById(pool[i].id, false, null, { isAutoSkip, fallbackError });
  if (repeatMode === 'all') for (let i = 0; i <= safeIdx && i < pool.length; i++) if (!failedTrackIdsThisPass.has(pool[i].id)) return void playTrackById(pool[i].id, false, null, { isAutoSkip, fallbackError });
  stopAtListEnd({ isAutoSkip, fallbackError });
}
export function prevTrack() {
  const elapsed = currentLoadedSrc ? audioEl.currentTime || 0 : state.currentTime || 0;
  if (elapsed > 3) return void commitSeekSeconds(0);
  const pool = getNavigationPool(); if (!pool.length) return;
  const historyTargetId = popPreviousHistoryTrackId(new Set(pool.map((t) => t.id)));
  if (historyTargetId) return void playTrackById(historyTargetId, false, null, { recordHistory: false });
  if (state.shuffle) { const candidates = pool.map((t) => t.id).filter((id) => id !== state.currentTrackId); playTrackById(candidates.length > 0 ? candidates[Math.floor(Math.random() * candidates.length)] : pool[0].id, false, null, { recordHistory: false }); return; }
  const currentIdx = pool.findIndex((t) => t.id === state.currentTrackId);
  if (currentIdx > 0) playTrackById(pool[currentIdx - 1].id, false, null, { recordHistory: false });
  else if (getRepeatMode() === 'all') playTrackById(pool[pool.length - 1].id, false, null, { recordHistory: false });
  else commitSeekSeconds(0);
}
export function scrubBySeconds(deltaSec) {
  const track = getCurrentTrack(), resolvedSrc = resolveAudioSrc(track); if (!track || !resolvedSrc) return;
  const duration = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : track.duration || 0, baseTime = currentLoadedSrc === resolvedSrc ? audioEl.currentTime || 0 : state.currentTime || 0;
  commitSeekSeconds(Math.max(0, Math.min(duration || Infinity, baseTime + deltaSec)));
}
export function toggleTrackFavorite(trackId, event) {
  if (event) event.stopPropagation();
  const track = findTrackById(trackId); if (!track) return;
  track.favorite = !track.favorite; if (!track.isExternal) schedulePersist(500, true);
  showToast(track.favorite ? 'Added to favorites' : 'Removed from favorites', { duration: 1500 });
  const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(trackId) : trackId.replace(/"/g, '\\"');
  const favBtn = document.querySelector(`.track-item[data-track-id="${escapedId}"] .fav-toggle`), favPath = favBtn?.querySelector('path');
  if (favPath) {
    favPath.setAttribute('fill', track.favorite ? '#c62828' : 'none'); favBtn.classList.toggle('is-fav', Boolean(track.favorite));
    favBtn.title = track.favorite ? 'Remove from favorites' : 'Add to favorites'; favBtn.setAttribute('aria-pressed', String(Boolean(track.favorite))); return;
  }
  notify();
}
const onLoadStart = () => { stopSmoothProgressLoop(); perfLog('AUDIO_EVT', 'loadstart', { seq: activePlaySeq, loadId: activeLoadId, src: currentLoadedSrc }); };
function onLoadedMetadata() {
  const track = findTrackById(activeLoadTrackId) || getCurrentTrack();
  if (pendingPlaybackRate !== null) { try { audioEl.defaultPlaybackRate = pendingPlaybackRate; audioEl.playbackRate = pendingPlaybackRate; } catch (_) {} }
  let durationUpdated = false;
  if (track && Number.isFinite(audioEl.duration) && audioEl.duration > 0) { const rounded = Math.round(audioEl.duration); if (track.duration !== rounded) { track.duration = rounded; track.durationFormatted = formatClock(track.duration); durationUpdated = true; } }
  if (pendingSeekSeconds !== null) { const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : null, target = dur !== null ? Math.max(0, Math.min(dur, pendingSeekSeconds)) : Math.max(0, pendingSeekSeconds); pendingSeekSeconds = null; try { audioEl.currentTime = target; } catch (_) {} state.currentTime = target; lastListenSampleTime = target; }
  if (durationUpdated && track && !track.isExternal) schedulePersist(800, true);
  syncProgressWidgets(true); syncMediaSessionPositionState();
}
const onCanPlay = () => perfLog('AUDIO_EVT', 'canplay', { seq: activePlaySeq, loadId: activeLoadId, readyState: audioEl.readyState });
function onPlaying() { scheduleTransitionCheck(); state.isPlaying = true; clearPlaybackError(); applyPlaybackSpeed(audioEl, state.playbackSpeed); if (lastListenSampleTime === null) lastListenSampleTime = audioEl.currentTime || 0; syncActiveTrackUI(); syncMediaSession(getCurrentTrack()); preloadNextTrack(); syncSmoothProgressLoop(); }
function onPause() { stopSmoothProgressLoop(); recordListenedProgress(); lastListenSampleTime = null; if (!audioEl.ended) { state.isPlaying = false; syncActiveTrackUI(); syncMediaSession(getCurrentTrack()); } }
function onWaiting() { stopSmoothProgressLoop(); recordListenedProgress(); lastListenSampleTime = null; }
function onError() {
  stopSmoothProgressLoop(); lastListenSampleTime = null;
  const sameSrc = (a, b) => { if (a === b) return true; try { return new URL(a).href === new URL(b).href; } catch (_) { return false; } };
  if (!currentLoadedSrc || (audioEl.currentSrc && !sameSrc(audioEl.currentSrc, currentLoadedSrc))) return;
  const targetTrack = findTrackById(activeLoadTrackId) || getCurrentTrack(), code = audioEl.error?.code || null;
  const errorMap = { 1: 'Playback aborted by user', 2: 'Network error while fetching audio', 3: 'Audio decoding failed', 4: 'Audio source not supported' };
  handlePlaybackFailure(audioEl.error?.message || errorMap[code] || 'Unknown media error', targetTrack, activePlaySeq, activeLoadId, { autoSkip: true });
}
function onTimeUpdate() { if (isScrubbingSeek) return; state.currentTime = audioEl.currentTime || 0; recordListenedProgress(); if (smoothLoopRafId === null) syncProgressWidgets(); syncMediaSessionPositionState(); }
function onEnded() {
  stopSmoothProgressLoop(); recordListenedProgress();
  const finishedTrack = getCurrentTrack();
  if (finishedTrack && countedPlayForTrackId !== finishedTrack.id) { const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : finishedTrack.duration || 0; if (accumulatedListenedSec >= Math.min(30, dur * 0.5)) maybeCommitPlayCount(finishedTrack); }
  lastListenSampleTime = null;
  if (getRepeatMode() === 'one') {
    resetPlayCountTracking(finishedTrack?.id || null); audioEl.currentTime = 0; state.currentTime = 0; applyPlaybackSpeed(audioEl, state.playbackSpeed);
    const loadId = activeLoadId, p = audioEl.play();
    if (p && typeof p.catch === 'function') p.catch((err) => { if (err?.name !== 'AbortError') handlePlaybackFailure(err?.message || 'Repeat replay failed', finishedTrack, activePlaySeq, loadId, { autoSkip: true }); });
    return;
  }
  state.isPlaying = false; syncMediaSession(finishedTrack); nextTrack({ isAutoSkip: false });
}
const AUDIO_EVENTS = [['loadstart', onLoadStart], ['loadedmetadata', onLoadedMetadata], ['canplay', onCanPlay], ['playing', onPlaying], ['pause', onPause], ['waiting', onWaiting], ['error', onError], ['timeupdate', onTimeUpdate], ['ended', onEnded]];
export function disposeAudioEngine() {
  clearTransitionTimers(); cancelSleepTimer();
  stopSmoothProgressLoop(); [seekRafId, progressRafId].forEach((id) => { if (id) cancelAnimationFrame(id); }); seekRafId = progressRafId = null;
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  if (audioListenersAttached) { AUDIO_EVENTS.forEach(([ev, fn]) => audioEl.removeEventListener(ev, fn)); audioListenersAttached = false; }
  try { audioEl.pause(); } catch (_) {} clearPreloadState(); currentLoadedSrc = ''; activeLoadId += 1; activeLoadTrackId = null; pendingSeekSeconds = null;
  shufflePlayedInCycle.clear(); failedTrackIdsThisPass.clear(); isInitialized = false;
}
// Stops and unloads playback when the loaded track is removed from the library, so it can't keep playing unseen.
export function releaseTrackPlayback(trackId) {
  if (!trackId || state.currentTrackId !== trackId) return;
  stopSmoothProgressLoop(); try { audioEl.pause(); } catch (_) {}
  activeLoadId += 1; activePlaySeq += 1; currentLoadedSrc = ''; activeLoadTrackId = null; pendingSeekSeconds = null; lastListenSampleTime = null;
  try { audioEl.removeAttribute('src'); audioEl.load(); } catch (_) {}
  state.isPlaying = false; state.currentTime = 0; clearPreloadState();
}

// ---------------------------------------------------------------------------------------------
// Transitions: crossfade (state.crossfadeSec > 0) and early gapless handoff (state.gaplessEnabled).
// audioEl is a shared export, so it can't be swapped. For a crossfade the outgoing track is cloned into a
// throw-away element that fades out while audioEl loads the next track and fades it in.
// Limits: element-based, so the gapless handoff shortens the gap but is not sample-accurate.
// ---------------------------------------------------------------------------------------------
let transitionFiredFor = null, transitionTimer = null, outgoingEl = null, outgoingTimer = null;
function clearTransitionTimers() {
  if (transitionTimer) { clearTimeout(transitionTimer); transitionTimer = null; }
  if (outgoingTimer) { clearInterval(outgoingTimer); outgoingTimer = null; }
  if (outgoingEl) { try { outgoingEl.pause(); outgoingEl.removeAttribute('src'); outgoingEl.load(); } catch (_) {} outgoingEl = null; }
}
const transitionLeadSec = () => { const cf = Number(state.crossfadeSec) || 0; return cf > 0 ? Math.min(12, cf) : state.gaplessEnabled ? 0.05 : 0; };
function hasNextCandidate() { try { const { explicit, upcoming } = getUpcomingPlan(); return Boolean(explicit[0] || upcoming[0]); } catch (_) { return false; } }
function startCrossfade(lead) {
  const src = audioEl.currentSrc || currentLoadedSrc, baseVol = audioEl.volume, rate = audioEl.playbackRate || 1;
  let handedOff = false;
  const handoff = (withFade) => {
    if (handedOff) return; handedOff = true;
    pendingFade = withFade && outgoingEl ? lead : 0;
    nextTrack({ isAutoSkip: false }); pendingFade = 0;
    if (!withFade) { clearTransitionTimers(); return; }
    const t0 = Date.now(), el = outgoingEl;
    outgoingTimer = setInterval(() => {
      const p = clamp01((Date.now() - t0) / (lead * 1000)); applyVolume();
      try { if (el) el.volume = clamp01(baseVol * (1 - p)); } catch (_) {}
      if (p >= 1) { clearTransitionTimers(); fadeInDur = 0; applyVolume(); }
    }, 50);
  };
  try {
    const el = new Audio(); outgoingEl = el; el.preload = 'auto'; el.src = src; el.playbackRate = rate; el.volume = baseVol;
    if (typeof el.setSinkId === 'function' && state.audioOutputId) el.setSinkId(state.audioOutputId).catch(() => {});
    el.currentTime = audioEl.currentTime || 0;
    el.addEventListener('playing', () => { try { audioEl.pause(); } catch (_) {} handoff(true); }, { once: true });
    el.play().catch(() => handoff(false));
    setTimeout(() => handoff(false), 900); // clone never started: fall back to a hard cut
  } catch (_) { handoff(false); }
}
function checkTransition() {
  transitionTimer = null;
  const track = getCurrentTrack(), lead = transitionLeadSec(), dur = audioEl.duration;
  if (!track || !state.isPlaying || audioEl.paused || !lead || !Number.isFinite(dur) || dur <= lead * 2 + 1 || getRepeatMode() === 'one') return;
  if (transitionFiredFor === track.id || isScrubbingSeek) { scheduleTransitionCheck(); return; }
  const rate = audioEl.playbackRate || 1, remaining = (dur - (audioEl.currentTime || 0)) / rate;
  if (remaining <= lead && hasNextCandidate()) {
    transitionFiredFor = track.id;
    if (lead >= 0.5) startCrossfade(lead); else { nextTrack({ isAutoSkip: false }); }
    return;
  }
  scheduleTransitionCheck(Math.max(20, Math.min(500, (remaining - lead) * 1000 * 0.9)));
}

function scheduleTransitionCheck(delay = 250) {
  if (transitionTimer) clearTimeout(transitionTimer);
  transitionTimer = transitionLeadSec() > 0 ? setTimeout(checkTransition, delay) : null;
}

// ---- Sleep timer (fades out over the last 10s, then pauses) ----
let sleepTimerId = null;
export function getSleepTimerRemainingSec() { return state.sleepTimerEndsAt ? Math.max(0, Math.round((state.sleepTimerEndsAt - Date.now()) / 1000)) : 0; }
export function cancelSleepTimer() {
  if (sleepTimerId) { clearInterval(sleepTimerId); sleepTimerId = null; }
  state.sleepTimerEndsAt = 0; sleepFade = 1; applyVolume();
}
export function startSleepTimer(minutes) {
  cancelSleepTimer();
  const m = Number(minutes); if (!Number.isFinite(m) || m <= 0) { notify(); return; }
  state.sleepTimerEndsAt = Date.now() + m * 60000;
  sleepTimerId = setInterval(() => {
    const left = (state.sleepTimerEndsAt - Date.now()) / 1000;
    if (left <= 0) { cancelSleepTimer(); if (state.isPlaying) togglePlayback(); notify(); return; }
    sleepFade = left < 10 ? clamp01(left / 10) : 1; applyVolume();
  }, 500);
  notify();
}

// ---- Output device ----
export async function listAudioOutputs() {
  try { const devices = await navigator.mediaDevices.enumerateDevices(); return devices.filter((d) => d.kind === 'audiooutput').map((d) => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? 'System default' : 'Audio output') })); } catch (_) { return []; }
}
export async function setAudioOutput(deviceId) {
  state.audioOutputId = deviceId || '';
  try { if (typeof audioEl.setSinkId === 'function') await audioEl.setSinkId(state.audioOutputId); if (typeof preloadAudioEl.setSinkId === 'function') await preloadAudioEl.setSinkId(state.audioOutputId); return true; } catch (_) { return false; }
}
export function setReplayGainMode(mode) { state.replayGainMode = ['track', 'album'].includes(mode) ? mode : 'off'; applyVolume(); }
export function initAudioEngine() {
  ['activeContextTrackIds', 'shuffledOrder', 'queue'].forEach((k) => { if (!Array.isArray(state[k])) state[k] = []; });
  const repeatMode = getRepeatMode(); attachPerfTargets({ audioEl }); applyVolume(); applyPlaybackSpeed(audioEl, state.playbackSpeed); if (state.audioOutputId) setAudioOutput(state.audioOutputId);
  if (!audioListenersAttached) { AUDIO_EVENTS.forEach(([ev, fn]) => audioEl.addEventListener(ev, fn)); audioListenersAttached = true; }
  if (state.shuffle) syncShuffleCycleState({ refillIfEmpty: repeatMode === 'all' }); isInitialized = true;
}