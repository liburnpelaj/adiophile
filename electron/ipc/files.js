import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.aiff', '.alac']);
const DIALOG_AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'aiff', 'alac'];
const SCAN_CONCURRENCY = 6;
const fileMetaCache = new Map();
let parseFileFnPromise = null;

function getParseFile() {
  if (!parseFileFnPromise) {
    parseFileFnPromise = import('music-metadata').then((m) => m?.parseFile || m?.default?.parseFile || null).catch(() => null);
  }
  return parseFileFnPromise;
}

const formatSec = (s) => (!Number.isFinite(s) || s <= 0 ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const pictureToDataUrl = (p) => (!p?.data?.length ? null : `data:${p.format || 'image/jpeg'};base64,${Buffer.from(p.data).toString('base64')}`);
const buildTrackId = (filePath) => `file-${crypto.createHash('sha1').update(path.resolve(filePath)).digest('hex').slice(0, 20)}`;
// Attaches dialogs to the main window (sheet on macOS) when it is still alive.
const showOpen = (dialog, parent, options) => (parent && typeof parent.isDestroyed === 'function' && !parent.isDestroyed() ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));

export function toMediaUrl(filePath) {
  const resolved = path.resolve(filePath);
  const fileUrl = new URL(pathToFileURL(resolved).href);
  return `adiophile-media://local${fileUrl.pathname}${fileUrl.search}`;
}

async function inspectAudioFile(filePath, existingStat = null) {
  const resolved = path.resolve(filePath);
  const baseName = path.basename(resolved, path.extname(resolved));
  const ext = path.extname(resolved).replace('.', '').toUpperCase();
  let stat = existingStat;
  if (!stat) try { stat = await fs.promises.stat(resolved); } catch (_) { stat = null; }

  const fileSizeBytes = stat ? stat.size : 0, mtimeMs = stat ? stat.mtimeMs : 0;
  const cached = fileMetaCache.get(resolved);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === fileSizeBytes && cached.track) {
    return { ...cached.track, id: buildTrackId(resolved), filePath: resolved, fileUrl: toMediaUrl(resolved) };
  }

  let title = baseName, artist = '', album = '', duration = 0, formatInfo = ext || 'AUDIO', bitrate = null, sampleRate = null, bitsPerSample = null, cover = null, trackNumber = null, discNumber = null, replayGain = null;
  try {
    const parseFile = await getParseFile();
    if (typeof parseFile === 'function') {
      const meta = await parseFile(resolved, { duration: true, skipCovers: false });
      if (meta?.common) {
        if (meta.common.title?.trim()) title = meta.common.title.trim();
        if (meta.common.artist?.trim()) artist = meta.common.artist.trim();
        if (meta.common.album?.trim()) album = meta.common.album.trim();
        if (Number.isFinite(meta.common.track?.no) && meta.common.track.no > 0) trackNumber = meta.common.track.no;
        if (Number.isFinite(meta.common.disk?.no) && meta.common.disk.no > 0) discNumber = meta.common.disk.no;
        { const c = meta.common, g = (o) => (o && Number.isFinite(o.dB) ? o.dB : (typeof o === 'number' && Number.isFinite(o) ? o : null)), r = (o) => (o && Number.isFinite(o.ratio) ? o.ratio : (typeof o === 'number' && Number.isFinite(o) ? o : null));
          const rg = { trackGain: g(c.replaygain_track_gain), trackPeak: r(c.replaygain_track_peak), albumGain: g(c.replaygain_album_gain), albumPeak: r(c.replaygain_album_peak) };
          if (rg.trackGain !== null || rg.albumGain !== null) replayGain = rg; }
        if (Array.isArray(meta.common.picture) && meta.common.picture.length > 0) cover = pictureToDataUrl(meta.common.picture[0]);
      }
      if (meta?.format) {
        if (Number.isFinite(meta.format.duration)) duration = Math.round(meta.format.duration);
        if (meta.format.codec) formatInfo = `${ext} (${meta.format.codec})`;
        if (Number.isFinite(meta.format.bitrate)) bitrate = Math.round(meta.format.bitrate / 1000);
        if (Number.isFinite(meta.format.sampleRate)) sampleRate = meta.format.sampleRate;
        if (Number.isFinite(meta.format.bitsPerSample)) bitsPerSample = meta.format.bitsPerSample;
      }
    }
  } catch (_) {}

  const track = {
    id: buildTrackId(resolved), title, artist, album, trackNumber, discNumber, replayGain, filePath: resolved, formatInfo, bitrate, sampleRate, bitsPerSample, fileSizeBytes,
    duration, durationFormatted: formatSec(duration), fileUrl: toMediaUrl(resolved),
    cover, favorite: false, plays: 0, lastPlayed: 0, addedAt: Date.now(), remoteMeta: null
  };
  if (stat) fileMetaCache.set(resolved, { mtimeMs, size: fileSizeBytes, track });
  return track;
}

async function inspectFilesConcurrent(filePaths, concurrency = SCAN_CONCURRENCY) {
  if (!Array.isArray(filePaths) || !filePaths.length) return [];
  const results = new Array(filePaths.length);
  let nextIdx = 0;
  const worker = async () => { while (nextIdx < filePaths.length) { const i = nextIdx++; results[i] = await inspectAudioFile(filePaths[i]); } };
  await Promise.all(Array.from({ length: Math.min(concurrency, filePaths.length) }, worker));
  return results;
}

// An unreadable folder is skipped instead of aborting the whole scan.
async function walkAudioFilesAsync(dirPath, out = []) {
  if (!dirPath) return out;
  try { await fs.promises.access(dirPath); } catch (_) { return out; }
  let entries;
  try { entries = await fs.promises.readdir(dirPath, { withFileTypes: true }); } catch (_) { return out; }
  const subdirs = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) subdirs.push(full);
    else if (entry.isFile() && AUDIO_EXTS.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }
  for (const sub of subdirs) await walkAudioFilesAsync(sub, out);
  return out;
}

export async function pickAudioFiles(dialog, parentWindow = null) {
  const res = await showOpen(dialog, parentWindow, { title: 'Select Music File', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Audio Files', extensions: DIALOG_AUDIO_EXTENSIONS }] });
  return !res || res.canceled || !res.filePaths?.length ? [] : inspectFilesConcurrent(res.filePaths);
}

export async function pickMusicFolder(dialog, parentWindow = null) {
  const res = await showOpen(dialog, parentWindow, { title: 'Select Music Folder', properties: ['openDirectory', 'createDirectory'] });
  if (!res || res.canceled || !res.filePaths?.length) return { folderPath: null, tracks: [] };
  const folderPath = res.filePaths[0];
  return { folderPath, tracks: await inspectFilesConcurrent(await walkAudioFilesAsync(folderPath)) };
}

export async function scanFolderPath(folderPath) {
  return folderPath ? inspectFilesConcurrent(await walkAudioFilesAsync(folderPath)) : [];
}

export async function parseDroppedPaths(filePaths = []) {
  const valid = [];
  for (const p of filePaths) {
    if (!p) continue;
    try {
      const stat = await fs.promises.stat(p);
      if (stat.isDirectory()) await walkAudioFilesAsync(p, valid);
      else if (stat.isFile() && AUDIO_EXTS.has(path.extname(p).toLowerCase())) valid.push(p);
    } catch (_) {}
  }
  return inspectFilesConcurrent(valid);
}

export async function checkFileExists(filePath) {
  if (!filePath) return true;
  try { await fs.promises.access(filePath, fs.constants.F_OK); return true; } catch (_) { return false; }
}

export { pathToFileURL };