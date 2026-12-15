import { state, notify, formatCompactCount } from '../../state/store.js';
import { playTrackById, toggleTrackFavorite, queueTrackNext, playCollectionTracks, resolveMediaImageSrc } from '../../audio/engine.js';
import { openTrackContextMenu } from './trackOverlays.js';
import { createIcon, makeActivatable } from '../../ui/icons.js';

const PAGE_SIZE = 75;
let currentListKey = '', renderedCount = PAGE_SIZE;
export const resetTracksPagination = () => { renderedCount = PAGE_SIZE; currentListKey = ''; };

function getDisplayTitle(track) {
  if (track?.title && String(track.title).trim()) return String(track.title).trim();
  if (track?.fileName && String(track.fileName).trim()) return String(track.fileName).trim().replace(/\.[^/.]+$/, '');
  if (track?.filePath && String(track.filePath).trim()) {
    const stripped = (String(track.filePath).split(/[\\/]/).pop() || '').replace(/\.[^/.]+$/, '').trim();
    if (stripped) return stripped;
  }
  return 'Untitled';
}
const getDisplayArtist = (track) => (track?.artist && String(track.artist).trim() ? String(track.artist).trim() : 'Unknown Artist');

function createIconText(iconName, label, { size = 13, fill = 'none', color = '', strokeWidth = 1.9, gap = '6px' } = {}) {
  const wrap = document.createElement('span');
  wrap.style.cssText = `display:inline-flex;align-items:center;gap:${gap};`;
  wrap.appendChild(createIcon(iconName, { size, fill, color, strokeWidth }));
  if (label !== undefined && label !== null) wrap.appendChild(document.createTextNode(String(label)));
  return wrap;
}

function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
const resolveCoverSrc = resolveMediaImageSrc;
function applyCoverSrc(img, cover) {
  const safe = resolveCoverSrc(cover);
  if (safe) { img.src = safe; img.style.visibility = 'visible'; }
  else { img.removeAttribute('src'); img.style.visibility = 'hidden'; }
}
const createHeartIcon = (active) => createIcon(active ? 'heartFilled' : 'heart', { size: 18, strokeWidth: active ? 2 : 1.8, color: 'var(--heart-red, #c62828)' });

function formatCountChipLabel(remote = {}) {
  const playsCompact = formatCompactCount(remote.playcount);
  const listenersCompact = formatCompactCount(remote.listeners);
  if (!playsCompact && !listenersCompact) return null;
  if (remote.popSource === 'deezer') return `${playsCompact || listenersCompact} Deezer rank`;
  return playsCompact ? `${playsCompact} listens` : `${listenersCompact} listeners`;
}

