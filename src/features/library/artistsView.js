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
import { createIcon, makeActivatable } from '../../ui/icons.js';
import { resolveAlbumKey } from '../albums/albumsView.js';
import { runAllSearch } from '../../search/searchEngine.js';
import { openTrackContextMenu } from '../home/trackOverlays.js';

function hasArtistTag(track) {
  return typeof track?.artist === 'string' && track.artist.trim().length > 0;
}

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
  for (const id of trackIds) {
    if (id && !existing.has(id)) {
      pl.trackIds.push(id);
      existing.add(id);
    }
  }
  try {
    persistAdiophileState({ includeTracks: true });
  } catch {
    persistAdiophileState();
  }
  notify();
}

function buildAddArtistToPlaylistControl(trackIds) {
  const playlists = getPlaylistCollection();
  if (!playlists.length || !trackIds.length) return null;

  const select = document.createElement('select');
  select.className = 'playlist-sort-select no-drag';
  select.setAttribute('aria-label', 'Add artist tracks to playlist');

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '+ Add to Playlist...';
  select.appendChild(placeholder);

  playlists.forEach((pl) => {
    const opt = document.createElement('option');
    opt.value = pl.id;
    opt.textContent = pl.name;
    select.appendChild(opt);
  });

  select.addEventListener('click', (e) => e.stopPropagation());
  select.addEventListener('change', (e) => {
    const plId = e.target.value;
    if (!plId) return;
    addTracksToPlaylist(plId, trackIds);
    e.target.value = '';
  });

  return select;
}

const resolveCoverSrc = resolveMediaImageSrc;

function splitArtists(rawArtist) {
  if (typeof rawArtist !== 'string' || !rawArtist.trim()) return [];
  const cleaned = rawArtist.trim();
  const parts = cleaned
    .split(/\s*;\s*|\s+(?:feat\.?|ft\.?|featuring)\s+/i) // only unambiguous separators: "Simon & Garfunkel", "Earth, Wind & Fire", "Tyler, The Creator" stay whole
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts : [cleaned];
}

// Every track belongs to at least one artist group; untagged tracks used to vanish from this view entirely.
const UNKNOWN_ARTIST = 'Unknown Artist';
function artistNames(track) { const names = splitArtists(track?.artist); return names.length ? names : [UNKNOWN_ARTIST]; }

