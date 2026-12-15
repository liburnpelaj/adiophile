// src/ui/shortcuts.js — keyboard shortcut cheat sheet (toggle with "?").
const GROUPS = [
  ['Playback', [['Space', 'Play / pause'], ['N', 'Next track'], ['P', 'Previous track'], ['Alt + ← / →', 'Seek 5 s back / forward'], ['Alt + ↑ / ↓', 'Volume up / down'], ['M', 'Mute'], ['S', 'Toggle shuffle'], ['R', 'Cycle repeat'], ['L', 'Favorite current track']]],
  ['Navigation', [['1 – 5', 'Tracks, Albums, Artists, Playlists, All Tracks'], ['Ctrl/⌘ + ,', 'Settings'], ['Ctrl/⌘ + F  or  /', 'Search'], ['Q', 'Up Next queue'], ['W', 'Wave player'], ['Esc', 'Close panel / clear search']]],
  ['Help', [['?', 'This cheat sheet']]]
];
let overlay = null;
export const isShortcutsOpen = () => Boolean(overlay && overlay.isConnected);
export function closeShortcutsOverlay() { if (overlay) { overlay.remove(); overlay = null; } }
export function toggleShortcutsOverlay() {
  if (isShortcutsOpen()) return closeShortcutsOverlay();
  overlay = document.createElement('div'); overlay.className = 'shortcuts-overlay no-drag';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeShortcutsOverlay(); });
  const card = document.createElement('div'); card.className = 'shortcuts-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', 'Keyboard shortcuts');
  const head = document.createElement('div'); head.className = 'shortcuts-head';
  const title = document.createElement('div'); title.className = 'shortcuts-title'; title.textContent = 'Keyboard Shortcuts';
  const close = document.createElement('button'); close.type = 'button'; close.className = 'small-pill-btn'; close.textContent = 'Close'; close.addEventListener('click', closeShortcutsOverlay);
  head.append(title, close); card.appendChild(head);
  for (const [name, rows] of GROUPS) {
    const g = document.createElement('div'); g.className = 'shortcuts-group';
    const h = document.createElement('div'); h.className = 'shortcuts-group-title'; h.textContent = name; g.appendChild(h);
    for (const [keys, desc] of rows) {
      const r = document.createElement('div'); r.className = 'shortcuts-row';
      const k = document.createElement('kbd'); k.textContent = keys; const d = document.createElement('span'); d.textContent = desc; r.append(k, d); g.appendChild(r);
    }
    card.appendChild(g);
  }
  overlay.appendChild(card); document.body.appendChild(overlay); close.focus();
}