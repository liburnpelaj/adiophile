import { state, notify, getCurrentTrack, formatClock, formatBytes, formatCompactCount } from '../../state/store.js';
import { audioEl, togglePlayback, nextTrack, prevTrack, setShuffleEnabled, getRepeatMode, cycleRepeatMode, getUpcomingPlan, toggleTrackFavorite, setScrubbingState, commitSeekSeconds, syncProgressWidgets } from '../../audio/engine.js';
import { createIcon } from '../../ui/icons.js';
import { createVolumeControl } from './volumeControl.js';
import { createQueueToggleButton, renderSharedQueueDrawer } from '../player/queueDrawer.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const wavePaletteCache = new Map();
const wavePaletteInFlight = new Map();
const DEFAULT_WAVE_PALETTE = Object.freeze({ accent: '#c084fc', accent2: '#7c3aed', surface: 'rgba(124, 58, 237, 0.16)', surfaceStrong: 'rgba(124, 58, 237, 0.28)', border: 'rgba(196, 155, 255, 0.30)', glow: 'rgba(168, 85, 247, 0.32)' });
const GRAYSCALE_WAVE_PALETTE = Object.freeze({ accent: '#d4d4d8', accent2: '#a1a1aa', surface: 'rgba(113, 113, 122, 0.20)', surfaceStrong: 'rgba(113, 113, 122, 0.32)', border: 'rgba(212, 212, 216, 0.30)', glow: 'rgba(161, 161, 170, 0.24)' });

let lastTrackId = null;

function resolveCoverSrc(cover) {
  if (typeof cover !== 'string' || !cover.trim()) return '';
  const trimmed = cover.trim();
  if (/^(https?:|data:|blob:|file:\/\/)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return encodeURI(`file://${trimmed}`);
  return '';
}

function rgbToHsl(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
  let h = 0;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  return { h, s, l };
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360, sat = Math.max(0, Math.min(1, s)), lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat, x = c * (1 - Math.abs(((hue / 60) % 2) - 1)), m = lig - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return { r: Math.round((r1 + m) * 255), g: Math.round((g1 + m) * 255), b: Math.round((b1 + m) * 255) };
}

function buildWavePaletteFromRgb(primaryRgb, secondaryRgb) {
  const pHsl = rgbToHsl(primaryRgb.r, primaryRgb.g, primaryRgb.b);
  const sHsl = rgbToHsl(secondaryRgb.r, secondaryRgb.g, secondaryRgb.b);
  if (pHsl.s < 0.08 && sHsl.s < 0.08) return GRAYSCALE_WAVE_PALETTE;
  const liftedPrimary = pHsl.s < 0.08 ? hslToRgb(0, 0, Math.max(0.64, Math.min(0.84, pHsl.l || 0.72))) : hslToRgb(pHsl.h, Math.max(0.46, Math.min(0.88, pHsl.s * 1.15)), Math.max(0.64, Math.min(0.84, pHsl.l < 0.45 ? 0.72 : pHsl.l)));
  const deepPrimary = pHsl.s < 0.08 ? hslToRgb(0, 0, Math.max(0.24, Math.min(0.46, pHsl.l * 0.65 || 0.32))) : hslToRgb(pHsl.h, Math.max(0.36, Math.min(0.82, pHsl.s)), Math.max(0.24, Math.min(0.46, pHsl.l * 0.65)));
  const liftedSecondary = sHsl.s < 0.08 ? hslToRgb(0, 0, Math.max(0.54, Math.min(0.78, sHsl.l || 0.65))) : hslToRgb(sHsl.h, Math.max(0.44, Math.min(0.86, sHsl.s * 1.1)), Math.max(0.54, Math.min(0.78, sHsl.l < 0.45 ? 0.65 : sHsl.l)));
  return {
    accent: `rgb(${liftedPrimary.r}, ${liftedPrimary.g}, ${liftedPrimary.b})`,
    accent2: `rgb(${liftedSecondary.r}, ${liftedSecondary.g}, ${liftedSecondary.b})`,
    surface: `rgba(${deepPrimary.r}, ${deepPrimary.g}, ${deepPrimary.b}, 0.24)`,
    surfaceStrong: `rgba(${deepPrimary.r}, ${deepPrimary.g}, ${deepPrimary.b}, 0.38)`,
    border: `rgba(${liftedPrimary.r}, ${liftedPrimary.g}, ${liftedPrimary.b}, 0.34)`,
    glow: `rgba(${liftedPrimary.r}, ${liftedPrimary.g}, ${liftedPrimary.b}, 0.30)`
  };
}

function sampleWavePaletteFromImage(img) {
  try {
    const size = 16, canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return DEFAULT_WAVE_PALETTE;
    ctx.drawImage(img, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);
    const buckets = Array.from({ length: 12 }, () => ({ count: 0, weightedScore: 0, r: 0, g: 0, b: 0 }));
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const { h, s, l } = rgbToHsl(r, g, b);
      if (l < 0.08 || l > 0.94) continue;
      const bucketIdx = Math.min(11, Math.floor((((h % 360) + 360) % 360) / 30));
      const vibrancy = 0.35 + s * 1.15 + (1 - Math.abs(l - 0.52)) * 0.45;
      const bkt = buckets[bucketIdx];
      bkt.count += 1; bkt.weightedScore += vibrancy; bkt.r += r * vibrancy; bkt.g += g * vibrancy; bkt.b += b * vibrancy;
    }
    const ranked = buckets.filter((b) => b.count > 0 && b.weightedScore > 0).sort((a, b) => b.weightedScore - a.weightedScore);
    if (!ranked.length) return DEFAULT_WAVE_PALETTE;
    const primaryRgb = { r: Math.round(ranked[0].r / ranked[0].weightedScore), g: Math.round(ranked[0].g / ranked[0].weightedScore), b: Math.round(ranked[0].b / ranked[0].weightedScore) };
    const secondarySource = ranked.find((b, idx) => idx > 0 && Math.hypot(Math.round(b.r / b.weightedScore) - primaryRgb.r, Math.round(b.g / b.weightedScore) - primaryRgb.g, Math.round(b.b / b.weightedScore) - primaryRgb.b) > 48) || ranked[0];
    const secondaryRgb = { r: Math.round(secondarySource.r / secondarySource.weightedScore), g: Math.round(secondarySource.g / secondarySource.weightedScore), b: Math.round(secondarySource.b / secondarySource.weightedScore) };
    return buildWavePaletteFromRgb(primaryRgb, secondaryRgb);
  } catch (_) { return DEFAULT_WAVE_PALETTE; }
}

