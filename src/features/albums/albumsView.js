import { state, notify, persistAdiophileState, formatClock, formatCompactCount } from '../../state/store.js';
import { playTrackById, toggleTrackFavorite, playCollectionTracks, resolveMediaImageSrc } from '../../audio/engine.js';
import { renderTrackRow } from '../home/homeView.js';
import { openTrackContextMenu } from '../home/trackOverlays.js';
import { createIcon, makeActivatable } from '../../ui/icons.js';
import { showToast } from '../../ui/toast.js';
import { runAllSearch } from '../../search/searchEngine.js';

const albumMetaCache = new Map(), albumMetaInFlight = new Set(), artworkPaletteCache = new Map(), artworkPaletteInFlight = new Map(), TOP_LIMIT = 3;
const DEFAULT_PALETTE = Object.freeze({ accent: '#c084fc', accent2: '#7c3aed', surface: 'rgba(124, 58, 237, 0.14)', surfaceStrong: 'rgba(124, 58, 237, 0.24)', border: 'rgba(196, 155, 255, 0.28)', glow: 'rgba(168, 85, 247, 0.28)' });

export const SINGLES_LABEL = 'Singles & Loose Tracks', KEY_SEP = '\u241F';
const hasAlbumTag = (track) => typeof track?.album === 'string' && track.album.trim().length > 0;
function getDisplayTitle(track) {
  if (track?.title && String(track.title).trim()) return String(track.title).trim();
  if (track?.fileName && String(track.fileName).trim()) return String(track.fileName).trim().replace(/\.[^/.]+$/, '');
  if (track?.filePath && String(track.filePath).trim()) {
    const stripped = (String(track.filePath).split(/[\\/]/).pop() || '').replace(/\.[^/.]+$/, '').trim();
    if (stripped) return stripped;
  }
  return 'Untitled';
}
function addTracksToPlaylist(playlistId, trackIds) {
  if (!Array.isArray(state.customPlaylists) || !playlistId || !trackIds.length) return;
  const pl = state.customPlaylists.find((p) => p.id === playlistId); if (!pl) return;
  if (!Array.isArray(pl.trackIds)) pl.trackIds = [];
  const existing = new Set(pl.trackIds);
  for (const id of trackIds) if (id && !existing.has(id)) { pl.trackIds.push(id); existing.add(id); }
  try { persistAdiophileState({ includeTracks: true }); } catch { persistAdiophileState(); }
  notify();
  showToast(`Added ${trackIds.length} ${trackIds.length === 1 ? 'track' : 'tracks'} to "${pl.name}"`, { duration: 2200 });
}
function buildAddAlbumToPlaylistControl(trackIds) {
  const playlists = Array.isArray(state.customPlaylists) ? state.customPlaylists : [];
  if (!playlists.length || !trackIds.length) return null;
  const select = document.createElement('select'); select.className = 'playlist-sort-select no-drag'; select.setAttribute('aria-label', 'Add album tracks to playlist');
  const ph = document.createElement('option'); ph.value = ''; ph.textContent = '+ Add to Playlist...'; select.appendChild(ph);
  playlists.forEach((pl) => { const opt = document.createElement('option'); opt.value = pl.id; opt.textContent = pl.name; select.appendChild(opt); });
  select.addEventListener('click', (e) => e.stopPropagation());
  select.addEventListener('change', (e) => { if (e.target.value) { addTracksToPlaylist(e.target.value, trackIds); e.target.value = ''; } });
  return select;
}
function createPillIconLabel(iconName, label, { size = 13, fill = 'none' } = {}) {
  const wrap = document.createElement('span'); wrap.className = 'pill-icon-label';
  wrap.appendChild(createIcon(iconName, { size, fill, strokeWidth: 1.9 })); wrap.appendChild(document.createTextNode(label)); return wrap;
}
const resolveCoverSrc = resolveMediaImageSrc;
function rgbToHsl(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255, max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min, l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6; else if (max === gn) h = (bn - rn) / d + 2; else h = (rn - gn) / d + 4;
    h = Math.round(h * 60); if (h < 0) h += 360;
  }
  return { h, s, l };
}
function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360, sat = Math.max(0, Math.min(1, s)), lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat, x = c * (1 - Math.abs(((hue / 60) % 2) - 1)), m = lig - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0]; else if (hue < 120) [r1, g1, b1] = [x, c, 0]; else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c]; else if (hue < 300) [r1, g1, b1] = [x, 0, c]; else [r1, g1, b1] = [c, 0, x];
  return { r: Math.round((r1 + m) * 255), g: Math.round((g1 + m) * 255), b: Math.round((b1 + m) * 255) };
}
function buildPaletteFromRgb(pRgb, sRgb) {
  const pHsl = rgbToHsl(pRgb.r, pRgb.g, pRgb.b), sHsl = rgbToHsl(sRgb.r, sRgb.g, sRgb.b);
  const lp = hslToRgb(pHsl.h, Math.max(0.45, Math.min(0.88, pHsl.s * 1.15 || 0.65)), Math.max(0.62, Math.min(0.82, pHsl.l < 0.45 ? 0.72 : pHsl.l)));
  const dp = hslToRgb(pHsl.h, Math.max(0.35, Math.min(0.8, pHsl.s || 0.55)), Math.max(0.24, Math.min(0.45, pHsl.l * 0.65)));
  const ls = hslToRgb(sHsl.h, Math.max(0.42, Math.min(0.85, sHsl.s * 1.1 || 0.6)), Math.max(0.55, Math.min(0.78, sHsl.l < 0.45 ? 0.66 : sHsl.l)));
  return { accent: `rgb(${lp.r}, ${lp.g}, ${lp.b})`, accent2: `rgb(${ls.r}, ${ls.g}, ${ls.b})`, surface: `rgba(${dp.r}, ${dp.g}, ${dp.b}, 0.24)`, surfaceStrong: `rgba(${dp.r}, ${dp.g}, ${dp.b}, 0.38)`, border: `rgba(${lp.r}, ${lp.g}, ${lp.b}, 0.34)`, glow: `rgba(${lp.r}, ${lp.g}, ${lp.b}, 0.26)` };
}
function samplePaletteFromImage(img) {
  try {
    const size = 16, canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }); if (!ctx) return DEFAULT_PALETTE;
    ctx.drawImage(img, 0, 0, size, size); const { data } = ctx.getImageData(0, 0, size, size);
    const buckets = Array.from({ length: 12 }, () => ({ count: 0, weightedScore: 0, r: 0, g: 0, b: 0 }));
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2], { h, s, l } = rgbToHsl(r, g, b);
      if (l < 0.08 || l > 0.94) continue;
      const bkt = buckets[Math.min(11, Math.floor((((h % 360) + 360) % 360) / 30))], vib = 0.35 + s * 1.15 + (1 - Math.abs(l - 0.52)) * 0.45;
      bkt.count += 1; bkt.weightedScore += vib; bkt.r += r * vib; bkt.g += g * vib; bkt.b += b * vib;
    }
    const ranked = buckets.filter((b) => b.count > 0 && b.weightedScore > 0).sort((a, b) => b.weightedScore - a.weightedScore);
    if (!ranked.length) return DEFAULT_PALETTE;
    const primaryRgb = { r: Math.round(ranked[0].r / ranked[0].weightedScore), g: Math.round(ranked[0].g / ranked[0].weightedScore), b: Math.round(ranked[0].b / ranked[0].weightedScore) };
    const secSource = ranked.find((b, idx) => idx > 0 && Math.hypot(Math.round(b.r / b.weightedScore) - primaryRgb.r, Math.round(b.g / b.weightedScore) - primaryRgb.g, Math.round(b.b / b.weightedScore) - primaryRgb.b) > 48) || ranked[0];
    const secondaryRgb = { r: Math.round(secSource.r / secSource.weightedScore), g: Math.round(secSource.g / secSource.weightedScore), b: Math.round(secSource.b / secSource.weightedScore) };
    return buildPaletteFromRgb(primaryRgb, secondaryRgb);
  } catch (_) { return DEFAULT_PALETTE; }
}
async function loadImageForSampling(coverUrl) {
  if (/^(data:|blob:)/i.test(coverUrl)) {
    return new Promise((resolve) => { const img = new Image(); img.decoding = 'async'; img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = coverUrl; });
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
  return new Promise((resolve) => { const img = new Image(); img.crossOrigin = 'anonymous'; img.decoding = 'async'; img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = coverUrl; });
}
// Palette sampling decodes full images; run at most 3 at once so a big library doesn't stall the UI.
let paletteActive = 0; const paletteQueue = [];
function pumpPaletteQueue() {
  while (paletteActive < 3 && paletteQueue.length) { paletteActive += 1; const job = paletteQueue.shift(); job().finally(() => { paletteActive -= 1; pumpPaletteQueue(); }); }
}
function runPaletteJob(fn) { return new Promise((resolve, reject) => { paletteQueue.push(() => fn().then(resolve, reject)); pumpPaletteQueue(); }); }
function ensureArtworkPalette(coverUrl, onReady) {
  if (!coverUrl) return DEFAULT_PALETTE;
  if (artworkPaletteCache.has(coverUrl)) return artworkPaletteCache.get(coverUrl);
  if (!artworkPaletteInFlight.has(coverUrl)) {
    const p = runPaletteJob(async () => { const img = await loadImageForSampling(coverUrl); const pal = img ? samplePaletteFromImage(img) : DEFAULT_PALETTE; artworkPaletteCache.set(coverUrl, pal); return pal; }).finally(() => artworkPaletteInFlight.delete(coverUrl));
    artworkPaletteInFlight.set(coverUrl, p);
  }
  if (typeof onReady === 'function') artworkPaletteInFlight.get(coverUrl).then((pal) => onReady(pal));
  return DEFAULT_PALETTE;
}
function applyPaletteVars(el, palette) {
  if (!el || !palette) return;
  el.style.setProperty('--album-accent', palette.accent); el.style.setProperty('--album-accent-2', palette.accent2);
  el.style.setProperty('--album-surface', palette.surface); el.style.setProperty('--album-surface-strong', palette.surfaceStrong);
  el.style.setProperty('--album-border', palette.border); el.style.setProperty('--album-glow', palette.glow);
}
function getCommunityListens(track) {
  const plays = Number(track?.remoteMeta?.playcount) || 0, listeners = Number(track?.remoteMeta?.listeners) || 0;
  return plays > 0 ? plays : listeners;
}
function getAlbumPopularityMap(albumTracks) {
  const ranked = [...albumTracks].filter((t) => getCommunityListens(t) > 0).sort((a, b) => getCommunityListens(b) - getCommunityListens(a));
  const map = new Map();
  ranked.slice(0, TOP_LIMIT).forEach((t, idx) => map.set(t.id, { isPopular: true, rank: idx + 1, listens: getCommunityListens(t) }));
  return map;
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const trackDir = (t) => { const fp = String(t?.filePath || '').replace(/\\/g, '/'), i = fp.lastIndexOf('/'); return (i > 0 ? fp.slice(0, i) : '').replace(/\/(?:cd|disc|disk)\s*\d+$/i, '').toLowerCase(); };
// Album names that live in more than one folder (e.g. two different "Greatest Hits") are split by folder; others group by name only.
let splitCache = { ref: null, len: -1, set: new Set() };
function getSplitNames() {
  const list = Array.isArray(state.tracks) ? state.tracks : [];
  if (splitCache.ref === list && splitCache.len === list.length) return splitCache.set;
  const dirs = new Map();
  for (const t of list) { if (!hasAlbumTag(t)) continue; const n = t.album.trim(); if (!dirs.has(n)) dirs.set(n, new Set()); dirs.get(n).add(trackDir(t)); }
  const set = new Set(); dirs.forEach((d, n) => { if (d.size > 1) set.add(n); });
  splitCache = { ref: list, len: list.length, set }; return set;
}
export function resolveAlbumKey(track) {
  if (!hasAlbumTag(track)) return SINGLES_LABEL;
  const name = track.album.trim();
  return getSplitNames().has(name) ? `${name}${KEY_SEP}${trackDir(track)}` : name;
}
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : Infinity);
function compareAlbumTracks(a, b) {
  const da = Number(a.discNumber) || 0, db = Number(b.discNumber) || 0; if (da !== db) return da - db;
  const ta = num(a.trackNumber), tb = num(b.trackNumber); if (ta !== tb) return ta === Infinity ? 1 : tb === Infinity ? -1 : ta - tb;
  return collator.compare(String(a.filePath || a.fileName || a.title || ''), String(b.filePath || b.fileName || b.title || ''));
}
function groupByAlbum(tracks) {
  const map = new Map();
  for (const track of tracks) {
    const key = resolveAlbumKey(track), albumName = hasAlbumTag(track) ? track.album.trim() : SINGLES_LABEL;
    if (!map.has(key)) map.set(key, { key, albumName, artist: '', lookupArtist: '', cover: track.cover || '', tracks: [], isSingles: key === SINGLES_LABEL });
    const entry = map.get(key); entry.tracks.push(track);
    if (!entry.cover && track.cover) entry.cover = track.cover;
  }
  const out = Array.from(map.values());
  for (const e of out) {
    e.tracks.sort(compareAlbumTracks);
    const artists = [...new Set(e.tracks.map((t) => String(t.artist || '').trim()).filter(Boolean))];
    e.lookupArtist = artists.length === 1 ? artists[0] : '';
    e.artist = e.isSingles ? '' : artists.length > 1 ? 'Various Artists' : (artists[0] || 'Unknown Artist');
  }
  return out.sort((a, b) => Number(a.isSingles) - Number(b.isSingles));
}
function ensureAlbumInfoLoaded(albumName, artistName, key) {
  if (!albumName || !artistName) return;
  const ck = `${albumName.toLowerCase()}::${artistName.toLowerCase()}`;
  if (albumMetaCache.has(ck) || albumMetaInFlight.has(ck) || !window.adiophile?.fetchAlbumInfo) return;
  albumMetaInFlight.add(ck);
  window.adiophile.fetchAlbumInfo(albumName, artistName)
    .then((info) => { albumMetaCache.set(ck, info || null); if (info && state.selectedAlbumKey === key) notify(); })
    .catch(() => {}).finally(() => albumMetaInFlight.delete(ck));
}
function bindAlbumTrackStackEvents(stackEl, contextTrackIds) {
  if (!stackEl) return;
  stackEl.addEventListener('click', (e) => {
    const favBtn = e.target.closest('[data-action="fav"]');
    if (favBtn?.dataset.trackId) { e.preventDefault(); e.stopPropagation(); toggleTrackFavorite(favBtn.dataset.trackId); notify(); return; }
    const menuBtn = e.target.closest('[data-action="menu"], .track-menu-btn');
    if (menuBtn) {
      e.preventDefault(); e.stopPropagation();
      const row = menuBtn.closest('.track-item[data-track-id]'), trackId = menuBtn.dataset.trackId || row?.dataset.trackId; if (!trackId) return;
      const rect = menuBtn.getBoundingClientRect(); openTrackContextMenu(trackId, rect.right - 228, rect.bottom + 6); return;
    }
    if (e.target.closest('button, input, select, [role="button"], .track-actions')) return;
    const row = e.target.closest('.track-item[data-track-id]');
    if (row?.dataset.trackId) playTrackById(row.dataset.trackId, false, contextTrackIds);
  });
  stackEl.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.track-item[data-track-id]'); if (!row?.dataset.trackId) return;
    e.preventDefault(); e.stopPropagation(); openTrackContextMenu(row.dataset.trackId, e.clientX, e.clientY);
  });
}