export function renderTrackRow(track, indexLabel = null, _popularityInfo = null) {
  const displayTitle = getDisplayTitle(track), displayArtist = getDisplayArtist(track);
  const isMissing = (state.missingTrackIds || []).includes(track.id), remote = track.remoteMeta || {};
  const hasLyrics = Boolean(remote.plainLyrics || remote.syncedLyrics), countChipText = formatCountChipLabel(remote);

  const row = document.createElement('div');
  row.dataset.trackId = track.id;
  row.className = `track-item ${state.currentTrackId === track.id ? 'active' : ''} ${isMissing ? 'missing' : ''}`;

  const left = document.createElement('div'); left.className = 'track-left';
  if (indexLabel !== null) {
    const idxEl = document.createElement('span'); idxEl.className = 'track-index'; idxEl.textContent = String(indexLabel);
    left.appendChild(idxEl);
  }

  const cover = document.createElement('img');
  cover.className = 'track-cover'; applyCoverSrc(cover, track.cover); cover.alt = displayTitle; cover.decoding = 'async'; cover.loading = 'lazy';

  const favBtn = document.createElement('button');
  favBtn.type = 'button'; favBtn.className = `fav-toggle no-drag ${track.favorite ? 'is-fav' : ''}`;
  favBtn.dataset.action = 'fav'; favBtn.dataset.trackId = track.id;
  favBtn.title = track.favorite ? 'Remove from favorites' : 'Add to favorites';
  favBtn.setAttribute('aria-pressed', String(Boolean(track.favorite)));
  favBtn.appendChild(createHeartIcon(Boolean(track.favorite)));

  const text = document.createElement('div'); text.className = 'track-text';
  const titleLine = document.createElement('div'); titleLine.className = 'track-title-line';
  const title = document.createElement('div'); title.className = 'track-title';
  title.textContent = isMissing ? `${displayTitle} (Missing on Disk)` : displayTitle;
  titleLine.appendChild(title);

  if (hasLyrics) {
    const lyricPill = document.createElement('span'); lyricPill.className = 'track-lyric-pill'; lyricPill.textContent = 'Lyrics';
    titleLine.appendChild(lyricPill);
  }

  const artistParts = [displayArtist];
  if (track.album) artistParts.push(track.album);
  if (Array.isArray(remote.tags) && remote.tags.length) artistParts.push(remote.tags.slice(0, 2).join(' · '));
  const artist = document.createElement('div'); artist.className = 'track-artist'; artist.textContent = artistParts.join(' • ');

  text.append(titleLine, artist);
  left.append(cover, favBtn, text);

  const right = document.createElement('div'); right.className = 'track-right';
  if (countChipText) {
    const statChip = document.createElement('span'); statChip.className = 'track-meta-chip'; statChip.textContent = countChipText;
    right.appendChild(statChip);
  }
  const time = document.createElement('span'); time.className = 'track-time'; time.textContent = track.durationFormatted || formatClock(track.duration);

  const moreBtn = document.createElement('button');
  moreBtn.type = 'button'; moreBtn.className = 'track-menu-btn no-drag'; moreBtn.dataset.action = 'menu'; moreBtn.dataset.trackId = track.id;
  moreBtn.style.cssText = 'display:grid;place-items:center;'; moreBtn.appendChild(createIcon('moreVertical', { size: 16 })); moreBtn.title = 'More actions';
  moreBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const rect = moreBtn.getBoundingClientRect(); openTrackContextMenu(track.id, rect.right - 228, rect.bottom + 6); });

  right.append(time, moreBtn);
  row.append(left, right);
  return row;
}

function getHeroTrack(tracks) {
  if (!tracks.length) return null;
  if (state.currentTrackId) { const active = tracks.find((t) => t.id === state.currentTrackId); if (active) return active; }
  const recent = [...tracks].filter((t) => Number(t.lastPlayed) > 0).sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
  return recent[0] || tracks[0];
}

