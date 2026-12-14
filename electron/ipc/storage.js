import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const writeQueues = new Map();
let cachedState = null;

function getStateFilePath(app) {
  return path.join(app.getPath('userData'), 'adiophile-state.json');
}

function getCoversDir(app) {
  return path.join(app.getPath('userData'), 'covers');
}

function ensureCoversDirSync(app) {
  const dir = getCoversDir(app);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function hashString(input) {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 16);
}

function persistCoverDataUrl(app, coverValue) {
  if (typeof coverValue !== 'string' || !coverValue.startsWith('data:image/')) {
    return coverValue || null;
  }

  const match = coverValue.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return coverValue;

  const mime = match[1].toLowerCase();
  const ext =
    mime.includes('png')
      ? '.png'
      : mime.includes('webp')
        ? '.webp'
        : mime.includes('gif')
          ? '.gif'
          : '.jpg';

  const b64 = match[2];
  const hash = hashString(b64);
  const coversDir = ensureCoversDirSync(app);
  const fileName = `${hash}${ext}`;
  const fullCoverPath = path.join(coversDir, fileName);

  try {
    if (!fs.existsSync(fullCoverPath)) {
      fs.writeFileSync(fullCoverPath, Buffer.from(b64, 'base64'));
    }
    return `file://${encodeURI(fullCoverPath).replace(/#/g, '%23')}`;
  } catch (_) {
    return coverValue;
  }
}

function compactTrackForDisk(app, track) {
  if (!track || typeof track !== 'object') return track;
  let next = track;

  if (typeof next.cover === 'string' && next.cover.startsWith('data:image/')) {
    const fileUrl = persistCoverDataUrl(app, next.cover);
    if (fileUrl !== next.cover) {
      next = { ...next, cover: fileUrl };
    }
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

  if (Array.isArray(next.tracks)) {
    next.tracks = next.tracks.map((t) => compactTrackForDisk(app, t));
  }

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

    if (JSON.stringify(cleaned) !== raw) {
      fs.promises.writeFile(filePath, JSON.stringify(cleaned), 'utf-8').catch(() => {});
    }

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

    if (JSON.stringify(cleaned) !== raw) {
      fs.promises.writeFile(filePath, JSON.stringify(cleaned), 'utf-8').catch(() => {});
    }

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

      const serialized = JSON.stringify(merged);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, serialized, 'utf-8');
      return true;
    })
    .catch(() => false);

  writeQueues.set(filePath, next);
  return next;
}