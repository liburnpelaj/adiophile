// src/features/player/volumeControl.js
import { state, persistPlaybackState } from '../../state/store.js';
import { audioEl } from '../../audio/engine.js';
import { createIcon } from '../../ui/icons.js';

let lastNonZeroVolume = 0.8;
const volumeInstances = new Set(); // keeps dock + wave sliders in step
let persistTimer = null;

export function getVolumeIconName(vol) {
  if (vol <= 0) return 'volumeMute';
  if (vol < 0.45) return 'volumeLow';
  return 'volume';
}

function scheduleVolumePersist(delayMs = 250) {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistPlaybackState();
  }, delayMs);
}

export function createVolumeControl({ variant = 'dock', showPercent = true } = {}) {
  const initialVol = typeof state.volume === 'number' ? state.volume : 1;
  if (initialVol > 0) lastNonZeroVolume = initialVol;

  const isWave = variant === 'wave';

  const wrap = document.createElement('div');
  wrap.className = `vol-pill ${isWave ? 'wave-vol' : 'dock-vol'}`;

  const muteBtn = document.createElement('button');
  muteBtn.type = 'button';
  muteBtn.className = 'icon-action vol-mute-btn';

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.className = 'slider vol-range';
  slider.min = '0';
  slider.max = '1';
  slider.step = '0.01';
  slider.setAttribute('aria-label', isWave ? 'Wave volume' : 'Volume');

  const readout = document.createElement('span');
  readout.className = 'vol-readout';

  function syncUi(v) {
    const clamped = Math.max(0, Math.min(1, Number(v) || 0));
    const pct = Math.round(clamped * 100);
    slider.value = String(clamped);
    wrap.style.setProperty('--vol-pct', `${pct}%`);
    muteBtn.classList.toggle('is-muted', clamped <= 0);
    muteBtn.title = clamped <= 0 ? 'Unmute' : 'Mute';
    muteBtn.replaceChildren(
      createIcon(getVolumeIconName(clamped), {
        size: 16,
        strokeWidth: clamped <= 0 ? 2 : 1.85
      })
    );
    if (showPercent) {
      readout.textContent = `${pct}%`;
    }
  }

  function setVolume(v) {
    const clamped = Math.max(0, Math.min(1, Number(v) || 0));
    if (clamped > 0) lastNonZeroVolume = clamped;
    state.volume = clamped;
    audioEl.volume = clamped;
    syncUi(clamped);
    for (const inst of volumeInstances) { if (!inst.wrap.isConnected) { volumeInstances.delete(inst); continue; } if (inst.wrap !== wrap) inst.syncUi(clamped); }
    scheduleVolumePersist(250);
  }

  muteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const activeVol = typeof state.volume === 'number' ? state.volume : 1;
    setVolume(activeVol > 0 ? 0 : lastNonZeroVolume || 0.8);
  });

  slider.addEventListener('input', (e) => {
    setVolume(parseFloat(e.target.value));
  });

  syncUi(initialVol);
  volumeInstances.add({ wrap, syncUi });
  while (volumeInstances.size > 6) volumeInstances.delete(volumeInstances.values().next().value);

  wrap.appendChild(muteBtn);
  wrap.appendChild(slider);
  if (showPercent) wrap.appendChild(readout);

  return wrap;
}