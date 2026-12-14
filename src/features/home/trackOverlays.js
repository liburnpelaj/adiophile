import {
  state,
  notify,
  formatClock,
  formatBytes,
  formatTotalDuration,
  persistAdiophileState
} from '../../state/store.js';
import {
  playTrackById,
  queueTrackNext,
  appendTrackToQueue,
  moveQueueItem,
  removeQueueItem,
  clearQueue
} from '../../audio/engine.js';
import { enrichTracksIfNeeded } from '../../app.js';
import { createIcon } from '../../ui/icons.js';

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

export function removeMissingTrack(trackId) {
  state.tracks = state.tracks.filter((t) => t.id !== trackId);
  state.missingTrackIds = (state.missingTrackIds || []).filter((id) => id !== trackId);
  state.queue = (state.queue || []).filter((id) => id !== trackId);
  if (Array.isArray(state.activeContextTrackIds)) {
    state.activeContextTrackIds = state.activeContextTrackIds.filter((id) => id !== trackId);
  }
  if (state.currentTrackId === trackId) {
    state.currentTrackId = state.tracks[0]?.id || null;
    state.isPlaying = false;
  }
  if (state.inspectorTrackId === trackId) {
    state.inspectorTrackId = null;
  }
  persistAdiophileState({ includeTracks: true });
  notify();
}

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
          } else {
            pl.trackIds.push(track.id);
          }
          persistAdiophileState({ includeTracks: true });
          notify();
        }
      );
    });
  } else {
    addItem('New Playlist with Track...', () => {
      const name = window.prompt('Playlist name:');
      if (!name || !name.trim()) return;
      state.customPlaylists.push({
        id: `pl-${Date.now()}`,
        name: name.trim(),
        description: '',
        trackIds: [track.id]
      });
      persistAdiophileState({ includeTracks: true });
      notify();
    });
  }

  addItem('Get Info / Tags & Lyrics', () => {
    state.inspectorTrackId = track.id;
    notify();
  });

  addItem('Fetch Online Info & Lyrics', () => {
    track.remoteMeta = null;
    enrichTracksIfNeeded([track]);
  });

  if (track.filePath && window.adiophile && window.adiophile.revealInFinder) {
    addItem('Reveal in Finder', () => window.adiophile.revealInFinder(track.filePath));
  }

  if (!isMissing) {
    addItem(
      'Remove from Library',
      () => {
        state.tracks = state.tracks.filter((t) => t.id !== track.id);
        state.queue = (state.queue || []).filter((id) => id !== track.id);
        if (Array.isArray(state.activeContextTrackIds)) {
          state.activeContextTrackIds = state.activeContextTrackIds.filter((id) => id !== track.id);
        }
        if (state.currentTrackId === track.id) {
          state.currentTrackId = null;
          state.isPlaying = false;
        }
        if (state.inspectorTrackId === track.id) state.inspectorTrackId = null;
        persistAdiophileState({ includeTracks: true });
        notify();
      },
      true
    );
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

  let closed = false;
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      closeModal();
    }
  };

  const closeModal = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKeyDown);
    state.inspectorTrackId = null;
    notify();
  };

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop no-drag';
  backdrop.addEventListener('click', closeModal);

  window.addEventListener('keydown', onKeyDown);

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
  refreshBtn.addEventListener('click', () => {
    track.remoteMeta = null;
    enrichTracksIfNeeded([track]);
  });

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

export function renderQueueDrawer() {
  if (!state.queueDrawerOpen) return null;

  const queueEntries = (state.queue || [])
    .map((id, queueIndex) => ({
      id,
      queueIndex,
      track: state.tracks.find((t) => t.id === id)
    }))
    .filter((entry) => Boolean(entry.track));

  const totalQueueSec = queueEntries.reduce(
    (sum, entry) => sum + (Number(entry.track.duration) || 0),
    0
  );

  const drawer = document.createElement('aside');
  drawer.className = state.waveMode
    ? 'queue-drawer wave-queue-drawer no-drag'
    : 'queue-drawer no-drag';

  const top = document.createElement('div');
  top.className = 'queue-header';

  const heading = document.createElement('div');
  heading.className = 'queue-title';
  heading.textContent = queueEntries.length
    ? `Up Next (${queueEntries.length} · ${formatTotalDuration(totalQueueSec)})`
    : 'Up Next (0)';

  const actions = document.createElement('div');
  actions.className = 'queue-actions';

  if (queueEntries.length > 0) {
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'small-pill-btn';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', clearQueue);
    actions.appendChild(clearBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'small-pill-btn';
  closeBtn.textContent = 'Done';
  closeBtn.addEventListener('click', () => {
    state.queueDrawerOpen = false;
    notify();
  });
  actions.appendChild(closeBtn);

  top.appendChild(heading);
  top.appendChild(actions);
  drawer.appendChild(top);

  if (!queueEntries.length) {
    const empty = document.createElement('div');
    empty.className = 'queue-empty';
    empty.textContent = 'Queue is empty. Use the menu on any track to Play Next or Add to Queue.';
    drawer.appendChild(empty);
    return drawer;
  }

  const list = document.createElement('div');
  list.className = 'queue-list';

  queueEntries.forEach(({ track, queueIndex }, idx) => {
    const displayTitle = getDisplayTitle(track);
    const displayArtist = getDisplayArtist(track);

    const item = document.createElement('div');
    item.className = 'queue-item';

    const info = document.createElement('div');
    info.className = 'queue-item-info';
    info.title = 'Play now';
    info.addEventListener('click', () => {
      removeQueueItem(queueIndex);
      playTrackById(track.id, false, state.activeContextTrackIds);
    });

    const t = document.createElement('div');
    t.className = 'queue-item-title';
    t.textContent = displayTitle;

    const subMeta = document.createElement('div');
    subMeta.className = 'queue-item-artist';
    const durStr = track.durationFormatted || formatClock(track.duration);
    subMeta.textContent = durStr ? `${displayArtist} · ${durStr}` : displayArtist;

    info.appendChild(t);
    info.appendChild(subMeta);

    const ctrls = document.createElement('div');
    ctrls.className = 'queue-item-ctrls';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'queue-mini-btn';
    upBtn.style.display = 'grid';
    upBtn.style.placeItems = 'center';
    upBtn.appendChild(createIcon('arrowUp', { size: 12, strokeWidth: 2 }));
    upBtn.title = 'Move up';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => moveQueueItem(queueIndex, -1));

    const dnBtn = document.createElement('button');
    dnBtn.type = 'button';
    dnBtn.className = 'queue-mini-btn';
    dnBtn.style.display = 'grid';
    dnBtn.style.placeItems = 'center';
    dnBtn.appendChild(createIcon('arrowDown', { size: 12, strokeWidth: 2 }));
    dnBtn.title = 'Move down';
    dnBtn.disabled = idx === queueEntries.length - 1;
    dnBtn.addEventListener('click', () => moveQueueItem(queueIndex, 1));

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'queue-mini-btn';
    rmBtn.style.display = 'grid';
    rmBtn.style.placeItems = 'center';
    rmBtn.appendChild(createIcon('close', { size: 12, strokeWidth: 2 }));
    rmBtn.title = 'Remove from queue';
    rmBtn.addEventListener('click', () => removeQueueItem(queueIndex));

    ctrls.appendChild(upBtn);
    ctrls.appendChild(dnBtn);
    ctrls.appendChild(rmBtn);

    item.appendChild(info);
    item.appendChild(ctrls);
    list.appendChild(item);
  });

  drawer.appendChild(list);
  return drawer;
}