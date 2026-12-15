import { state, notify, formatClock, formatBytes, persistAdiophileState } from '../../state/store.js';
import { playTrackById, queueTrackNext, appendTrackToQueue, releaseTrackPlayback } from '../../audio/engine.js';
import { createIcon } from '../../ui/icons.js';
import { showToast, showUndoToast } from '../../ui/toast.js';

// app.js registers its enrichment function here (avoids a circular import back into app.js).
let enrichHandler = null;
export const setEnrichHandler = (fn) => { enrichHandler = typeof fn === 'function' ? fn : null; };
// Forced refresh: existing metadata/lyrics are kept and merged, never wiped before the fetch succeeds.
const requestEnrich = (tracks) => { try { return enrichHandler?.(tracks, { force: true }); } catch (_) { return null; } };

// One global Escape handler for the inspector (per-render listeners used to pile up).
if (typeof window !== 'undefined' && !window.__adiophileInspectorEsc) {
  window.__adiophileInspectorEsc = true;
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.inspectorTrackId) { state.inspectorTrackId = null; notify(); } });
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

function getDisplayArtist(track) {
  if (track?.artist && String(track.artist).trim()) return String(track.artist).trim();
  return 'Unknown Artist';
}

function createIconLabel(iconName, label, { size = 13, gap = '6px' } = {}) {
  const wrap = document.createElement('span');
  wrap.style.cssText = `display:inline-flex;align-items:center;gap:${gap};`;
  wrap.appendChild(createIcon(iconName, { size, strokeWidth: 1.9 }));
  if (label !== undefined && label !== null) {
    wrap.appendChild(document.createTextNode(String(label)));
  }
  return wrap;
}

export function openTrackContextMenu(trackId, x, y) {
  const menuWidth = 228;
  const estimatedHeight = Math.min(440, 280 + (state.customPlaylists?.length || 0) * 34);
  const clampedX = Math.max(12, Math.min(window.innerWidth - menuWidth - 12, x));
  const clampedY = Math.max(12, Math.min(window.innerHeight - estimatedHeight - 12, y));
  state.contextMenu = { trackId, x: clampedX, y: clampedY };
  notify();
}

export function closeTrackContextMenu() {
  if (!state.contextMenu) return;
  state.contextMenu = null;
  notify();
}

export async function locateMissingTrackFile(trackId) {
  const track = state.tracks.find((t) => t.id === trackId);
  if (!track || !window.adiophile?.pickAudioFiles) return;

  const picked = await window.adiophile.pickAudioFiles();
  const replacement = Array.isArray(picked) ? picked[0] : null;
  if (!replacement) return;

  track.filePath = replacement.filePath || track.filePath;
  track.fileUrl = replacement.fileUrl || track.fileUrl;
  if (replacement.fileSizeBytes) {
    track.fileSizeBytes = replacement.fileSizeBytes;
  }
  if (replacement.formatInfo) {
    track.formatInfo = replacement.formatInfo;
  }
  if (replacement.bitrate) {
    track.bitrate = replacement.bitrate;
  }
  if (replacement.sampleRate) {
    track.sampleRate = replacement.sampleRate;
  }
  if (replacement.bitsPerSample) {
    track.bitsPerSample = replacement.bitsPerSample;
  }
  if (replacement.duration) {
    track.duration = replacement.duration;
    track.durationFormatted = replacement.durationFormatted || formatClock(replacement.duration);
  }

  state.missingTrackIds = (state.missingTrackIds || []).filter((id) => id !== trackId);
  persistAdiophileState({ includeTracks: true });
  notify();
}

