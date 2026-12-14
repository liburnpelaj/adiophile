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
export const notify = () => listeners.forEach((fn) => fn(state));

export const findTrackById = (trackId) => (!trackId ? null : state.tracks.find((t) => t.id === trackId) || state.externalTracks.find((t) => t.id === trackId) || null);
export const getCurrentTrack = () => (state.currentTrackId ? findTrackById(state.currentTrackId) : null) || state.tracks[0] || state.externalTracks[0] || null;

export const formatClock = (sec) => (!Number.isFinite(sec) || sec <= 0 ? '0:00' : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
export function formatTotalDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0m';
  const totalSec = Math.floor(sec), hours = Math.floor(totalSec / 3600), mins = Math.floor((totalSec % 3600) / 60);
  return hours > 0 ? `${hours}h ${mins}m` : mins > 0 ? `${mins}m` : `${totalSec}s`;
}
export const formatBytes = (bytes) => (!Number.isFinite(bytes) || bytes <= 0 ? '—' : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`);
export function formatCompactCount(num) {
  const n = Number(num) || 0;
  return n <= 0 ? null : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);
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
    playbackSpeed: state.playbackSpeed, visibleTabs: state.visibleTabs
  };
}

export const persistPlaybackState = () => window.adiophile?.saveState?.({ ...getBasePayload(), partialPlaybackOnly: true });
export const persistAdiophileState = (options = {}) => window.adiophile?.saveState?.({ ...getBasePayload(), ...(options.includeTracks !== false ? { tracks: state.tracks } : { partialPlaybackOnly: true }) });