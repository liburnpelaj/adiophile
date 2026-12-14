const MAX_LOGS = 600;
const logs = [];
const marks = new Map();
const activeOps = new Map(); // label -> { startedAt, meta, src }

let audioElementRef = null;
let equalizerRef = null;

function now() {
  return typeof performance !== 'undefined' && performance.now
    ? performance.now()
    : Date.now();
}

function getCallerLocation() {
  try {
    const stack = new Error().stack;
    if (!stack) return null;
    const lines = stack.split('\n');
    for (let i = 2; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.includes('perfLogger.js')) continue;
      const match =
        line.match(/\((.+):(\d+):(\d+)\)$/) ||
        line.match(/at\s+(.+):(\d+):(\d+)$/);
      if (match) {
        const fullPath = match[1];
        const shortFile = fullPath.split('/').pop()?.split('\\').pop() || fullPath;
        return `${shortFile}:${match[2]}`;
      }
    }
  } catch (_) {}
  return null;
}

function getAudioSnapshot() {
  const el = audioElementRef;
  const eq = equalizerRef;
  if (!el && !eq) return null;

  let bufferedAheadSec = null;
  if (el && el.buffered && el.buffered.length > 0) {
    const cur = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    for (let i = 0; i < el.buffered.length; i++) {
      const start = el.buffered.start(i);
      const end = el.buffered.end(i);
      if (cur >= start - 0.25 && cur <= end + 0.25) {
        bufferedAheadSec = Number(Math.max(0, end - cur).toFixed(2));
        break;
      }
    }
  }

  return {
    ...(el
      ? {
          readyState: el.readyState,
          networkState: el.networkState,
          paused: el.paused,
          curSec: Number((el.currentTime || 0).toFixed(2)),
          durSec: Number.isFinite(el.duration) ? Number(el.duration.toFixed(2)) : null,
          bufferedAheadSec
        }
      : {}),
    ...(eq
      ? {
          eqCtx: eq.ctx ? eq.ctx.state : 'uncreated',
          eqFilters: Array.isArray(eq.filters) ? eq.filters.length : 0
        }
      : {})
  };
}

function diagnoseEntry(cat, msg, durMs, extra = {}) {
  const running = [...activeOps.keys()];
  const tNow = now();

  if (cat === 'LONG_TASK') {
    const overlap = [...activeOps.entries()].map(([label, info]) => ({
      op: label,
      elapsedMs: Number((tNow - info.startedAt).toFixed(1)),
      ...(info.meta || {})
    }));
    return {
      isIssue: true,
      diagnosis: overlap.length
        ? `Main thread blocked during active op(s): ${overlap.map((o) => `${o.op} (${o.elapsedMs}ms)`).join(', ')}`
        : 'Main thread blocked by uninstrumented sync work (layout, GC, large JSON parse, or image decode)',
      overlappingOps: overlap
    };
  }

  if (typeof durMs === 'number' && durMs >= 50) {
    let reason = `Slow ${cat} (${durMs}ms)`;
    if (cat === 'EQ') {
      reason = `AudioContext / MediaElementAudioSourceNode creation/resume took ${durMs}ms`;
    } else if (cat === 'BOOT' && msg.includes('loadState')) {
      reason = `IPC store:load took ${durMs}ms (large state file or Electron main-thread JSON I/O)`;
    } else if (cat === 'SCAN') {
      reason = `Folder/file scan took ${durMs}ms (file stat/tag parsing or large directory walk)`;
    } else if (cat === 'PLAY_PROMISE' || cat === 'PLAY_SYNC') {
      const snap = extra.audio || {};
      reason =
        snap.readyState < 3
          ? `Playback start waited ${durMs}ms while buffering/decoding (readyState=${snap.readyState}, bufferedAheadSec=${snap.bufferedAheadSec})`
          : `Playback promise took ${durMs}ms despite readyState=${snap.readyState}`;
    } else if (cat === 'RENDER') {
      reason = `DOM render/rebuild took ${durMs}ms`;
    } else if (cat === 'ENRICH') {
      reason = `Remote metadata enrichment batch took ${durMs}ms`;
    }

    return {
      isIssue: true,
      diagnosis: reason,
      ...(running.length ? { alsoRunning: running } : {})
    };
  }

  if (cat === 'AUDIO_EVT' && msg.includes('waiting')) {
    const snap = extra.audio || {};
    const isInitialLoad = (snap.curSec || 0) === 0 && snap.readyState === 0;
    if (isInitialLoad) {
      return { isIssue: false };
    }
    return {
      isIssue: true,
      diagnosis: `Media buffer underrun/stall at ${snap.curSec ?? '?'}s (readyState=${snap.readyState}, bufferedAheadSec=${snap.bufferedAheadSec})`,
      ...(running.length ? { alsoRunning: running } : {})
    };
  }

  if (cat === 'AUDIO_ERR' || cat === 'EQ_ERR' || cat === 'PERSIST_ERR' || cat === 'PLAY_ERR') {
    return {
      isIssue: true,
      diagnosis: `${cat}: ${msg}`
    };
  }

  return { isIssue: false };
}