async function loadWaveImageForSampling(coverUrl) {
  if (/^(data:|blob:)/i.test(coverUrl)) {
    return new Promise((resolve) => {
      const img = new Image(); img.decoding = 'async';
      img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = coverUrl;
    });
  }
  try {
    const resp = await fetch(coverUrl);
    if (resp.ok) {
      const blob = await resp.blob(), objectUrl = URL.createObjectURL(blob);
      return new Promise((resolve) => {
        const img = new Image(); img.decoding = 'async';
        img.onload = () => { URL.revokeObjectURL(objectUrl); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(objectUrl); resolve(null); };
        img.src = objectUrl;
      });
    }
  } catch (_) {}
  return new Promise((resolve) => {
    const img = new Image(); img.crossOrigin = 'anonymous'; img.decoding = 'async';
    img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = coverUrl;
  });
}

function ensureWavePalette(coverUrl, onReady) {
  if (!coverUrl) return DEFAULT_WAVE_PALETTE;
  if (wavePaletteCache.has(coverUrl)) return wavePaletteCache.get(coverUrl);
  if (!wavePaletteInFlight.has(coverUrl)) {
    const promise = (async () => {
      const img = await loadWaveImageForSampling(coverUrl);
      const pal = img ? sampleWavePaletteFromImage(img) : DEFAULT_WAVE_PALETTE;
      wavePaletteCache.set(coverUrl, pal);
      return pal;
    })().finally(() => wavePaletteInFlight.delete(coverUrl));
    wavePaletteInFlight.set(coverUrl, promise);
  }
  if (typeof onReady === 'function') wavePaletteInFlight.get(coverUrl).then((pal) => onReady(pal));
  return DEFAULT_WAVE_PALETTE;
}

function applyWavePaletteVars(el, palette) {
  if (!el || !palette) return;
  el.style.setProperty('--wave-accent', palette.accent);
  el.style.setProperty('--wave-accent-2', palette.accent2);
  el.style.setProperty('--wave-surface', palette.surface);
  el.style.setProperty('--wave-surface-strong', palette.surfaceStrong);
  el.style.setProperty('--wave-border', palette.border);
  el.style.setProperty('--wave-glow', palette.glow);
}

