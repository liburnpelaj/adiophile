import { state, notify, getCurrentTrack, persistAdiophileState } from '../../state/store.js';
import {
  audioEl,
  togglePlayback,
  nextTrack,
  prevTrack,
  setShuffleEnabled,
  setScrubbingState,
  commitSeekSeconds,
  syncProgressWidgets
} from '../../audio/engine.js';
import { createIcon } from '../../ui/icons.js';
import { createVolumeControl } from './volumeControl.js';
import { createQueueToggleButton, renderSharedQueueDrawer } from '../player/queueDrawer.js';

function resolveCoverSrc(cover) {
  if (typeof cover !== 'string' || !cover.trim()) return '';
  const trimmed = cover.trim();
  if (/^(https?:|data:|blob:|file:\/\/)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return encodeURI(`file://${trimmed}`);
  return '';
}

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

function setDockRepeatIcon(btn, active) {
  btn.replaceChildren(
    createIcon(active ? 'repeatOne' : 'repeat', {
      size: 16,
      strokeWidth: active ? 2.1 : 1.8
    })
  );
  btn.title = active ? 'Repeat Track: On' : 'Repeat Track: Off';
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
  artistEl.textContent = track.artist;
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
  repeatBtn.className = `icon-action ${state.repeat ? 'active' : ''}`;
  setDockRepeatIcon(repeatBtn, Boolean(state.repeat));
  repeatBtn.disabled = !hasTrack;
  repeatBtn.addEventListener('click', () => {
    state.repeat = !state.repeat;
    repeatBtn.classList.toggle('active', state.repeat);
    setDockRepeatIcon(repeatBtn, Boolean(state.repeat));
    persistAdiophileState();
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
  audioEl.addEventListener('play', onPlayStateChange);
  audioEl.addEventListener('playing', onPlayStateChange);
  audioEl.addEventListener('pause', onPlayStateChange);
  audioEl.addEventListener('ended', onPlayStateChange);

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

  scrubRow.appendChild(scrub);
  dock.appendChild(top);
  dock.appendChild(scrubRow);

  const queueDrawer = renderSharedQueueDrawer({ source: 'dock' });
  if (queueDrawer) {
    dock.appendChild(queueDrawer);
  }

  return dock;
}