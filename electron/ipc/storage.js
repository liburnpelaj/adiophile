import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const writeQueues = new Map();
const COVER_NAME_RE = /^[0-9a-f]{16}\.(?:jpg|png|webp|gif)$/, COVER_ORPHAN_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
let cachedState = null, tmpCounter = 0;

const getStateFilePath = (app) => path.join(app.getPath('userData'), 'adiophile-state.json');
const getCoversDir = (app) => path.join(app.getPath('userData'), 'covers');
const hashString = (input) => crypto.createHash('sha1').update(input).digest('hex').slice(0, 16);

function ensureCoversDirSync(app) {
  const dir = getCoversDir(app);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function toSafeFileUrl(filePath) {
  try { return pathToFileURL(path.resolve(filePath)).href; } catch (_) { return ''; }
}

function normalizeStoredMediaUrl(val) {
  if (typeof val !== 'string' || !val.trim()) return val || null;
  const trimmed = val.trim();
  if (/^file:\/\//i.test(trimmed)) {
    const fixed = trimmed.replace(/\\/g, '/');
    return /^file:\/\/[a-zA-Z]:\//.test(fixed) ? fixed.replace(/^file:\/\//i, 'file:///') : fixed;
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return toSafeFileUrl(trimmed);
  return val;
}

function persistCoverDataUrl(app, coverValue) {
  if (typeof coverValue !== 'string' || !coverValue.startsWith('data:image/')) {
    return normalizeStoredMediaUrl(coverValue);
  }
  const match = coverValue.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return coverValue;
  const mime = match[1].toLowerCase();
  const ext = mime.includes('png') ? '.png' : mime.includes('webp') ? '.webp' : mime.includes('gif') ? '.gif' : '.jpg';
  const b64 = match[2];
  const fullCoverPath = path.join(ensureCoversDirSync(app), `${hashString(b64)}${ext}`);
  try {
    if (!fs.existsSync(fullCoverPath)) fs.writeFileSync(fullCoverPath, Buffer.from(b64, 'base64'));
    return toSafeFileUrl(fullCoverPath) || coverValue;
  } catch (_) {
    return coverValue;
  }
}

function compactTrackForDisk(app, track) {
  if (!track || typeof track !== 'object') return track;
  let next = track;
  const normalizedFileUrl = normalizeStoredMediaUrl(next.fileUrl);
  if (normalizedFileUrl && normalizedFileUrl !== next.fileUrl) next = { ...next, fileUrl: normalizedFileUrl };
  if (typeof next.cover === 'string') {
    const coverUrl = persistCoverDataUrl(app, next.cover);
    if (coverUrl !== next.cover) next = { ...next, cover: coverUrl };
  }
  if (next.remoteMeta === null || next.remoteMeta === undefined) {
    const { remoteMeta, ...rest } = next;
    next = rest;
  }
  return next;
}

function sanitizeStateForDisk(app, payload) {
  if (!payload || typeof payload !== 'object') return {};
  const { partialPlaybackOnly, ...cleanPayload } = payload;
  const next = { ...cleanPayload };
  if (Array.isArray(next.tracks)) next.tracks = next.tracks.map((t) => compactTrackForDisk(app, t));
  return next;
}

// Write to a unique temp file then rename, so a crash mid-write can never leave a truncated state file.
async function writeFileAtomic(filePath, contents) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${tmpCounter++}.tmp`;
  try {
    await fs.promises.writeFile(tmp, contents, 'utf-8');
    await fs.promises.rename(tmp, filePath);
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw err;
  }
}

// Reads the main state file, falling back to the last known-good backup if it is missing or corrupt.
function readStateJsonSync(filePath) {
  for (const candidate of [filePath, `${filePath}.bak`]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const raw = fs.readFileSync(candidate, 'utf-8');
      return { raw, parsed: JSON.parse(raw), fromBackup: candidate !== filePath };
    } catch (_) {}
  }
  return null;
}

// Removes cover files older than 7 days that are not mentioned anywhere in the saved state.
function pruneOrphanCovers(app, raw, parsed) {
  if (!parsed || !Array.isArray(parsed.tracks) || typeof raw !== 'string') return;
  (async () => {
    try {
      const dir = getCoversDir(app), names = await fs.promises.readdir(dir).catch(() => null);
      if (!names || !names.length) return;
      const referenced = new Set(raw.match(/[0-9a-f]{16}\.(?:jpg|png|webp|gif)/g) || []), cutoff = Date.now() - COVER_ORPHAN_MAX_AGE_MS;
      for (const name of names) {
        if (!COVER_NAME_RE.test(name) || referenced.has(name)) continue;
        const full = path.join(dir, name), stat = await fs.promises.stat(full).catch(() => null);
        if (stat && stat.isFile() && stat.mtimeMs < cutoff) await fs.promises.unlink(full).catch(() => {});
      }
    } catch (_) {}
  })();
}

export function loadState(app) {
  const filePath = getStateFilePath(app);
  try {
    const found = readStateJsonSync(filePath);
    if (!found) return null;
    const cleaned = sanitizeStateForDisk(app, found.parsed);
    cachedState = cleaned;
    const serialized = JSON.stringify(cleaned);
    const refreshBackup = () => fs.promises.copyFile(filePath, `${filePath}.bak`).catch(() => {});
    if (found.fromBackup || serialized !== found.raw) writeFileAtomic(filePath, serialized).then(refreshBackup).catch(() => {});
    else refreshBackup();
    pruneOrphanCovers(app, found.raw, found.parsed);
    return cachedState;
  } catch (_) {
    return null;
  }
}

export async function loadStateAsync(app) {
  if (cachedState) return cachedState;
  return loadState(app);
}

export function saveState(app, payload) {
  const filePath = getStateFilePath(app);
  const prev = writeQueues.get(filePath) || Promise.resolve(true);
  const next = prev
    .catch(() => true)
    .then(async () => {
      const base = cachedState && typeof cachedState === 'object' ? cachedState : {};
      const cleanedIncoming = sanitizeStateForDisk(app, payload);
      const merged = { ...base, ...cleanedIncoming };
      cachedState = merged;
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await writeFileAtomic(filePath, JSON.stringify(merged));
      return true;
    })
    .catch((err) => { console.error('[Adiophile] saveState failed:', err); return false; });
  writeQueues.set(filePath, next);
  return next;
}