function buildHeartIcon(active) { return createIcon(active ? 'waveHeartFilled' : 'waveHeart', { size: 20, strokeWidth: 1.9, color: active ? '#f43f5e' : 'rgba(244, 240, 250, 0.85)' }); }
function setPlayButtonIcon(btn, playing) { btn.replaceChildren(createIcon(playing ? 'pause' : 'play', { size: 16, fill: 'currentColor', strokeWidth: 1.8 })); btn.title = playing ? 'Pause' : 'Play'; btn.setAttribute('aria-label', playing ? 'Pause' : 'Play'); }
function setRepeatButtonIcon(btn, mode) {
  btn.replaceChildren(createIcon(mode === 'one' ? 'repeatOne' : 'repeat', { size: 16, strokeWidth: mode !== 'off' ? 2.1 : 1.8 }));
  const label = mode === 'one' ? 'Repeat: One Track' : mode === 'all' ? 'Repeat: All Tracks' : 'Repeat: Off';
  btn.title = label; btn.setAttribute('aria-label', label); btn.setAttribute('aria-pressed', String(mode !== 'off'));
}
function getNextTrackPreview() {
  if (!state.tracks.length) return null;
  const { explicit, upcoming } = getUpcomingPlan();
  return explicit[0]?.track || upcoming[0]?.track || null;
}

function parseSpotifyStyleLyrics(remote = {}) {
  const syncedRaw = typeof remote.syncedLyrics === 'string' ? remote.syncedLyrics.trim() : '';
  const stampRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  if (syncedRaw) {
    let offsetSec = 0;
    const timed = [];
    for (const rawLine of syncedRaw.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const offsetMatch = /^\[offset:\s*([+-]?\d+)\s*\]$/i.exec(trimmed);
      if (offsetMatch) { offsetSec = (parseInt(offsetMatch[1], 10) || 0) / 1000; continue; }
      stampRegex.lastIndex = 0;
      const stamps = [];
      let match;
      while ((match = stampRegex.exec(trimmed)) !== null) {
        const mins = parseInt(match[1], 10) || 0, secs = parseInt(match[2], 10) || 0, fracStr = match[3] || '0';
        stamps.push(Math.max(0, mins * 60 + secs + parseInt(fracStr, 10) / Math.pow(10, fracStr.length) + offsetSec));
      }
      const text = trimmed.replace(stampRegex, '').trim();
      if (stamps.length > 0) {
        const lineText = text || '♪';
        for (const t of stamps) timed.push({ time: t, text: lineText, instrumental: !text || lineText === '♪' });
      } else if (text && !/^\[(ti|ar|al|by|offset|re|ve):/i.test(text)) {
        timed.push({ time: null, text, instrumental: text === '♪' });
      }
    }
    timed.sort((a, b) => (a.time === null && b.time === null ? 0 : a.time === null ? 1 : b.time === null ? -1 : a.time - b.time));
    if (timed.some((l) => l.time !== null)) return { mode: 'synced', lines: timed };
  }
  const plainRaw = typeof remote.plainLyrics === 'string' && remote.plainLyrics.trim() ? remote.plainLyrics.trim() : syncedRaw ? syncedRaw.replace(/\[[^\]]*\]/g, '').trim() : '';
  if (plainRaw) {
    const lines = plainRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((text) => ({ time: null, text, instrumental: text === '♪' }));
    return { mode: 'unsynced', lines };
  }
  return { mode: 'empty', lines: [] };
}

function syncPlayingClass(screen, playing) { screen.classList.toggle('is-playing', playing); screen.classList.toggle('is-paused', !playing); }
function getLiveDuration(track) { return Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : track?.duration || 0; }
function applySliderProgress(slider, container, value, maxDuration) {
  const safeMax = Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : 1;
  const clampedVal = Math.max(0, Math.min(safeMax, Number.isFinite(value) ? value : 0));
  const pctStr = `${(maxDuration > 0 ? Math.max(0, Math.min(100, (clampedVal / maxDuration) * 100)) : 0).toFixed(2)}%`;
  slider.value = String(clampedVal);
  slider.style.setProperty('--prog-pct', pctStr);
  if (container) container.style.setProperty('--prog-pct', pctStr);
  return clampedVal;
}

