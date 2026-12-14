import { state, notify, persistAdiophileState } from '../../state/store.js';
import { clearQueue, clearPlaybackContext, preloadNextTrack, disposeAudioEngine, initAudioEngine } from '../../audio/engine.js';
import { resetTracksPagination } from '../home/homeView.js';
import { createIcon } from '../../ui/icons.js';

const TAB_DEFS = [['home', 'Tracks'], ['albums', 'Albums'], ['playlists', 'Playlists']];
const CHECK_TIMEOUT_MS = 25000, PROGRESS_THROTTLE_MS = 120;

let isBusy = false, statusMessage = '', statusIsError = false, uidCounter = 0;
let updateState = { status: 'idle', version: null, currentVersion: null, releaseNotes: '', changelog: '', percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '', checkedAt: null };
let updateListenerBound = false, isInstallingUpdate = false, activeCheckSeq = 0, checkTimeoutId = null, lastProgressDomUpdateAt = 0;
let mountedContainer = null, updateDescEl = null, updateControlWrapEl = null;

const nextUid = (p) => `${p}-${++uidCounter}`;
const stopAndReset = () => { disposeAudioEngine(); initAudioEngine(); };
const truncateText = (str, max = 160) => (str.length <= max ? str : `${str.slice(0, max - 1).trimEnd()}…`);

function getAutoUpdateEnabled() {
  if (typeof state.autoUpdateEnabled === 'boolean') return state.autoUpdateEnabled;
  if (typeof state.autoCheckUpdates === 'boolean') return state.autoCheckUpdates;
  state.autoUpdateEnabled = true;
  return true;
}

function setAutoUpdateEnabled(val) {
  const next = Boolean(val);
  state.autoUpdateEnabled = next;
  state.autoCheckUpdates = next;
  if (window.adiophile && typeof window.adiophile.setAutoUpdate === 'function') {
    Promise.resolve(window.adiophile.setAutoUpdate(next)).catch(() => {});
  }
}

function extractChangelogText(p = {}) {
  const raw = p.releaseNotes ?? p.changelog ?? p.notes ?? p.body ?? p.release_notes ?? '';
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === 'string'
        ? item
        : item?.note || item?.body || (item?.version ? `v${item.version}: ${item.note || item.body || ''}` : '')))
      .filter(Boolean)
      .join(' · ')
      .trim();
  }
  if (typeof raw === 'string') return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return '';
}

function getChangelogSummary() {
  const notes = extractChangelogText(updateState);
  if (notes) return `What's new: ${truncateText(notes, 240)}`;
  if (updateState.version) return `What's new: No changelog published for v${updateState.version} yet.`;
  return "What's new: No release notes available yet.";
}

function clearCheckTimeout() {
  if (checkTimeoutId !== null) { clearTimeout(checkTimeoutId); checkTimeoutId = null; }
}

