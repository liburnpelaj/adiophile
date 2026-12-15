import {
  state,
  notify,
  getCurrentTrack,
  formatClock,
  formatTotalDuration,
  persistAdiophileState
} from '../../state/store.js';
import {
  playTrackById,
  togglePlayback,
  toggleTrackFavorite,
  enqueueTrackId,
  playCollectionTracks,
  resolveMediaImageSrc
} from '../../audio/engine.js';
import { createIcon } from '../../ui/icons.js';
import { showToast } from '../../ui/toast.js';
import { runAllSearch } from '../../search/searchEngine.js';
import { openTrackContextMenu } from '../home/trackOverlays.js';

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

const resolveCoverSrc = resolveMediaImageSrc;
const sortCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
const ALL_TRACKS_PAGE = 150;
let allTracksRenderedCount = ALL_TRACKS_PAGE, allTracksListKey = '';

function getTrackFormatTag(track) {
  const raw =
    (track.formatInfo && String(track.formatInfo).trim()) ||
    (track.filePath && track.filePath.includes('.')
      ? track.filePath.split('.').pop().trim()
      : '');
  const upper = raw.toUpperCase();
  // ALAC is checked before AAC/M4A (it lives in .m4a containers); "MPEG Layer 3" is MP3.
  if (upper.includes('FLAC')) return 'FLAC';
  if (upper.includes('ALAC')) return 'ALAC';
  if (upper.includes('MP3') || upper.includes('LAYER 3') || upper.includes('LAYER3')) return 'MP3';
  if (upper.includes('AAC') || upper.includes('M4A') || upper.includes('MP4')) return 'AAC';
  if (upper.includes('WAV')) return 'WAV';
  if (upper.includes('OGG') || upper.includes('OPUS') || upper.includes('OGA')) return 'OGG';
  if (upper.includes('AIFF') || upper === 'AIF') return 'AIFF';
  return upper.split(/[\s/]/)[0] || 'OTHER';
}

function getBitrateBucket(track) {
  const br = Number(track.bitrate) || 0;
  if (br >= 700 || ['FLAC', 'WAV', 'ALAC', 'AIFF'].includes(getTrackFormatTag(track))) {
    return 'lossless';
  }
  if (br >= 320) return '320';
  if (br >= 192) return '192-319';
  if (br > 0) return 'lt192';
  return 'unknown';
}

