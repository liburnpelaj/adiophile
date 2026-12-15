import { state, notify, getCurrentTrack, formatClock } from '../../state/store.js';
import {
  audioEl,
  togglePlayback,
  nextTrack,
  prevTrack,
  setShuffleEnabled,
  setScrubbingState,
  commitSeekSeconds,
  syncProgressWidgets,
  cycleRepeatMode,
  getRepeatMode,
  resolveMediaImageSrc
} from '../../audio/engine.js';
import { createIcon, makeActivatable } from '../../ui/icons.js';
import { createVolumeControl } from './volumeControl.js';
import { createQueueToggleButton, renderSharedQueueDrawer } from '../player/queueDrawer.js';

const resolveCoverSrc = resolveMediaImageSrc;
let dockAc = null; // aborts the previous dock's audio listeners when the dock is rebuilt

function setDockPlayIcon(btn, playing) {
  btn.replaceChildren(
    playing
      ? createIcon('pause', {
          size: 16,
          strokeWidth: 2
        })
      : createIcon('play', {
          size: 16,
          fill: 'currentColor',
          strokeWidth: 1.8
        })
  );
  btn.title = playing ? 'Pause' : 'Play';
}

function setDockRepeatIcon(btn, mode) {
  btn.replaceChildren(createIcon(mode === 'one' ? 'repeatOne' : 'repeat', { size: 16, strokeWidth: mode !== 'off' ? 2.1 : 1.8 }));
  const label = mode === 'one' ? 'Repeat: One Track' : mode === 'all' ? 'Repeat: All Tracks' : 'Repeat: Off';
  btn.title = label; btn.setAttribute('aria-label', label); btn.setAttribute('aria-pressed', String(mode !== 'off'));
}

function openWavePlayerInstant(hasTrack) {
  if (!hasTrack) return;
  state.waveMode = true;
  if (typeof notify === 'function') {
    notify();
  }
  document.dispatchEvent(new CustomEvent('adiophile:wave-open'));
}

function applySliderProgress(slider, container, value, maxDuration) {
  const safeMax = Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : 1;
  const clampedVal = Math.max(0, Math.min(safeMax, Number.isFinite(value) ? value : 0));
  const pct = maxDuration > 0 ? Math.max(0, Math.min(100, (clampedVal / maxDuration) * 100)) : 0;
  const pctStr = `${pct.toFixed(3)}%`;
  slider.max = String(safeMax);
  slider.value = String(clampedVal);
  slider.style.setProperty('--prog-pct', pctStr);
  if (container) {
    container.style.setProperty('--prog-pct', pctStr);
  }
  return clampedVal;
}

