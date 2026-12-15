import { state, formatClock } from '../../state/store.js';
import {
  getUpcomingPlan,
  playTrackById,
  playQueuedTrackAt,
  moveQueueItem,
  removeQueueItem,
  clearQueue,
  rebuildShuffleOrder,
  toggleQueueDrawer,
  setQueueDrawerOpen
} from '../../audio/engine.js';
import { createIcon } from '../../ui/icons.js';

export function createQueueToggleButton({ variant = 'dock' } = {}) {
  const { explicit, upcoming } = getUpcomingPlan();
  const totalCount = explicit.length + upcoming.length;
  const isOpen = Boolean(state.queueDrawerOpen);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className =
    variant === 'wave'
      ? `small-pill-btn ${isOpen ? 'active-pill' : ''}`
      : `icon-action queue-toggle-btn ${isOpen ? 'active' : ''}`;
  btn.title = explicit.length
    ? `Up Next (${explicit.length} queued · ${upcoming.length} upcoming)`
    : totalCount
      ? `Up Next (${totalCount})`
      : 'Up Next Queue';
  btn.setAttribute('aria-expanded', String(isOpen)); btn.dataset.queueToggle = '1';

  if (variant === 'wave') {
    btn.textContent = explicit.length ? `Queue (${explicit.length})` : 'Queue';
  } else {
    btn.appendChild(createIcon('queue', { size: 16, strokeWidth: isOpen ? 2.1 : 1.8 }));
    if (explicit.length > 0) {
      const badge = document.createElement('span');
      badge.className = 'queue-count-badge';
      badge.textContent = String(explicit.length);
      btn.appendChild(badge);
    }
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleQueueDrawer();
  });

  return btn;
}

