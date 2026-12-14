import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const writeQueues = new Map();
let cachedState = null;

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

export function loadState(app) {
  const filePath = getStateFilePath(app);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    const cleaned = sanitizeStateForDisk(app, parsed);
    cachedState = cleaned;
    if (JSON.stringify(cleaned) !== raw) fs.promises.writeFile(filePath, JSON.stringify(cleaned), 'utf-8').catch(() => {});
    return cachedState;
  } catch (_) {
    return null;
  }
}

export async function loadStateAsync(app) {
  if (cachedState) return cachedState;
  const filePath = getStateFilePath(app);
  try {
    await fs.promises.access(filePath, fs.constants.F_OK);
    const raw = await fs.promises.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    const cleaned = sanitizeStateForDisk(app, parsed);
    cachedState = cleaned;
    if (JSON.stringify(cleaned) !== raw) fs.promises.writeFile(filePath, JSON.stringify(cleaned), 'utf-8').catch(() => {});
    return cachedState;
  } catch (_) {
    return null;
  }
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
      await fs.promises.writeFile(filePath, JSON.stringify(merged), 'utf-8');
      return true;
    })
    .catch(() => false);
  writeQueues.set(filePath, next);
  return next;
}