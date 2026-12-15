export const state = {
  route: 'home', filterMode: 'all', sortBy: 'default', playlistSortBy: 'default',
  selectedAlbumKey: null, albumSortByPopular: false, selectedArtistKey: null, artistSortBy: 'name',
  allTracksFormatFilter: 'all', allTracksBitrateFilter: 'all', allTracksFilterQuery: '',
  allTracksSortField: 'title', allTracksSortDir: 'asc', selectedTrackIds: [], searchQuery: '',
  musicFolder: null, lastfmApiKey: '', hasCompletedSetup: false, tracks: [], externalTracks: [],
  customPlaylists: [], queue: [], activeContextTrackIds: [], shuffledOrder: [],
  queueDrawerOpen: false, contextMenu: null, inspectorTrackId: null, missingTrackIds: [],
  currentTrackId: null, isPlaying: false, currentTime: 0, volume: 0.75, shuffle: false,
  repeat: false, repeatMode: 'off', lastPlaybackError: null, playbackErrorTrackId: null,
  waveMode: false, waveShowLyrics: true, eqBands: [0, 0, 0, 0, 0], timerMode: false,
  timerMinutes: 30, timerRemainingSec: 0, playbackSpeed: 1.0,
  visibleTabs: { home: true, albums: true, artists: true, playlists: true, settings: true }
};

const listeners = new Set();
export const subscribe = (fn) => (listeners.add(fn), () => listeners.delete(fn));
export const notify = () => listeners.forEach((fn) => { try { fn(state); } catch (err) { console.error('[Adiophile] store listener failed:', err); } });

export const findTrackById = (trackId) => (!trackId ? null : state.tracks.find((t) => t.id === trackId) || (state.externalTracks || []).find((t) => t.id === trackId) || null);
export const getCurrentTrack = () => (state.currentTrackId ? findTrackById(state.currentTrackId) : null) || state.tracks[0] || (state.externalTracks || [])[0] || null;

export const formatClock = (sec) => (!Number.isFinite(sec) || sec <= 0 ? '0:00' : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
export function formatTotalDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0m';
  const totalSec = Math.floor(sec), hours = Math.floor(totalSec / 3600), mins = Math.floor((totalSec % 3600) / 60);
  return hours > 0 ? `${hours}h ${mins}m` : mins > 0 ? `${mins}m` : `${totalSec}s`;
}
export const formatBytes = (bytes) => (!Number.isFinite(bytes) || bytes <= 0 ? '—' : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : bytes < 1073741824 ? `${(bytes / 1048576).toFixed(2)} MB` : `${(bytes / 1073741824).toFixed(2)} GB`);
export function formatCompactCount(num) {
  const n = Number(num) || 0;
  if (n <= 0) return null;
  const fmt = (v, suffix) => `${v.toFixed(1).replace(/\.0$/, '')}${suffix}`;
  return n >= 999950000 ? fmt(n / 1e9, 'B') : n >= 999950 ? fmt(n / 1e6, 'M') : n >= 1e3 ? fmt(n / 1e3, 'K') : String(Math.round(n));
}

function getBasePayload() {
  return {
    musicFolder: state.musicFolder, lastfmApiKey: state.lastfmApiKey, hasCompletedSetup: state.hasCompletedSetup,
    customPlaylists: state.customPlaylists, queue: state.queue, activeContextTrackIds: state.activeContextTrackIds,
    shuffledOrder: state.shuffledOrder, sortBy: state.sortBy, playlistSortBy: state.playlistSortBy,
    artistSortBy: state.artistSortBy, allTracksFormatFilter: state.allTracksFormatFilter,
    allTracksBitrateFilter: state.allTracksBitrateFilter, allTracksSortField: state.allTracksSortField,
    allTracksSortDir: state.allTracksSortDir, currentTrackId: state.currentTrackId, currentTime: state.currentTime,
    volume: state.volume, shuffle: state.shuffle, repeat: state.repeat, repeatMode: state.repeatMode,
    eqBands: state.eqBands, timerMode: state.timerMode, timerMinutes: state.timerMinutes,
    playbackSpeed: state.playbackSpeed, visibleTabs: state.visibleTabs,
    route: ['home', 'albums', 'artists', 'playlists', 'all-tracks'].includes(state.route) ? state.route : 'home', crossfadeSec: Number(state.crossfadeSec) || 0, replayGainMode: state.replayGainMode || 'off', replayGainPreamp: Number(state.replayGainPreamp) || 0, audioOutputId: state.audioOutputId || '',
    // Only sent once they are real booleans: an undefined key would otherwise overwrite the saved value when merged.
    ...(typeof state.gaplessEnabled === 'boolean' ? { gaplessEnabled: state.gaplessEnabled } : {}),
    ...(typeof state.autoUpdateEnabled === 'boolean' ? { autoUpdateEnabled: state.autoUpdateEnabled } : {})
  };
}

function safeSave(payload) {
  try {
    const result = window.adiophile?.saveState?.(payload);
    if (result && typeof result.catch === 'function') result.catch((err) => console.error('[Adiophile] saveState failed:', err));
    return result;
  } catch (err) { console.error('[Adiophile] saveState threw:', err); return undefined; }
}

export const persistPlaybackState = () => safeSave({ ...getBasePayload(), partialPlaybackOnly: true });
export const persistAdiophileState = (options = {}) => safeSave({ ...getBasePayload(), ...(options.includeTracks !== false ? { tracks: state.tracks } : { partialPlaybackOnly: true }) });