function getDateAddedValue(track) {
  const candidates = [
    track.addedAt,
    track.dateAdded,
    track.createdAt,
    track.mtimeMs,
    track.importedAt
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
    if (typeof c === 'string' && c.trim()) {
      const parsed = Date.parse(c);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return 0;
}

function scoreTracksForQuery(tracks, query) {
  const trimmed = String(query || '').trim();
  if (!trimmed) {
    return tracks.map((track) => ({ track, score: 0 }));
  }

  const res = runAllSearch({ tracks }, trimmed, state.searchScope || 'all');
  const scoreMap = new Map();

  for (const entry of [...(res?.groups?.tracks || []), ...(res?.groups?.lyrics || [])]) {
    if (!entry?.item) continue;
    const key = entry.item.id ?? entry.item;
    const prev = scoreMap.get(key) || 0;
    const next = Number(entry.score) || 0;
    if (next > prev) scoreMap.set(key, next);
  }

  return tracks
    .filter((t) => scoreMap.has(t.id ?? t))
    .map((track) => ({ track, score: scoreMap.get(track.id ?? track) }));
}

function getFilteredAndSortedTracks() {
  const formatFilter = (state.allTracksFormatFilter || 'all').toLowerCase();
  const bitrateFilter = state.allTracksBitrateFilter || 'all';
  const activeQuery = (state.searchQuery || '').trim();
  const hasSearch = Boolean(activeQuery);
  const sortField = state.allTracksSortField || 'title';
  const sortDir = state.allTracksSortDir === 'desc' ? -1 : 1;

  const baseList = (state.tracks || []).filter((t) => {
    if (!t) return false;
    const fmt = getTrackFormatTag(t).toLowerCase();
    if (formatFilter !== 'all') {
      if (formatFilter === 'lossless') {
        if (!['flac', 'alac', 'wav', 'aiff'].includes(fmt)) return false;
      } else if (fmt !== formatFilter) {
        return false;
      }
    }

    if (bitrateFilter !== 'all') {
      const bucket = getBitrateBucket(t);
      if (bitrateFilter === '320plus') {
        const br = Number(t.bitrate) || 0;
        if (bucket !== 'lossless' && br < 320) return false;
      } else if (bucket !== bitrateFilter) {
        return false;
      }
    }

    return true;
  });

  const scoredItems = scoreTracksForQuery(baseList, activeQuery);

  // Titles are computed once per track (not once per comparison), and one shared Collator replaces repeated localeCompare calls.
  const titles = new Map();
  const titleOf = (t) => { let v = titles.get(t); if (v === undefined) { v = getDisplayTitle(t); titles.set(t, v); } return v; };
  const strOf = (v) => String(v || '');
  scoredItems.sort((a, b) => {
    if (hasSearch && b.score !== a.score) {
      return b.score - a.score;
    }

    let cmp = 0;
    switch (sortField) {
      case 'artist': cmp = sortCollator.compare(strOf(a.track.artist), strOf(b.track.artist)); break;
      case 'album': cmp = sortCollator.compare(strOf(a.track.album), strOf(b.track.album)); break;
      case 'duration': cmp = (Number(a.track.duration) || 0) - (Number(b.track.duration) || 0); break;
      case 'dateAdded': cmp = getDateAddedValue(a.track) - getDateAddedValue(b.track); break;
      case 'plays': cmp = (Number(a.track.plays) || 0) - (Number(b.track.plays) || 0); break;
      case 'bitrate': cmp = (Number(a.track.bitrate) || 0) - (Number(b.track.bitrate) || 0); break;
      case 'title':
      default: cmp = sortCollator.compare(titleOf(a.track), titleOf(b.track)); break;
    }
    if (cmp === 0) cmp = sortCollator.compare(titleOf(a.track), titleOf(b.track));
    return cmp * sortDir;
  });

  return scoredItems.map((x) => x.track);
}

function getPlaylistCollection() {
  if (Array.isArray(state.customPlaylists) && state.customPlaylists.length > 0) {
    return state.customPlaylists;
  }
  if (Array.isArray(state.playlists)) {
    return state.playlists;
  }
  return [];
}

function addTracksToPlaylist(playlistId, trackIds) {
  const list = getPlaylistCollection();
  if (!list.length || !playlistId || !trackIds.length) return;
  const pl = list.find((p) => p.id === playlistId);
  if (!pl) return;
  if (!Array.isArray(pl.trackIds)) pl.trackIds = [];
  const existing = new Set(pl.trackIds);
  let added = 0;
  for (const id of trackIds) {
    if (id && !existing.has(id)) {
      pl.trackIds.push(id);
      existing.add(id);
      added += 1;
    }
  }
  showToast(added ? `Added ${added} ${added === 1 ? 'track' : 'tracks'} to "${pl.name}"` : `Already in "${pl.name}"`, { duration: 2200 });
  try {
    persistAdiophileState({ includeTracks: true });
  } catch {
    persistAdiophileState();
  }
}

function hasActiveLocalFilters() {
  return (
    (state.allTracksFormatFilter && state.allTracksFormatFilter !== 'all') ||
    (state.allTracksBitrateFilter && state.allTracksBitrateFilter !== 'all') ||
    Boolean((state.searchQuery || '').trim())
  );
}

function buildTracksResultsNode(filteredTracks, orderedIds, selectedSet, current, onSelectionChange) {
  if (!filteredTracks.length) {
    const empty = document.createElement('div');
    empty.className = 'playlist-empty-state';
    empty.textContent = state.tracks.length
      ? (state.searchQuery || '').trim()
        ? `No tracks match "${(state.searchQuery || '').trim()}" with the current filters.`
        : 'No tracks match the active format or bitrate criteria.'
      : 'Your track library is empty. Add a music folder in Settings to get started.';
    return empty;
  }

  const stack = document.createElement('div');
  stack.className = 'tracks-stack';

  // Rows are rendered in pages; the DOM used to hold every track in the library at once.
  const appendRows = (from, to) => {
  const liveSelected = new Set(state.selectedTrackIds || []);
  for (let index = from; index < to; index++) {
    const track = filteredTracks[index];
    const displayTitle = getDisplayTitle(track);
    const isCurrent = Boolean(current && current.id === track.id);
    const isPlayingCurrent = Boolean(isCurrent && state.isPlaying);
    const isChecked = liveSelected.has(track.id);
    const fmtTag = getTrackFormatTag(track);
    const brLabel = track.bitrate ? `${track.bitrate} kbps` : fmtTag;

    const row = document.createElement('div');
    row.className = `track-item ${isCurrent ? 'active' : ''} ${
      isChecked ? 'is-selected' : ''
    } ${track.missing ? 'missing' : ''}`;
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openTrackContextMenu(track.id, e.clientX, e.clientY); });
    row.addEventListener('click', () => {
      if (isCurrent) {
        togglePlayback();
        notify();
      } else {
        playTrackById(track.id, false, orderedIds);
      }
    });

    const left = document.createElement('div');
    left.className = 'track-left';

    const cbWrap = document.createElement('div');
    cbWrap.className = 'all-tracks-cb-cell';
    cbWrap.addEventListener('click', (e) => e.stopPropagation());

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'all-tracks-checkbox';
    cb.checked = isChecked;
    cb.setAttribute('aria-label', `Select ${displayTitle}`);
    cb.addEventListener('change', () => {
      if (cb.checked) {
        if (!state.selectedTrackIds.includes(track.id)) {
          state.selectedTrackIds.push(track.id);
        }
        row.classList.add('is-selected');
      } else {
        state.selectedTrackIds = state.selectedTrackIds.filter((id) => id !== track.id);
        row.classList.remove('is-selected');
      }
      if (typeof onSelectionChange === 'function') {
        onSelectionChange();
      }
    });
    cbWrap.appendChild(cb);

    const idxEl = document.createElement('span');
    idxEl.className = 'track-index';
    idxEl.textContent = String(index + 1).padStart(2, '0');

    const coverSrc = resolveCoverSrc(track.cover);
    if (coverSrc) {
      const img = document.createElement('img');
      img.className = 'track-cover';
      img.src = coverSrc;
      img.alt = displayTitle;
      img.decoding = 'async';
      left.appendChild(cbWrap);
      left.appendChild(idxEl);
      left.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'track-cover';
      left.appendChild(cbWrap);
      left.appendChild(idxEl);
      left.appendChild(ph);
    }

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = `fav-toggle ${track.favorite ? 'is-fav' : ''}`;
    favBtn.title = track.favorite ? 'Remove from favorites' : 'Add to favorites';
    favBtn.appendChild(
      createIcon(track.favorite ? 'heartFilled' : 'heart', {
        size: 16,
        strokeWidth: 1.9,
        color: track.favorite ? 'var(--heart-red, #c62828)' : 'currentColor'
      })
    );
    favBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTrackFavorite(track.id);
      notify();
    });

    const textWrap = document.createElement('div');
    textWrap.className = 'track-text';

    const titleLine = document.createElement('div');
    titleLine.className = 'track-title-line';

    const titleEl = document.createElement('span');
    titleEl.className = 'track-title';
    titleEl.textContent = displayTitle;
    titleLine.appendChild(titleEl);

    const fmtBadge = document.createElement('span');
    fmtBadge.className = `track-pop-badge ${fmtTag === 'FLAC' ? 'is-flac' : ''}`;
    fmtBadge.textContent = fmtTag;
    titleLine.appendChild(fmtBadge);

    const brChip = document.createElement('span');
    brChip.className = 'track-meta-chip';
    brChip.textContent = brLabel;
    titleLine.appendChild(brChip);

    const subEl = document.createElement('span');
    subEl.className = 'track-artist';
    subEl.textContent = `${track.artist || 'Unknown Artist'}${
      track.album ? ` · ${track.album}` : ''
    }`;

    textWrap.appendChild(titleLine);
    textWrap.appendChild(subEl);

    left.appendChild(favBtn);
    left.appendChild(textWrap);

    const right = document.createElement('div');
    right.className = 'track-right';

    const playsChip = document.createElement('span');
    playsChip.className = 'track-meta-chip';
    playsChip.textContent = `${Number(track.plays) || 0} plays`;

    const queueBtn = document.createElement('button');
    queueBtn.type = 'button';
    queueBtn.className = 'small-pill-btn';
    queueBtn.textContent = '+ Queue';
    queueBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      enqueueTrackId(track.id);
      notify();
    });

    const timeEl = document.createElement('span');
    timeEl.className = 'track-time';
    timeEl.textContent = isPlayingCurrent ? 'Playing' : formatClock(track.duration || 0);

    right.appendChild(playsChip);
    right.appendChild(queueBtn);
    right.appendChild(timeEl);

    row.appendChild(left);
    row.appendChild(right);
    stack.appendChild(row);
  }
  };

  const wrapper = document.createElement('div');
  wrapper.appendChild(stack);
  let shown = Math.min(allTracksRenderedCount, filteredTracks.length);
  appendRows(0, shown);
  if (shown < filteredTracks.length) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'small-pill-btn all-tracks-show-more';
    const label = () => `Show more (${filteredTracks.length - shown} remaining)`;
    more.textContent = label();
    more.addEventListener('click', () => {
      const next = Math.min(filteredTracks.length, shown + ALL_TRACKS_PAGE);
      appendRows(shown, next);
      shown = next; allTracksRenderedCount = shown;
      if (shown >= filteredTracks.length) more.remove(); else more.textContent = label();
    });
    wrapper.appendChild(more);
  }
  return wrapper;
}