function renderHeroBanner(tracks) {
  const heroTrack = getHeroTrack(tracks); if (!heroTrack) return null;
  const allIds = tracks.map((t) => t.id).filter(Boolean), displayTitle = getDisplayTitle(heroTrack), displayArtist = getDisplayArtist(heroTrack);
  const banner = document.createElement('section'); banner.className = 'home-hero-card';
  const art = document.createElement('img'); art.className = 'home-hero-cover'; applyCoverSrc(art, heroTrack.cover); art.alt = displayTitle; art.decoding = 'async';

  const body = document.createElement('div'); body.className = 'home-hero-body';
  const kicker = document.createElement('div'); kicker.className = 'home-hero-kicker';
  kicker.textContent = state.currentTrackId === heroTrack.id && state.isPlaying ? 'Now Playing' : heroTrack.lastPlayed ? 'Jump Back In' : 'Featured Selection';
  const title = document.createElement('div'); title.className = 'home-hero-title'; title.textContent = displayTitle;
  const subtitle = document.createElement('div'); subtitle.className = 'home-hero-sub'; subtitle.textContent = `${displayArtist}${heroTrack.album ? ` — ${heroTrack.album}` : ''}`;

  const badges = document.createElement('div'); badges.className = 'home-hero-badges';
  [heroTrack.formatInfo || null, heroTrack.sampleRate ? `${(heroTrack.sampleRate / 1000).toFixed(1)} kHz` : null, heroTrack.bitrate ? `${heroTrack.bitrate} kbps` : null, `${tracks.length} tracks in library`]
    .filter(Boolean).forEach((label) => { const pill = document.createElement('span'); pill.className = 'home-badge'; pill.textContent = label; badges.appendChild(pill); });

  const actions = document.createElement('div'); actions.className = 'home-hero-actions';
  const playBtn = document.createElement('button'); playBtn.type = 'button'; playBtn.className = 'add-files-btn';
  playBtn.appendChild(createIconText('play', 'Play Track', { size: 13, fill: 'currentColor' }));
  playBtn.addEventListener('click', () => playTrackById(heroTrack.id, false, allIds));

  const waveBtn = document.createElement('button'); waveBtn.type = 'button'; waveBtn.className = 'small-pill-btn active-pill';
  waveBtn.appendChild(createIconText('wave', 'Now Playing Stage', { size: 13 }));
  waveBtn.addEventListener('click', () => { if (state.currentTrackId !== heroTrack.id) playTrackById(heroTrack.id, false, allIds); state.waveMode = true; notify(); });

  const shuffleBtn = document.createElement('button'); shuffleBtn.type = 'button'; shuffleBtn.className = 'small-pill-btn';
  shuffleBtn.appendChild(createIconText('shuffle', 'Shuffle Mix', { size: 13 }));
  shuffleBtn.addEventListener('click', () => { if (allIds.length) playCollectionTracks(allIds, true); });

  const isQueuedNext = state.queue[0] === heroTrack.id;
  const queueBtn = document.createElement('button'); queueBtn.type = 'button'; queueBtn.className = `small-pill-btn ${isQueuedNext ? 'active-pill' : ''}`;
  queueBtn.appendChild(createIconText('plus', isQueuedNext ? 'Queued Next' : 'Play Next', { size: 13 }));
  queueBtn.addEventListener('click', () => queueTrackNext(heroTrack.id));

  actions.append(playBtn, waveBtn, shuffleBtn, queueBtn);
  body.append(kicker, title, subtitle, badges, actions);
  banner.append(art, body);
  return banner;
}

function renderQuickMixes(tracks) {
  const favTracks = tracks.filter((t) => Boolean(t.favorite)), favIds = favTracks.map((t) => t.id).filter(Boolean);
  const hiResTracks = tracks.filter((t) => (t.bitrate && t.bitrate >= 320) || (t.sampleRate && t.sampleRate >= 48000));
  const hiResIds = (hiResTracks.length ? hiResTracks : tracks).map((t) => t.id).filter(Boolean);
  const unplayedTracks = tracks.filter((t) => !Number(t.plays));
  const unplayedIds = (unplayedTracks.length ? unplayedTracks : tracks).map((t) => t.id).filter(Boolean);
  const uniqueAlbums = new Set(tracks.map((t) => (t.album && t.album.trim()) || '').filter(Boolean)).size;
  const customPlaylistsCount = Array.isArray(state.customPlaylists) ? state.customPlaylists.length : 0;

  const section = document.createElement('section'); section.className = 'home-quick-mixes';
  const headingRow = document.createElement('div'); headingRow.className = 'home-shelf-header';
  const heading = document.createElement('h3'); heading.className = 'home-shelf-title'; heading.textContent = 'Quick Sessions & Library Pulse';
  const goAllTracksBtn = document.createElement('button'); goAllTracksBtn.type = 'button'; goAllTracksBtn.className = 'small-pill-btn';
  goAllTracksBtn.appendChild(createIconText('arrowRight', 'Open Full Tracklist', { size: 13 }));
  goAllTracksBtn.addEventListener('click', () => { state.route = 'all-tracks'; notify(); });
  headingRow.append(heading, goAllTracksBtn); section.appendChild(headingRow);

  const grid = document.createElement('div'); grid.className = 'home-mix-grid';
  [
    { title: 'Favorites Session', meta: `${favTracks.length} saved tracks`, icon: favTracks.length > 0 ? 'heartFilled' : 'heart', color: 'var(--heart-red, #c62828)', onClick: () => { if (!favIds.length) { state.route = 'all-tracks'; notify(); return; } playCollectionTracks(favIds, true); } },
    { title: 'High-Bitrate & Studio', meta: `${hiResTracks.length} high-detail files`, icon: 'disc', color: '#dbe4ff', onClick: () => { if (hiResIds.length) playCollectionTracks(hiResIds, true); } },
    { title: 'Fresh Discovery', meta: `${unplayedTracks.length} unplayed tracks`, icon: 'sparkles', color: '#e9d5ff', onClick: () => { if (unplayedIds.length) playCollectionTracks(unplayedIds, true); } },
    { title: 'Albums & Playlists', meta: `${uniqueAlbums} albums · ${customPlaylistsCount} custom lists`, icon: 'playlists', color: 'var(--text-main)', onClick: () => { state.route = 'playlists'; notify(); } }
  ].forEach((cardCfg) => {
    const card = document.createElement('button'); card.type = 'button'; card.className = 'home-mix-card no-drag'; card.addEventListener('click', cardCfg.onClick);
    const icon = document.createElement('span'); icon.className = 'home-mix-glyph'; icon.style.cssText = 'display:grid;place-items:center;'; icon.appendChild(createIcon(cardCfg.icon, { size: 16, color: cardCfg.color }));
    const textWrap = document.createElement('span'); textWrap.className = 'home-mix-text';
    const t = document.createElement('span'); t.className = 'home-mix-title'; t.textContent = cardCfg.title;
    const m = document.createElement('span'); m.className = 'home-mix-meta'; m.textContent = cardCfg.meta;
    textWrap.append(t, m); card.append(icon, textWrap); grid.appendChild(card);
  });
  section.appendChild(grid); return section;
}