export function renderSharedQueueDrawer({ source = 'dock' } = {}) {
  if (!state.queueDrawerOpen) return null;

  const { explicit, upcoming } = getUpcomingPlan();

  const drawer = document.createElement('aside');
  drawer.className = `shared-queue-drawer shared-queue-${source} no-drag`;
  drawer.setAttribute('aria-label', 'Up Next Queue');
  drawer.addEventListener('click', (e) => e.stopPropagation());

  const header = document.createElement('div');
  header.className = 'queue-drawer-header';

  const title = document.createElement('div');
  title.className = 'queue-drawer-title';
  title.textContent = 'Up Next';
  if (state.shuffle) { const chip = document.createElement('span'); chip.className = 'queue-shuffle-chip'; chip.textContent = 'Shuffle'; title.appendChild(chip); }

  const actions = document.createElement('div');
  actions.className = 'queue-drawer-actions';

  if (state.shuffle && upcoming.length > 1) {
    const reshuffleBtn = document.createElement('button');
    reshuffleBtn.type = 'button';
    reshuffleBtn.className = 'small-pill-btn';
    reshuffleBtn.textContent = 'Reshuffle';
    reshuffleBtn.addEventListener('click', () => {
      rebuildShuffleOrder(true);
    });
    actions.appendChild(reshuffleBtn);
  }

  if (explicit.length > 0) {
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'small-pill-btn';
    clearBtn.textContent = 'Clear Queued';
    clearBtn.addEventListener('click', () => clearQueue());
    actions.appendChild(clearBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'small-pill-btn';
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => setQueueDrawerOpen(false));
  actions.appendChild(closeBtn);

  header.appendChild(title);
  header.appendChild(actions);
  drawer.appendChild(header);

  const list = document.createElement('div');
  list.className = 'queue-drawer-list';

  if (explicit.length > 0) {
    const queuedLabel = document.createElement('div');
    queuedLabel.className = 'queue-section-label';
    queuedLabel.textContent = `Queued Next (${explicit.length})`;
    list.appendChild(queuedLabel);

    explicit.forEach(({ queueIndex, track }, displayIdx) => {
      const row = document.createElement('div');
      row.className = 'queue-drawer-item is-queued';

      const indexEl = document.createElement('span');
      indexEl.className = 'queue-item-index';
      indexEl.textContent = String(displayIdx + 1);

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'queue-item-main';
      playBtn.title = `Play "${track.title}" now`;
      playBtn.addEventListener('click', () => playQueuedTrackAt(queueIndex));

      const tTitle = document.createElement('span');
      tTitle.className = 'queue-item-title';
      tTitle.textContent = track.title || 'Untitled';

      const tArtist = document.createElement('span');
      tArtist.className = 'queue-item-artist';
      tArtist.textContent = track.artist || 'Unknown Artist';

      playBtn.appendChild(tTitle);
      playBtn.appendChild(tArtist);

      const durEl = document.createElement('span');
      durEl.className = 'queue-item-duration';
      durEl.textContent = formatClock(track.duration || 0);

      const moveUpBtn = document.createElement('button');
      moveUpBtn.type = 'button';
      moveUpBtn.className = 'queue-item-move';
      moveUpBtn.title = 'Move up';
      moveUpBtn.textContent = '↑';
      moveUpBtn.disabled = displayIdx === 0;
      moveUpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveQueueItem(queueIndex, -1);
      });

      const moveDownBtn = document.createElement('button');
      moveDownBtn.type = 'button';
      moveDownBtn.className = 'queue-item-move';
      moveDownBtn.title = 'Move down';
      moveDownBtn.textContent = '↓';
      moveDownBtn.disabled = displayIdx === explicit.length - 1;
      moveDownBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveQueueItem(queueIndex, 1);
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'queue-item-remove';
      removeBtn.title = 'Remove from queue';
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeQueueItem(queueIndex);
      });

      row.appendChild(indexEl);
      row.appendChild(playBtn);
      row.appendChild(durEl);
      row.appendChild(moveUpBtn);
      row.appendChild(moveDownBtn);
      row.appendChild(removeBtn);
      list.appendChild(row);
    });
  }

  if (upcoming.length > 0) {
    const nextLabel = document.createElement('div');
    nextLabel.className = 'queue-section-label';
    nextLabel.textContent = state.shuffle
      ? `Shuffled From Context (${upcoming.length})`
      : `Up Next From Context (${upcoming.length})`;
    list.appendChild(nextLabel);

    upcoming.slice(0, 30).forEach(({ track }, idx) => {
      const row = document.createElement('div');
      row.className = 'queue-drawer-item is-context';

      const indexEl = document.createElement('span');
      indexEl.className = 'queue-item-index';
      indexEl.textContent = String(explicit.length + idx + 1);

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'queue-item-main';
      playBtn.title = `Play "${track.title}" now`;
      playBtn.addEventListener('click', () => playTrackById(track.id, false));

      const tTitle = document.createElement('span');
      tTitle.className = 'queue-item-title';
      tTitle.textContent = track.title || 'Untitled';

      const tArtist = document.createElement('span');
      tArtist.className = 'queue-item-artist';
      tArtist.textContent = track.artist || 'Unknown Artist';

      playBtn.appendChild(tTitle);
      playBtn.appendChild(tArtist);

      const durEl = document.createElement('span');
      durEl.className = 'queue-item-duration';
      durEl.textContent = formatClock(track.duration || 0);

      row.appendChild(indexEl);
      row.appendChild(playBtn);
      row.appendChild(durEl);
      list.appendChild(row);
    });
  }

  if (upcoming.length > 30) {
    const more = document.createElement('div');
    more.className = 'queue-drawer-empty queue-more-note';
    more.textContent = `+${upcoming.length - 30} more tracks after these`;
    list.appendChild(more);
  }

  if (!explicit.length && !upcoming.length) {
    const empty = document.createElement('div');
    empty.className = 'queue-drawer-empty';
    empty.textContent = 'No upcoming tracks in queue or context.';
    list.appendChild(empty);
  }

  drawer.appendChild(list);
  return drawer;
}