export function renderMiniPlayer() {
  if (dockAc) dockAc.abort();
  dockAc = new AbortController();
  const { signal } = dockAc;
  const track = getCurrentTrack() || {
    id: null,
    title: 'No song selected',
    artist: 'Select a music folder',
    duration: 0,
    cover: ''
  };

  const hasTrack = Boolean(track.id);
  const safeCover = resolveCoverSrc(track.cover);
  const isPlayingNow = Boolean(state.isPlaying || (hasTrack && !audioEl.paused));

  const duration =
    hasTrack && Number.isFinite(audioEl.duration) && audioEl.duration > 0
      ? audioEl.duration
      : track.duration || 0;
  const current = hasTrack ? audioEl.currentTime || state.currentTime || 0 : 0;
  const pct = duration > 0 ? Math.max(0, Math.min(100, (current / duration) * 100)) : 0;

  const dock = document.createElement('footer');
  dock.className = `dock-player no-drag ${isPlayingNow ? 'is-playing' : 'is-paused'}`;
  dock.style.setProperty('--prog-pct', `${pct.toFixed(3)}%`);

  const top = document.createElement('div');
  top.className = 'dock-top';

  const trackBox = document.createElement('div');
  trackBox.className = 'dock-track';
  trackBox.title = hasTrack ? 'Open Wave Player' : 'No active track';
  trackBox.addEventListener('click', () => openWavePlayerInstant(hasTrack));
  if (hasTrack) makeActivatable(trackBox, 'Open Wave Player');

  if (safeCover) {
    const img = document.createElement('img');
    img.className = 'dock-cover';
    img.src = safeCover;
    img.alt = track.title;
    img.decoding = 'async';
    img.addEventListener('click', (e) => {
      e.stopPropagation();
      openWavePlayerInstant(hasTrack);
    });
    trackBox.appendChild(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'dock-cover';
    ph.addEventListener('click', (e) => {
      e.stopPropagation();
      openWavePlayerInstant(hasTrack);
    });
    trackBox.appendChild(ph);
  }

  const meta = document.createElement('div');
  meta.className = 'dock-meta';

  const titleEl = document.createElement('div');
  titleEl.className = 'dock-title';
  titleEl.textContent = track.title;
  titleEl.addEventListener('click', (e) => {
    e.stopPropagation();
    openWavePlayerInstant(hasTrack);
  });

  const artistEl = document.createElement('div');
  artistEl.className = 'dock-artist';
  artistEl.textContent = `${track.artist || 'Unknown Artist'}${track.album ? ` · ${track.album}` : ''}`;
  artistEl.addEventListener('click', (e) => {
    e.stopPropagation();
    openWavePlayerInstant(hasTrack);
  });

  meta.appendChild(titleEl);
  meta.appendChild(artistEl);
  trackBox.appendChild(meta);

  const transport = document.createElement('div');
  transport.className = 'transport';

  const shuffleBtn = document.createElement('button');
  shuffleBtn.className = `icon-action ${state.shuffle ? 'active' : ''}`;
  shuffleBtn.appendChild(
    createIcon('shuffle', { size: 16, strokeWidth: state.shuffle ? 2.1 : 1.8 })
  );
  shuffleBtn.title = state.shuffle ? 'Shuffle: On' : 'Shuffle: Off';
  shuffleBtn.disabled = !hasTrack;
  shuffleBtn.addEventListener('click', () => {
    setShuffleEnabled(!state.shuffle);
  });

  const prevBtn = document.createElement('button');
  prevBtn.className = 'icon-action';
  prevBtn.appendChild(createIcon('prev', { size: 16, fill: 'currentColor', strokeWidth: 1.7 }));
  prevBtn.title = 'Previous Track';
  prevBtn.disabled = !hasTrack;
  prevBtn.addEventListener('click', () => prevTrack());

  const playBtn = document.createElement('button');
  playBtn.className = 'play-disc';
  setDockPlayIcon(playBtn, isPlayingNow);
  playBtn.disabled = !hasTrack;
  playBtn.addEventListener('click', () => {
    if (!hasTrack) return;
    togglePlayback();
    const playing = Boolean(state.isPlaying || !audioEl.paused);
    setDockPlayIcon(playBtn, playing);
    dock.classList.toggle('is-playing', playing);
    dock.classList.toggle('is-paused', !playing);
  });

  const nextBtn = document.createElement('button');
  nextBtn.className = 'icon-action';
  nextBtn.appendChild(createIcon('next', { size: 16, fill: 'currentColor', strokeWidth: 1.7 }));
  nextBtn.title = 'Next Track';
  nextBtn.disabled = !hasTrack;
  nextBtn.addEventListener('click', () => nextTrack());

  const repeatBtn = document.createElement('button');
  const repeatMode = getRepeatMode();
  repeatBtn.className = `icon-action ${repeatMode !== 'off' ? 'active' : ''}`;
  setDockRepeatIcon(repeatBtn, repeatMode);
  repeatBtn.disabled = !hasTrack;
  repeatBtn.addEventListener('click', () => {
    const nextMode = cycleRepeatMode({ syncUi: false });
    repeatBtn.classList.toggle('active', nextMode !== 'off');
    setDockRepeatIcon(repeatBtn, nextMode);
  });

  transport.appendChild(shuffleBtn);
  transport.appendChild(prevBtn);
  transport.appendChild(playBtn);
  transport.appendChild(nextBtn);
  transport.appendChild(repeatBtn);

  const volGroup = document.createElement('div');
  volGroup.className = 'vol-group';
  const volControl = createVolumeControl({
    variant: 'dock',
    showPercent: false
  });
  const queueToggleBtn = createQueueToggleButton({ variant: 'dock' });
  volGroup.appendChild(volControl);
  volGroup.appendChild(queueToggleBtn);

  top.appendChild(trackBox);
  top.appendChild(transport);
  top.appendChild(volGroup);

  const scrubRow = document.createElement('div');
  scrubRow.className = 'scrub-row';

  const scrub = document.createElement('input');
  scrub.id = 'dock-scrub';
  scrub.type = 'range';
  scrub.className = 'slider scrub-slider';
  scrub.min = '0';
  scrub.max = String(duration || 1);
  scrub.step = 'any';
  scrub.setAttribute('aria-label', 'Seek position');
  scrub.disabled = !hasTrack || !Number.isFinite(duration) || duration <= 0;

  let isScrubbingLocal = false;
  let smoothRafId = null;

  const getActiveDuration = () =>
    hasTrack && Number.isFinite(audioEl.duration) && audioEl.duration > 0
      ? audioEl.duration
      : track.duration || 0;

  const stopSmoothLoop = () => {
    if (smoothRafId !== null) {
      cancelAnimationFrame(smoothRafId);
      smoothRafId = null;
    }
  };

  const stepSmoothProgress = () => {
    smoothRafId = null;
    if (!dock.isConnected) return;
    if (!isScrubbingLocal && hasTrack && !audioEl.paused) {
      const liveDur = getActiveDuration();
      const livePos = audioEl.currentTime || 0;
      applySliderProgress(scrub, dock, livePos, liveDur);
      smoothRafId = requestAnimationFrame(stepSmoothProgress);
    }
  };

  const syncSmoothLoopState = () => {
    stopSmoothLoop();
    if (!isScrubbingLocal && hasTrack && !audioEl.paused && dock.isConnected) {
      smoothRafId = requestAnimationFrame(stepSmoothProgress);
    }
  };

  applySliderProgress(scrub, dock, current, duration);
  syncSmoothLoopState();

  const onPlayStateChange = () => syncSmoothLoopState();
  audioEl.addEventListener('play', onPlayStateChange, { signal });
  audioEl.addEventListener('playing', onPlayStateChange, { signal });
  audioEl.addEventListener('pause', onPlayStateChange, { signal });
  audioEl.addEventListener('ended', onPlayStateChange, { signal });

  const finishSeek = (rawVal) => {
    if (!hasTrack || !isScrubbingLocal) return;
    isScrubbingLocal = false;
    scrub.classList.remove('is-scrubbing');
    const liveDur = getActiveDuration();
    const val = applySliderProgress(scrub, dock, parseFloat(rawVal), liveDur);
    commitSeekSeconds(val);
    setScrubbingState(false, val);
    syncProgressWidgets();
    syncSmoothLoopState();
  };

  scrub.addEventListener('pointerdown', (e) => {
    if (!hasTrack || scrub.disabled) return;
    isScrubbingLocal = true;
    stopSmoothLoop();
    scrub.classList.add('is-scrubbing');
    const liveDur = getActiveDuration();
    const val = applySliderProgress(scrub, dock, parseFloat(e.currentTarget.value), liveDur);
    setScrubbingState(true, val);
    syncProgressWidgets();
  });

  scrub.addEventListener('input', (e) => {
    if (!hasTrack) return;
    isScrubbingLocal = true;
    stopSmoothLoop();
    scrub.classList.add('is-scrubbing');
    const liveDur = getActiveDuration();
    const val = applySliderProgress(scrub, dock, parseFloat(e.target.value), liveDur);
    setScrubbingState(true, val);
    syncProgressWidgets();
  });

  scrub.addEventListener('change', (e) => {
    if (!hasTrack) return;
    isScrubbingLocal = true;
    finishSeek(e.target.value);
  });

  scrub.addEventListener('pointerup', (e) => {
    finishSeek(e.currentTarget.value);
  });

  scrub.addEventListener('pointercancel', (e) => {
    finishSeek(e.currentTarget.value);
  });

  const elapsedEl = document.createElement('span'); elapsedEl.id = 'dock-elapsed'; elapsedEl.className = 'dock-time is-elapsed'; elapsedEl.textContent = formatClock(hasTrack ? current : 0);
  const totalEl = document.createElement('span'); totalEl.id = 'dock-total'; totalEl.className = 'dock-time is-total'; totalEl.textContent = formatClock(hasTrack ? duration : 0);
  scrubRow.append(elapsedEl, scrub, totalEl);
  dock.appendChild(top);
  dock.appendChild(scrubRow);

  const queueDrawer = renderSharedQueueDrawer({ source: 'dock' });
  if (queueDrawer) {
    dock.appendChild(queueDrawer);
  }

  return dock;
}