export const SEARCH_SCOPES = ["all", "tracks", "albums", "playlists", "lyrics"];

const DEFAULT_LIMITS = Object.freeze({
  tracks: 6,
  albums: 4,
  playlists: 4,
  lyrics: 4,
});

function foldDiacritics(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function normalizeQuery(value) {
  return foldDiacritics(String(value || ""))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function getFallbackTitle(track) {
  if (!track) return "Untitled Track";
  if (track.title && String(track.title).trim()) {
    return String(track.title).trim();
  }
  if (track.fileName && String(track.fileName).trim()) {
    return String(track.fileName).trim().replace(/\.[^/.]+$/, "");
  }
  if (track.filePath && String(track.filePath).trim()) {
    const base = String(track.filePath).split(/[\\/]/).pop() || "";
    const stripped = base.replace(/\.[^/.]+$/, "").trim();
    if (stripped) return stripped;
  }
  return "Untitled Track";
}

function scoreNormalizedField(normalizedHay, normalizedTerm) {
  if (!normalizedHay || !normalizedTerm) return 0;
  if (normalizedHay === normalizedTerm) return 100;
  if (normalizedHay.startsWith(normalizedTerm)) return 75;
  if (normalizedHay.includes(` ${normalizedTerm}`)) return 55;
  if (normalizedHay.includes(normalizedTerm)) return 35;
  return 0;
}

function scoreMultiTermNormalized(normalizedFields, terms) {
  let total = 0;
  for (const term of terms) {
    let best = 0;
    for (const hay of normalizedFields) {
      const score = scoreNormalizedField(hay, term);
      if (score > best) best = score;
      if (best === 100) break;
    }
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

function getTagsText(track) {
  if (!track) return "";
  const tags = track.tags ?? track.remoteMeta?.tags;
  return Array.isArray(tags) ? tags.join(" ") : String(tags || "");
}

function trackIdsLength(playlist) {
  return Array.isArray(playlist?.trackIds) ? playlist.trackIds.length : 0;
}

const TIMESTAMP_RE = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, META_TAG_RE = /^\s*\[(?:ti|ar|al|by|offset|re|ve|length):[^\]]*\]\s*$/gim;
// Plain lyrics win; synced lyrics are only used when plain is missing, with timestamps stripped (so "12" doesn't match "[00:12.30]").
function getLyricsText(track) {
  if (!track) return "";
  if (track.lyrics) return String(track.lyrics);
  const remote = track.remoteMeta || {};
  if (remote.plainLyrics) return String(remote.plainLyrics);
  return remote.syncedLyrics ? String(remote.syncedLyrics).replace(META_TAG_RE, "").replace(TIMESTAMP_RE, "") : "";
}

// Folding/lower-casing every lyric on every keystroke was the slowest part of search; cache it per track object.
const lyricsFoldCache = new WeakMap();
function getFoldedLyrics(track) {
  const text = getLyricsText(track);
  if (!text) return null;
  const hit = lyricsFoldCache.get(track);
  if (hit && hit.text === text) return hit;
  const entry = { text, fold: foldDiacritics(text).toLowerCase() };
  lyricsFoldCache.set(track, entry);
  return entry;
}

const fieldCache = new WeakMap();
function getTrackFieldSet(track, resolvedTitle) {
  const tags = getTagsText(track);
  const sig = `${track.title}\u0001${resolvedTitle}\u0001${track.artist}\u0001${track.album}\u0001${tags}`;
  const hit = fieldCache.get(track);
  if (hit && hit.sig === sig) return hit.fields;
  const fields = [track.title, resolvedTitle, track.artist, track.album, tags].map(normalizeQuery);
  fieldCache.set(track, { sig, fields });
  return fields;
}

function scoreAndExtractLyricMatch(entry, terms) {
  if (!entry || !terms.length) return null;
  const { text, fold } = entry;
  let hitCount = 0, earliestIdx = Infinity, matchedTerm = terms[0];
  for (const term of terms) {
    const idx = fold.indexOf(term);
    if (idx === -1) return null;
    let cursor = idx;
    while (cursor !== -1) { hitCount += 1; cursor = fold.indexOf(term, cursor + term.length); }
    if (idx < earliestIdx) { earliestIdx = idx; matchedTerm = term; }
  }
  if (!Number.isFinite(earliestIdx)) return null;
  const start = Math.max(0, earliestIdx - 36), end = Math.min(text.length, earliestIdx + matchedTerm.length + 48);
  const snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
  const earlyBonus = earliestIdx < 120 ? 15 : 0, densityBonus = Math.min(25, Math.max(0, hitCount - terms.length) * 6);
  return { snippet, score: 40 + earlyBonus + densityBonus };
}

function applyLimit(list, limit, defaultMax) {
  if (limit === Infinity || limit === null || limit === undefined) {
    return limit === Infinity ? list : list.slice(0, defaultMax);
  }
  const numericLimit = Number(limit);
  if (!Number.isFinite(numericLimit) || numericLimit < 0) return list;
  return list.slice(0, Math.floor(numericLimit));
}

export function runLibrarySearch(
  library = {},
  rawQuery = "",
  scope = "all",
  { limit = null } = {}
) {
  const query = normalizeQuery(rawQuery);
  const activeScope = SEARCH_SCOPES.includes(scope) ? scope : "all";
  const terms = query ? query.split(" ").filter(Boolean) : [];

  if (!query || !terms.length) {
    return {
      query: "",
      scope: activeScope,
      totalCount: 0,
      groups: { tracks: [], albums: [], playlists: [], lyrics: [] },
    };
  }

  const tracks = Array.isArray(library.tracks) ? library.tracks : [];
  const albums = Array.isArray(library.albums) ? library.albums : [];
  const playlists = Array.isArray(library.playlists) ? library.playlists : [];

  const matchedTracks = [];
  const matchedLyrics = [];
  const trackById = new Map();

  tracks.forEach((track, idx) => {
    if (!track) return;
    const resolvedTitle = getFallbackTitle(track);
    if (track.id !== undefined && track.id !== null) {
      trackById.set(track.id, track);
    }

    if (activeScope === "all" || activeScope === "tracks") {
      const normalizedFields = getTrackFieldSet(track, resolvedTitle);
      const metaScore = scoreMultiTermNormalized(normalizedFields, terms);
      if (metaScore > 0) {
        matchedTracks.push({
          kind: "track",
          id: track.id ?? `track-${idx}`,
          title: resolvedTitle,
          subtitle: [track.artist, track.album].filter(Boolean).join(" • ") || "Local Audio",
          badge: track.durationLabel || track.durationFormatted || "Track",
          cover: track.cover || "",
          score: metaScore,
          item: track,
        });
      }
    }

    if (activeScope === "all" || activeScope === "lyrics") {
      const lyricMatch = scoreAndExtractLyricMatch(getFoldedLyrics(track), terms);
      if (lyricMatch) {
        matchedLyrics.push({
          kind: "lyric",
          id: `${track.id ?? `track-${idx}`}:lyric:${idx}`,
          title: resolvedTitle,
          subtitle: lyricMatch.snippet
            ? `“${lyricMatch.snippet}”`
            : track.artist || "Lyrics match",
          badge: "Lyrics",
          cover: track.cover || "",
          score: lyricMatch.score,
          item: track,
        });
      }
    }
  });

  const matchedAlbums =
    activeScope === "all" || activeScope === "albums"
      ? albums
          .filter(Boolean)
          .map((album, idx) => {
            const fields = [
              normalizeQuery(album.title || album.name),
              normalizeQuery(album.artist),
            ];
            const score = scoreMultiTermNormalized(fields, terms);
            if (score <= 0) return null;
            return {
              kind: "album",
              id: album.id ?? `album-${idx}`,
              title: album.title || album.name || "Untitled Album",
              subtitle: album.artist || "Various Artists",
              badge: `${album.trackCount ?? album.tracks?.length ?? 0} tracks`,
              cover: album.cover || "",
              score,
              item: album,
            };
          })
          .filter(Boolean)
      : [];

  const matchedPlaylists =
    activeScope === "all" || activeScope === "playlists"
      ? playlists
          .filter(Boolean)
          .map((playlist, idx) => {
            const fields = [
              normalizeQuery(playlist.name || playlist.title),
              normalizeQuery(playlist.description),
            ];
            let score = scoreMultiTermNormalized(fields, terms);

            if (score === 0 && Array.isArray(playlist.trackIds) && trackById.size > 0) {
              const hasMatchingTrack = playlist.trackIds.some((tid) => {
                const tr = trackById.get(tid);
                if (!tr) return false;
                return (
                  scoreMultiTermNormalized(
                    [normalizeQuery(getFallbackTitle(tr)), normalizeQuery(tr.artist)],
                    terms
                  ) > 0
                );
              });
              if (hasMatchingTrack) score = 25;
            }

            if (score <= 0) return null;
            return {
              kind: "playlist",
              id: playlist.id ?? `playlist-${idx}`,
              title: playlist.name || playlist.title || "Untitled Playlist",
              subtitle: playlist.description || "Custom Playlist",
              badge: `${
                playlist.trackCount ?? playlist.tracks?.length ?? trackIdsLength(playlist)
              } tracks`,
              cover: playlist.cover || "",
              score,
              item: playlist,
            };
          })
          .filter(Boolean)
      : [];

  const byScoreDesc = (a, b) =>
    b.score - a.score || a.title.localeCompare(b.title, undefined, { sensitivity: "base" });

  matchedTracks.sort(byScoreDesc);
  matchedAlbums.sort(byScoreDesc);
  matchedPlaylists.sort(byScoreDesc);
  matchedLyrics.sort(byScoreDesc);

  const groups = {
    tracks: applyLimit(matchedTracks, limit, DEFAULT_LIMITS.tracks),
    albums: applyLimit(matchedAlbums, limit, DEFAULT_LIMITS.albums),
    playlists: applyLimit(matchedPlaylists, limit, DEFAULT_LIMITS.playlists),
    lyrics: applyLimit(matchedLyrics, limit, DEFAULT_LIMITS.lyrics),
  };

  const totalCount =
    matchedTracks.length + matchedAlbums.length + matchedPlaylists.length + matchedLyrics.length;

  return { query, scope: activeScope, totalCount, groups };
}

/**
 * Uncapped search across all categories for full-view filtering (tracks, albums, playlists, lyrics).
 */
export function runAllSearch(library = {}, rawQuery = "", scope = "all") {
  return runLibrarySearch(library, rawQuery, scope, { limit: Infinity });
}