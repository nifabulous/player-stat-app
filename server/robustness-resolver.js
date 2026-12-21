'use strict';

// Server-side resolver for Prediction Robustness inputs.
// Hydrates ticket legs with the player's latest pre-cutoff specialist
// projection and strictly pre-cutoff box-score history so stored/legacy
// recommendations cannot silently bypass robustness checks.

const {parseCounts} = require('./nba-specialist-history');

const MARKET_CONFIG = Object.freeze({
  points: Object.freeze({agentName: 'pts-specialist', countKeys: ['pts', 'points'], rowFallback: 'points', phi: 0.10, valueKey: 'expectedValue'}),
  pts: Object.freeze({agentName: 'pts-specialist', countKeys: ['pts', 'points'], rowFallback: 'points', phi: 0.10, valueKey: 'expectedValue'}),
  rebounds: Object.freeze({agentName: 'reb-specialist', countKeys: ['reb', 'rebounds'], rowFallback: null, phi: 0.14, valueKey: 'expectedValue'}),
  reb: Object.freeze({agentName: 'reb-specialist', countKeys: ['reb', 'rebounds'], rowFallback: null, phi: 0.14, valueKey: 'expectedValue'}),
  assists: Object.freeze({agentName: 'ast-specialist', countKeys: ['ast', 'assists'], rowFallback: null, phi: 0.18, valueKey: 'expectedValue'}),
  ast: Object.freeze({agentName: 'ast-specialist', countKeys: ['ast', 'assists'], rowFallback: null, phi: 0.18, valueKey: 'expectedValue'}),
  steals: Object.freeze({agentName: 'stl-specialist', countKeys: ['stl', 'steals'], rowFallback: null, phi: 0.10, valueKey: 'expectedValue'}),
  stl: Object.freeze({agentName: 'stl-specialist', countKeys: ['stl', 'steals'], rowFallback: null, phi: 0.10, valueKey: 'expectedValue'}),
  blocks: Object.freeze({agentName: 'blk-specialist', countKeys: ['blk', 'blocks'], rowFallback: null, phi: 0.20, valueKey: 'expectedValue'}),
  blk: Object.freeze({agentName: 'blk-specialist', countKeys: ['blk', 'blocks'], rowFallback: null, phi: 0.20, valueKey: 'expectedValue'}),
  turnovers: Object.freeze({agentName: 'tov-specialist', countKeys: ['tov', 'turnovers'], rowFallback: null, phi: 0.12, valueKey: 'expectedValue'}),
  tov: Object.freeze({agentName: 'tov-specialist', countKeys: ['tov', 'turnovers'], rowFallback: null, phi: 0.12, valueKey: 'expectedValue'}),
  personalfouls: Object.freeze({agentName: 'pf-specialist', countKeys: ['pf', 'personalFouls'], rowFallback: null, phi: 0.12, valueKey: 'expectedPersonalFouls'}),
  pf: Object.freeze({agentName: 'pf-specialist', countKeys: ['pf', 'personalFouls'], rowFallback: null, phi: 0.12, valueKey: 'expectedPersonalFouls'}),
  threes: Object.freeze({agentName: 'three-pm-specialist', countKeys: ['tpm', 'threes', 'threePm'], rowFallback: null, phi: 0.12, valueKey: 'expectedTpm'}),
  '3pm': Object.freeze({agentName: 'three-pm-specialist', countKeys: ['tpm', 'threes', 'threePm'], rowFallback: null, phi: 0.12, valueKey: 'expectedTpm'}),
});

