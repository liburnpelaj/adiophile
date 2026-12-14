const USER_AGENT = 'Adiophile/1.0.0 (Music Player)';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LASTFM_ENDPOINT = 'https://ws.audioscrobbler.com/2.0/', MAX_CACHE = 600;

const cache = new Map();
let musicBrainzQueue = Promise.resolve(), lastMusicBrainzCallAt = 0;

function setCache(key, val) {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_CACHE) { const oldest = cache.keys().next().value; if (oldest !== undefined) cache.delete(oldest); }
  cache.set(key, val);
}
async function fetchWithTimeout(url, options = {}, timeoutMs = 4000) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try { return await fetch(url, { ...options, signal: ctrl.signal }); }
  finally { clearTimeout(timer); }
}
function runMusicBrainzRateLimited(fn) {
  const task = musicBrainzQueue.then(async () => {
    const waitMs = Math.max(0, lastMusicBrainzCallAt + 1100 - Date.now());
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    lastMusicBrainzCallAt = Date.now();
    return fn();
  });
  musicBrainzQueue = task.catch(() => {});
  return task;
}
const getCacheKey = (track) => [(track.artist || '').trim().toLowerCase(), (track.title || '').trim().toLowerCase(), (track.album || '').trim().toLowerCase()].join('::');
const cleanTrackTitle = (title = '') => title.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s*-\s*(remaster(ed)?|live|radio edit|acoustic).*$/i, '').trim();
const escapeLucene = (str = '') => str.replace(/([+\-!(){}[\]^"~*?:\\\/]|&&|\|\|)/g, '\\$1').trim();
const hasArtistTitle = (track) => {
  const artist = (track.artist || '').trim(), title = (track.title || '').trim();
  return Boolean(artist && title && artist.toLowerCase() !== 'unknown artist') ? { artist, title } : null;
};

async function fetchLrclib(track) {
  const info = hasArtistTitle(track); if (!info) return { plainLyrics: null, syncedLyrics: null };
  const album = (track.album || '').trim(), duration = Math.round(Number(track.duration) || 0), headers = { 'User-Agent': USER_AGENT };
  try {
    const exactParams = new URLSearchParams({ track_name: info.title, artist_name: info.artist });
    if (album) exactParams.set('album_name', album);
    if (duration > 0) exactParams.set('duration', String(duration));
    const exactRes = await fetchWithTimeout(`https://lrclib.net/api/get?${exactParams}`, { headers });
    if (exactRes.ok) { const d = await exactRes.json(); return { plainLyrics: d.plainLyrics || null, syncedLyrics: d.syncedLyrics || null }; }
    const searchRes = await fetchWithTimeout(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: cleanTrackTitle(info.title) || info.title, artist_name: info.artist })}`, { headers });
    if (!searchRes.ok) return { plainLyrics: null, syncedLyrics: null };
    const results = await searchRes.json(); if (!Array.isArray(results) || !results.length) return { plainLyrics: null, syncedLyrics: null };
    const best = duration > 0 ? results.reduce((p, c) => (Math.abs((c.duration || 0) - duration) < Math.abs((p.duration || 0) - duration) ? c : p)) : results[0];
    return { plainLyrics: best.plainLyrics || null, syncedLyrics: best.syncedLyrics || null };
  } catch (_) { return { plainLyrics: null, syncedLyrics: null }; }
}

async function fetchLastFmPopularity(track, apiKey) {
  const info = hasArtistTitle(track); if (!apiKey || !info) return null;
  const tryLookup = async (trackTitle) => {
    const res = await fetchWithTimeout(`${LASTFM_ENDPOINT}?${new URLSearchParams({ method: 'track.getInfo', api_key: apiKey, artist: info.artist, track: trackTitle, autocorrect: '1', format: 'json' })}`, { headers: { 'User-Agent': USER_AGENT } });
    if (!res.ok) return null;
    const json = await res.json(); return json?.track || null;
  };
  try {
    let t = await tryLookup(info.title);
    if (!t) { const cleaned = cleanTrackTitle(info.title); if (cleaned && cleaned !== info.title) t = await tryLookup(cleaned); }
    if (!t) return null;
    const rawTags = Array.isArray(t.toptags?.tag) ? t.toptags.tag : [];
    return { listeners: Number(t.listeners) || 0, playcount: Number(t.playcount) || 0, tags: rawTags.map((x) => x.name).filter(Boolean).slice(0, 5) };
  } catch (_) { return null; }
}

async function fetchDeezerPopularity(track) {
  const info = hasArtistTitle(track); if (!info) return null;
  const title = (cleanTrackTitle(info.title) || info.title).trim();
  const runSearch = async (qStr) => {
    const res = await fetchWithTimeout(`https://api.deezer.com/search?${new URLSearchParams({ q: qStr, limit: '5' })}`, { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' } }, 3500);
    if (!res.ok) return null;
    const json = await res.json(), items = Array.isArray(json?.data) ? json.data : []; if (!items.length) return null;
    const targetArtist = info.artist.toLowerCase();
    const matched = items.find((item) => (item.artist?.name || '').toLowerCase().includes(targetArtist)) || items[0];
    const rank = Number(matched?.rank) || 0;
    return rank > 0 ? { listeners: rank, playcount: 0, popSource: 'deezer' } : null;
  };
  try { return (await runSearch(`${info.artist} ${title}`)) || (await runSearch(title)); } catch (_) { return null; }
}

async function searchMusicBrainzRecording(artist, title) {
  const cleanArtist = escapeLucene(artist), cleanTrack = escapeLucene(cleanTrackTitle(title) || title);
  if (!cleanArtist || !cleanTrack) return null;
  const params = new URLSearchParams({ query: `recording:"${cleanTrack}" AND artist:"${cleanArtist}"`, fmt: 'json', limit: '3' });
  return runMusicBrainzRateLimited(async () => {
    try {
      const res = await fetchWithTimeout(`https://musicbrainz.org/ws/2/recording/?${params}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, 4500);
      if (!res.ok) return null;
      const data = await res.json(), rec = Array.isArray(data?.recordings) ? data.recordings[0] : null; if (!rec?.id) return null;
      const tags = Array.isArray(rec.tags) ? rec.tags.sort((a, b) => (b.count || 0) - (a.count || 0)).map((t) => t.name).filter(Boolean).slice(0, 5) : [];
      return { mbid: rec.id, tags };
    } catch (_) { return null; }
  });
}

async function fetchListenBrainzPopularity(mbids = []) {
  const validMbids = [...new Set(mbids.filter(Boolean))], resultMap = new Map();
  if (!validMbids.length) return resultMap;
  try {
    const res = await fetchWithTimeout('https://api.listenbrainz.org/1/popularity/recording', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT }, body: JSON.stringify({ recording_mbids: validMbids }) }, 4500);
    if (!res.ok) return resultMap;
    const rows = await res.json(); if (!Array.isArray(rows)) return resultMap;
    for (const row of rows) if (row?.recording_mbid) resultMap.set(row.recording_mbid, { listeners: Number(row.total_user_count) || 0, playcount: Number(row.total_listen_count) || 0 });
  } catch (_) {}
  return resultMap;
}

async function enrichTrackItem(track, apiKey) {
  const key = getCacheKey(track), existing = cache.get(key);
  const hasExistingPop = existing && ((Number(existing.playcount) || 0) > 0 || (Number(existing.listeners) || 0) > 0);
  if (existing && hasExistingPop) return { ...track, remoteMeta: existing };

  const [lyrics, lfm, dz] = await Promise.all([
    existing?.plainLyrics || existing?.syncedLyrics ? Promise.resolve({ plainLyrics: existing.plainLyrics || null, syncedLyrics: existing.syncedLyrics || null }) : fetchLrclib(track),
    fetchLastFmPopularity(track, apiKey),
    fetchDeezerPopularity(track)
  ]);

  let listeners = lfm ? lfm.listeners : Number(existing?.listeners) || 0;
  let playcount = lfm ? lfm.playcount : Number(existing?.playcount) || 0;
  let popSource = lfm ? 'lastfm' : existing?.popSource || null;
  let mbid = existing?.mbid || null, tags = lfm?.tags?.length ? lfm.tags : existing?.tags || [];

  if (!listeners && !playcount && dz) { listeners = dz.listeners; popSource = 'deezer'; }
  if (!listeners && !playcount && !mbid) {
    const mb = await searchMusicBrainzRecording(track.artist, track.title);
    if (mb) { mbid = mb.mbid; if (!tags.length) tags = mb.tags; }
  }

  const remoteMeta = { mbid, listeners, playcount, popSource, tags, plainLyrics: lyrics.plainLyrics, syncedLyrics: lyrics.syncedLyrics, fetchedAt: Date.now() };
  setCache(key, remoteMeta);
  return { ...track, remoteMeta };
}

async function enrichTracksBatch(tracks = [], customApiKey = '') {
  if (!Array.isArray(tracks) || !tracks.length) return [];
  const apiKey = (customApiKey || process.env.LASTFM_API_KEY || '').trim(), results = new Array(tracks.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < tracks.length) {
      const i = nextIdx++;
      results[i] = await enrichTrackItem(tracks[i], apiKey);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, tracks.length) }, () => worker()));

  const mbidToIndices = new Map();
  results.forEach((item, idx) => {
    const meta = item.remoteMeta;
    if (meta?.mbid && !(Number(meta.playcount) || 0) && !(Number(meta.listeners) || 0)) {
      const list = mbidToIndices.get(meta.mbid) || []; list.push(idx); mbidToIndices.set(meta.mbid, list);
    }
  });

  if (mbidToIndices.size > 0) {
    const lbStats = await fetchListenBrainzPopularity([...mbidToIndices.keys()]);
    for (const [mbid, indices] of mbidToIndices.entries()) {
      const stat = lbStats.get(mbid); if (!stat) continue;
      for (const idx of indices) {
        const current = results[idx].remoteMeta;
        const updatedMeta = { ...current, listeners: stat.listeners || current.listeners || 0, playcount: stat.playcount || current.playcount || 0, popSource: (stat.playcount || stat.listeners) ? 'listenbrainz' : current.popSource };
        results[idx] = { ...results[idx], remoteMeta: updatedMeta };
        setCache(getCacheKey(results[idx]), updatedMeta);
      }
    }
  }
  return results;
}

module.exports = { enrichTracksBatch };