function renderShelfSection(titleText, shelfTracks) {
  if (!shelfTracks.length) return null;
  const visibleShelfTracks = shelfTracks.slice(0, 8), shelfIds = visibleShelfTracks.map((t) => t.id).filter(Boolean);
  const section = document.createElement('section'); section.className = 'home-shelf';
  const header = document.createElement('div'); header.className = 'home-shelf-header';
  const heading = document.createElement('h3'); heading.className = 'home-shelf-title'; heading.textContent = titleText;
  header.appendChild(heading); section.appendChild(header);

  const row = document.createElement('div'); row.className = 'home-shelf-row';
  visibleShelfTracks.forEach((track) => {
    const displayTitle = getDisplayTitle(track), displayArtist = getDisplayArtist(track);
    const card = document.createElement('div'); card.className = `home-shelf-card ${state.currentTrackId === track.id ? 'active' : ''}`;
    card.addEventListener('click', () => playTrackById(track.id, false, shelfIds));
    makeActivatable(card);
    card.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openTrackContextMenu(track.id, e.clientX, e.clientY); });
    const artWrap = document.createElement('div'); artWrap.className = 'home-shelf-art';
    const img = document.createElement('img'); applyCoverSrc(img, track.cover); img.alt = displayTitle; img.decoding = 'async'; img.loading = 'lazy';
    artWrap.appendChild(img);
    const t = document.createElement('div'); t.className = 'home-shelf-name'; t.textContent = displayTitle;
    const a = document.createElement('div'); a.className = 'home-shelf-artist'; a.textContent = displayArtist;
    card.append(artWrap, t, a); row.appendChild(card);
  });
  section.appendChild(row); return section;
}

