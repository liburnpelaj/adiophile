import { state, notify, persistAdiophileState, getCurrentTrack, formatClock } from '../../state/store.js';
import {
  playTrackById,
  togglePlayback,
  toggleTrackFavorite,
  playCollectionTracks,
  appendTrackToQueue,
  resolveMediaImageSrc
} from '../../audio/engine.js';
import { createIcon, makeActivatable } from '../../ui/icons.js';
import { showUndoToast } from '../../ui/toast.js';
import { runAllSearch } from '../../search/searchEngine.js';
import { openTrackContextMenu } from '../home/trackOverlays.js';

const PLAYLIST_ACCENTS = [
  '#a855f7',
  '#ec4899',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444'
];

let editorState = {
  open: false,
  editingId: null,
  name: '',
  description: '',
  accent: PLAYLIST_ACCENTS[0]
};

let activePlaylistId = null;
let playlistLocalFilter = '';

function getDisplayTitle(track) {
  if (track?.title && String(track.title).trim()) return String(track.title).trim();
  if (track?.fileName && String(track.fileName).trim()) {
    return String(track.fileName).trim().replace(/\.[^/.]+$/, '');
  }
  if (track?.filePath && String(track.filePath).trim()) {
    const base = String(track.filePath).split(/[\\/]/).pop() || '';
    const stripped = base.replace(/\.[^/.]+$/, '').trim();
    if (stripped) return stripped;
  }
  return 'Untitled';
}

function getDisplayArtist(track) {
  if (track?.artist && String(track.artist).trim()) return String(track.artist).trim();
  return 'Unknown Artist';
}

function formatTotalSeconds(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs > 0) return `${hrs} hr ${mins} min`;
  return `${mins} min`;
}

export function getPlaylistsViewSignature() {
  return [
    activePlaylistId || '',
    playlistLocalFilter || '',
    editorState.open ? 1 : 0,
    editorState.editingId || '',
    editorState.accent || '',
    state.searchQuery || '',
    state.searchScope || 'all',
    (state.customPlaylists || [])
      .map(
        (pl) =>
          `${pl.id}:${pl.name}:${pl.description || ''}:${pl.accent || ''}:${(pl.trackIds || []).join(';')}`
      )
      .join('|')
  ].join('|');
}

function saveStateSafe(opts) {
  try {
    persistAdiophileState(opts);
  } catch {
    persistAdiophileState();
  }
}

function enqueuePlaylistTracks(trackIds) {
  if (!Array.isArray(trackIds) || !trackIds.length) return;
  for (const id of trackIds) {
    if (id && !state.queue.includes(id)) {
      appendTrackToQueue(id);
    }
  }
}

const resolveCoverSrc = resolveMediaImageSrc;

// id -> track lookup, rebuilt only when the library array changes (was an O(n) scan per playlist track per render).
let trackMapCache = { ref: null, len: -1, map: new Map() };
function getTrackMap() {
  const list = Array.isArray(state.tracks) ? state.tracks : [];
  if (trackMapCache.ref === list && trackMapCache.len === list.length) return trackMapCache.map;
  const map = new Map(); for (const t of list) if (t) map.set(t.id, t);
  trackMapCache = { ref: list, len: list.length, map }; return map;
}

function applyCoverOrHide(img, src) {
  const safe = resolveCoverSrc(src);
  if (safe) {
    img.src = safe;
    img.style.visibility = 'visible';
  } else {
    img.removeAttribute('src');
    img.style.visibility = 'hidden';
  }
}

function openCreateEditor() {
  editorState = {
    open: true,
    editingId: null,
    name: '',
    description: '',
    accent: PLAYLIST_ACCENTS[0]
  };
  notify();
}

function openEditEditor(pl) {
  editorState = {
    open: true,
    editingId: pl.id,
    name: pl.name || '',
    description: pl.description || '',
    accent: pl.accent || PLAYLIST_ACCENTS[0]
  };
  notify();
}

function closeEditor() {
  editorState.open = false;
  editorState.editingId = null;
  editorState.name = '';
  editorState.description = '';
  editorState.accent = PLAYLIST_ACCENTS[0];
  notify();
}

