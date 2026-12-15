const { contextBridge, ipcRenderer, webUtils, nativeImage } = require('electron');
// fs/path are optional: sandboxed preloads cannot require them, and the icon is then served by the app:getIconDataUrl IPC instead.
let fs = null, path = null;
try { fs = require('node:fs'); path = require('node:path'); } catch (_) {}

const appIconDataUrl = (() => {
  try {
    if (!fs || !path) return '';
    const candidates = process.platform === 'win32'
      ? ['icon.ico', 'icon.png', 'icon.icns']
      : process.platform === 'darwin'
        ? ['icon.icns', 'icon.png', 'icon.ico']
        : ['icon.png', 'icon.ico', 'icon.icns'];
    for (const name of candidates) {
      const iconPath = path.join(__dirname, '..', 'assets', name);
      if (!fs.existsSync(iconPath)) continue;
      const img = nativeImage.createFromPath(iconPath);
      if (img && !img.isEmpty()) return img.resize({ width: 128, height: 128 }).toDataURL();
    }
    return '';
  } catch (_) { return ''; }
})();

contextBridge.exposeInMainWorld('adiophile', {
  pickAudioFiles: () => ipcRenderer.invoke('files:pickAudio'),
  pickMusicFolder: () => ipcRenderer.invoke('files:pickFolder'),
  scanFolder: (folderPath) => ipcRenderer.invoke('files:scanFolder', folderPath),
  parseDroppedPaths: (filePaths) => ipcRenderer.invoke('files:parseDropped', filePaths),
  checkFileExists: (filePath) => ipcRenderer.invoke('files:exists', filePath),
  existsBatch: (filePaths) => ipcRenderer.invoke('files:existsBatch', filePaths),
  enrichTracks: (tracks, apiKey) => ipcRenderer.invoke('metadata:enrichTracks', tracks, apiKey),
  fetchAlbumInfo: (albumName, artistName) => ipcRenderer.invoke('metadata:fetchAlbumInfo', albumName, artistName),
  revealInFinder: (filePath) => ipcRenderer.invoke('shell:revealInFinder', filePath),
  getPathForFile: (file) => (webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(file) : file.path || ''),
  loadState: () => ipcRenderer.invoke('store:load'),
  saveState: (payload) => ipcRenderer.invoke('store:save', payload),
  setSleepBlocker: (active) => ipcRenderer.invoke('app:setSleepBlocker', Boolean(active)),
  getUpdateState: () => ipcRenderer.invoke('update:getState'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  setAutoUpdate: (enabled) => ipcRenderer.invoke('update:setAuto', Boolean(enabled)),
  onUpdateStatus: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('update:status', h); return () => ipcRenderer.removeListener('update:status', h); },
  onMenuAction: (cb) => { const h = (_e, a) => cb(a); ipcRenderer.on('menu:action', h); return () => ipcRenderer.removeListener('menu:action', h); },
  onOpenedFromFinder: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('files:openedFromFinder', h); return () => ipcRenderer.removeListener('files:openedFromFinder', h); },
  platform: process.platform,
  appIconUrl: appIconDataUrl,
  getIconDataUrl: () => ipcRenderer.invoke('app:getIconDataUrl'),
  openConsole: () => ipcRenderer.invoke('debug:openConsole'),
  openLogFile: (revealInFinder = false) => ipcRenderer.invoke('debug:openLogFile', revealInFinder)
});