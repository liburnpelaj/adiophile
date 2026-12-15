const SVG_NS = 'http://www.w3.org/2000/svg';

const BASE_SVG_STYLE =
  'display:block;flex-shrink:0;color:currentColor;transition:transform 140ms cubic-bezier(.22,1,.36,1),color 140ms ease,opacity 140ms ease';

const HEART_PATH =
  'M12 20.2s-7.2-4.5-7.2-10A4.2 4.2 0 0 1 12 7.1a4.2 4.2 0 0 1 7.2 3.1c0 5.5-7.2 10-7.2 10z';

const STAR_PATH =
  'M12 2.8l2.78 5.63 6.22.9-4.5 4.39 1.06 6.2L12 16.98l-5.56 2.94 1.06-6.2-4.5-4.39 6.22-.9L12 2.8z';

const SPEAKER_PATH =
  'M11 5.5 6.5 9.2H3.5a1 1 0 0 0-1 1v3.6a1 1 0 0 0 1 1h3l4.5 3.7V5.5z';

export const ICON_PATHS = {
  tracks: [
    { tag: 'path', attrs: { d: 'M9 18V5l12-2v13' } },
    { tag: 'circle', attrs: { cx: '6', cy: '18', r: '3' } },
    { tag: 'circle', attrs: { cx: '18', cy: '16', r: '3' } }
  ],
  albums: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '2.5' } },
    { tag: 'path', attrs: { d: 'M12 6a6 6 0 0 1 6 6', opacity: '0.72' } }
  ],
  artists: [
    { tag: 'circle', attrs: { cx: '12', cy: '8.5', r: '3.5' } },
    { tag: 'path', attrs: { d: 'M5.5 19.5a6.5 6.5 0 0 1 13 0' } },
    { tag: 'path', attrs: { d: 'M17.5 7.5a3 3 0 0 1 0 5', opacity: '0.72' } }
  ],
  playlists: [
    { tag: 'path', attrs: { d: 'M3 6.5h10' } },
    { tag: 'path', attrs: { d: 'M3 12h10' } },
    { tag: 'path', attrs: { d: 'M3 17.5h6.5' } },
    { tag: 'path', attrs: { d: 'M16 18V7.5l5-1.2V16' } },
    { tag: 'circle', attrs: { cx: '14', cy: '18', r: '2' } },
    { tag: 'circle', attrs: { cx: '19', cy: '16', r: '2' } }
  ],
  settings: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '2.75' } },
    {
      tag: 'path',
      attrs: {
        d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'
      }
    }
  ],
  search: [
    { tag: 'circle', attrs: { cx: '11', cy: '11', r: '7' } },
    { tag: 'path', attrs: { d: 'm20 20-3.8-3.8' } }
  ],
  close: [
    { tag: 'path', attrs: { d: 'M17 7 7 17' } },
    { tag: 'path', attrs: { d: 'm7 7 10 10' } }
  ],
  edit: [
    { tag: 'path', attrs: { d: 'M12 20h9' } },
    { tag: 'path', attrs: { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z' } }
  ],
  minus: [{ tag: 'path', attrs: { d: 'M5 12h14' } }],
  plus: [
    { tag: 'path', attrs: { d: 'M12 5v14' } },
    { tag: 'path', attrs: { d: 'M5 12h14' } }
  ],
  check: [{ tag: 'path', attrs: { d: 'm5 12.5 4.5 4.5L19 7' } }],
  heart: [{ tag: 'path', attrs: { d: HEART_PATH } }],
  heartFilled: [
    { tag: 'path', attrs: { d: HEART_PATH, fill: 'currentColor', stroke: 'currentColor' } }
  ],
  waveHeart: [{ tag: 'path', attrs: { d: HEART_PATH } }],
  waveHeartFilled: [
    { tag: 'path', attrs: { d: HEART_PATH, fill: 'currentColor', stroke: 'currentColor' } }
  ],
  star: [{ tag: 'path', attrs: { d: STAR_PATH } }],
  starFilled: [
    { tag: 'path', attrs: { d: STAR_PATH, fill: 'currentColor', stroke: 'currentColor' } }
  ],
  recent: [
    { tag: 'path', attrs: { d: 'M3.5 12a8.5 8.5 0 1 0 2.5-6' } },
    { tag: 'path', attrs: { d: 'M3.5 4v3.5H7' } },
    { tag: 'path', attrs: { d: 'M12 7.5V12l3 1.8' } }
  ],
  play: [
    {
      tag: 'path',
      attrs: {
        d: 'M7 5.2a1 1 0 0 1 1.5-.86l11.2 6.8a1 1 0 0 1 0 1.72l-11.2 6.8A1 1 0 0 1 7 18.8V5.2z',
        fill: 'currentColor'
      }
    }
  ],
  pause: [
    {
      tag: 'rect',
      attrs: { x: '6.25', y: '5', width: '3.75', height: '14', rx: '1.2', fill: 'currentColor' }
    },
    {
      tag: 'rect',
      attrs: { x: '14', y: '5', width: '3.75', height: '14', rx: '1.2', fill: 'currentColor' }
    }
  ],
  shuffle: [
    { tag: 'path', attrs: { d: 'M16.5 4H21v4.5' } },
    { tag: 'path', attrs: { d: 'M4 19.5 21 4' } },
    { tag: 'path', attrs: { d: 'M21 15.5V20h-4.5' } },
    { tag: 'path', attrs: { d: 'm15 14.5 6 5.5' } },
    { tag: 'path', attrs: { d: 'm4 4.5 5.2 4.8' } }
  ],
  prev: [
    { tag: 'path', attrs: { d: 'M5.5 5v14' } },
    {
      tag: 'path',
      attrs: {
        d: 'M18.5 5.6a1 1 0 0 0-1.52-.85l-8.4 5.4a1 1 0 0 0 0 1.7l8.4 5.4a1 1 0 0 0 1.52-.85V5.6z',
        fill: 'currentColor'
      }
    }
  ],
  next: [
    { tag: 'path', attrs: { d: 'M18.5 5v14' } },
    {
      tag: 'path',
      attrs: {
        d: 'M5.5 5.6a1 1 0 0 1 1.52-.85l8.4 5.4a1 1 0 0 1 0 1.7l-8.4 5.4a1 1 0 0 1-1.52-.85V5.6z',
        fill: 'currentColor'
      }
    }
  ],
  repeat: [
    { tag: 'path', attrs: { d: 'm17 3 3.5 3.5L17 10' } },
    { tag: 'path', attrs: { d: 'M4 11.5V10a3.5 3.5 0 0 1 3.5-3.5h13' } },
    { tag: 'path', attrs: { d: 'm7 21-3.5-3.5L7 14' } },
    { tag: 'path', attrs: { d: 'M20 12.5V14a3.5 3.5 0 0 1-3.5 3.5h-13' } }
  ],
  repeatOne: [
    { tag: 'path', attrs: { d: 'm17 3 3.5 3.5L17 10' } },
    { tag: 'path', attrs: { d: 'M4 11.5V10a3.5 3.5 0 0 1 3.5-3.5h13' } },
    { tag: 'path', attrs: { d: 'm7 21-3.5-3.5L7 14' } },
    { tag: 'path', attrs: { d: 'M20 12.5V14a3.5 3.5 0 0 1-3.5 3.5h-13' } },
    { tag: 'path', attrs: { d: 'M11 10.2l1.2-1v5.6' } },
    { tag: 'path', attrs: { d: 'M10.8 14.8h2.4' } }
  ],
  volumeLow: [
    { tag: 'path', attrs: { d: SPEAKER_PATH } },
    { tag: 'path', attrs: { d: 'M15.5 9.2a3.8 3.8 0 0 1 0 5.6' } }
  ],
  volume: [
    { tag: 'path', attrs: { d: SPEAKER_PATH } },
    { tag: 'path', attrs: { d: 'M15.5 8.8a4.5 4.5 0 0 1 0 6.4' } },
    { tag: 'path', attrs: { d: 'M18.8 6a8.8 8.8 0 0 1 0 12', opacity: '0.78' } }
  ],
  volumeMute: [
    { tag: 'path', attrs: { d: SPEAKER_PATH } },
    { tag: 'path', attrs: { d: 'm21.5 9.5-5 5' } },
    { tag: 'path', attrs: { d: 'm16.5 9.5 5 5' } }
  ],
  queue: [
    { tag: 'path', attrs: { d: 'M4 6.5h16' } },
    { tag: 'path', attrs: { d: 'M4 12h16' } },
    { tag: 'path', attrs: { d: 'M4 17.5h10' } },
    { tag: 'path', attrs: { d: 'm17 15.5 3.5 2-3.5 2v-4z', fill: 'currentColor' } }
  ],
  equalizer: [
    { tag: 'path', attrs: { d: 'M6 20V10' } },
    { tag: 'path', attrs: { d: 'M6 7V4' } },
    { tag: 'circle', attrs: { cx: '6', cy: '8.5', r: '1.6' } },
    { tag: 'path', attrs: { d: 'M12 20v-5' } },
    { tag: 'path', attrs: { d: 'M12 12V4' } },
    { tag: 'circle', attrs: { cx: '12', cy: '13.5', r: '1.6' } },
    { tag: 'path', attrs: { d: 'M18 20V12' } },
    { tag: 'path', attrs: { d: 'M18 9V4' } },
    { tag: 'circle', attrs: { cx: '18', cy: '10.5', r: '1.6' } }
  ],
  lyrics: [
    { tag: 'path', attrs: { d: 'M5 6.5h14' } },
    { tag: 'path', attrs: { d: 'M5 11.5h14' } },
    { tag: 'path', attrs: { d: 'M5 16.5h9' } },
    { tag: 'circle', attrs: { cx: '18', cy: '17', r: '2.2' } }
  ],
  expand: [
    { tag: 'path', attrs: { d: 'M15 4h5v5' } },
    { tag: 'path', attrs: { d: 'M9 20H4v-5' } },
    { tag: 'path', attrs: { d: 'm20 4-6 6' } },
    { tag: 'path', attrs: { d: 'm4 20 6-6' } }
  ],
  minimize: [
    { tag: 'path', attrs: { d: 'M19 9h-5V4' } },
    { tag: 'path', attrs: { d: 'M5 15h5v5' } },
    { tag: 'path', attrs: { d: 'm20 4-6 5' } },
    { tag: 'path', attrs: { d: 'm4 20 6-5' } }
  ],
  folderPlus: [
    {
      tag: 'path',
      attrs: {
        d: 'M3 7.5A2 2 0 0 1 5 5.5h4.2l1.8 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-10z'
      }
    },
    { tag: 'path', attrs: { d: 'M12 11v5M9.5 13.5h5' } }
  ],
  moreVertical: [
    { tag: 'circle', attrs: { cx: '12', cy: '5.5', r: '1.45', fill: 'currentColor' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '1.45', fill: 'currentColor' } },
    { tag: 'circle', attrs: { cx: '12', cy: '18.5', r: '1.45', fill: 'currentColor' } }
  ],
  arrowLeft: [
    { tag: 'path', attrs: { d: 'M19 12H5.5' } },
    { tag: 'path', attrs: { d: 'm11 6.5-5.5 5.5 5.5 5.5' } }
  ],
  arrowRight: [
    { tag: 'path', attrs: { d: 'M5 12h13.5' } },
    { tag: 'path', attrs: { d: 'm13 6.5 5.5 5.5-5.5 5.5' } }
  ],
  arrowUp: [
    { tag: 'path', attrs: { d: 'M12 18.5V5.5' } },
    { tag: 'path', attrs: { d: 'm6.5 11 5.5-5.5 5.5 5.5' } }
  ],
  arrowDown: [
    { tag: 'path', attrs: { d: 'M12 5.5v13' } },
    { tag: 'path', attrs: { d: 'm6.5 13 5.5 5.5 5.5-5.5' } }
  ],
  wave: [
    { tag: 'path', attrs: { d: 'M4 10v4', opacity: '0.72' } },
    { tag: 'path', attrs: { d: 'M8 6.5v11', opacity: '0.88' } },
    { tag: 'path', attrs: { d: 'M12 4v16' } },
    { tag: 'path', attrs: { d: 'M16 7.5v9', opacity: '0.88' } },
    { tag: 'path', attrs: { d: 'M20 10v4', opacity: '0.72' } }
  ],
  sparkles: [
    {
      tag: 'path',
      attrs: { d: 'M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3z' }
    },
    { tag: 'path', attrs: { d: 'M19 4v3M20.5 5.5h-3', opacity: '0.8' } }
  ],
  disc: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '8.5' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '2.5' } }
  ],
  allTracks: [
  { tag: 'path', attrs: { d: 'M4 6h16' } },
  { tag: 'path', attrs: { d: 'M4 12h16' } },
  { tag: 'path', attrs: { d: 'M4 18h10' } },
  { tag: 'circle', attrs: { cx: '18', cy: '18', r: '2.2' } }
],
};

