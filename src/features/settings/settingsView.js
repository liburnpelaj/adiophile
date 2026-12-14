import { state, notify, persistAdiophileState } from '../../state/store.js';
import { clearQueue, clearPlaybackContext, preloadNextTrack, disposeAudioEngine, initAudioEngine } from '../../audio/engine.js';
import { resetTracksPagination } from '../home/homeView.js';
import { createIcon } from '../../ui/icons.js';

const TAB_DEFS = [['home', 'Tracks'], ['albums', 'Albums'], ['playlists', 'Playlists']];
let isBusy = false, statusMessage = '', statusIsError = false, uidCounter = 0;
let updateState = { status: 'idle', version: null, currentVersion: null, percent: 0, message: '' };
let updateListenerBound = false;

const nextUid = (p) => `${p}-${++uidCounter}`;
const stopAndReset = () => { disposeAudioEngine(); initAudioEngine(); };

function ensureUpdateListener() {
  if (updateListenerBound || !window.adiophile) return;
  updateListenerBound = true;
  if (typeof window.adiophile.getUpdateState === 'function') {
    window.adiophile.getUpdateState().then((s) => { if (s && typeof s === 'object') { updateState = { ...updateState, ...s }; notify(); } }).catch(() => {});
  }
  if (typeof window.adiophile.onUpdateStatus === 'function') {
    window.adiophile.onUpdateStatus((p) => { if (p && typeof p === 'object') { updateState = { ...updateState, ...p }; notify(); } });
  }
}

function getUpdateDescription() {
  const cur = updateState.currentVersion ? `Current v${updateState.currentVersion} · ` : '';
  switch (updateState.status) {
    case 'checking': return `${cur}Checking for updates...`;
    case 'available': return `${cur}Update v${updateState.version || 'new'} found — downloading...`;
    case 'downloading': return `${cur}Downloading v${updateState.version || 'update'} (${updateState.percent ?? 0}%)...`;
    case 'downloaded': return `${cur}Update v${updateState.version || 'new'} ready to install.`;
    case 'up-to-date': return `${cur}You are on the latest version.`;
    case 'dev-mode': return `${cur}Dev build — test auto-updates using a packaged installer.`;
    case 'error': return `${cur}Update error: ${updateState.message || 'Check failed.'}`;
    default: return `${cur}Automatic checks on launch plus manual check anytime.`;
  }
}

function createSectionHeader(eyebrowText, titleText) {
  const header = document.createElement('div'); header.className = 'settings-section-header';
  const eyebrow = document.createElement('div'); eyebrow.className = 'settings-eyebrow'; eyebrow.textContent = eyebrowText;
  const title = document.createElement('h2'); title.className = 'settings-section-title'; title.textContent = titleText;
  header.append(eyebrow, title);
  return header;
}

function createSettingRow({ labelText, subText, control, rowClass = 'param-card settings-inner-card', labelId = null }) {
  const row = document.createElement('div'); row.className = rowClass;
  const info = document.createElement('div'); info.className = 'param-info-col';
  const label = document.createElement('div'); label.className = 'param-label'; label.textContent = labelText;
  if (labelId) label.id = labelId;
  const sub = document.createElement('div'); sub.className = 'param-sub'; sub.textContent = subText;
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

export function renderSettingsView(container) {
  if (typeof state.gaplessEnabled !== 'boolean') state.gaplessEnabled = true;
  ensureVisibleTabsSafe();
  ensureUpdateListener();

  const panel = document.createElement('div'); panel.className = 'params-panel';
  const pageTop = document.createElement('div'); pageTop.className = 'settings-page-header';
  const pageTitle = document.createElement('h1'); pageTitle.className = 'settings-page-title'; pageTitle.textContent = 'Parameters';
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
    const rescanBtn = document.createElement('button'); rescanBtn.type = 'button'; rescanBtn.className = 'small-pill-btn no-drag'; rescanBtn.textContent = isBusy ? 'Working...' : 'Rescan';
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

  const verifyBtn = document.createElement('button'); verifyBtn.type = 'button'; verifyBtn.className = 'small-pill-btn no-drag'; verifyBtn.textContent = isBusy ? 'Checking...' : 'Check Files';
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

  const isDownloaded = updateState.status === 'downloaded';
  const isWorking = updateState.status === 'checking' || updateState.status === 'downloading';

  const updateBtn = document.createElement('button');
  updateBtn.type = 'button';
  updateBtn.className = `small-pill-btn no-drag ${isDownloaded ? 'active-pill' : ''}`;
  updateBtn.disabled = isWorking;
  updateBtn.textContent = isDownloaded ? 'Restart & Install' : updateState.status === 'checking' ? 'Checking...' : updateState.status === 'downloading' ? `Downloading ${updateState.percent ?? 0}%` : 'Check for Updates';

  updateBtn.addEventListener('click', async () => {
    if (!window.adiophile) return void setStatus('Updater bridge unavailable in this build.', true);
    if (isDownloaded) { await window.adiophile.installUpdate?.(); return; }
    updateState = { ...updateState, status: 'checking', message: '' };
    notify();
    try {
      const next = await window.adiophile.checkForUpdates?.();
      if (next && typeof next === 'object') { updateState = { ...updateState, ...next }; notify(); }
    } catch (err) {
      updateState = { ...updateState, status: 'error', message: err?.message || 'Update check failed.' };
      notify();
    }
  });

  const { row: updateCard } = createSettingRow({
    labelText: 'App Updates',
    subText: getUpdateDescription(),
    control: updateBtn
  });

  panel.appendChild(updateCard);
  container.appendChild(panel);
}