export function renderTracksView(container, tracks) {
  if (!tracks.length) {
    currentListKey = ''; renderedCount = PAGE_SIZE;
    const empty = document.createElement('div'); empty.className = 'empty-state';
    const q = state.searchQuery.trim();
    if (q) { empty.textContent = `No tracks match "${q}".`; }
    else {
      // First-run / empty library: explain and offer the one action that fixes it.
      empty.classList.add('empty-state-rich');
      const icon = createIcon('tracks', { size: 36, strokeWidth: 1.5 }); icon.classList.add('empty-state-icon');
      const h = document.createElement('div'); h.className = 'empty-state-title'; h.textContent = 'Your library is empty';
      const sub = document.createElement('div'); sub.className = 'empty-state-sub'; sub.textContent = 'Choose a folder with your music and Adiophile will index it. You can also drag audio files into this window.';
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'add-files-btn settings-primary-btn no-drag'; btn.textContent = 'Choose music folder';
      btn.addEventListener('click', () => { state.route = 'settings'; notify(); });
      empty.append(icon, h, sub, btn);
    }
    container.appendChild(empty); return;
  }
  // Reset paging only when the result set really changes (favoriting or re-rendering must not collapse "Show More").
  const listKey = `${state.searchQuery || ''}|${state.searchScope || ''}|${tracks.length}|${tracks[0]?.id || ''}`;
  if (currentListKey !== listKey) { currentListKey = listKey; renderedCount = PAGE_SIZE; }
  const isSearching = Boolean(state.searchQuery && state.searchQuery.trim()), allTrackIds = tracks.map((t) => t.id).filter(Boolean);

  if (isSearching) {
    const searchHeading = document.createElement('div'); searchHeading.className = 'home-list-heading'; searchHeading.textContent = `Search Results (${tracks.length})`;
    container.appendChild(searchHeading);
    const stack = document.createElement('div'); stack.className = 'tracks-stack';
    stack.addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-action="fav"]');
      if (favBtn?.dataset.trackId) { e.preventDefault(); e.stopPropagation(); toggleTrackFavorite(favBtn.dataset.trackId); notify(); return; }
      if (e.target.closest('[data-action="menu"], .track-menu-btn')) return;
      const row = e.target.closest('.track-item[data-track-id]');
      if (row?.dataset.trackId) playTrackById(row.dataset.trackId, false, allTrackIds);
    });
    stack.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.track-item[data-track-id]'); if (!row?.dataset.trackId) return;
      e.preventDefault(); e.stopPropagation(); openTrackContextMenu(row.dataset.trackId, e.clientX, e.clientY);
    });
    const frag = document.createDocumentFragment();
    tracks.slice(0, renderedCount).forEach((track) => frag.appendChild(renderTrackRow(track)));
    stack.appendChild(frag); container.appendChild(stack);

    if (tracks.length > renderedCount) {
      const loadMoreWrap = document.createElement('div'); loadMoreWrap.className = 'home-load-more-wrap'; loadMoreWrap.style.cssText = 'display:flex;justify-content:center;margin-top:12px;';
      const loadMoreBtn = document.createElement('button'); loadMoreBtn.type = 'button'; loadMoreBtn.className = 'small-pill-btn';
      loadMoreBtn.textContent = `Show More (${tracks.length - renderedCount} remaining)`;
      loadMoreBtn.addEventListener('click', () => {
        const nextEnd = Math.min(tracks.length, renderedCount + PAGE_SIZE), extraFrag = document.createDocumentFragment();
        tracks.slice(renderedCount, nextEnd).forEach((track) => extraFrag.appendChild(renderTrackRow(track)));
        stack.appendChild(extraFrag); renderedCount = nextEnd;
        if (tracks.length > renderedCount) loadMoreBtn.textContent = `Show More (${tracks.length - renderedCount} remaining)`;
        else loadMoreWrap.remove();
      });
      loadMoreWrap.appendChild(loadMoreBtn); container.appendChild(loadMoreWrap);
    }
    return;
  }

  const hero = renderHeroBanner(tracks); if (hero) container.appendChild(hero);
  container.appendChild(renderQuickMixes(tracks));
  const recentlyPlayed = [...tracks].filter((t) => Number(t.lastPlayed) > 0).sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
  const favorites = tracks.filter((t) => Boolean(t.favorite));
  const mostPlayed = [...tracks].filter((t) => Number(t.plays) > 0).sort((a, b) => (b.plays || 0) - (a.plays || 0));
  const shelvesWrap = document.createElement('div'); shelvesWrap.className = 'home-shelves-wrap';
  [renderShelfSection('Recently Played', recentlyPlayed), renderShelfSection('Favorites', favorites), renderShelfSection('Most Played', mostPlayed)].filter(Boolean).forEach((el) => shelvesWrap.appendChild(el));
  if (shelvesWrap.childElementCount > 0) container.appendChild(shelvesWrap);
}