function finite(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseUtcMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeIsoCutoff(value) {
  const ms = parseUtcMs(value);
  return ms === null ? new Date().toISOString() : new Date(ms).toISOString();
}

function isTimestampAtOrBefore(value, cutoffMs) {
  const ms = parseUtcMs(value);
  return ms !== null && cutoffMs !== null && ms <= cutoffMs;
}

function marketConfigFor(market) {
  const key = String(market || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return MARKET_CONFIG[key] || null;
}

function extractValue(row, counts, cfg) {
  for (const key of cfg.countKeys) {
    const val = finite(counts?.[key]);
    if (val !== null && val >= 0) return val;
  }
  if (cfg.rowFallback) {
    const val = finite(row?.[cfg.rowFallback]);
    if (val !== null && val >= 0) return val;
  }
  return null;
}

function loadLatestSpecialistProjections(db, {agentName, season, asOf}, cache) {
  const cacheKey = `${agentName}\0${season}\0${asOf}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const run = db.prepare(`
    SELECT id, started_at AS startedAt, completed_at AS completedAt, result_json AS resultJson
    FROM agent_runs
    WHERE agent_name = ? AND sport = 'basketball' AND season = ?
      AND status = 'completed' AND started_at <= ?
      AND completed_at IS NOT NULL AND completed_at <= ?
    ORDER BY completed_at DESC, started_at DESC, id DESC
    LIMIT 1
  `).get(agentName, season, asOf, asOf);
  const byGamePlayer = new Map();
  const byPlayer = new Map();
  if (run?.resultJson) {
    try {
      const parsed = JSON.parse(run.resultJson);
      const list = parsed?.projections || parsed?.allProjections || [];
      for (const item of list) {
        if (!item?.playerId) continue;
        if (item.gameId) {
          byGamePlayer.set(`${item.gameId}\0${item.playerId}`, item);
        } else if (!byPlayer.has(item.playerId)) {
          // Only genuinely game-agnostic projections may populate the fallback map.
          byPlayer.set(item.playerId, item);
        }
      }
    } catch { /* ignore malformed run JSON */ }
  }
  const entry = {runId: run?.id || null, startedAt: run?.startedAt || null, completedAt: run?.completedAt || null, byGamePlayer, byPlayer};
  cache.set(cacheKey, entry);
  return entry;
}

function loadPlayerHistory(db, {playerId, season, asOf, cfg}, cache) {
  const cacheKey = `${playerId}\0${season}\0${asOf}\0${cfg.agentName}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const rows = db.prepare(`
    SELECT pgl.points, pgl.counts_json AS countsJson
    FROM player_game_lines pgl
    JOIN games g ON g.id = pgl.game_id
    WHERE pgl.player_id = ? AND g.sport = 'basketball' AND g.league = 'NBA'
      AND g.season = ? AND g.status = 'final'
      AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
      AND COALESCE(pgl.played, 1) = 1
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(playerId, season, asOf, asOf, asOf);
  const history = [];
  for (const row of rows) {
    const counts = parseCounts(row.countsJson);
    const val = extractValue(row, counts, cfg);
    if (val !== null) history.push(val);
  }
  cache.set(cacheKey, history);
  return history;
}

function hydrateLegWithRobustness(db, leg, {season = '2026/27', asOf = new Date().toISOString()} = {}, caches = null) {
  if (!db || !leg || !leg.playerId || !leg.market) return leg;
  const cfg = marketConfigFor(leg.market);
  if (!cfg) return leg;

  const cutoffIso = normalizeIsoCutoff(asOf);
  const cutoffMs = parseUtcMs(cutoffIso);
  const runCache = caches?.runCache || new Map();
  const histCache = caches?.histCache || new Map();

  // Strip unvalidated prefilled robustness fields; only re-attach DB-resolved
  // values or prefilled values whose provenance timestamp is <= asOf.
  const {
    projection: rawProjection,
    expectedMinutes: rawExpectedMinutes,
    history: rawHistory,
    robustnessSource: rawRobustnessSource,
    ...rest
  } = leg;

  let projection = null;
  let expectedMinutes = null;
  let robustnessSource = null;

  const spec = loadLatestSpecialistProjections(db, {agentName: cfg.agentName, season, asOf: cutoffIso}, runCache);
  const hit = (leg.gameId ? spec.byGamePlayer.get(`${leg.gameId}\0${leg.playerId}`) : null)
    || spec.byPlayer.get(leg.playerId)
    || null;
  if (hit) {
    const val = finite(hit[cfg.valueKey] ?? hit.expectedValue ?? hit.expectedPersonalFouls ?? hit.expectedFouls ?? hit.expectedTpm);
    if (val !== null && val >= 0) {
      projection = val;
      expectedMinutes = finite(hit.expectedMinutes);
      robustnessSource = `${cfg.agentName}:${spec.runId}`;
    }
  }

  if (projection === null && finite(rawProjection) !== null && isTimestampAtOrBefore(leg.projectionAsOf, cutoffMs)) {
    projection = Number(rawProjection);
    expectedMinutes = finite(rawExpectedMinutes);
    robustnessSource = rawRobustnessSource || 'prefilled-verified';
  }

  let history = loadPlayerHistory(db, {playerId: leg.playerId, season, asOf: cutoffIso, cfg}, histCache);
  if (history.length === 0 && Array.isArray(rawHistory) && rawHistory.length > 0 && isTimestampAtOrBefore(leg.historyAsOf, cutoffMs)) {
    history = rawHistory;
  }

  return {
    ...rest,
    ...(projection !== null ? {projection} : {}),
    ...(expectedMinutes !== null ? {expectedMinutes} : {}),
    ...(history.length ? {history} : {}),
    phi: finite(leg.phi) ?? cfg.phi,
    ...(robustnessSource ? {robustnessSource} : {}),
  };
}

function hydrateTicketLegsWithRobustness(db, legs, options = {}) {
  if (!db || !Array.isArray(legs) || !legs.length) return legs;
  const caches = {runCache: new Map(), histCache: new Map()};
  return legs.map(leg => hydrateLegWithRobustness(db, leg, options, caches));
}

module.exports = {
  hydrateLegWithRobustness,
  hydrateTicketLegsWithRobustness,
  marketConfigFor,
};