export function renderWavePlayer() {
  const track = getCurrentTrack() || { id: null, title: 'No song selected', artist: 'Select a music folder', album: '', duration: 0, favorite: false, remoteMeta: null };
  const hasTrack = Boolean(track.id);
  const didSwitchSong = hasTrack && track.id !== lastTrackId;
  if (didSwitchSong) lastTrackId = track.id;

  const remote = track.remoteMeta || {};
  const safeCover = resolveCoverSrc(track.cover);
  const initialPalette = ensureWavePalette(safeCover);
  const currentIdx = hasTrack ? state.tracks.findIndex((t) => t.id === track.id) : -1;
  const nextPreview = hasTrack ? getNextTrackPreview() : null;
  const isPlayingNow = Boolean(state.isPlaying || (hasTrack && !audioEl.paused));
  const repeatMode = getRepeatMode();
  const showLyrics = Boolean(state.waveShowLyrics);
  const duration = hasTrack ? getLiveDuration(track) : 0;
  const current = hasTrack ? audioEl.currentTime || state.currentTime || 0 : 0;
  const remaining = Math.max(0, duration - current);
  const pct = duration > 0 ? Math.max(0, Math.min(100, (current / duration) * 100)) : 0;
  const parsedLyrics = showLyrics ? parseSpotifyStyleLyrics(remote) : { mode: 'empty', lines: [] };
  const lyricsAc = new AbortController();

  const screen = document.createElement('div');
  screen.className = `wave-screen no-drag ${isPlayingNow ? 'is-playing' : 'is-paused'} ${showLyrics ? 'has-lyrics-expanded' : 'lyrics-collapsed'}`;
  screen.style.setProperty('--prog-pct', `${pct.toFixed(2)}%`);
  applyWavePaletteVars(screen, initialPalette);

  if (safeCover) {
    const ambientBg = document.createElement('div');
    ambientBg.className = 'wave-ambient-art';
    ambientBg.style.backgroundImage = `url("${safeCover.replace(/"/g, '%22')}")`;
    screen.appendChild(ambientBg);
  }

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'wave-backdrop');
  svg.setAttribute('viewBox', '0 0 1440 900');
  svg.setAttribute('preserveAspectRatio', 'none');
  const ribbon = document.createElementNS(SVG_NS, 'path');
  ribbon.setAttribute('d', 'M -60 440 C 220 150, 520 290, 820 355 C 1120 420, 1300 320, 1500 190 L 1500 370 C 1270 540, 990 595, 690 525 C 390 455, 160 480, -60 730 Z');
  ribbon.setAttribute('class', 'wave-ribbon-path');
  svg.appendChild(ribbon);
  screen.appendChild(svg);

  const top = document.createElement('div');
  top.className = 'wave-top';
  const topLeft = document.createElement('div');
  topLeft.className = 'wave-top-left';

  const favBtn = document.createElement('button');
  favBtn.className = `wave-heart-btn ${track.favorite ? 'is-fav' : ''}`;
  const favLabel = track.favorite ? 'Remove from favorites' : 'Save to favorites';
  favBtn.title = favLabel; favBtn.setAttribute('aria-label', favLabel); favBtn.setAttribute('aria-pressed', String(Boolean(track.favorite)));
  favBtn.disabled = !hasTrack;
  favBtn.appendChild(buildHeartIcon(Boolean(track.favorite)));
  favBtn.addEventListener('click', () => {
    if (!track.id) return;
    toggleTrackFavorite(track.id);
    const isFav = Boolean(getCurrentTrack()?.favorite);
    const nextLabel = isFav ? 'Remove from favorites' : 'Save to favorites';
    favBtn.classList.toggle('is-fav', isFav); favBtn.title = nextLabel; favBtn.setAttribute('aria-label', nextLabel); favBtn.setAttribute('aria-pressed', String(isFav));
    favBtn.replaceChildren(buildHeartIcon(isFav));
  });
  topLeft.appendChild(favBtn);

  if (hasTrack && state.tracks.length > 0) {
    const posBadge = document.createElement('span');
    posBadge.className = 'wave-pos-pill';
    posBadge.textContent = currentIdx >= 0 ? `${currentIdx + 1} / ${state.tracks.length}` : 'Now Playing';
    topLeft.appendChild(posBadge);
  }

  const topActions = document.createElement('div');
  topActions.className = 'wave-top-actions';

  if (hasTrack && track.album && track.album.trim()) {
    const albumBtn = document.createElement('button');
    albumBtn.className = 'small-pill-btn'; albumBtn.textContent = 'Album'; albumBtn.title = `Open "${track.album.trim()}" in Albums`;
    albumBtn.addEventListener('click', () => { state.route = 'albums'; state.selectedAlbumKey = track.album.trim(); state.albumSortByPopular = false; state.waveMode = false; state.queueDrawerOpen = false; notify(); });
    topActions.appendChild(albumBtn);
  }

  const queueBtn = createQueueToggleButton({ variant: 'wave' });
  const lyricsToggleBtn = document.createElement('button');
  lyricsToggleBtn.className = `small-pill-btn ${showLyrics ? 'active-pill' : ''}`;
  lyricsToggleBtn.textContent = showLyrics ? 'Hide Lyrics' : 'Lyrics';
  lyricsToggleBtn.setAttribute('aria-pressed', String(showLyrics));
  lyricsToggleBtn.addEventListener('click', () => { state.waveShowLyrics = !state.waveShowLyrics; notify(); });

  const exitBtn = document.createElement('button');
  exitBtn.className = 'small-pill-btn wave-exit-btn'; exitBtn.textContent = 'Exit';
  exitBtn.addEventListener('click', () => { lyricsAc.abort(); state.waveMode = false; state.queueDrawerOpen = false; notify(); });

  topActions.append(queueBtn, lyricsToggleBtn, exitBtn);
  top.append(topLeft, topActions);
  screen.appendChild(top);

  const body = document.createElement('div');
  body.className = 'wave-body';
  const stageLeft = document.createElement('div');
  stageLeft.className = 'wave-stage-left';
  const heroArtWrap = document.createElement('div');
  heroArtWrap.className = 'wave-hero-art-wrap';

  if (safeCover) {
    const heroImg = document.createElement('img');
    heroImg.className = 'wave-hero-art'; heroImg.src = safeCover; heroImg.alt = 'Album cover'; heroImg.decoding = 'async';
    heroArtWrap.appendChild(heroImg);
  } else {
    const placeholder = document.createElement('div');
    placeholder.className = 'wave-hero-placeholder'; placeholder.appendChild(createIcon('musicNote', { size: 28 }));
    heroArtWrap.appendChild(placeholder);
  }
  stageLeft.appendChild(heroArtWrap);

  const infoCard = document.createElement('div');
  infoCard.className = 'wave-info-card';
  const specItems = [['Album', track.album || 'Single'], ['Format', track.formatInfo || '—'], ['Bitrate', track.bitrate ? `${track.bitrate} kbps` : '—'], ['Sample', track.sampleRate ? `${(track.sampleRate / 1000).toFixed(1)} kHz` : '—'], ['Depth', track.bitsPerSample ? `${track.bitsPerSample}-bit` : '—'], ['Size', formatBytes(track.fileSizeBytes)], ['Plays', String(track.plays || 0)], ['Listeners', formatCompactCount(remote.listeners) || '—']];
  const specGrid = document.createElement('div');
  specGrid.className = 'wave-spec-grid';
  specItems.forEach(([k, v]) => {
    const cell = document.createElement('div'); cell.className = 'wave-spec-cell';
    const kEl = document.createElement('span'); kEl.className = 'wave-spec-key'; kEl.textContent = k;
    const vEl = document.createElement('span'); vEl.className = 'wave-spec-val'; vEl.textContent = v;
    cell.append(kEl, vEl); specGrid.appendChild(cell);
  });
  infoCard.appendChild(specGrid);

  if (Array.isArray(remote.tags) && remote.tags.length) {
    const chips = document.createElement('div'); chips.className = 'wave-chips';
    remote.tags.slice(0, 6).forEach((tag) => { const c = document.createElement('span'); c.className = 'wave-chip'; c.textContent = `#${tag}`; chips.appendChild(c); });
    infoCard.appendChild(chips);
  }
  stageLeft.appendChild(infoCard);
  body.appendChild(stageLeft);

  let updateLyricsProgression = () => {};
  const prefersReducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (showLyrics) {
    const lyricsPanel = document.createElement('div'); lyricsPanel.className = 'wave-lyrics-panel';
    const lyricsHeader = document.createElement('div'); lyricsHeader.className = 'wave-lyrics-header';
    const lyricsTitle = document.createElement('span'); lyricsTitle.className = 'wave-card-eyebrow';
    lyricsTitle.textContent = parsedLyrics.mode === 'unsynced' ? 'Lyrics · Unsynced' : 'Lyrics';
    lyricsHeader.appendChild(lyricsTitle);
    lyricsPanel.appendChild(lyricsHeader);

    const lyricsScroll = document.createElement('div'); lyricsScroll.className = 'wave-lyrics-scroll';

    if (parsedLyrics.lines.length === 0) {
      const emptyBox = document.createElement('div'); emptyBox.className = 'wave-lyrics-empty';
      emptyBox.textContent = 'No lyrics available for this track yet.';
      lyricsScroll.appendChild(emptyBox);
    } else if (parsedLyrics.mode === 'unsynced') {
      const linesWrap = document.createElement('div'); linesWrap.className = 'wave-lyrics-lines unsynced-style';
      parsedLyrics.lines.forEach((line) => {
        const lineEl = document.createElement('div'); lineEl.className = 'wave-lyric-line';
        const textEl = document.createElement('span'); textEl.className = 'wave-lyric-text'; textEl.textContent = line.text;
        lineEl.appendChild(textEl); linesWrap.appendChild(lineEl);
      });
      lyricsScroll.appendChild(linesWrap);
    } else {
      const linesWrap = document.createElement('div'); linesWrap.className = 'wave-lyrics-lines spotify-style';
      const lineEls = [];

      parsedLyrics.lines.forEach((line, idx) => {
        const canSeek = typeof line.time === 'number' && hasTrack;
        const lineEl = document.createElement(canSeek ? 'button' : 'div');
        if (canSeek) lineEl.type = 'button';
        lineEl.className = `wave-lyric-line spotify-lyric-line${line.instrumental ? ' is-instrumental' : ''}`;
        const textEl = document.createElement('span'); textEl.className = 'wave-lyric-text'; textEl.textContent = line.text;
        lineEl.appendChild(textEl);
        if (canSeek) {
          lineEl.title = `Jump to ${formatClock(line.time)}`;
          lineEl.setAttribute('aria-label', `${line.text} — Jump to ${formatClock(line.time)}`);
          lineEl.addEventListener('click', () => {
            commitSeekSeconds(line.time); syncProgressWidgets(true); updateLyricsProgression(true, line.time);
          });
        }
        linesWrap.appendChild(lineEl);
        lineEls.push({ el: lineEl, time: line.time, index: idx });
      });
      lyricsScroll.appendChild(linesWrap);

      const scrollLineIntoView = (targetEl, instant) => {
        lyricsScroll.scrollTo({ top: Math.max(0, targetEl.offsetTop - lyricsScroll.clientHeight * 0.38 + targetEl.clientHeight * 0.5), behavior: instant || prefersReducedMotion ? 'auto' : 'smooth' });
      };

      let activeLineIdx = -1;
      updateLyricsProgression = (forceScroll = false, overrideTime = null) => {
        if (!lineEls.length) return;
        const tNow = typeof overrideTime === 'number' && Number.isFinite(overrideTime) ? overrideTime : audioEl.currentTime || state.currentTime || 0;
        let nextIdx = -1;
        for (let i = 0; i < lineEls.length; i++) {
          const tLine = lineEls[i].time;
          if (typeof tLine === 'number' && tNow >= tLine - 0.12) nextIdx = i;
          else if (typeof tLine === 'number' && tNow < tLine - 0.12) break;
        }
        if (nextIdx !== activeLineIdx) {
          activeLineIdx = nextIdx;
          lineEls.forEach((item, i) => {
            item.el.classList.toggle('is-active', activeLineIdx >= 0 && i === activeLineIdx);
            item.el.classList.toggle('is-past', activeLineIdx >= 0 && i < activeLineIdx);
            item.el.classList.toggle('is-upcoming', activeLineIdx < 0 || i > activeLineIdx);
          });
          if (activeLineIdx >= 0) scrollLineIntoView(lineEls[activeLineIdx].el, forceScroll);
        } else if (forceScroll && activeLineIdx >= 0) {
          scrollLineIntoView(lineEls[activeLineIdx].el, true);
        }
      };

      audioEl.addEventListener('timeupdate', () => updateLyricsProgression(false), { signal: lyricsAc.signal });
      audioEl.addEventListener('seeked', () => updateLyricsProgression(true), { signal: lyricsAc.signal });
      requestAnimationFrame(() => updateLyricsProgression(true));
    }
    lyricsPanel.appendChild(lyricsScroll);
    body.appendChild(lyricsPanel);
  }
  screen.appendChild(body);

  const bottom = document.createElement('div'); bottom.className = 'wave-bottom';
  const meta = document.createElement('div'); meta.className = 'wave-meta';
  const titles = document.createElement('div'); titles.className = 'wave-titles';
  const tEl = document.createElement('div'); tEl.className = 'wave-song-title'; tEl.textContent = track.title;
  const aEl = document.createElement('div'); aEl.className = 'wave-song-artist'; aEl.textContent = track.artist;
  titles.append(tEl, aEl); meta.appendChild(titles);

  const metaSide = document.createElement('div'); metaSide.className = 'wave-meta-side';
  const remEl = document.createElement('div'); remEl.id = 'wave-remaining'; remEl.className = 'wave-remaining';
  remEl.textContent = `-${formatClock(remaining)} left`; remEl.hidden = !(hasTrack && duration > 0);
  metaSide.appendChild(remEl);

  if (hasTrack && repeatMode === 'one') {
    const repPill = document.createElement('div'); repPill.className = 'wave-next-pill'; repPill.textContent = 'Repeat One'; metaSide.appendChild(repPill);
  } else if (nextPreview) {
    const nextPill = document.createElement('div'); nextPill.className = 'wave-next-pill'; nextPill.textContent = `Up Next: ${nextPreview.title} — ${nextPreview.artist}`; metaSide.appendChild(nextPill);
  } else if (hasTrack && state.shuffle) {
    const shufflePill = document.createElement('div'); shufflePill.className = 'wave-next-pill'; shufflePill.textContent = 'Shuffle On'; metaSide.appendChild(shufflePill);
  }
  if (metaSide.childElementCount > 0) meta.appendChild(metaSide);
  bottom.appendChild(meta);

  const timeline = document.createElement('div'); timeline.className = 'wave-timeline';
  const elapsed = document.createElement('span'); elapsed.id = 'wave-elapsed'; elapsed.className = 'wave-clock'; elapsed.textContent = formatClock(current);

  const seek = document.createElement('input');
  seek.id = 'wave-seek'; seek.type = 'range'; seek.className = 'slider scrub-slider wave-seek';
  seek.min = '0'; seek.max = String(duration || 1); seek.step = 'any';
  seek.disabled = !hasTrack || !Number.isFinite(duration) || duration <= 0;
  seek.setAttribute('aria-label', 'Seek position');

  const syncSeekAccessibility = (posSec, durSec) => {
    const safePos = Math.max(0, Number.isFinite(posSec) ? posSec : 0);
    const safeDur = Number.isFinite(durSec) && durSec > 0 ? durSec : 0;
    seek.setAttribute('aria-valuetext', safeDur > 0 ? `${formatClock(safePos)} of ${formatClock(safeDur)}` : `${formatClock(safePos)}`);
  };
  applySliderProgress(seek, screen, current, duration); syncSeekAccessibility(current, duration);

  let isScrubbingLocal = false;
  const finishSeek = (rawVal) => {
    if (!hasTrack || !isScrubbingLocal) return;
    isScrubbingLocal = false;
    const liveDur = getLiveDuration(track);
    if (liveDur > 0) { seek.max = String(liveDur); seek.disabled = false; }
    const val = applySliderProgress(seek, screen, parseFloat(rawVal), liveDur);
    syncSeekAccessibility(val, liveDur);
    commitSeekSeconds(val); setScrubbingState(false, val); syncProgressWidgets(); updateLyricsProgression(true, val);
  };

  seek.addEventListener('pointerdown', (e) => {
    const liveDur = getLiveDuration(track);
    if (!hasTrack || liveDur <= 0) return;
    seek.max = String(liveDur); seek.disabled = false; isScrubbingLocal = true;
    const val = applySliderProgress(seek, screen, parseFloat(e.currentTarget.value), liveDur);
    syncSeekAccessibility(val, liveDur); setScrubbingState(true, val); syncProgressWidgets(); updateLyricsProgression(true, val);
  });
  seek.addEventListener('input', (e) => {
    if (!hasTrack) return;
    const liveDur = getLiveDuration(track);
    if (liveDur > 0) seek.max = String(liveDur);
    isScrubbingLocal = true;
    const val = applySliderProgress(seek, screen, parseFloat(e.target.value), liveDur);
    elapsed.textContent = formatClock(val); syncSeekAccessibility(val, liveDur);
    setScrubbingState(true, val); syncProgressWidgets(); updateLyricsProgression(true, val);
  });
  seek.addEventListener('change', (e) => { if (!hasTrack) return; isScrubbingLocal = true; finishSeek(e.target.value); });
  seek.addEventListener('pointerup', (e) => finishSeek(e.currentTarget.value));
  seek.addEventListener('pointercancel', (e) => finishSeek(e.currentTarget.value));

  const total = document.createElement('span'); total.id = 'wave-total'; total.className = 'wave-clock'; total.textContent = formatClock(duration);
  timeline.append(elapsed, seek, total); bottom.appendChild(timeline);

  const controls = document.createElement('div'); controls.className = 'wave-controls';
  const transport = document.createElement('div'); transport.className = 'transport';

  const shuffleBtn = document.createElement('button');
  shuffleBtn.className = `icon-action ${state.shuffle ? 'active' : ''}`;
  shuffleBtn.appendChild(createIcon('shuffle', { size: 16, strokeWidth: state.shuffle ? 2.1 : 1.8 }));
  shuffleBtn.title = state.shuffle ? 'Shuffle: On' : 'Shuffle: Off'; shuffleBtn.setAttribute('aria-label', 'Shuffle'); shuffleBtn.setAttribute('aria-pressed', String(Boolean(state.shuffle)));
  shuffleBtn.disabled = !hasTrack;
  shuffleBtn.addEventListener('click', () => setShuffleEnabled(!state.shuffle));

  const prevBtn = document.createElement('button');
  prevBtn.className = 'icon-action'; prevBtn.appendChild(createIcon('prev', { size: 16, fill: 'currentColor', strokeWidth: 1.7 }));
  prevBtn.title = 'Previous Track'; prevBtn.setAttribute('aria-label', 'Previous Track'); prevBtn.disabled = !hasTrack;
  prevBtn.addEventListener('click', () => prevTrack());

  const playBtn = document.createElement('button');
  playBtn.className = 'play-disc wave-play-disc'; setPlayButtonIcon(playBtn, isPlayingNow); playBtn.disabled = !hasTrack;
  playBtn.addEventListener('click', () => {
    if (!hasTrack) return;
    togglePlayback();
    const playing = Boolean(state.isPlaying || !audioEl.paused);
    setPlayButtonIcon(playBtn, playing); syncPlayingClass(screen, playing);
  });

  const nextBtn = document.createElement('button');
  nextBtn.className = 'icon-action'; nextBtn.appendChild(createIcon('next', { size: 16, fill: 'currentColor', strokeWidth: 1.7 }));
  nextBtn.title = 'Next Track'; nextBtn.setAttribute('aria-label', 'Next Track'); nextBtn.disabled = !hasTrack;
  nextBtn.addEventListener('click', () => nextTrack());

  const repeatBtn = document.createElement('button');
  repeatBtn.className = `icon-action ${repeatMode !== 'off' ? 'active' : ''}`; setRepeatButtonIcon(repeatBtn, repeatMode); repeatBtn.disabled = !hasTrack;
  repeatBtn.addEventListener('click', () => {
    const nextMode = cycleRepeatMode({ syncUi: false });
    repeatBtn.classList.toggle('active', nextMode !== 'off'); setRepeatButtonIcon(repeatBtn, nextMode);
  });

  const syncPlaybackStateFromEngine = () => {
    const playing = Boolean(state.isPlaying || (hasTrack && !audioEl.paused));
    setPlayButtonIcon(playBtn, playing); syncPlayingClass(screen, playing);
    const liveDur = getLiveDuration(track);
    if (hasTrack && liveDur > 0) {
      seek.max = String(liveDur); seek.disabled = false; total.textContent = formatClock(liveDur);
      remEl.hidden = false; remEl.textContent = `-${formatClock(Math.max(0, liveDur - (audioEl.currentTime || 0)))} left`;
      syncSeekAccessibility(audioEl.currentTime || 0, liveDur);
    }
  };
  audioEl.addEventListener('playing', syncPlaybackStateFromEngine, { signal: lyricsAc.signal });
  audioEl.addEventListener('pause', syncPlaybackStateFromEngine, { signal: lyricsAc.signal });
  audioEl.addEventListener('loadedmetadata', syncPlaybackStateFromEngine, { signal: lyricsAc.signal });

  transport.append(shuffleBtn, prevBtn, playBtn, nextBtn, repeatBtn);
  const volumeControl = createVolumeControl({ variant: 'wave', showPercent: true });
  controls.append(transport, volumeControl); bottom.appendChild(controls); screen.appendChild(bottom);

  const queueDrawer = renderSharedQueueDrawer({ source: 'wave' });
  if (queueDrawer) screen.appendChild(queueDrawer);

  if (safeCover) {
    ensureWavePalette(safeCover, (pal) => { applyWavePaletteVars(screen, pal); });
  }

  if (didSwitchSong && !prefersReducedMotion) {
    [heroArtWrap, tEl, aEl].forEach((el) => {
      el.classList.add('wp-swap-in');
      el.addEventListener('animationend', () => el.classList.remove('wp-swap-in'), { once: true });
    });
  }

  return screen;
}