// Removes a track everywhere (library, queue, context, shuffle, selection, playlists) and stops it if it is the loaded track.
function removeTrackFromLibrary(trackId) {
  if (!trackId) return;
  releaseTrackPlayback(trackId);
  const removedTrack = state.tracks.find((t) => t.id === trackId), removedIndex = state.tracks.findIndex((t) => t.id === trackId);
  const plSnap = (state.customPlaylists || []).map((pl) => [pl, Array.isArray(pl.trackIds) ? pl.trackIds.indexOf(trackId) : -1]).filter(([, i]) => i >= 0);
  const queueIdx = Array.isArray(state.queue) ? state.queue.indexOf(trackId) : -1;
  const drop = (list) => (Array.isArray(list) ? list.filter((id) => id !== trackId) : list);
  state.tracks = state.tracks.filter((t) => t.id !== trackId);
  state.queue = drop(state.queue); state.activeContextTrackIds = drop(state.activeContextTrackIds); state.shuffledOrder = drop(state.shuffledOrder);
  state.missingTrackIds = drop(state.missingTrackIds); state.selectedTrackIds = drop(state.selectedTrackIds);
  (state.customPlaylists || []).forEach((pl) => { if (Array.isArray(pl.trackIds)) pl.trackIds = drop(pl.trackIds); });
  if (state.currentTrackId === trackId) { state.currentTrackId = state.tracks[0]?.id || null; state.currentTime = 0; state.isPlaying = false; }
  if (state.inspectorTrackId === trackId) state.inspectorTrackId = null;
  persistAdiophileState({ includeTracks: true });
  notify();
  if (removedTrack) showUndoToast(`Removed "${removedTrack.title || 'track'}" from library`, () => {
    if (state.tracks.some((t) => t.id === trackId)) return;
    state.tracks.splice(Math.min(Math.max(removedIndex, 0), state.tracks.length), 0, removedTrack);
    plSnap.forEach(([pl, i]) => { if (!Array.isArray(pl.trackIds)) pl.trackIds = []; if (!pl.trackIds.includes(trackId)) pl.trackIds.splice(Math.min(i, pl.trackIds.length), 0, trackId); });
    if (queueIdx >= 0 && Array.isArray(state.queue) && !state.queue.includes(trackId)) state.queue.splice(Math.min(queueIdx, state.queue.length), 0, trackId);
    persistAdiophileState({ includeTracks: true }); notify();
  });
}
export const removeMissingTrack = removeTrackFromLibrary;

export function renderContextMenuOverlay() {
  if (!state.contextMenu) return null;
  const { trackId, x, y } = state.contextMenu;
  const track = state.tracks.find((t) => t.id === trackId);
  if (!track) return null;

  if (!Array.isArray(state.customPlaylists)) {
    state.customPlaylists = [];
  }

  const isMissing = Array.isArray(state.missingTrackIds) && state.missingTrackIds.includes(track.id);

  const menu = document.createElement('div');
  menu.className = 'context-popover no-drag';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.addEventListener('click', (e) => e.stopPropagation());

  const addItem = (label, onClick, danger = false) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `context-item ${danger ? 'danger' : ''}`;
    btn.textContent = label;
    btn.addEventListener('click', () => {
      state.contextMenu = null;
      onClick();
      notify(); // always close the menu, even for actions that don't re-render on their own
    });
    menu.appendChild(btn);
  };

  if (isMissing) {
    addItem('Locate File...', () => locateMissingTrackFile(track.id));
    addItem('Remove Missing Track', () => removeMissingTrack(track.id), true);
  } else {
    addItem('Play Now', () => playTrackById(track.id, false, state.activeContextTrackIds));
    addItem('Play Next', () => queueTrackNext(track.id));
    addItem('Add to Queue', () => appendTrackToQueue(track.id));
  }

  if (state.customPlaylists.length > 0) {
    state.customPlaylists.forEach((pl) => {
      if (!Array.isArray(pl.trackIds)) pl.trackIds = [];
      const alreadyIn = pl.trackIds.includes(track.id);
      addItem(
        alreadyIn ? `Remove from "${pl.name}"` : `Add to "${pl.name}"`,
        () => {
          if (alreadyIn) {
            pl.trackIds = pl.trackIds.filter((id) => id !== track.id);
            showToast(`Removed from "${pl.name}"`, { duration: 2200 });
          } else {
            pl.trackIds.push(track.id);
            showToast(`Added to "${pl.name}"`, { duration: 2200 });
          }
          persistAdiophileState({ includeTracks: true });
          notify();
        }
      );
    });
  } else {
    // Electron has no window.prompt(); create with a default name (rename from the Playlists view).
    addItem('New Playlist with Track', () => {
      const names = new Set(state.customPlaylists.map((p) => p.name));
      let name = 'New Playlist', n = 2;
      while (names.has(name)) name = `New Playlist ${n++}`;
      state.customPlaylists.push({ id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name, description: '', trackIds: [track.id] });
      persistAdiophileState({ includeTracks: true });
      notify();
    });
  }

  addItem('Get Info / Tags & Lyrics', () => {
    state.inspectorTrackId = track.id;
    notify();
  });

  addItem('Fetch Online Info & Lyrics', () => requestEnrich([track]));

  if (track.filePath && window.adiophile && window.adiophile.revealInFinder) {
    addItem('Reveal in Finder', () => window.adiophile.revealInFinder(track.filePath));
  }

  if (!isMissing) {
    addItem('Remove from Library', () => removeTrackFromLibrary(track.id), true);
  }

  return menu;
}