const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;
function formatFormatSummary(tracks) {
  const counts = new Map();
  for (const t of tracks) {
    const ext =
      (t.formatInfo && String(t.formatInfo).trim().split(/[\s(]/)[0].toUpperCase()) ||
      (t.filePath && t.filePath.includes('.')
        ? t.filePath.split('.').pop().toUpperCase()
        : 'AUDIO');
    counts.set(ext, (counts.get(ext) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return sorted.slice(0, 2).map(([k]) => k).join(' · ') || '—';
}

export function buildArtistCatalog(tracks = state.tracks) {
  const map = new Map();

  for (const track of tracks || []) {
    if (!track) continue;
    const names = artistNames(track);
    for (const name of names) {
      const key = name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          key,
          name,
          tracks: [],
          trackIds: new Set(),
          albumsMap: new Map(),
          totalDuration: 0,
          totalPlays: 0,
          favoritesCount: 0,
          cover: ''
        });
      }

      const entry = map.get(key);
      if (!entry.trackIds.has(track.id)) {
        entry.trackIds.add(track.id);
        entry.tracks.push(track);
        entry.totalDuration += Number(track.duration) || 0;
        entry.totalPlays += Number(track.plays) || 0;
        if (track.favorite) entry.favoritesCount += 1;
        if (!entry.cover && track.cover) entry.cover = track.cover;
      }

      const albumName = track.album && track.album.trim() ? track.album.trim() : '';
      if (albumName) {
        const aKey = albumName.toLowerCase();
        if (!entry.albumsMap.has(aKey)) {
          entry.albumsMap.set(aKey, {
            key: albumName,
            title: albumName,
            cover: track.cover || '',
            year: track.year || '',
            tracks: []
          });
        }
        const alb = entry.albumsMap.get(aKey);
        if (!alb.tracks.some((x) => x.id === track.id)) {
          alb.tracks.push(track);
          if (!alb.cover && track.cover) alb.cover = track.cover;
        }
      }
    }
  }

  return [...map.values()]
    .map((entry) => {
      const albums = [...entry.albumsMap.values()].sort((a, b) =>
        a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
      );
      const albumTrackIds = new Set(albums.flatMap((a) => a.tracks.map((t) => t.id)));
      const singles = entry.tracks.filter((t) => !albumTrackIds.has(t.id));
      const topTracks = [...entry.tracks]
        .sort(
          (a, b) =>
            (Number(b.plays) || 0) - (Number(a.plays) || 0) ||
            (Number(b.favorite) || 0) - (Number(a.favorite) || 0) ||
            getDisplayTitle(a).localeCompare(getDisplayTitle(b), undefined, { sensitivity: 'base' })
        )
        .slice(0, 5);

      return {
        ...entry,
        trackCount: entry.tracks.length,
        albumCount: albums.length,
        singleCount: singles.length,
        albums,
        singles,
        topTracks,
        formatsLabel: formatFormatSummary(entry.tracks)
      };
    })
    .sort((a, b) => {
      if (state.artistSortBy === 'tracks') {
        return (
          b.trackCount - a.trackCount ||
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        );
      }
      if (state.artistSortBy === 'plays') {
        return (
          b.totalPlays - a.totalPlays ||
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        );
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
}

function filterTracksWithSearch(tracks, query) {
  if (!query) return tracks;
  const res = runAllSearch({ tracks }, query, state.searchScope || 'all');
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

function renderTrackRow(track, index, queueIds, { showRankBadge = false } = {}) {
  const displayTitle = getDisplayTitle(track);
  const current = getCurrentTrack();
  const isCurrent = Boolean(current && current.id === track.id);
  const isPlayingCurrent = Boolean(isCurrent && state.isPlaying);

  const row = document.createElement('div');
  row.className = `track-item ${isCurrent ? 'active' : ''} ${track.missing ? 'missing' : ''}`;
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openTrackContextMenu(track.id, e.clientX, e.clientY); });
  row.addEventListener('click', () => {
    if (isCurrent) {
      togglePlayback();
      notify();
    } else {
      playTrackById(track.id, false, queueIds);
    }
  });

  const left = document.createElement('div');
  left.className = 'track-left';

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
    left.appendChild(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'track-cover';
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

  if (showRankBadge && (Number(track.plays) || 0) > 0) {
    const rankBadge = document.createElement('span');
    rankBadge.className = 'track-pop-badge';
    rankBadge.textContent = `#${index + 1} · ${plural(track.plays, 'play')}`;
    titleLine.appendChild(rankBadge);
  } else if (track.formatInfo) {
    const chip = document.createElement('span');
    chip.className = 'track-meta-chip';
    chip.textContent = track.formatInfo;
    titleLine.appendChild(chip);
  }

  const subEl = document.createElement('span');
  subEl.className = 'track-artist';
  const albumPart = track.album ? ` · ${track.album}` : ' · Single';
  subEl.textContent = `${hasArtistTag(track) ? track.artist : UNKNOWN_ARTIST}${albumPart}`;

  textWrap.appendChild(titleLine);
  textWrap.appendChild(subEl);

  left.appendChild(idxEl);
  left.appendChild(favBtn);
  left.appendChild(textWrap);

  const right = document.createElement('div');
  right.className = 'track-right';

  const queueAddBtn = document.createElement('button');
  queueAddBtn.type = 'button';
  queueAddBtn.className = 'small-pill-btn';
  queueAddBtn.textContent = '+ Queue';
  queueAddBtn.title = 'Add to Up-Next Queue';
  queueAddBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    enqueueTrackId(track.id);
    notify();
  });

  const timeEl = document.createElement('span');
  timeEl.className = 'track-time';
  timeEl.textContent = isPlayingCurrent ? 'Playing' : formatClock(track.duration || 0);

  right.appendChild(queueAddBtn);
  right.appendChild(timeEl);

  row.appendChild(left);
  row.appendChild(right);
  return row;
}

function renderArtistDetail(artist, query = '') {
  const wrap = document.createElement('div');
  wrap.className = 'artist-detail';

  const topBar = document.createElement('div');
  topBar.className = 'view-top-bar';

  const eyebrow = document.createElement('div');
  eyebrow.className = 'view-eyebrow';
  eyebrow.textContent = 'Artist Profile';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'small-pill-btn';
  backBtn.textContent = '← All Artists';
  backBtn.addEventListener('click', () => {
    state.selectedArtistKey = null;
    notify();
  });

  topBar.appendChild(backBtn);
  topBar.appendChild(eyebrow);
  wrap.appendChild(topBar);

  const hero = document.createElement('div');
  hero.className = 'artist-hero';

  const coverSrc = resolveCoverSrc(artist.cover);
  if (coverSrc) {
    const img = document.createElement('img');
    img.className = 'artist-hero-art';
    img.src = coverSrc;
    img.alt = artist.name;
    img.decoding = 'async';
    hero.appendChild(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'artist-hero-art artist-art-placeholder';
    ph.textContent = artist.name.slice(0, 2).toUpperCase();
    hero.appendChild(ph);
  }

  const meta = document.createElement('div');
  meta.className = 'artist-hero-meta';

  const title = document.createElement('div');
  title.className = 'artist-hero-title';
  title.textContent = artist.name;

  const sub = document.createElement('div');
  sub.className = 'artist-hero-sub';
  sub.textContent = `${artist.albumCount} ${artist.albumCount === 1 ? 'album' : 'albums'} · ${
    artist.singleCount
  } ${artist.singleCount === 1 ? 'single' : 'singles'} · ${artist.formatsLabel}`;

  const pills = document.createElement('div');
  pills.className = 'artist-meta-pills';
  [
    plural(artist.trackCount, 'track'),
    formatTotalDuration(artist.totalDuration),
    plural(artist.totalPlays, 'local play'),
    artist.favoritesCount > 0 ? plural(artist.favoritesCount, 'favorite') : null
  ].filter(Boolean).forEach((label) => {
    const pill = document.createElement('span');
    pill.className = 'album-meta-pill';
    pill.textContent = label;
    pills.appendChild(pill);
  });

  const scopedTracks = query ? filterTracksWithSearch(artist.tracks, query) : artist.tracks;
  const displayTracks = scopedTracks.length ? scopedTracks : artist.tracks;
  const allIds = displayTracks.map((t) => t.id).filter(Boolean);

  const actions = document.createElement('div');
  actions.className = 'artist-hero-actions';

  const playAllBtn = document.createElement('button');
  playAllBtn.type = 'button';
  playAllBtn.className = 'add-files-btn settings-primary-btn';
  playAllBtn.textContent = 'Play All';
  playAllBtn.disabled = !allIds.length;
  playAllBtn.addEventListener('click', () => {
    if (allIds.length) playCollectionTracks(allIds, false, allIds[0]);
  });

  const shuffleBtn = document.createElement('button');
  shuffleBtn.type = 'button';
  shuffleBtn.className = 'small-pill-btn';
  shuffleBtn.textContent = 'Shuffle';
  shuffleBtn.disabled = !allIds.length;
  shuffleBtn.addEventListener('click', () => {
    if (allIds.length) playCollectionTracks(allIds, true);
  });

  const queueAllBtn = document.createElement('button');
  queueAllBtn.type = 'button';
  queueAllBtn.className = 'small-pill-btn';
  queueAllBtn.textContent = 'Queue All';
  queueAllBtn.disabled = !allIds.length;
  queueAllBtn.addEventListener('click', () => {
    if (!allIds.length) return;
    allIds.forEach((id) => enqueueTrackId(id));
    notify();
  });

  actions.appendChild(playAllBtn);
  actions.appendChild(shuffleBtn);
  actions.appendChild(queueAllBtn);

  const addPlaylistSelect = buildAddArtistToPlaylistControl(allIds);
  if (addPlaylistSelect) {
    actions.appendChild(addPlaylistSelect);
  }

  meta.appendChild(title);
  meta.appendChild(sub);
  meta.appendChild(pills);
  meta.appendChild(actions);
  hero.appendChild(meta);
  wrap.appendChild(hero);

  const topList = query
    ? filterTracksWithSearch(artist.topTracks, query)
    : artist.topTracks;

  if (topList.length) {
    const topSection = document.createElement('div');
    topSection.className = 'artist-section';

    const topHead = document.createElement('div');
    topHead.className = 'home-shelf-header';
    const topTitle = document.createElement('h3');
    topTitle.className = 'home-shelf-title';
    topTitle.textContent = artist.trackCount <= 5 ? 'Tracks' : 'Most Played';
    const topMeta = document.createElement('span');
    topMeta.className = 'album-meta-pill';
    topMeta.textContent = artist.trackCount <= 5 ? plural(topList.length, 'track') : `Top ${topList.length}`;
    topHead.appendChild(topTitle);
    topHead.appendChild(topMeta);
    topSection.appendChild(topHead);

    const stack = document.createElement('div');
    stack.className = 'tracks-stack';
    const topIds = allIds;
    topList.forEach((t, i) => {
      stack.appendChild(renderTrackRow(t, i, topIds, { showRankBadge: true }));
    });
    topSection.appendChild(stack);
    wrap.appendChild(topSection);
  }

  const albumsToShow = query
    ? (() => { const ids = new Set(filterTracksWithSearch(artist.tracks, query).map((t) => t.id)); return artist.albums.filter((alb) => alb.tracks.some((t) => ids.has(t.id))); })()
    : artist.albums;

  if (albumsToShow.length) {
    const albSection = document.createElement('div');
    albSection.className = 'artist-section';

    const albHead = document.createElement('div');
    albHead.className = 'home-shelf-header';
    const albTitle = document.createElement('h3');
    albTitle.className = 'home-shelf-title';
    albTitle.textContent = `Albums (${albumsToShow.length})`;
    albHead.appendChild(albTitle);
    albSection.appendChild(albHead);

    const grid = document.createElement('div');
    grid.className = 'artist-albums-grid';

    albumsToShow.forEach((alb) => {
      const card = document.createElement('div');
      card.className = 'home-shelf-card';
      card.addEventListener('click', () => {
        state.route = 'albums';
        state.selectedAlbumKey = (alb.tracks[0] && resolveAlbumKey(alb.tracks[0])) || alb.key;
        state.albumSortByPopular = false;
        notify();
      });
      makeActivatable(card, alb.title);

      const artBox = document.createElement('div');
      artBox.className = 'home-shelf-art';
      const aCover = resolveCoverSrc(alb.cover);
      if (aCover) {
        const img = document.createElement('img');
        img.src = aCover;
        img.alt = alb.title;
        img.decoding = 'async';
        artBox.appendChild(img);
      }

      const nameEl = document.createElement('div');
      nameEl.className = 'home-shelf-name';
      nameEl.textContent = alb.title;

      const subEl = document.createElement('div');
      subEl.className = 'home-shelf-artist';
      const dur = alb.tracks.reduce((acc, t) => acc + (Number(t.duration) || 0), 0);
      subEl.textContent = `${plural(alb.tracks.length, 'track')} · ${formatTotalDuration(dur)}`;

      card.appendChild(artBox);
      card.appendChild(nameEl);
      card.appendChild(subEl);
      grid.appendChild(card);
    });

    albSection.appendChild(grid);
    wrap.appendChild(albSection);
  }

  const singlesList = query
    ? filterTracksWithSearch(artist.singles, query)
    : artist.singles;

  if (singlesList.length) {
    const singlesSection = document.createElement('div');
    singlesSection.className = 'artist-section';

    const sHead = document.createElement('div');
    sHead.className = 'home-shelf-header';
    const sTitle = document.createElement('h3');
    sTitle.className = 'home-shelf-title';
    sTitle.textContent = `Singles & Other Tracks (${singlesList.length})`;
    sHead.appendChild(sTitle);
    singlesSection.appendChild(sHead);

    const sStack = document.createElement('div');
    sStack.className = 'tracks-stack';
    const singleIds = allIds;
    singlesList.forEach((t, i) => {
      sStack.appendChild(renderTrackRow(t, i, singleIds, { showRankBadge: false }));
    });
    singlesSection.appendChild(sStack);
    wrap.appendChild(singlesSection);
  }

  return wrap;
}

export function renderArtistsView() {
  const container = document.createElement('div');
  container.className = 'artists-view';

  const query = String(state.searchQuery || '').trim();
  const taggedTracks = Array.isArray(state.tracks) ? state.tracks : [];
  const baseCatalog = buildArtistCatalog(taggedTracks);

  let catalog = baseCatalog;
  if (query) {
    const artistSearchEntries = baseCatalog.map((a) => ({
      id: a.key,
      title: a.name,
      artist: a.name,
      cover: a.cover,
      trackCount: a.trackCount,
      _artistKey: a.key
    }));
    const res = runAllSearch(
      { tracks: taggedTracks, albums: artistSearchEntries },
      query,
      state.searchScope || 'all'
    );
    const scoreByArtistKey = new Map();
    for (const g of res.groups.albums) {
      const key = g.item._artistKey;
      scoreByArtistKey.set(key, Math.max(scoreByArtistKey.get(key) || 0, Number(g.score) || 0));
    }
    for (const g of [...res.groups.tracks, ...res.groups.lyrics]) {
      if (!g?.item) continue;
      const baseScore = (Number(g.score) || 0) * 0.7;
      for (const name of artistNames(g.item)) {
        const key = name.toLowerCase();
        scoreByArtistKey.set(key, Math.max(scoreByArtistKey.get(key) || 0, baseScore));
      }
    }
    catalog = baseCatalog
      .filter((a) => scoreByArtistKey.has(a.key))
      .sort((a, b) => (scoreByArtistKey.get(b.key) || 0) - (scoreByArtistKey.get(a.key) || 0));
  }

  if (state.selectedArtistKey) {
    const activeArtist = baseCatalog.find(
      (a) =>
        a.key === String(state.selectedArtistKey).toLowerCase() ||
        a.name.toLowerCase() === String(state.selectedArtistKey).toLowerCase()
    );
    if (activeArtist) {
      container.appendChild(renderArtistDetail(activeArtist, query));
      return container;
    }
    state.selectedArtistKey = null;
  }

  const header = document.createElement('div');
  header.className = 'view-top-bar';

  const headingGroup = document.createElement('div');
  const eyebrow = document.createElement('div');
  eyebrow.className = 'view-eyebrow';
  eyebrow.textContent = 'Library Catalog';
  const title = document.createElement('h2');
  title.className = 'section-editorial-title';
  title.textContent = 'Artists';
  headingGroup.appendChild(eyebrow);
  headingGroup.appendChild(title);

  const controls = document.createElement('div');
  controls.className = 'playlist-toolbar-controls';

  const countPill = document.createElement('span');
  countPill.className = 'album-meta-pill';
  countPill.textContent = `${catalog.length} ${catalog.length === 1 ? 'artist' : 'artists'}`;

  const sortSelect = document.createElement('select');
  sortSelect.className = 'playlist-sort-select';
  sortSelect.setAttribute('aria-label', 'Sort artists');
  [
    ['name', 'Sort: Name (A–Z)'],
    ['tracks', 'Sort: Most Tracks'],
    ['plays', 'Sort: Most Played']
  ].forEach(([val, label]) => {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    if ((state.artistSortBy || 'name') === val) opt.selected = true;
    sortSelect.appendChild(opt);
  });
  sortSelect.addEventListener('change', (e) => {
    state.artistSortBy = e.target.value;
    persistAdiophileState();
    notify();
  });

  controls.appendChild(countPill);
  controls.appendChild(sortSelect);

  header.appendChild(headingGroup);
  header.appendChild(controls);
  container.appendChild(header);

  if (!catalog.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = query
      ? `No artists match "${query}".`
      : 'No artists found yet. Add a music folder in Settings to browse your library.';
    container.appendChild(empty);
    return container;
  }

  const grid = document.createElement('div');
  grid.className = 'artists-grid';

  catalog.forEach((artist) => {
    const card = document.createElement('div');
    card.className = 'artist-card';
    card.addEventListener('click', () => {
      state.selectedArtistKey = artist.key;
      notify();
    });
    makeActivatable(card, artist.name);

    const artWrap = document.createElement('div');
    artWrap.className = 'artist-card-art';
    const coverSrc = resolveCoverSrc(artist.cover);
    if (coverSrc) {
      const img = document.createElement('img');
      img.src = coverSrc;
      img.alt = artist.name;
      img.decoding = 'async';
      artWrap.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'artist-art-placeholder';
      ph.textContent = artist.name.slice(0, 2).toUpperCase();
      artWrap.appendChild(ph);
    }

    const nameEl = document.createElement('div');
    nameEl.className = 'artist-card-name';
    nameEl.textContent = artist.name;

    const statsEl = document.createElement('div');
    statsEl.className = 'artist-card-stats';
    statsEl.textContent = `${plural(artist.trackCount, 'track')} · ${
      artist.albumCount
    } ${artist.albumCount === 1 ? 'album' : 'albums'}`;

    const subEl = document.createElement('div');
    subEl.className = 'artist-card-sub';
    subEl.textContent = `${formatTotalDuration(artist.totalDuration)} · ${plural(artist.totalPlays, 'play')}`;

    const topSnippet = document.createElement('div');
    topSnippet.className = 'artist-card-top-track';
    topSnippet.textContent = artist.topTracks[0]
      ? `Top: ${getDisplayTitle(artist.topTracks[0])}`
      : artist.formatsLabel;

    card.appendChild(artWrap);
    card.appendChild(nameEl);
    card.appendChild(statsEl);
    card.appendChild(subEl);
    card.appendChild(topSnippet);
    grid.appendChild(card);
  });

  container.appendChild(grid);
  return container;
}