export function attachPerfTargets({ audioEl, equalizer } = {}) {
  if (audioEl) audioElementRef = audioEl;
  if (equalizer) equalizerRef = equalizer;
}

export function perfMark(label, meta = null) {
  const t = now();
  const src = getCallerLocation();
  marks.set(label, t);
  activeOps.set(label, {
    startedAt: t,
    meta: meta && typeof meta === 'object' ? meta : null,
    src
  });
}

export function perfClearOp(label) {
  marks.delete(label);
  activeOps.delete(label);
}

export function perfLog(category, message, extra = null, options = {}) {
  const t = now();
  const src = options.src || getCallerLocation();
  const includeAudio =
    options.includeAudio ??
    (category.startsWith('AUDIO') ||
      category.startsWith('PLAY') ||
      category === 'EQ' ||
      category === 'NAV');

  const audio = includeAudio ? getAudioSnapshot() : null;
  const baseExtra = {
    ...(extra && typeof extra === 'object' ? extra : {}),
    ...(audio ? { audio } : {}),
    ...(src ? { src } : {})
  };

  const diag = diagnoseEntry(category, message, baseExtra.durMs, baseExtra);
  const entry = {
    t: Number(t.toFixed(1)),
    iso: new Date().toISOString().slice(11, 23),
    cat: category,
    msg: message,
    ...baseExtra,
    ...(diag.isIssue
      ? {
          issue: true,
          diagnosis: diag.diagnosis,
          ...(diag.overlappingOps ? { overlappingOps: diag.overlappingOps } : {}),
          ...(diag.alsoRunning ? { alsoRunning: diag.alsoRunning } : {})
        }
      : {})
  };

  logs.push(entry);
  if (logs.length > MAX_LOGS) {
    logs.shift();
  }

  if (entry.issue) {
    console.warn(
      `[ADIOPHILE ${entry.iso} +${entry.t}ms] ⚠️[${entry.cat}] ${entry.msg} -> ${entry.diagnosis}`,
      extra || ''
    );
  } else {
    console.log(
      `[ADIOPHILE ${entry.iso} +${entry.t}ms] [${entry.cat}] ${entry.msg}`,
      extra || ''
    );
  }
}

export function perfMeasure(category, label, extra = null, options = {}) {
  const t = now();
  const opInfo = activeOps.get(label);
  const start = marks.has(label) ? marks.get(label) : opInfo?.startedAt;

  marks.delete(label);
  activeOps.delete(label);

  const durMs = typeof start === 'number' ? Number((t - start).toFixed(1)) : null;
  const src = options.src || opInfo?.src || getCallerLocation();

  perfLog(
    category,
    label,
    {
      ...(durMs !== null ? { durMs } : {}),
      ...(opInfo?.meta ? { opMeta: opInfo.meta } : {}),
      ...(extra && typeof extra === 'object' ? extra : {})
    },
    { ...options, src }
  );

  return durMs;
}

export function initLongTaskObserver() {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= 45) {
          perfLog('LONG_TASK', `Main thread blocked ${entry.duration.toFixed(1)}ms`, {
            name: entry.name,
            startTime: Number(entry.startTime.toFixed(1)),
            durMs: Number(entry.duration.toFixed(1))
          });
        }
      }
    });
    observer.observe({ entryTypes: ['longtask'] });
  } catch (_) {}
}

export function getPerfIssues() {
  return logs.filter((entry) => entry.issue);
}

export function getPerfSummary() {
  const issues = getPerfIssues();
  const byCategory = {};
  for (const entry of logs) {
    if (typeof entry.durMs === 'number') {
      if (!byCategory[entry.cat]) {
        byCategory[entry.cat] = { count: 0, totalMs: 0, maxMs: 0, slowestMsg: '' };
      }
      const bucket = byCategory[entry.cat];
      bucket.count += 1;
      bucket.totalMs = Number((bucket.totalMs + entry.durMs).toFixed(1));
      if (entry.durMs > bucket.maxMs) {
        bucket.maxMs = entry.durMs;
        bucket.slowestMsg = entry.msg;
      }
    }
  }

  return {
    totalLogs: logs.length,
    issueCount: issues.length,
    currentlyActiveOps: [...activeOps.keys()],
    byCategory,
    issues: issues.map((i) => ({
      t: i.t,
      cat: i.cat,
      msg: i.msg,
      durMs: i.durMs ?? null,
      src: i.src ?? null,
      diagnosis: i.diagnosis,
      ...(i.overlappingOps ? { overlappingOps: i.overlappingOps } : {}),
      ...(i.alsoRunning ? { alsoRunning: i.alsoRunning } : {})
    }))
  };
}

export function dumpPerfLogs() {
  return JSON.stringify(
    {
      summary: getPerfSummary(),
      logs
    },
    null,
    2
  );
}

if (typeof window !== 'undefined') {
  window.__adiophilePerf = {
    logs,
    activeOps,
    issues: getPerfIssues,
    summary: getPerfSummary,
    dump: dumpPerfLogs,
    copy: () => {
      const text = dumpPerfLogs();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
      return text;
    },
    clear: () => {
      logs.length = 0;
      marks.clear();
      activeOps.clear();
    }
  };
}