export function renderInspectorModal() {
  if (!state.inspectorTrackId) return null;
  const track = state.tracks.find((t) => t.id === state.inspectorTrackId);
  if (!track) return null;

  const displayTitle = getDisplayTitle(track);
  const displayArtist = getDisplayArtist(track);
  const remote = track.remoteMeta || {};

  const closeModal = () => {
    if (!state.inspectorTrackId) return;
    state.inspectorTrackId = null;
    notify();
  };

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop no-drag';
  backdrop.addEventListener('click', closeModal);


  const modal = document.createElement('div');
  modal.className = 'inspector-modal inspector-modal-scroll';
  modal.addEventListener('click', (e) => e.stopPropagation());

  const header = document.createElement('div');
  header.className = 'inspector-header';

  const title = document.createElement('div');
  title.className = 'inspector-title';
  title.textContent = 'Audio File Inspector';

  const headerActions = document.createElement('div');
  headerActions.className = 'inspector-header-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'small-pill-btn';
  refreshBtn.appendChild(createIconLabel('recent', 'Sync Info', { size: 13 }));
  refreshBtn.title = 'Fetch online metadata & lyrics';
  refreshBtn.addEventListener('click', () => requestEnrich([track]));

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'circle-icon-btn';
  closeBtn.style.display = 'grid';
  closeBtn.style.placeItems = 'center';
  closeBtn.appendChild(createIcon('close', { size: 14, strokeWidth: 2 }));
  closeBtn.title = 'Close inspector';
  closeBtn.addEventListener('click', closeModal);

  headerActions.appendChild(refreshBtn);
  headerActions.appendChild(closeBtn);
  header.appendChild(title);
  header.appendChild(headerActions);
  modal.appendChild(header);

  const rows = [
    ['Title', displayTitle],
    ['Artist', displayArtist],
    ['Album', track.album || '—'],
    ['Format', track.formatInfo || 'MP3'],
    ['Bitrate', track.bitrate ? `${track.bitrate} kbps` : '—'],
    ['Sample Rate', track.sampleRate ? `${(track.sampleRate / 1000).toFixed(1)} kHz` : '—'],
    ['Bit Depth', track.bitsPerSample ? `${track.bitsPerSample}-bit` : '—'],
    ['Duration', track.durationFormatted || formatClock(track.duration)],
    ['File Size', formatBytes(track.fileSizeBytes)],
    ['Plays', String(track.plays || 0)],
    ['Last.fm Listeners', remote.listeners ? remote.listeners.toLocaleString() : '—'],
    ['Last.fm Plays', remote.playcount ? remote.playcount.toLocaleString() : '—'],
    ['Tags', Array.isArray(remote.tags) && remote.tags.length ? remote.tags.join(', ') : '—'],
    ['File Path', track.filePath || 'Built-in Library Sample']
  ];

  const grid = document.createElement('div');
  grid.className = 'inspector-rows';
  rows.forEach(([k, v]) => {
    const r = document.createElement('div');
    r.className = 'inspector-row';
    const kEl = document.createElement('span');
    kEl.className = 'inspector-key';
    kEl.textContent = k;
    const vEl = document.createElement('span');
    vEl.className = 'inspector-val';
    vEl.textContent = v;
    r.appendChild(kEl);
    r.appendChild(vEl);
    grid.appendChild(r);
  });

  modal.appendChild(grid);

  const lyricsBox = document.createElement('div');
  lyricsBox.className = 'inspector-lyrics-box';

  const lyricsHeading = document.createElement('div');
  lyricsHeading.className = 'inspector-key inspector-lyrics-heading';
  lyricsHeading.textContent = 'Lyrics';

  const lyricsPre = document.createElement('pre');
  lyricsPre.className = 'inspector-lyrics-pre';
  lyricsPre.textContent =
    remote.plainLyrics ||
    (remote.syncedLyrics
      ? remote.syncedLyrics.replace(/\[\d{2}:\d{2}(?:\.\d{2,3})?\]\s*/g, '')
      : 'No lyrics found for this track.');

  lyricsBox.appendChild(lyricsHeading);
  lyricsBox.appendChild(lyricsPre);
  modal.appendChild(lyricsBox);

  backdrop.appendChild(modal);
  return backdrop;
}

// Legacy drawer retired: the shared Up Next drawer (queueDrawer.js, hosted by the dock and Wave player) is the only one.
export function renderQueueDrawer() {
  return null;
}