export function renderAlbumsView(container, tracks) {
  const query = String(state.searchQuery || '').trim(), albumTracks = Array.isArray(tracks) ? tracks : [], baseAlbums = groupByAlbum(albumTracks);
  let albums = baseAlbums;
  if (query) {
    const albumSearchEntries = baseAlbums.map((a) => ({ id: a.key, title: a.albumName, artist: a.artist, cover: a.cover, trackCount: a.tracks.length, _album: a }));
    const res = runAllSearch({ tracks: albumTracks, albums: albumSearchEntries }, query, state.searchScope || 'all'), scoreByAlbum = new Map();
    for (const g of res.groups.albums) { const name = g.item._album.key; scoreByAlbum.set(name, Math.max(scoreByAlbum.get(name) || 0, Number(g.score) || 0)); }
    for (const g of [...res.groups.tracks, ...res.groups.lyrics]) {
      if (!g?.item) continue;
      const name = resolveAlbumKey(g.item); scoreByAlbum.set(name, Math.max(scoreByAlbum.get(name) || 0, (Number(g.score) || 0) * 0.7));
    }
    albums = baseAlbums.filter((a) => scoreByAlbum.has(a.key)).sort((a, b) => (scoreByAlbum.get(b.key) || 0) - (scoreByAlbum.get(a.key) || 0));
  }
  if (!albums.length) {
    const empty = document.createElement('div'); empty.className = 'empty-state';
    empty.textContent = query ? `No albums match "${query}".` : 'No albums found. Select a music folder in Settings.';
    container.appendChild(empty); return;
  }

  // Resolve by key (fallback: plain name). A stale/removed album returns to the grid instead of silently showing another album.
  let selectedAlbum = null;
  if (state.selectedAlbumKey) {
    selectedAlbum = baseAlbums.find((a) => a.key === state.selectedAlbumKey) || baseAlbums.find((a) => a.albumName === state.selectedAlbumKey) || null;
    if (!selectedAlbum) state.selectedAlbumKey = null;
  }
  if (selectedAlbum) {
    const album = selectedAlbum;
    const cacheKey = `${album.albumName.toLowerCase()}::${album.lookupArtist.toLowerCase()}`;
    if (!album.isSingles) ensureAlbumInfoLoaded(album.albumName, album.lookupArtist, album.key);
    const albumInfo = albumMetaCache.get(cacheKey) || null, totalSec = album.tracks.reduce((acc, t) => acc + (t.duration || 0), 0);
    const totalListens = album.tracks.reduce((acc, t) => acc + getCommunityListens(t), 0), totalListensCompact = formatCompactCount(totalListens);
    const popMap = getAlbumPopularityMap(album.tracks);
    const topThree = [...album.tracks].filter((t) => getCommunityListens(t) > 0).sort((a, b) => getCommunityListens(b) - getCommunityListens(a)).slice(0, TOP_LIMIT);
    const hasStreamPopularity = topThree.length > 0;
    const displayedTracks = state.albumSortByPopular && hasStreamPopularity ? [...album.tracks].sort((a, b) => getCommunityListens(b) - getCommunityListens(a)) : album.tracks;
    const albumTrackIds = displayedTracks.map((t) => t.id).filter(Boolean), safeCover = resolveCoverSrc(album.cover), initialPalette = ensureArtworkPalette(safeCover);

    const detail = document.createElement('div'); detail.className = 'album-detail'; applyPaletteVars(detail, initialPalette);
    if (safeCover) {
      const wash = document.createElement('div'); wash.className = 'album-detail-ambient'; wash.setAttribute('aria-hidden', 'true');
      wash.style.backgroundImage = `linear-gradient(180deg, rgba(16, 12, 26, 0.42) 0%, rgba(16, 12, 26, 0.96) 100%), url("${safeCover.replace(/"/g, '%22')}")`;
      detail.appendChild(wash);
    }

    const detailContent = document.createElement('div'); detailContent.className = 'album-detail-content';
    const topBar = document.createElement('div'); topBar.className = 'view-top-bar';
    const backBtn = document.createElement('button'); backBtn.className = 'small-pill-btn'; backBtn.appendChild(createPillIconLabel('arrowLeft', 'All Albums', { size: 14 }));
    backBtn.addEventListener('click', () => { state.selectedAlbumKey = null; notify(); });
    topBar.appendChild(backBtn); detailContent.appendChild(topBar);

    const hero = document.createElement('div'); hero.className = 'album-hero';
    const art = document.createElement('img'); art.className = 'album-hero-art';
    if (safeCover) { art.src = safeCover; art.style.visibility = 'visible'; } else { art.removeAttribute('src'); art.style.visibility = 'hidden'; }
    art.alt = album.albumName; art.decoding = 'async';

    const meta = document.createElement('div'); meta.className = 'album-hero-meta';
    const kicker = document.createElement('div'); kicker.className = 'view-eyebrow'; kicker.textContent = 'Album';
    const title = document.createElement('div'); title.className = 'album-hero-title'; title.textContent = album.albumName;

    const infoGrid = document.createElement('div'); infoGrid.className = 'album-info-grid';
    [album.artist, `${album.tracks.length} ${album.tracks.length === 1 ? 'track' : 'tracks'}`, formatClock(totalSec), totalListensCompact ? `${totalListensCompact} plays` : null, albumInfo?.year ? `${albumInfo.year}` : null, albumInfo?.tags?.length ? albumInfo.tags.slice(0, 2).join(' · ') : null]
      .filter(Boolean).forEach((txt) => { const span = document.createElement('span'); span.className = 'album-meta-pill'; span.textContent = txt; infoGrid.appendChild(span); });

    const btns = document.createElement('div'); btns.className = 'album-hero-actions';
    const playAll = document.createElement('button'); playAll.className = 'add-files-btn settings-primary-btn'; playAll.appendChild(createPillIconLabel('play', 'Play', { size: 13, fill: 'currentColor' }));
    playAll.addEventListener('click', () => { if (albumTrackIds.length) playCollectionTracks(albumTrackIds, false, albumTrackIds[0]); });
    const shuffleAll = document.createElement('button'); shuffleAll.className = 'small-pill-btn'; shuffleAll.appendChild(createPillIconLabel('shuffle', 'Shuffle', { size: 13 }));
    shuffleAll.addEventListener('click', () => { if (albumTrackIds.length) playCollectionTracks(albumTrackIds, true); });
    btns.append(playAll, shuffleAll);
    const addToPlaylistSelect = buildAddAlbumToPlaylistControl(albumTrackIds); if (addToPlaylistSelect) btns.appendChild(addToPlaylistSelect);
    if (hasStreamPopularity) {
      const popSortBtn = document.createElement('button'); popSortBtn.className = `small-pill-btn ${state.albumSortByPopular ? 'active-pill' : ''}`;
      popSortBtn.appendChild(createPillIconLabel('star', 'Top 3', { size: 13 }));
      popSortBtn.addEventListener('click', () => { state.albumSortByPopular = !state.albumSortByPopular; notify(); });
      btns.appendChild(popSortBtn);
    }

    meta.append(kicker, title, infoGrid);
    if (hasStreamPopularity) {
      const topStrip = document.createElement('div'); topStrip.className = 'album-top3-strip';
      topThree.forEach((t, idx) => {
        const countLabel = formatCompactCount(getCommunityListens(t));
        const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'album-top3-chip';
        chip.textContent = `#${idx + 1} ${getDisplayTitle(t)}${countLabel ? ` · ${countLabel}` : ''}`;
        chip.addEventListener('click', (e) => { e.stopPropagation(); playTrackById(t.id, false, albumTrackIds); });
        topStrip.appendChild(chip);
      });
      meta.appendChild(topStrip);
    }
    meta.appendChild(btns); hero.append(art, meta); detailContent.appendChild(hero);

    const stack = document.createElement('div'); stack.className = 'tracks-stack'; bindAlbumTrackStackEvents(stack, albumTrackIds);
    displayedTracks.forEach((track, i) => {
      const info = popMap.get(track.id) || null, row = renderTrackRow(track, i + 1, info);
      // Every row on an album page shares the artist and album, so show something useful instead (format/bitrate), unless artists differ.
      { const sub = row.querySelector('.track-artist'); if (sub && album.artist !== 'Various Artists' && !album.isSingles) { const fmt = String(track.formatInfo || '').split(' ')[0]; const txt = [fmt, track.bitrate ? `${track.bitrate} kbps` : ''].filter(Boolean).join(' · '); if (txt) sub.textContent = txt; else sub.remove(); } }
      if (info?.rank) {
        const rankTag = document.createElement('span'); rankTag.className = 'album-row-rank'; rankTag.textContent = `#${info.rank}`;
        (row.querySelector('.track-title-wrap, .track-title, .track-main') || row).appendChild(rankTag);
      }
      stack.appendChild(row);
    });
    detailContent.appendChild(stack); detail.appendChild(detailContent); container.appendChild(detail);

    if (safeCover && !artworkPaletteCache.has(safeCover)) {
      ensureArtworkPalette(safeCover, (pal) => { if (detail.isConnected) applyPaletteVars(detail, pal); });
    }
    return;
  }

  const header = document.createElement('div'); header.className = 'section-editorial-header';
  const headerText = document.createElement('div'), eyebrow = document.createElement('div'); eyebrow.className = 'view-eyebrow'; eyebrow.textContent = 'Library';
  const heading = document.createElement('h2'); heading.className = 'section-editorial-title'; heading.textContent = `Albums (${albums.length})`;
  headerText.append(eyebrow, heading);
  const shuffleBtn = document.createElement('button'); shuffleBtn.className = 'small-pill-btn'; shuffleBtn.appendChild(createPillIconLabel('shuffle', 'Shuffle', { size: 13 }));
  shuffleBtn.addEventListener('click', () => { const poolIds = albums.flatMap((a) => a.tracks.map((t) => t.id)).filter(Boolean); if (poolIds.length) playCollectionTracks(poolIds, true); });
  header.append(headerText, shuffleBtn); container.appendChild(header);

  const grid = document.createElement('div'); grid.className = 'albums-grid';
  albums.forEach((album) => {
    const safeCover = resolveCoverSrc(album.cover), initialPalette = ensureArtworkPalette(safeCover);
    const item = document.createElement('div'); item.className = 'album-item'; applyPaletteVars(item, initialPalette);
    item.addEventListener('click', () => { state.selectedAlbumKey = album.key; state.albumSortByPopular = false; notify(); });
    makeActivatable(item, album.albumName);
    const artBox = document.createElement('div'); artBox.className = 'album-art-box';
    const img = document.createElement('img');
    if (safeCover) { img.src = safeCover; img.style.visibility = 'visible'; } else { img.removeAttribute('src'); img.style.visibility = 'hidden'; }
    img.alt = album.albumName; img.decoding = 'async'; img.loading = 'lazy'; artBox.appendChild(img);
    const accentSwatch = document.createElement('span'); accentSwatch.className = 'album-art-swatch'; accentSwatch.setAttribute('aria-hidden', 'true'); artBox.appendChild(accentSwatch);
    const name = document.createElement('div'); name.className = 'album-name'; name.textContent = album.albumName;
    const topInAlbum = [...album.tracks].filter((t) => getCommunityListens(t) > 0).sort((a, b) => getCommunityListens(b) - getCommunityListens(a))[0];
    const sub = document.createElement('div'); sub.className = 'album-sub';
    sub.textContent = topInAlbum ? `#1 ${getDisplayTitle(topInAlbum)} · ${album.tracks.length === 1 ? '1 track' : album.tracks.length + ' tracks'}` : (album.artist ? `${album.artist} · ` : '') + (album.tracks.length === 1 ? '1 track' : `${album.tracks.length} tracks`);
    item.append(artBox, name, sub); grid.appendChild(item);
    if (safeCover && !artworkPaletteCache.has(safeCover)) {
      ensureArtworkPalette(safeCover, (pal) => { if (item.isConnected) applyPaletteVars(item, pal); });
    }
  });
  container.appendChild(grid);
}