function saveEditor(nameInputEl, descInputEl) {
  const rawName = nameInputEl ? nameInputEl.value : editorState.name;
  const rawDesc = descInputEl ? descInputEl.value : editorState.description;
  const trimmedName = String(rawName || '').trim();
  if (!trimmedName) {
    if (nameInputEl) nameInputEl.focus();
    return;
  }

  if (!Array.isArray(state.customPlaylists)) {
    state.customPlaylists = [];
  }

  const trimmedDesc = String(rawDesc || '').trim();
  const accent = editorState.accent || PLAYLIST_ACCENTS[0];

  if (editorState.editingId) {
    const existing = state.customPlaylists.find((p) => p.id === editorState.editingId);
    if (existing) {
      existing.name = trimmedName;
      existing.description = trimmedDesc;
      existing.accent = accent;
    }
  } else {
    const newId = `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    state.customPlaylists.push({
      id: newId,
      name: trimmedName,
      description: trimmedDesc,
      accent,
      trackIds: []
    });
    activePlaylistId = newId;
    playlistLocalFilter = '';
  }

  editorState = {
    open: false,
    editingId: null,
    name: '',
    description: '',
    accent: PLAYLIST_ACCENTS[0]
  };

  saveStateSafe({ includeTracks: true });
  notify();
}

function deletePlaylistById(playlistId) {
  const list = state.customPlaylists || [], target = list.find((x) => x.id === playlistId), targetIndex = list.indexOf(target);
  state.customPlaylists = (state.customPlaylists || []).filter((x) => x.id !== playlistId);
  if (editorState.editingId === playlistId) {
    editorState.open = false;
    editorState.editingId = null;
  }
  if (activePlaylistId === playlistId) {
    activePlaylistId = null;
    playlistLocalFilter = '';
  }
  saveStateSafe({ includeTracks: true });
  notify();
  if (target) showUndoToast(`Deleted playlist "${target.name}"`, () => {
    if ((state.customPlaylists || []).some((x) => x.id === target.id)) return;
    const next = [...(state.customPlaylists || [])]; next.splice(Math.min(Math.max(targetIndex, 0), next.length), 0, target);
    state.customPlaylists = next; saveStateSafe({ includeTracks: true }); notify();
  });
}

function removeTrackFromPlaylist(playlistId, trackId) {
  const pl = (state.customPlaylists || []).find((p) => p.id === playlistId);
  if (!pl || !Array.isArray(pl.trackIds)) return;
  pl.trackIds = pl.trackIds.filter((id) => id !== trackId);
  saveStateSafe({ includeTracks: true });
  notify();
}

function getFilteredPlaylists(playlists, query) {
  const trimmed = String(query || '').trim();
  if (!trimmed) return playlists;

  const searchEntries = playlists.map((pl) => ({
    id: pl.id,
    name: pl.name,
    description: pl.description || '',
    trackIds: Array.isArray(pl.trackIds) ? pl.trackIds : [],
    _pl: pl
  }));

  const res = runAllSearch(
    { tracks: state.tracks || [], playlists: searchEntries },
    trimmed,
    state.searchScope || 'all'
  );

  const matchedIds = new Set(res.groups.playlists.map((entry) => entry.item._pl.id));
  const matchedTrackIds = new Set(
    [...res.groups.tracks, ...res.groups.lyrics].map((entry) => entry.item?.id).filter(Boolean)
  );

  return playlists.filter((pl) => {
    if (matchedIds.has(pl.id)) return true;
    const plTrackIds = Array.isArray(pl.trackIds) ? pl.trackIds : [];
    return plTrackIds.some((tid) => matchedTrackIds.has(tid));
  });
}

function getFilteredPlaylistTracks(tracks, query, scope = 'all') {
  const trimmed = String(query || '').trim();
  if (!trimmed) return tracks;

  const res = runAllSearch({ tracks }, trimmed, scope);
  const seen = new Set();
  const out = [];
  for (const entry of [...res.groups.tracks, ...res.groups.lyrics]) {
    if (entry?.item && !seen.has(entry.item.id)) {
      seen.add(entry.item.id);
      out.push(entry.item);
    }
  }
  return out;
}

function renderPlaylistEditorBar() {
  if (!editorState.open) return null;

  const isEditing = Boolean(editorState.editingId);
  const accent = editorState.accent || PLAYLIST_ACCENTS[0];

  const box = document.createElement('div');
  box.className = 'playlist-inline-form playlist-studio-sheet no-drag';
  box.style.setProperty('--pl-accent', accent);
  box.addEventListener('click', (e) => e.stopPropagation());

  const topRow = document.createElement('div');
  topRow.className = 'playlist-inline-top';

  const modeBadge = document.createElement('span');
  modeBadge.className = 'playlist-inline-mode';
  modeBadge.textContent = isEditing ? 'Edit Playlist Details' : 'New Playlist';

  topRow.appendChild(modeBadge);
  box.appendChild(topRow);

  const fields = document.createElement('div');
  fields.className = 'playlist-inline-fields';

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'playlist-modal-input';
  nameInput.placeholder = 'Playlist name...';
  nameInput.value = editorState.name;
  nameInput.addEventListener('input', (e) => {
    editorState.name = e.target.value;
  });

  const descInput = document.createElement('input');
  descInput.type = 'text';
  descInput.className = 'playlist-modal-input playlist-modal-input-sub';
  descInput.placeholder = 'Description or mood (optional)...';
  descInput.value = editorState.description;
  descInput.addEventListener('input', (e) => {
    editorState.description = e.target.value;
  });

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      saveEditor(nameInput, descInput);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeEditor();
    }
  };

  nameInput.addEventListener('keydown', handleKeyDown);
  descInput.addEventListener('keydown', handleKeyDown);

  fields.appendChild(nameInput);
  fields.appendChild(descInput);

  const controls = document.createElement('div');
  controls.className = 'playlist-inline-controls';

  const swatches = document.createElement('div');
  swatches.className = 'playlist-swatch-row';

  PLAYLIST_ACCENTS.forEach((hex) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    const isSelected = editorState.accent === hex;
    swatch.className = `playlist-color-swatch ${isSelected ? 'is-selected' : ''}`;
    swatch.style.setProperty('--pl-accent', hex);
    swatch.setAttribute('aria-label', `Select accent color ${hex}`);
    swatch.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      editorState.name = nameInput.value;
      editorState.description = descInput.value;
      editorState.accent = hex;
      notify();
    });
    swatches.appendChild(swatch);
  });

  const btns = document.createElement('div');
  btns.className = 'playlist-modal-footer';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'small-pill-btn';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeEditor();
  });

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'small-pill-btn settings-primary-btn playlist-studio-save-btn';
  saveBtn.textContent = isEditing ? 'Save' : 'Create';
  saveBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    saveEditor(nameInput, descInput);
  });

  btns.appendChild(cancelBtn);
  btns.appendChild(saveBtn);

  controls.appendChild(swatches);
  controls.appendChild(btns);

  box.appendChild(fields);
  box.appendChild(controls);

  requestAnimationFrame(() => nameInput.focus());
  return box;
}

function renderArtworkSurface(targetEl, ids, fallbackTitle, iconSize) {
  const trackMap = getTrackMap(), covers = [];
  for (const id of ids) { const c = trackMap.get(id)?.cover; if (c) covers.push(c); if (covers.length >= 4) break; }

  if (covers.length >= 4) {
    const collage = document.createElement('div');
    collage.className = 'apple-tile-collage';
    covers.slice(0, 4).forEach((src) => {
      const tile = document.createElement('img');
      applyCoverOrHide(tile, src);
      tile.alt = fallbackTitle;
      tile.decoding = 'async';
      collage.appendChild(tile);
    });
    targetEl.appendChild(collage);
    return;
  }

  if (!covers.length) {
    const emptyArt = document.createElement('div');
    emptyArt.className = 'apple-tile-empty-art';
    emptyArt.appendChild(createIcon('playlists', { size: iconSize, strokeWidth: 1.65 }));
    targetEl.appendChild(emptyArt);
    return;
  }

  const img = document.createElement('img');
  applyCoverOrHide(img, covers[0]);
  img.alt = fallbackTitle;
  img.decoding = 'async';
  targetEl.appendChild(img);
}

function buildAppleTileCard(pl, validIds, totalSec) {
  const accent = pl.accent || PLAYLIST_ACCENTS[0];

  const tile = document.createElement('article');
  tile.className = 'smart-card playlist-collection-card playlist-studio-card apple-playlist-tile';
  tile.style.setProperty('--pl-accent', accent);
  makeActivatable(tile, pl.name);
  tile.addEventListener('click', () => {
    activePlaylistId = pl.id;
    playlistLocalFilter = '';
    editorState.open = false;
    editorState.editingId = null;
    notify();
  });

  const frame = document.createElement('div');
  frame.className = 'apple-playlist-cover-frame';

  const mediaWrap = document.createElement('div');
  mediaWrap.className = 'apple-tile-cover-media';
  renderArtworkSurface(mediaWrap, validIds, pl.name, 40);
  frame.appendChild(mediaWrap);

  if (validIds.length > 0) {
    const quickPlayBtn = document.createElement('button');
    quickPlayBtn.type = 'button';
    quickPlayBtn.className = 'apple-tile-play-btn no-drag';
    quickPlayBtn.setAttribute('aria-label', `Play ${pl.name}`);
    quickPlayBtn.title = `Play ${pl.name}`;
    quickPlayBtn.appendChild(createIcon('play', { size: 15, fill: 'currentColor', strokeWidth: 1.8 }));
    quickPlayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      playCollectionTracks(validIds, false, validIds[0]);
    });
    frame.appendChild(quickPlayBtn);
  }

  tile.appendChild(frame);

  const textBlock = document.createElement('div');
  textBlock.className = 'apple-tile-text';

  const titleRow = document.createElement('div');
  titleRow.className = 'playlist-card-title-row';

  const dot = document.createElement('span');
  dot.className = 'playlist-accent-dot';
  dot.style.setProperty('--pl-accent', accent);

  const t = document.createElement('div');
  t.className = 'smart-card-title apple-tile-title';
  t.textContent = pl.name;

  titleRow.appendChild(dot);
  titleRow.appendChild(t);

  const metaLine = document.createElement('div');
  metaLine.className = 'smart-card-count apple-tile-meta';
  const countLabel = validIds.length
    ? `${validIds.length} ${validIds.length === 1 ? 'song' : 'songs'} · ${formatTotalSeconds(totalSec)}`
    : 'Empty playlist';
  metaLine.textContent = pl.description ? `${countLabel} · ${pl.description}` : countLabel;

  textBlock.appendChild(titleRow);
  textBlock.appendChild(metaLine);
  tile.appendChild(textBlock);

  return tile;
}

function buildHeroArtwork(ids, fallbackTitle) {
  const heroArt = document.createElement('div');
  heroArt.className = 'apple-playlist-hero-art';
  renderArtworkSurface(heroArt, ids, fallbackTitle, 48);
  return heroArt;
}

function buildPlaylistTrackStack(pl, tracks, validIds, activeFilterText) {
  if (!tracks.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state playlist-empty-state';
    empty.textContent = activeFilterText
      ? `No songs in "${pl.name}" match "${activeFilterText}".`
      : 'No songs in this playlist yet.';
    return empty;
  }

  const current = getCurrentTrack();
  const stack = document.createElement('div');
  stack.className = 'tracks-stack playlist-tracks-stack playlist-stream-list';

  tracks.forEach((t, idx) => {
    const displayTitle = getDisplayTitle(t);
    const displayArtist = getDisplayArtist(t);
    const isCurrent = Boolean(current && current.id === t.id);
    const isPlayingCurrent = Boolean(isCurrent && state.isPlaying);

    const row = document.createElement('div');
    row.className = `track-item playlist-stream-row ${isCurrent ? 'active' : ''}`;
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openTrackContextMenu(track.id, e.clientX, e.clientY); });
    row.addEventListener('click', () => {
      if (isCurrent) {
        togglePlayback();
        notify();
      } else {
        playTrackById(t.id, false, validIds);
      }
    });

    const leftCell = document.createElement('div');
    leftCell.className = 'track-left playlist-stream-left';

    const idxEl = document.createElement('span');
    idxEl.className = 'track-index playlist-stream-index';
    idxEl.textContent = isPlayingCurrent ? '▶' : String(idx + 1).padStart(2, '0');

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = `fav-toggle ${t.favorite ? 'is-fav' : ''}`;
    favBtn.title = t.favorite ? 'Remove from favorites' : 'Add to favorites';
    favBtn.appendChild(
      createIcon(t.favorite ? 'heartFilled' : 'heart', {
        size: 15,
        strokeWidth: 1.9,
        color: t.favorite ? 'var(--heart-red, #c62828)' : 'currentColor'
      })
    );
    favBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTrackFavorite(t.id, e);
    });

    const textWrap = document.createElement('div');
    textWrap.className = 'track-text playlist-stream-text';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'track-title';
    titleSpan.textContent = displayTitle;

    const artistSpan = document.createElement('span');
    artistSpan.className = 'track-artist';
    artistSpan.textContent = displayArtist;

    textWrap.appendChild(titleSpan);
    textWrap.appendChild(artistSpan);

    leftCell.appendChild(idxEl);
    leftCell.appendChild(favBtn);
    leftCell.appendChild(textWrap);

    const rightCell = document.createElement('div');
    rightCell.className = 'track-right playlist-stream-right';

    if (t.album) {
      const albumSpan = document.createElement('span');
      albumSpan.className = 'track-meta-chip playlist-stream-album';
      albumSpan.textContent = t.album;
      rightCell.appendChild(albumSpan);
    }

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'track-remove-pl-btn no-drag';
    rmBtn.title = `Remove from "${pl.name}"`;
    rmBtn.appendChild(createIcon('minus', { size: 14, strokeWidth: 2 }));
    rmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeTrackFromPlaylist(pl.id, t.id);
    });

    const durSpan = document.createElement('span');
    durSpan.className = 'track-time playlist-stream-time';
    durSpan.textContent = isPlayingCurrent ? 'Playing' : formatClock(t.duration || 0);

    rightCell.appendChild(rmBtn);
    rightCell.appendChild(durSpan);

    row.appendChild(leftCell);
    row.appendChild(rightCell);
    stack.appendChild(row);
  });

  return stack;
}

function renderOpenedPlaylistView(container, pl, globalQuery = '') {
  const accent = pl.accent || PLAYLIST_ACCENTS[0];
  const ids = Array.isArray(pl.trackIds) ? pl.trackIds : [];
  const trackMap = getTrackMap();
  const allTracks = ids
    .map((id) => trackMap.get(id))
    .filter(Boolean);

  const uniqueArtistsCount = new Set(
    allTracks.map((t) => getDisplayArtist(t).toLowerCase()).filter(Boolean)
  ).size;

  const computeTracks = () => {
    const afterGlobal = getFilteredPlaylistTracks(
      allTracks,
      globalQuery,
      state.searchScope || 'all'
    );
    const filtered = getFilteredPlaylistTracks(afterGlobal, playlistLocalFilter, 'all');
    const validIds = filtered.map((t) => t.id);
    const totalSec = filtered.reduce((sum, t) => sum + (Number(t.duration) || 0), 0);
    return { filtered, validIds, totalSec };
  };

  let { filtered: tracks, validIds, totalSec } = computeTracks();

  const viewWrap = document.createElement('section');
  viewWrap.className = 'playlist-detail-panel playlist-editorial-detail no-drag';
  viewWrap.style.setProperty('--pl-accent', accent);

  const topBanner = document.createElement('div');
  topBanner.className = 'apple-playlist-top-banner';

  const navRow = document.createElement('div');
  navRow.className = 'view-top-bar playlist-detail-topbar';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'small-pill-btn playlist-pill-btn';
  backBtn.textContent = '← Playlists';
  backBtn.addEventListener('click', () => {
    activePlaylistId = null;
    playlistLocalFilter = '';
    if (editorState.editingId === pl.id) {
      editorState.open = false;
      editorState.editingId = null;
    }
    notify();
  });

  const manageActions = document.createElement('div');
  manageActions.className = 'playlist-toolbar-controls';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'small-pill-btn playlist-pill-btn';
  editBtn.textContent = editorState.open && editorState.editingId === pl.id ? 'Close Editor' : 'Edit';
  editBtn.addEventListener('click', () => {
    if (editorState.open && editorState.editingId === pl.id) closeEditor();
    else openEditEditor(pl);
  });

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'small-pill-btn playlist-pill-btn';
  deleteBtn.textContent = 'Delete';
  deleteBtn.addEventListener('click', () => deletePlaylistById(pl.id));

  manageActions.appendChild(editBtn);
  manageActions.appendChild(deleteBtn);
  navRow.appendChild(backBtn);
  navRow.appendChild(manageActions);
  topBanner.appendChild(navRow);

  const hero = document.createElement('div');
  hero.className = 'playlist-hero-header';

  hero.appendChild(buildHeroArtwork(validIds.length ? validIds : ids, pl.name));

  const meta = document.createElement('div');
  meta.className = 'playlist-hero-meta';

  const kickerRow = document.createElement('div');
  kickerRow.className = 'playlist-hero-kicker-row';

  const accentDot = document.createElement('span');
  accentDot.className = 'playlist-accent-dot';
  accentDot.style.setProperty('--pl-accent', accent);

  const kicker = document.createElement('span');
  kicker.className = 'view-eyebrow playlist-hero-kicker';
  kicker.textContent = 'PLAYLIST';

  kickerRow.appendChild(accentDot);
  kickerRow.appendChild(kicker);

  const titleEl = document.createElement('h2');
  titleEl.className = 'playlist-hero-title';
  titleEl.textContent = pl.name;

  const subEl = document.createElement('p');
  subEl.className = 'playlist-hero-desc';
  subEl.textContent = pl.description || 'Curated collection';

  const statsEl = document.createElement('div');
  statsEl.className = 'playlist-hero-stats';
  const formatStatsText = () => {
    const artistPart =
      uniqueArtistsCount > 0
        ? ` · ${uniqueArtistsCount} ${uniqueArtistsCount === 1 ? 'artist' : 'artists'}`
        : '';
    return `${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'} · ${formatTotalSeconds(totalSec)}${artistPart}`;
  };
  statsEl.textContent = formatStatsText();

  const actionRow = document.createElement('div');
  actionRow.className = 'playlist-hero-actions';

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'add-files-btn settings-primary-btn playlist-play-hero-btn';
  playBtn.textContent = '▶ Play';
  playBtn.disabled = validIds.length === 0;
  playBtn.addEventListener('click', () => {
    if (!validIds.length) return;
    playCollectionTracks(validIds, false, validIds[0]);
  });

  const shuffleBtn = document.createElement('button');
  shuffleBtn.type = 'button';
  shuffleBtn.className = 'small-pill-btn playlist-secondary-hero-btn';
  shuffleBtn.textContent = 'Shuffle';
  shuffleBtn.disabled = validIds.length === 0;
  shuffleBtn.addEventListener('click', () => {
    if (!validIds.length) return;
    playCollectionTracks(validIds, true);
  });

  const queueBtn = document.createElement('button');
  queueBtn.type = 'button';
  queueBtn.className = 'small-pill-btn playlist-secondary-hero-btn';
  queueBtn.textContent = '+ Queue';
  queueBtn.disabled = validIds.length === 0;
  queueBtn.addEventListener('click', () => enqueuePlaylistTracks(validIds));

  actionRow.appendChild(playBtn);
  actionRow.appendChild(shuffleBtn);
  actionRow.appendChild(queueBtn);

  meta.appendChild(kickerRow);
  meta.appendChild(titleEl);
  meta.appendChild(subEl);
  meta.appendChild(statsEl);
  meta.appendChild(actionRow);

  hero.appendChild(meta);
  topBanner.appendChild(hero);
  viewWrap.appendChild(topBanner);

  if (editorState.open && editorState.editingId === pl.id) {
    const editBar = renderPlaylistEditorBar();
    if (editBar) viewWrap.appendChild(editBar);
  }

  const filterBar = document.createElement('div');
  filterBar.className = 'playlist-detail-filter-bar';

  const filterInput = document.createElement('input');
  filterInput.type = 'text';
  filterInput.className = 'all-tracks-inline-search playlist-filter-pill-input';
  filterInput.placeholder = 'Find in playlist...';
  filterInput.value = playlistLocalFilter;
  filterBar.appendChild(filterInput);
  viewWrap.appendChild(filterBar);

  let listNode = buildPlaylistTrackStack(
    pl,
    tracks,
    validIds,
    playlistLocalFilter.trim() || globalQuery
  );
  viewWrap.appendChild(listNode);

  filterInput.addEventListener('input', (e) => {
    playlistLocalFilter = e.target.value;
    const next = computeTracks();
    tracks = next.filtered;
    validIds = next.validIds;
    totalSec = next.totalSec;

    statsEl.textContent = formatStatsText();
    playBtn.disabled = validIds.length === 0;
    shuffleBtn.disabled = validIds.length === 0;
    queueBtn.disabled = validIds.length === 0;

    const replacement = buildPlaylistTrackStack(
      pl,
      tracks,
      validIds,
      playlistLocalFilter.trim() || globalQuery
    );
    if (listNode && listNode.parentNode) {
      listNode.parentNode.replaceChild(replacement, listNode);
    } else {
      viewWrap.appendChild(replacement);
    }
    listNode = replacement;
  });

  container.appendChild(viewWrap);
}

export function renderPlaylistsView(container) {
  if (!Array.isArray(state.customPlaylists)) {
    state.customPlaylists = [];
  }

  const query = String(state.searchQuery || '').trim();

  if (activePlaylistId) {
    const selectedPl = state.customPlaylists.find((p) => p.id === activePlaylistId);
    if (selectedPl) {
      renderOpenedPlaylistView(container, selectedPl, query);
      return;
    }
    activePlaylistId = null;
    playlistLocalFilter = '';
  }

  const visiblePlaylists = getFilteredPlaylists(state.customPlaylists, query);

  const pageHeader = document.createElement('div');
  pageHeader.className = 'section-editorial-header playlist-page-header';
  pageHeader.style.setProperty('--pl-accent', PLAYLIST_ACCENTS[0]);

  const headerLeft = document.createElement('div');
  const eyebrow = document.createElement('div');
  eyebrow.className = 'view-eyebrow';
  eyebrow.textContent = 'LIBRARY';

  const titleEl = document.createElement('h2');
  titleEl.className = 'section-editorial-title playlist-page-title';
  titleEl.textContent = 'Playlists';

  headerLeft.appendChild(eyebrow);
  headerLeft.appendChild(titleEl);

  const headerRight = document.createElement('div');
  headerRight.className = 'playlist-header-actions';

  const countPill = document.createElement('span');
  countPill.className = 'album-meta-pill';
  countPill.textContent = `${visiblePlaylists.length} ${
    visiblePlaylists.length === 1 ? 'playlist' : 'playlists'
  }`;

  const newPlBtn = document.createElement('button');
  newPlBtn.type = 'button';
  newPlBtn.className = `small-pill-btn settings-primary-btn playlist-pill-btn playlist-primary-pill ${
    editorState.open ? 'active-pill' : ''
  }`;
  newPlBtn.textContent = editorState.open ? 'Close' : '+ New Playlist';
  newPlBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (editorState.open) closeEditor();
    else openCreateEditor();
  });

  headerRight.appendChild(countPill);
  headerRight.appendChild(newPlBtn);

  pageHeader.appendChild(headerLeft);
  pageHeader.appendChild(headerRight);
  container.appendChild(pageHeader);

  const editorBar = renderPlaylistEditorBar();
  if (editorBar) container.appendChild(editorBar);

  if (!visiblePlaylists.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state playlist-empty-state';
    empty.textContent = query
      ? `No playlists match "${query}".`
      : 'No playlists yet. Create one to start curating your tracks.';
    container.appendChild(empty);
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'smart-grid playlist-cards-grid playlist-studio-grid apple-playlists-grid';

  visiblePlaylists.forEach((pl) => {
    const ids = Array.isArray(pl.trackIds) ? pl.trackIds : [];
    const trackMap = getTrackMap();
    const validIds = ids.filter((id) => trackMap.has(id));
    const totalSec = validIds.reduce((sum, id) => {
      const tr = trackMap.get(id);
      return sum + (Number(tr?.duration) || 0);
    }, 0);

    grid.appendChild(buildAppleTileCard(pl, validIds, totalSec));
  });

  container.appendChild(grid);
}