function formatSpeed(bps) {
  const n = Number(bps) || 0;
  if (n <= 0) return '';
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(1)} GB/s`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB/s`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB/s`;
  return `${Math.round(n)} B/s`;
}

function formatBytes(b) {
  const n = Number(b);
  if (!Number.isFinite(n) || n <= 0) return n === 0 ? '0 B' : '';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

function formatRelativeCheckTime(ts) {
  if (!ts || !Number.isFinite(ts)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 10) return 'Checked just now';
  if (sec < 60) return `Checked ${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `Checked ${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `Checked ${hr}h ago`;
  return `Checked ${Math.floor(hr / 24)}d ago`;
}

function normalizeUpdatePayload(p) {
  if (!p || typeof p !== 'object') return {};
  const next = { ...p };
  if (typeof next.percent === 'number' && Number.isFinite(next.percent)) next.percent = Math.max(0, Math.min(100, Math.round(next.percent)));
  if (next.status === 'up-to-date' || next.status === 'downloaded' || next.status === 'error') next.checkedAt = Date.now();
  const notes = extractChangelogText(next);
  if (notes) next.changelog = notes;
  return next;
}

function friendlyUpdateError(rawMsg = '') {
  const m = String(rawMsg || '').trim();
  if (!m) return 'Could not reach release server. Check connection and retry.';
  if (/net::ERR_INTERNET_DISCONNECTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|network/i.test(m)) return 'Offline or network unreachable. Reconnect and retry.';
  if (/404|releases\.atom|latest\.yml|latest-linux\.yml/i.test(m)) return 'No release manifest published yet for this platform.';
  if (/403|rate limit/i.test(m)) return 'GitHub rate limit reached. Wait a moment and retry.';
  if (/sha512|checksum|signature|code signature/i.test(m)) return 'Package verification failed. Download manually.';
  return truncateText(m.replace(/\s+/g, ' '), 120);
}

function getVersionPairLabel() {
  const cur = updateState.currentVersion ? `v${updateState.currentVersion}` : 'v—';
  const latest = updateState.version ? `v${updateState.version}` : (updateState.status === 'up-to-date' ? cur : 'Pending');
  return `Current ${cur} · Latest ${latest}`;
}

function getAvailabilityStatusMeta() {
  switch (updateState.status) {
    case 'checking': return { text: 'Checking', live: false };
    case 'available': return { text: 'Update Available', live: true };
    case 'downloading': return { text: 'Downloading', live: false };
    case 'downloaded': return { text: 'Ready to Install', live: true };
    case 'up-to-date': return { text: 'Up to Date', live: true };
    case 'dev-mode': return { text: 'Dev Build', live: false };
    case 'error': return { text: 'Update Failed', live: false };
    default: return { text: 'Idle', live: false };
  }
}

function getUpdateDescription() {
  const cur = updateState.currentVersion ? `v${updateState.currentVersion}` : 'Current version';
  const ver = updateState.version ? `v${updateState.version}` : 'latest version';
  const pct = Math.max(0, Math.min(100, Number(updateState.percent) || 0));
  const speed = formatSpeed(updateState.bytesPerSecond);
  const sizeDetail = updateState.total > 0 ? `${formatBytes(updateState.transferred)} / ${formatBytes(updateState.total)}` : '';
  const metaParts = [speed, sizeDetail].filter(Boolean).join(' · ');
  const checkedLabel = formatRelativeCheckTime(updateState.checkedAt);

  if (isInstallingUpdate) return `Installing ${ver} over ${cur}: Quitting and launching installer…`;

  switch (updateState.status) {
    case 'checking':
      return `Status: Checking for updates (${cur})…`;
    case 'available':
      return `Status: Update available (${cur} → ${ver}) · Ready to download.`;
    case 'downloading':
      return `Status: Downloading ${ver} (${cur} → ${ver}) · ${pct}%${metaParts ? ` (${metaParts})` : ''}`;
    case 'downloaded':
      return `Status: Update downloaded (${cur} → ${ver}) · Restart to install${checkedLabel ? ` · ${checkedLabel}` : ''}.`;
    case 'up-to-date':
      return `Status: Up to date on ${cur} (latest ${ver})${checkedLabel ? ` · ${checkedLabel}` : ''}.`;
    case 'dev-mode':
      return `Status: Dev build (${cur}) · Auto-updates require a packaged installer.`;
    case 'error':
      return `Status: Error (${cur}) · ${friendlyUpdateError(updateState.message)}${checkedLabel ? ` · ${checkedLabel}` : ''}`;
    default:
      return `Status: Ready (${cur}) · Check manually or enable automatic updates${checkedLabel ? ` · ${checkedLabel}` : ''}.`;
  }
}

function patchProgressDomOnly() {
  if (!updateDescEl || !updateControlWrapEl || !updateDescEl.isConnected || !updateControlWrapEl.isConnected) return false;
  if (updateState.status !== 'downloading') return false;
  const pct = Math.max(0, Math.min(100, Number(updateState.percent) || 0));
  const fill = updateControlWrapEl.querySelector('.update-progress-fill');
  const meter = updateControlWrapEl.querySelector('.update-progress-track');
  const btn = updateControlWrapEl.querySelector('button');
  if (!fill || !meter || !btn) return false;
  fill.style.width = `${pct}%`;
  meter.setAttribute('aria-valuenow', String(pct));
  btn.textContent = `Downloading ${pct}%`;
  updateDescEl.textContent = getUpdateDescription();
  return true;
}

function handleIncomingUpdateState(payload, { fromStream = false } = {}) {
  if (!payload || typeof payload !== 'object') return;
  const prevStatus = updateState.status;
  const normalized = normalizeUpdatePayload(payload);
  const nextStatus = normalized.status || prevStatus;

  if (fromStream && nextStatus !== 'checking') clearCheckTimeout();
  if (nextStatus === 'downloaded' || nextStatus === 'error' || nextStatus === 'up-to-date' || nextStatus === 'dev-mode') isInstallingUpdate = false;

  updateState = { ...updateState, ...normalized };

  if (fromStream && nextStatus === 'downloading' && prevStatus === 'downloading') {
    const now = Date.now(), pct = updateState.percent;
    if (pct === 0 || pct === 100 || now - lastProgressDomUpdateAt >= PROGRESS_THROTTLE_MS) {
      lastProgressDomUpdateAt = now;
      if (patchProgressDomOnly()) return;
    } else return;
  }
  notify();
}

function ensureUpdateListener() {
  if (updateListenerBound || !window.adiophile) return;
  updateListenerBound = true;
  if (typeof window.adiophile.getUpdateState === 'function') {
    window.adiophile.getUpdateState().then((s) => {
      if (!s || typeof s !== 'object') return;
      if (updateState.status === 'checking' && s.status === 'checking') return;
      handleIncomingUpdateState(s, { fromStream: false });
    }).catch(() => {});
  }
  if (typeof window.adiophile.onUpdateStatus === 'function') {
    window.adiophile.onUpdateStatus((p) => handleIncomingUpdateState(p, { fromStream: true }));
  }
}

function createSectionHeader(eyebrowText, titleText) {
  const header = document.createElement('div'); header.className = 'settings-section-header';
  const eyebrow = document.createElement('div'); eyebrow.className = 'settings-eyebrow'; eyebrow.textContent = eyebrowText;
  const title = document.createElement('h2'); title.className = 'settings-section-title'; title.textContent = titleText;
  header.append(eyebrow, title);
  return header;
}

function createSettingRow({ labelText, subText, control, rowClass = 'param-card settings-inner-card', labelId = null, subLive = false }) {
  const row = document.createElement('div'); row.className = rowClass;
  const info = document.createElement('div'); info.className = 'param-info-col';
  const label = document.createElement('div'); label.className = 'param-label'; label.textContent = labelText;
  if (labelId) label.id = labelId;
  const sub = document.createElement('div'); sub.className = 'param-sub'; sub.textContent = subText;
  if (subLive) { sub.setAttribute('role', 'status'); sub.setAttribute('aria-live', 'polite'); }
  info.append(label, sub);
  row.append(info, control);
  return { row, info, label, sub };
}

function mergeScannedTracks(scannedTracks = []) {
  const prevTracks = state.tracks || [];
  const byPath = new Map(prevTracks.filter((t) => t.filePath).map((t) => [t.filePath, t]));
  const byId = new Map(prevTracks.map((t) => [t.id, t]));

  return scannedTracks.map((raw) => {
    const prev = (raw.filePath && byPath.get(raw.filePath)) || byId.get(raw.id);
    if (!prev) return raw;
    const learnedDur = prev.durationFormatted && (!raw.duration || raw.duration <= 0) ? prev.duration : raw.duration;
    return {
      ...raw,
      id: prev.id || raw.id,
      duration: learnedDur,
      durationFormatted: raw.durationFormatted || prev.durationFormatted,
      favorite: Boolean(prev.favorite),
      plays: Number(prev.plays) || 0,
      lastPlayed: prev.lastPlayed || null,
      remoteMeta: raw.remoteMeta || prev.remoteMeta || null
    };
  });
}

function pruneStaleLibraryState() {
  const validIds = new Set((state.tracks || []).map((t) => t.id));
  state.queue = (state.queue || []).filter((id) => validIds.has(id));
  state.activeContextTrackIds = (state.activeContextTrackIds || []).filter((id) => validIds.has(id));
  state.shuffledOrder = (state.shuffledOrder || []).filter((id) => validIds.has(id));
  state.missingTrackIds = (state.missingTrackIds || []).filter((id) => validIds.has(id));
}

function reconcilePlaybackAfterRescan(hadTrackBefore) {
  if (!state.tracks.length) {
    stopAndReset();
    state.currentTrackId = null; state.currentTime = 0; state.isPlaying = false;
    return;
  }
  if (!state.tracks.some((t) => t.id === state.currentTrackId)) {
    stopAndReset();
    state.currentTrackId = hadTrackBefore ? state.tracks[0].id : null;
    state.currentTime = 0; state.isPlaying = false;
  }
}

function setStatus(msg, isError = false) { statusMessage = msg; statusIsError = isError; notify(); }

async function runWithBusy(actionFn, buttons = []) {
  if (isBusy) return;
  isBusy = true;
  buttons.forEach((b) => { if (b) b.disabled = true; });
  try { await actionFn(); }
  catch (err) { setStatus(err?.message || 'Library operation failed.', true); }
  finally { isBusy = false; buttons.forEach((b) => { if (b) b.disabled = false; }); }
}

async function runMissingFilesCheck() {
  if (!window.adiophile || !Array.isArray(state.tracks) || !state.tracks.length) return void setStatus('No local tracks available to verify.', true);
  const withPaths = state.tracks.filter((t) => Boolean(t.filePath)), noPathCount = state.tracks.length - withPaths.length;
  let results = [];
  if (typeof window.adiophile.existsBatch === 'function') {
    const rawRes = await window.adiophile.existsBatch(withPaths.map((t) => t.filePath));
    results = Array.isArray(rawRes) ? rawRes : [];
  } else if (typeof window.adiophile.checkFileExists === 'function') results = await Promise.all(withPaths.map((t) => window.adiophile.checkFileExists(t.filePath)));
  else return void setStatus('File existence bridge is unavailable.', true);

  const missing = [];
  for (let i = 0; i < withPaths.length; i++) if (results[i] === false) missing.push(withPaths[i].id);
  state.missingTrackIds = missing;
  persistAdiophileState({ includeTracks: true });
  const extra = noPathCount > 0 ? ` (${noPathCount} without file path skipped)` : '';
  setStatus(`Check complete: ${missing.length} missing of ${withPaths.length} checked${extra}.`, missing.length > 0);
}

function ensureVisibleTabsSafe() {
  if (!state.visibleTabs || typeof state.visibleTabs !== 'object') state.visibleTabs = { home: true, albums: true, playlists: true };
  if (TAB_DEFS.filter(([k]) => state.visibleTabs[k] !== false).length === 0) state.visibleTabs.home = true;
}

async function runUpdateCheck() {
  if (!window.adiophile) return void setStatus('Updater bridge unavailable in this build.', true);
  if (typeof window.adiophile.checkForUpdates !== 'function') {
    handleIncomingUpdateState({ status: 'error', message: 'Update check unavailable in this build.' }, { fromStream: true });
    return;
  }

  const seq = ++activeCheckSeq;
  clearCheckTimeout();
  lastProgressDomUpdateAt = 0;
  updateState = { ...updateState, status: 'checking', percent: 0, bytesPerSecond: 0, transferred: 0, total: 0, message: '' };
  notify();

  checkTimeoutId = setTimeout(() => {
    checkTimeoutId = null;
    if (seq === activeCheckSeq && updateState.status === 'checking') {
      handleIncomingUpdateState({ status: 'error', message: 'Update check timed out. Try again.' }, { fromStream: true });
    }
  }, CHECK_TIMEOUT_MS);

  try {
    const next = await window.adiophile.checkForUpdates();
    if (seq !== activeCheckSeq) return;

    if (!next || typeof next !== 'object') {
      clearCheckTimeout();
      if (updateState.status === 'checking') {
        updateState = { ...updateState, status: 'idle', message: '' };
        notify();
      }
      return;
    }

    const normalized = normalizeUpdatePayload(next);
    if (normalized.status && normalized.status !== 'checking') {
      clearCheckTimeout();
      updateState = { ...updateState, ...normalized };
      notify();
    } else if (updateState.status !== 'checking') {
      clearCheckTimeout();
      updateState = { ...updateState, ...normalized, status: updateState.status };
      notify();
    }
  } catch (err) {
    if (seq !== activeCheckSeq) return;
    clearCheckTimeout();
    handleIncomingUpdateState({ status: 'error', message: err?.message || 'Update check failed.' }, { fromStream: true });
  }
}

async function runDownloadOrInstall() {
  if (!window.adiophile) return void setStatus('Updater bridge unavailable in this build.', true);

  if (updateState.status === 'downloaded') {
    if (typeof window.adiophile.installUpdate !== 'function') {
      handleIncomingUpdateState({ status: 'error', message: 'Installer action unavailable in this build.' }, { fromStream: true });
      return;
    }
    isInstallingUpdate = true;
    notify();
    try {
      const ok = await window.adiophile.installUpdate();
      if (ok === false) {
        isInstallingUpdate = false;
        handleIncomingUpdateState({ status: 'error', message: 'Could not launch installer automatically.' }, { fromStream: true });
      }
    } catch (err) {
      isInstallingUpdate = false;
      handleIncomingUpdateState({ status: 'error', message: err?.message || 'Install failed.' }, { fromStream: true });
    }
    return;
  }

  if (typeof window.adiophile.downloadUpdate === 'function') {
    lastProgressDomUpdateAt = 0;
    updateState = { ...updateState, status: 'downloading', percent: Math.max(0, Number(updateState.percent) || 0), message: '' };
    notify();
    try {
      await window.adiophile.downloadUpdate();
    } catch (err) {
      handleIncomingUpdateState({ status: 'error', message: err?.message || 'Download failed.' }, { fromStream: true });
    }
    return;
  }

  await runUpdateCheck();
}

function buildUpdateControl() {
  const st = updateState.status;
  const pct = Math.max(0, Math.min(100, Number(updateState.percent) || 0));
  const isDevMode = st === 'dev-mode';
  const isDownloaded = st === 'downloaded';
  const isDownloading = st === 'downloading';
  const isAvailable = st === 'available';
  const isChecking = st === 'checking';
  const isError = st === 'error';
  const disabled = isDevMode || isInstallingUpdate || isChecking || isDownloading;

  const wrap = document.createElement('div');
  wrap.className = 'param-actions-row update-control-wrap';
  updateControlWrapEl = wrap;

  const meter = document.createElement('div');
  meter.className = 'update-progress-track';
  meter.setAttribute('role', 'progressbar');
  meter.setAttribute('aria-label', 'Update download progress');
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', '100');
  meter.setAttribute('aria-valuenow', String(isDownloaded ? 100 : pct));
  const fill = document.createElement('div');
  fill.className = 'update-progress-fill';
  fill.style.width = `${isDownloaded ? 100 : isDownloading ? pct : 0}%`;
  meter.appendChild(fill);
  wrap.appendChild(meter);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `small-pill-btn no-drag ${(isDownloaded || isAvailable) ? 'active-pill' : ''}`;
  btn.disabled = disabled;
  btn.textContent = isInstallingUpdate
    ? 'Installing…'
    : isDownloaded
      ? 'Restart & Install'
      : isAvailable
        ? 'Download'
        : isDevMode
          ? 'Dev Build'
          : isChecking
            ? 'Checking…'
            : isDownloading
              ? `Downloading ${pct}%`
              : isError
                ? 'Retry Check'
                : 'Check for Updates';

  btn.addEventListener('click', async () => {
    if (disabled) return;
    if (updateState.status === 'downloaded' || updateState.status === 'available') {
      await runDownloadOrInstall();
    } else {
      await runUpdateCheck();
    }
  });

  wrap.appendChild(btn);
  return wrap;
}

export function renderSettingsView(container) {
  mountedContainer = container;
  if (typeof state.gaplessEnabled !== 'boolean') state.gaplessEnabled = true;
  const autoUpdatesOn = getAutoUpdateEnabled();
  ensureVisibleTabsSafe();
  ensureUpdateListener();

  const panel = document.createElement('div'); panel.className = 'params-panel';
  const pageTop = document.createElement('div'); pageTop.className = 'settings-page-header';
  const pageTitle = document.createElement('h1'); pageTitle.className = 'settings-page-title'; pageTitle.textContent = 'Settings';
  const pageSub = document.createElement('p'); pageSub.className = 'settings-page-subtitle'; pageSub.textContent = 'Library source, playback transitions, workspace layout, and updates';
  pageTop.append(pageTitle, pageSub); panel.appendChild(pageTop);

  if (statusMessage) {
    const banner = document.createElement('div');
    banner.className = `settings-status-pill ${statusIsError ? '' : 'is-live'}`;
    banner.setAttribute('role', 'status'); banner.setAttribute('aria-live', 'polite'); banner.textContent = statusMessage;
    panel.appendChild(banner);
  }

  panel.appendChild(createSectionHeader('Library', 'Source & Indexing'));

  const folderActions = document.createElement('div'); folderActions.className = 'param-actions-row';
  const actionButtons = [];

  if (state.musicFolder) {
    const rescanBtn = document.createElement('button'); rescanBtn.type = 'button'; rescanBtn.className = 'small-pill-btn no-drag'; rescanBtn.textContent = isBusy ? 'Working…' : 'Rescan';
    rescanBtn.disabled = isBusy;
    rescanBtn.addEventListener('click', () => runWithBusy(async () => {
      if (!window.adiophile?.scanFolder) return void setStatus('Music folder scanner unavailable in this build.', true);
      const hadTrackBefore = Boolean(state.currentTrackId);
      const scanned = await window.adiophile.scanFolder(state.musicFolder);
      state.tracks = mergeScannedTracks(scanned);
      pruneStaleLibraryState();
      reconcilePlaybackAfterRescan(hadTrackBefore);
      resetTracksPagination(); preloadNextTrack(); persistAdiophileState({ includeTracks: true });
      setStatus(`Rescanned folder: ${state.tracks.length} tracks indexed.`, false);
    }, actionButtons));
    folderActions.appendChild(rescanBtn); actionButtons.push(rescanBtn);
  }

  const verifyBtn = document.createElement('button'); verifyBtn.type = 'button'; verifyBtn.className = 'small-pill-btn no-drag'; verifyBtn.textContent = isBusy ? 'Checking…' : 'Check Files';
  verifyBtn.disabled = isBusy;
  verifyBtn.addEventListener('click', () => runWithBusy(runMissingFilesCheck, actionButtons));

  const changeFolderBtn = document.createElement('button'); changeFolderBtn.type = 'button'; changeFolderBtn.className = 'add-files-btn settings-primary-btn no-drag';
  changeFolderBtn.textContent = state.musicFolder ? 'Change Folder' : 'Choose Folder';
  changeFolderBtn.disabled = isBusy;
  changeFolderBtn.addEventListener('click', () => runWithBusy(async () => {
    if (!window.adiophile?.pickMusicFolder) return void setStatus('Folder picker unavailable in this build.', true);
    const res = await window.adiophile.pickMusicFolder();
    if (res && res.folderPath) {
      stopAndReset();
      state.musicFolder = res.folderPath; state.hasCompletedSetup = true;
      state.tracks = mergeScannedTracks(res.tracks || []);
      pruneStaleLibraryState();
      state.currentTrackId = state.tracks[0]?.id || null; state.currentTime = 0; state.isPlaying = false;
      clearPlaybackContext(); resetTracksPagination(); persistAdiophileState({ includeTracks: true });
      setStatus(`Loaded folder "${res.folderPath}" (${state.tracks.length} tracks).`, false);
    }
  }, actionButtons));

  actionButtons.push(verifyBtn, changeFolderBtn);
  folderActions.append(verifyBtn, changeFolderBtn);

  const { row: folderCard, info: folderInfo, label: folderLabel, sub: folderSub } = createSettingRow({
    labelText: 'Music Folder',
    subText: state.musicFolder || 'No music folder selected yet',
    control: folderActions,
    rowClass: 'param-card settings-hero-card'
  });

  const folderTopRow = document.createElement('div'); folderTopRow.className = 'param-title-row';
  const trackBadge = document.createElement('span'); trackBadge.className = 'settings-status-pill';
  trackBadge.textContent = `${state.tracks?.length || 0} tracks`;
  folderTopRow.append(folderLabel, trackBadge);

  const missingCount = Array.isArray(state.missingTrackIds) ? state.missingTrackIds.length : 0;
  if (missingCount > 0) {
    const missingBadge = document.createElement('span'); missingBadge.className = 'settings-status-pill';
    missingBadge.textContent = `${missingCount} missing`; folderTopRow.appendChild(missingBadge);
  }
  folderInfo.replaceChildren(folderTopRow, folderSub);
  panel.appendChild(folderCard);

  panel.appendChild(createSectionHeader('Playback', 'Handoff & Queue'));

  const frame = document.createElement('div'); frame.className = 'playback-frame';
  const frameTop = document.createElement('div'); frameTop.className = 'playback-frame-header';
  const heading = document.createElement('div'); heading.className = 'params-title'; heading.textContent = 'Transport & Transitions';
  frameTop.appendChild(heading); frame.appendChild(frameTop);

  const gaplessLabelId = nextUid('gapless-label');
  const gaplessSwitch = document.createElement('button'); gaplessSwitch.type = 'button';
  gaplessSwitch.setAttribute('role', 'switch');
  gaplessSwitch.setAttribute('aria-checked', String(Boolean(state.gaplessEnabled)));
  gaplessSwitch.setAttribute('aria-labelledby', gaplessLabelId);
  gaplessSwitch.className = `switch-btn no-drag ${state.gaplessEnabled ? 'on' : ''}`;
  const gaplessThumb = document.createElement('span'); gaplessThumb.className = 'switch-thumb';
  gaplessSwitch.appendChild(gaplessThumb);
  gaplessSwitch.addEventListener('click', () => {
    state.gaplessEnabled = !state.gaplessEnabled;
    gaplessSwitch.classList.toggle('on', state.gaplessEnabled);
    gaplessSwitch.setAttribute('aria-checked', String(state.gaplessEnabled));
    preloadNextTrack(); persistAdiophileState(); notify();
  });
  const { row: gaplessCard } = createSettingRow({
    labelText: 'Gapless Track Handoff',
    subText: 'Preload upcoming audio for smoother transitions',
    control: gaplessSwitch,
    labelId: gaplessLabelId
  });

  const queuedLen = Array.isArray(state.queue) ? state.queue.length : 0;
  const hasScoped = Array.isArray(state.activeContextTrackIds) && state.activeContextTrackIds.length > 0;
  const clearQueueBtn = document.createElement('button'); clearQueueBtn.type = 'button'; clearQueueBtn.className = 'small-pill-btn no-drag'; clearQueueBtn.textContent = 'Reset Queue & Scope';
  clearQueueBtn.addEventListener('click', () => { clearQueue(); clearPlaybackContext(); persistAdiophileState(); notify(); });
  const { row: queueCard } = createSettingRow({
    labelText: 'Session Queue & Scope',
    subText: `${queuedLen} queued · ${hasScoped ? 'Playlist/filter scoped' : 'Full library order'}`,
    control: clearQueueBtn
  });

  frame.append(gaplessCard, queueCard);
  panel.appendChild(frame);

  panel.appendChild(createSectionHeader('Interface', 'Rail Navigation'));

  const tabsCard = document.createElement('div'); tabsCard.className = 'param-card tabs-manage-card';
  const tabsTop = document.createElement('div'); tabsTop.className = 'tabs-manage-header';
  const tabsGroupId = nextUid('tabs-group');
  const tabsTitle = document.createElement('div'); tabsTitle.className = 'param-label'; tabsTitle.id = tabsGroupId; tabsTitle.textContent = 'Visible Navigation Tabs';
  const tabsSub = document.createElement('div'); tabsSub.className = 'param-sub'; tabsSub.textContent = 'Customize which sections appear in the left rail (at least one stays active)';
  tabsTop.append(tabsTitle, tabsSub);

  const togglesRow = document.createElement('div'); togglesRow.className = 'tab-toggles-row';
  togglesRow.setAttribute('role', 'group');
  togglesRow.setAttribute('aria-labelledby', tabsGroupId);
  const enabledKeys = TAB_DEFS.filter(([k]) => state.visibleTabs[k] !== false);

  TAB_DEFS.forEach(([key, label]) => {
    const chip = document.createElement('button'); chip.type = 'button';
    const enabled = state.visibleTabs[key] !== false;
    const isLastEnabled = enabled && enabledKeys.length === 1;
    chip.className = `small-pill-btn settings-tab-chip no-drag ${enabled ? 'active-pill' : ''}`;
    chip.disabled = isLastEnabled;
    chip.setAttribute('aria-pressed', String(enabled));
    chip.append(createIcon(enabled ? 'check' : 'plus', { size: 13, strokeWidth: 2 }), document.createTextNode(label));
    chip.addEventListener('click', () => {
      if (isLastEnabled) return;
      state.visibleTabs[key] = !enabled;
      ensureVisibleTabsSafe();
      if (state.route === key && state.visibleTabs[key] === false) state.route = 'settings';
      persistAdiophileState(); notify();
    });
    togglesRow.appendChild(chip);
  });

  tabsCard.append(tabsTop, togglesRow);
  panel.appendChild(tabsCard);

  panel.appendChild(createSectionHeader('Application', 'Updates'));

  const autoUpdateLabelId = nextUid('auto-update-label');
  const autoUpdateSwitch = document.createElement('button'); autoUpdateSwitch.type = 'button';
  autoUpdateSwitch.setAttribute('role', 'switch');
  autoUpdateSwitch.setAttribute('aria-checked', String(autoUpdatesOn));
  autoUpdateSwitch.setAttribute('aria-labelledby', autoUpdateLabelId);
  autoUpdateSwitch.className = `switch-btn no-drag ${autoUpdatesOn ? 'on' : ''}`;
  const autoUpdateThumb = document.createElement('span'); autoUpdateThumb.className = 'switch-thumb';
  autoUpdateSwitch.appendChild(autoUpdateThumb);
  autoUpdateSwitch.addEventListener('click', () => {
    const nextVal = !getAutoUpdateEnabled();
    setAutoUpdateEnabled(nextVal);
    autoUpdateSwitch.classList.toggle('on', nextVal);
    autoUpdateSwitch.setAttribute('aria-checked', String(nextVal));
    persistAdiophileState();
    notify();
  });
  const { row: autoUpdateCard } = createSettingRow({
    labelText: 'Automatic Updates',
    subText: 'Check for new releases automatically on launch',
    control: autoUpdateSwitch,
    labelId: autoUpdateLabelId
  });
  panel.appendChild(autoUpdateCard);

  const { row: updateCard, info: updateInfo, label: updateLabel, sub: updateSub } = createSettingRow({
    labelText: 'App Updates',
    subText: getUpdateDescription(),
    control: buildUpdateControl(),
    subLive: true
  });
  updateDescEl = updateSub;

  const updateTopRow = document.createElement('div'); updateTopRow.className = 'param-title-row';
  const versionPill = document.createElement('span'); versionPill.className = 'settings-status-pill';
  versionPill.textContent = getVersionPairLabel();
  const statusMeta = getAvailabilityStatusMeta();
  const statusPill = document.createElement('span'); statusPill.className = `settings-status-pill ${statusMeta.live ? 'is-live' : ''}`;
  statusPill.textContent = statusMeta.text;
  updateTopRow.append(updateLabel, versionPill, statusPill);

  const changelogEl = document.createElement('div');
  changelogEl.className = 'param-sub';
  changelogEl.textContent = getChangelogSummary();

  updateInfo.replaceChildren(updateTopRow, updateSub, changelogEl);
  panel.appendChild(updateCard);

  if (mountedContainer) mountedContainer.appendChild(panel);
  else container.appendChild(panel);
}