const ALIASES = {
  home: 'tracks',
  musicNote: 'tracks',
  repeatAll: 'repeat'
};

const warnedIcons = new Set();

// Makes a clickable non-button element reachable and activatable from the keyboard.
export function makeActivatable(el, label = '') {
  if (!el) return el;
  el.setAttribute('role', 'button'); if (!el.hasAttribute('tabindex')) el.tabIndex = 0; if (label) el.setAttribute('aria-label', label);
  el.addEventListener('keydown', (e) => { if (e.target !== el) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); el.click(); } });
  return el;
}

export function createIcon(
  name,
  {
    size = 18,
    strokeWidth = 1.8,
    fill = 'none',
    color = '',
    style = '',
    active = false,
    activeName = ''
  } = {}
) {
  const resolvedName = active && activeName ? activeName : name;
  const key = ALIASES[resolvedName] || resolvedName;
  if (!ICON_PATHS[key] && !warnedIcons.has(key)) { warnedIcons.add(key); console.warn(`[Adiophile] Unknown icon "${key}"`); }
  const nodes = ICON_PATHS[key] || ICON_PATHS.tracks;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', fill);
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = `${BASE_SVG_STYLE};${color ? `color:${color};` : ''}${style}`;

  for (const spec of nodes) {
    const el = document.createElementNS(SVG_NS, spec.tag);
    for (const [attr, val] of Object.entries(spec.attrs)) {
      el.setAttribute(attr, String(val));
    }
    if (spec.text !== undefined) {
      el.textContent = String(spec.text);
    }
    svg.appendChild(el);
  }

  return svg;
}