export function renderAllTracksView() {
  if (!Array.isArray(state.selectedTrackIds)) {
    state.selectedTrackIds = [];
  }

  const filteredTracks = getFilteredAndSortedTracks();
  const orderedIds = filteredTracks.map((t) => t.id);
  // Drop selections for tracks that no longer exist, and restart paging only when the result set really changed.
  { const valid = new Set((state.tracks || []).map((t) => t && t.id)); const kept = state.selectedTrackIds.filter((id) => valid.has(id)); if (kept.length !== state.selectedTrackIds.length) state.selectedTrackIds = kept; }
  let selectedSet = new Set(state.selectedTrackIds);
  { const key = `${state.searchQuery || ''}|${state.searchScope || ''}|${state.allTracksFormatFilter || ''}|${state.allTracksBitrateFilter || ''}|${state.allTracksSortField || ''}|${state.allTracksSortDir || ''}|${orderedIds.length}|${orderedIds[0] || ''}`; if (key !== allTracksListKey) { allTracksListKey = key; allTracksRenderedCount = ALL_TRACKS_PAGE; } }
  const totalDur = filteredTracks.reduce((acc, t) => acc + (Number(t.duration) || 0), 0);
  const current = getCurrentTrack();

  const wrap = document.createElement('div');
  wrap.className = 'all-tracks-view';

  const header = document.createElement('div');
  header.className = 'playlist-page-header';

  const titleGroup = document.createElement('div');
  const eyebrow = document.createElement('div');
  eyebrow.className = 'view-eyebrow';
  eyebrow.textContent = 'Full Library';
  const title = document.createElement('h2');
  title.className = 'section-editorial-title';
  title.textContent = 'All Tracks';

  const summary = document.createElement('div');
  summary.className = 'all-tracks-summary-pills';

  const countBadge = document.createElement('span');
  countBadge.className = 'album-meta-pill';
  countBadge.textContent = `${filteredTracks.length} of ${state.tracks.length} tracks`;

  const durBadge = document.createElement('span');
  durBadge.className = 'album-meta-pill';
  durBadge.textContent = formatTotalDuration(totalDur);

  summary.appendChild(countBadge);
  summary.appendChild(durBadge);
  titleGroup.appendChild(eyebrow);
  titleGroup.appendChild(title);
  titleGroup.appendChild(summary);

  const headerActions = document.createElement('div');
  headerActions.className = 'playlist-header-actions';

  const resetFiltersBtn = document.createElement('button');
  resetFiltersBtn.type = 'button';
  resetFiltersBtn.className = 'small-pill-btn';
  resetFiltersBtn.textContent = 'Reset Filters';
  resetFiltersBtn.style.display = hasActiveLocalFilters() ? '' : 'none';

  const playAllBtn = document.createElement('button');
  playAllBtn.type = 'button';
  playAllBtn.className = 'add-files-btn settings-primary-btn';
  playAllBtn.textContent = 'Play Filtered';
  playAllBtn.disabled = !orderedIds.length;
  playAllBtn.addEventListener('click', () => {
    if (orderedIds.length) playCollectionTracks(orderedIds, false, orderedIds[0]);
  });

  const shuffleBtn = document.createElement('button');
  shuffleBtn.type = 'button';
  shuffleBtn.className = 'small-pill-btn';
  shuffleBtn.textContent = 'Shuffle';
  shuffleBtn.disabled = !orderedIds.length;
  shuffleBtn.addEventListener('click', () => {
    if (orderedIds.length) playCollectionTracks(orderedIds, true);
  });

  headerActions.appendChild(resetFiltersBtn);
  headerActions.appendChild(playAllBtn);
  headerActions.appendChild(shuffleBtn);

  header.appendChild(titleGroup);
  header.appendChild(headerActions);
  wrap.appendChild(header);

  const filterCard = document.createElement('div');
  filterCard.className = 'all-tracks-filters am-filter-bar';

  const formatRow = document.createElement('div');
  formatRow.className = 'search-scope-pills am-filter-pills';
  const formatPills = [
    ['all', 'All Formats'],
    ['flac', 'FLAC'],
    ['mp3', 'MP3'],
    ['aac', 'AAC / M4A'],
    ['lossless', 'Lossless']
  ].map(([val, label]) => {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `search-scope-pill am-filter-pill ${
      (state.allTracksFormatFilter || 'all') === val ? 'active' : ''
    }`;
    pill.textContent = label;
    pill.addEventListener('click', () => {
      state.allTracksFormatFilter = val;
      persistAdiophileState();
      notify();
    });
    formatRow.appendChild(pill);
    return { val, pill };
  });

  const rightControls = document.createElement('div');
  rightControls.className = 'playlist-toolbar-controls am-filter-selects';

  const bitrateSelect = document.createElement('select');
  bitrateSelect.className = 'playlist-sort-select am-select-pill';
  bitrateSelect.setAttribute('aria-label', 'Filter by bitrate');
  [
    ['all', 'Bitrate: Any'],
    ['lossless', 'Lossless / Hi-Res'],
    ['320plus', '320+ kbps'],
    ['320', '320 kbps'],
    ['192-319', '192–319 kbps'],
    ['lt192', 'Below 192 kbps']
  ].forEach(([val, label]) => {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    if ((state.allTracksBitrateFilter || 'all') === val) opt.selected = true;
    bitrateSelect.appendChild(opt);
  });
  bitrateSelect.addEventListener('change', (e) => {
    state.allTracksBitrateFilter = e.target.value;
    persistAdiophileState();
    notify();
  });

  const sortSelect = document.createElement('select');
  sortSelect.className = 'playlist-sort-select am-select-pill';
  sortSelect.setAttribute('aria-label', 'Sort tracks');
  [
    ['title', 'Sort: Title'],
    ['artist', 'Sort: Artist'],
    ['album', 'Sort: Album'],
    ['duration', 'Sort: Duration'],
    ['dateAdded', 'Sort: Date Added'],
    ['plays', 'Sort: Play Count'],
    ['bitrate', 'Sort: Bitrate']
  ].forEach(([val, label]) => {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    if ((state.allTracksSortField || 'title') === val) opt.selected = true;
    sortSelect.appendChild(opt);
  });
  sortSelect.addEventListener('change', (e) => {
    state.allTracksSortField = e.target.value;
    persistAdiophileState();
    notify();
  });

  const dirBtn = document.createElement('button');
  dirBtn.type = 'button';
  dirBtn.className = 'small-pill-btn am-dir-pill';
  dirBtn.textContent = state.allTracksSortDir === 'desc' ? '↓ Desc' : '↑ Asc';
  dirBtn.title = 'Toggle sort direction';
  dirBtn.addEventListener('click', () => {
    state.allTracksSortDir = state.allTracksSortDir === 'desc' ? 'asc' : 'desc';
    persistAdiophileState();
    notify();
  });

  resetFiltersBtn.addEventListener('click', () => {
    state.allTracksFormatFilter = 'all';
    state.allTracksBitrateFilter = 'all';
    state.searchQuery = '';
    const mainSearchInput = document.querySelector('.search-query-input');
    if (mainSearchInput) mainSearchInput.value = '';
    bitrateSelect.value = 'all';
    formatPills.forEach(({ val, pill }) => {
      pill.classList.toggle('active', val === 'all');
    });
    persistAdiophileState();
    notify();
  });

  rightControls.appendChild(bitrateSelect);
  rightControls.appendChild(sortSelect);
  rightControls.appendChild(dirBtn);

  filterCard.appendChild(formatRow);
  filterCard.appendChild(rightControls);
  wrap.appendChild(filterCard);

  const batchBar = document.createElement('div');
  batchBar.className = 'all-tracks-batch-bar';

  const selectAllWrap = document.createElement('label');
  selectAllWrap.className = 'all-tracks-check-label';
  const selectAllCb = document.createElement('input');
  selectAllCb.type = 'checkbox';
  selectAllCb.className = 'all-tracks-checkbox';

  const selText = document.createElement('span');
  selText.className = 'all-tracks-sel-count';

  const batchActions = document.createElement('div');
  batchActions.className = 'playlist-toolbar-controls';

  const clearRowSelectionUi = () => {
    state.selectedTrackIds = [];
    wrap.querySelectorAll('.track-item.is-selected').forEach((el) => {
      el.classList.remove('is-selected');
      const rowCb = el.querySelector('.all-tracks-checkbox');
      if (rowCb) rowCb.checked = false;
    });
  };

  const syncBatchUi = () => {
    selectedSet = new Set(state.selectedTrackIds || []);
    selectAllCb.checked =
      orderedIds.length > 0 && orderedIds.every((id) => selectedSet.has(id));
    selText.textContent = selectedSet.size
      ? `${selectedSet.size} selected`
      : 'Select tracks for batch actions';

    batchActions.innerHTML = '';
    if (!selectedSet.size) {
      batchActions.style.display = 'none';
      return;
    }

    batchActions.style.display = '';
    const targetIds = [...selectedSet];

    const playSelBtn = document.createElement('button');
    playSelBtn.type = 'button';
    playSelBtn.className = 'small-pill-btn active-pill';
    playSelBtn.textContent = 'Play Selected';
    playSelBtn.addEventListener('click', () => playCollectionTracks(targetIds, false, targetIds[0]));

    const queueSelBtn = document.createElement('button');
    queueSelBtn.type = 'button';
    queueSelBtn.className = 'small-pill-btn';
    queueSelBtn.textContent = 'Add to Queue';
    queueSelBtn.addEventListener('click', () => {
      targetIds.forEach((id) => enqueueTrackId(id));
      notify();
    });

    const favSelBtn = document.createElement('button');
    favSelBtn.type = 'button';
    favSelBtn.className = 'small-pill-btn';
    favSelBtn.textContent = 'Favorite Selected';
    favSelBtn.addEventListener('click', () => {
      for (const id of targetIds) {
        const t = state.tracks.find((x) => x.id === id);
        if (t && !t.favorite) toggleTrackFavorite(id);
      }
      notify();
    });

    batchActions.appendChild(playSelBtn);
    batchActions.appendChild(queueSelBtn);
    batchActions.appendChild(favSelBtn);

    const playlists = getPlaylistCollection();
    if (playlists.length > 0) {
      const plSelect = document.createElement('select');
      plSelect.className = 'playlist-sort-select';
      plSelect.setAttribute('aria-label', 'Add selected tracks to playlist');
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = '+ Add to Playlist...';
      plSelect.appendChild(defOpt);
      playlists.forEach((pl) => {
        const opt = document.createElement('option');
        opt.value = pl.id;
        opt.textContent = pl.name;
        plSelect.appendChild(opt);
      });
      plSelect.addEventListener('change', (e) => {
        if (!e.target.value) return;
        addTracksToPlaylist(e.target.value, targetIds);
        e.target.value = '';
        clearRowSelectionUi();
        syncBatchUi();
      });
      batchActions.appendChild(plSelect);
    }

    const clearSelBtn = document.createElement('button');
    clearSelBtn.type = 'button';
    clearSelBtn.className = 'small-pill-btn';
    clearSelBtn.textContent = 'Clear';
    clearSelBtn.addEventListener('click', () => {
      clearRowSelectionUi();
      syncBatchUi();
    });
    batchActions.appendChild(clearSelBtn);
  };

  selectAllCb.addEventListener('change', () => {
    if (selectAllCb.checked) {
      const merged = new Set([...state.selectedTrackIds, ...orderedIds]);
      state.selectedTrackIds = [...merged];
    } else {
      const removeSet = new Set(orderedIds);
      state.selectedTrackIds = state.selectedTrackIds.filter((id) => !removeSet.has(id));
    }
    wrap.querySelectorAll('.track-item').forEach((rowEl) => {
      const rowCb = rowEl.querySelector('.all-tracks-checkbox');
      if (!rowCb) return;
      rowCb.checked = selectAllCb.checked;
      rowEl.classList.toggle('is-selected', selectAllCb.checked);
    });
    syncBatchUi();
  });

  selectAllWrap.appendChild(selectAllCb);
  selectAllWrap.appendChild(selText);
  batchBar.appendChild(selectAllWrap);
  batchBar.appendChild(batchActions);
  wrap.appendChild(batchBar);

  const resultsNode = buildTracksResultsNode(
    filteredTracks,
    orderedIds,
    selectedSet,
    current,
    syncBatchUi
  );
  wrap.appendChild(resultsNode);

  syncBatchUi();

  return wrap;
}