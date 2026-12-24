'use strict';

const crypto = require('node:crypto');
const {normalizeTwoWayOdds, marketEdge, marketFreshness} = require('./market-math');
const {probabilityAtLeast, negativeBinomialOverUnderProbabilities, finite, round} = require('./prediction-core');
const {normalizeCaptureWindow} = require('./market-capture');
const {createRepeatPruner} = require('./market-line-repeats');

const POISSON_MARKETS = new Set(['threes', 'steals', 'blocks', 'turnovers', 'personalFouls']);

const MARKET_NAME = /^[A-Za-z][A-Za-z0-9_+.-]{1,80}$/;
const MARKET_SCOPES = new Set(['player', 'team', 'game']);
const DEFAULT_MARKET_MAX_AGE_HOURS = 36;

function iso(value, label) {
  const text = String(value || '');
  if (!text || !Number.isFinite(Date.parse(text))) throw new Error(`${label} must be an ISO timestamp`);
  return new Date(text).toISOString();
}

function numberOrNull(value, label, {positive = false} = {}) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || (positive && number <= 1)) throw new Error(`${label} must be a ${positive ? 'decimal odds value above 1' : 'finite number'}`);
  return number;
}

function entityExists(db, table, id) {
  return id && db.prepare(`SELECT 1 AS found FROM ${table} WHERE id = ?`).get(id);
}

function validateRow(db, row, index) {
  const label = `market row ${index + 1}`;
  const gameId = String(row?.gameId || '');
  if (!gameId || !entityExists(db, 'games', gameId)) throw new Error(`${label}: game does not exist`);
  const playerId = row.playerId ? String(row.playerId) : null;
  const teamId = row.teamId ? String(row.teamId) : null;
  const selection = row.selection ? String(row.selection) : null;
  if (!playerId && !teamId && !selection) throw new Error(`${label}: playerId, teamId, or selection is required`);
  if (playerId && !entityExists(db, 'canonical_players', playerId)) throw new Error(`${label}: player does not exist`);
  if (teamId && !entityExists(db, 'canonical_teams', teamId)) throw new Error(`${label}: team does not exist`);
  const market = String(row.market || '');
  if (!MARKET_NAME.test(market)) throw new Error(`${label}: market is invalid`);
  const inferredScope = playerId ? 'player' : teamId ? 'team' : 'game';
  const scope = String(row.scope || inferredScope);
  if (!MARKET_SCOPES.has(scope)) throw new Error(`${label}: scope must be player, team, or game`);
  if (scope === 'player' && !playerId) throw new Error(`${label}: player scope requires playerId`);
  if (scope === 'team' && !teamId) throw new Error(`${label}: team scope requires teamId`);
  if (scope === 'game' && playerId) throw new Error(`${label}: game scope cannot include playerId`);
  const line = numberOrNull(row.line, `${label}.line`);
  const odds = numberOrNull(row.odds, `${label}.odds`, {positive: true});
  const overOdds = numberOrNull(row.overOdds, `${label}.overOdds`, {positive: true});
  const underOdds = numberOrNull(row.underOdds, `${label}.underOdds`, {positive: true});
  if (odds === null && (overOdds === null || underOdds === null)) throw new Error(`${label}: odds or both overOdds and underOdds are required`);
  const product = row.product === 'sgm' || row.product === 'standalone' ? row.product : null;
  const isFresh = typeof row.isFresh === 'boolean' ? row.isFresh : null;
  const observed = typeof row.observed === 'boolean' ? row.observed : null;
  const estimated = row.estimated === true;
  const sourceMarketId = row.sourceMarketId !== null && row.sourceMarketId !== undefined && String(row.sourceMarketId).trim() !== ''
    ? String(row.sourceMarketId).trim()
    : null;
  const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
    ? row.metadata
    : null;
  return {
    gameId, playerId, teamId, scope, selection, market, line, odds, overOdds, underOdds,
    sourceUrl: row.sourceUrl ? String(row.sourceUrl) : null,
    ...(sourceMarketId ? {sourceMarketId} : {}),
    ...(metadata ? {metadata} : {}),
    ...(product ? {product} : {}),
    ...(isFresh !== null ? {isFresh} : {}),
    ...(observed !== null ? {observed} : {}),
    ...(estimated ? {estimated: true} : {}),
  };
}

function importMarketLines(db, {provider, capturedAt, captureWindow = null, rows = [], now = new Date().toISOString()} = {}) {
  const source = String(provider || '').trim();
  if (!source || source.length > 80) throw new Error('provider is required');
  const captured = iso(capturedAt, 'capturedAt');
  const importedAt = iso(now, 'now');
  const normalizedCaptureWindow = captureWindow === null || captureWindow === undefined ? null : normalizeCaptureWindow(captureWindow);
  if (normalizedCaptureWindow === 'auto') throw new Error('captureWindow must be an explicit window when importing market lines');
  if (!Array.isArray(rows) || !rows.length) throw new Error('rows must be a non-empty array');
  const normalized = rows.map((row, index) => validateRow(db, row, index));
  const insert = db.prepare(`INSERT INTO market_lines
    (id, provider, captured_at, game_id, player_id, team_id, scope, market, selection, line, odds, over_odds, under_odds, source_url, payload_json, imported_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM market_lines WHERE provider = ? AND captured_at = ? AND game_id = ?
      AND player_id IS ? AND team_id IS ? AND market = ? AND selection IS ? AND line IS ?)`);
  // The table's UNIQUE key includes nullable columns, and SQLite treats NULLs as distinct, so ON CONFLICT never
  // fires for player or team rows. The null-safe NOT EXISTS keeps a repeated capture from duplicating snapshots.
  let changed = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const prune = createRepeatPruner(db, {gameIds: [...new Set(normalized.map(row => row.gameId))]});
    for (const row of normalized) {
      const product = row.product === 'sgm' || row.product === 'standalone'
        ? row.product
        : (row.sourceUrl && /\/sgm(?:\/|$|\?)/i.test(row.sourceUrl) ? 'sgm' : null);
      const isFresh = typeof row.isFresh === 'boolean' ? row.isFresh : true;
      const observed = row.estimated === true ? false : (typeof row.observed === 'boolean' ? row.observed : true);
      const payload = {
        ...row,
        ...(row.metadata && typeof row.metadata === 'object' ? row.metadata : {}),
        ...(normalizedCaptureWindow ? {captureWindow: normalizedCaptureWindow} : {}),
        ...(product ? {product} : {}),
        isFresh,
        observed,
      };
      const id = crypto.randomUUID();
      const written = insert.run(id, source, captured, row.gameId, row.playerId, row.teamId, row.scope, row.market, row.selection,
        row.line, row.odds, row.overOdds, row.underOdds, row.sourceUrl, JSON.stringify(payload), importedAt,
        source, captured, row.gameId, row.playerId, row.teamId, row.market, row.selection, row.line);
      if (written.changes && prune({...row, id, provider: source})) changed += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {provider: source, capturedAt: captured, rows: normalized.length, changed};
}

function marketRow(row, {cutoffAt = null, maxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS} = {}) {
  const normalized = normalizeTwoWayOdds(row.overOdds, row.underOdds);
  const freshness = marketFreshness({capturedAt: row.capturedAt, cutoffAt, maxAgeHours});
  let payload = row.payload || null;
  if (!payload && row.payloadJson) {
    try { payload = JSON.parse(row.payloadJson); } catch { payload = null; }
  }
  return {
    id: row.id,
    provider: row.provider,
    capturedAt: row.capturedAt,
    gameId: row.gameId,
    playerId: row.playerId,
    teamId: row.teamId,
    scope: row.scope || (row.playerId ? 'player' : row.teamId ? 'team' : 'game'),
    market: row.market,
    selection: row.selection,
    line: row.line,
    odds: row.odds,
    overOdds: row.overOdds,
    underOdds: row.underOdds,
    sourceUrl: row.sourceUrl,
    period: payload?.metadata?.period || payload?.period || null,
    includesOvertime: typeof payload?.metadata?.includesOvertime === 'boolean'
      ? payload.metadata.includesOvertime
      : typeof payload?.includesOvertime === 'boolean' ? payload.includesOvertime : null,
    captureWindow: row.captureWindow || payload?.captureWindow || null,
    product: row.product || payload?.product || null,
    observed: payload?.estimated === true ? false : (typeof payload?.observed === 'boolean' ? payload.observed : true),
    isFresh: typeof payload?.isFresh === 'boolean' ? payload.isFresh : null,
    payload,
    overProbability: normalized?.overProbability ?? null,
    underProbability: normalized?.underProbability ?? null,
    overround: normalized?.overround ?? null,
    stale: freshness.stale,
    staleReason: freshness.reason,
    ageHours: freshness.ageHours,
  };
}

function listMarketLines(db, {gameId = null, playerId = null, teamId = null, scope = null, market = null, selection = null, provider = null, captureWindow = null, before = null, limit = 500, maxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS} = {}) {
  const clauses = [];
  const args = [];
  if (gameId) { clauses.push('ml.game_id = ?'); args.push(gameId); }
  if (playerId) { clauses.push('ml.player_id = ?'); args.push(playerId); }
  if (teamId) { clauses.push('ml.team_id = ?'); args.push(teamId); }
  if (scope) { clauses.push('ml.scope = ?'); args.push(scope); }
  if (market) { clauses.push('ml.market = ?'); args.push(market); }
  if (selection !== null && selection !== undefined) { clauses.push('ml.selection = ?'); args.push(selection); }
  if (provider) { clauses.push('ml.provider = ?'); args.push(provider); }
  if (before) { clauses.push('ml.captured_at <= ?'); args.push(iso(before, 'before')); }
  const normalizedCaptureWindow = captureWindow === null || captureWindow === undefined ? null : normalizeCaptureWindow(captureWindow);
  if (normalizedCaptureWindow === 'auto') throw new Error('captureWindow must be t24, t1, t15, or closing when filtering market lines');
  // A JSON-backed capture-window filter must happen after reading the rows so
  // a SQL LIMIT cannot hide an older window that still matches the filter.
  const unlimited = limit === null || limit === undefined || normalizedCaptureWindow !== null;
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 500));
  const sql = `SELECT ml.id, ml.provider, ml.captured_at AS capturedAt, ml.game_id AS gameId,
      ml.player_id AS playerId, ml.team_id AS teamId, ml.scope, ml.market, ml.selection, ml.line, ml.odds,
      ml.over_odds AS overOdds, ml.under_odds AS underOdds, ml.source_url AS sourceUrl, ml.payload_json AS payloadJson
    FROM market_lines ml ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY ml.captured_at DESC, CASE WHEN ml.line IS NULL THEN 1 ELSE 0 END, ml.line ASC, ml.id DESC${unlimited ? '' : ' LIMIT ?'}`;
  const rows = db.prepare(sql).all(...args, ...(unlimited ? [] : [safeLimit]));
  const mapped = rows.map(row => marketRow(row, {cutoffAt: before, maxAgeHours}));
  return normalizedCaptureWindow === null ? mapped : mapped.filter(row => row.captureWindow === normalizedCaptureWindow).slice(0, safeLimit);
}

function gameMarketSnapshot(db, {gameId, game: providedGame = null, cutoffAt, maxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS} = {}) {
  const game = providedGame || db.prepare(`SELECT home_team_id AS homeTeamId, away_team_id AS awayTeamId
    FROM games WHERE id = ?`).get(gameId);
  const unavailable = {available: false, market: 'moneyline', capturedAt: null, provider: null, home: null, away: null, overround: null};
  if (!game) {
    return {
      ...unavailable,
      total: gameTotalSnapshot(db, {gameId, cutoffAt, maxAgeHours}),
      spread: gameSpreadSnapshot(db, {gameId, game: null, cutoffAt, maxAgeHours}),
    };
  }
  const rows = listMarketLines(db, {gameId, scope: 'team', market: 'moneyline', before: cutoffAt, maxAgeHours, limit: 500})
    .filter(row => row.teamId && Number.isFinite(Number(row.odds)) && Number(row.odds) > 1);
  const latest = new Map();
  for (const row of rows) {
    const side = row.teamId === game.homeTeamId ? 'home' : row.teamId === game.awayTeamId ? 'away' : null;
    if (side && !latest.has(side)) latest.set(side, row);
  }
  const home = latest.get('home');
  const away = latest.get('away');
  if (!home || !away) {
    return {...unavailable, capturedAt: home?.capturedAt || away?.capturedAt || null,
      provider: home?.provider || away?.provider || null,
      total: gameTotalSnapshot(db, {gameId, cutoffAt, maxAgeHours}),
      spread: gameSpreadSnapshot(db, {gameId, game, cutoffAt, maxAgeHours})};
  }
  const homeImplied = 1 / home.odds;
  const awayImplied = 1 / away.odds;
  const overround = homeImplied + awayImplied;
  const side = row => ({teamId: row.teamId, selection: row.selection, odds: row.odds,
    impliedProbability: round(1 / row.odds, 6), fairProbability: round((1 / row.odds) / overround, 6),
    capturedAt: row.capturedAt, provider: row.provider, sourceUrl: row.sourceUrl});
  return {available: true, market: 'moneyline', capturedAt: home.capturedAt >= away.capturedAt ? home.capturedAt : away.capturedAt,
    provider: home.provider === away.provider ? home.provider : 'mixed', home: side(home), away: side(away), overround: round(overround, 6),
    total: gameTotalSnapshot(db, {gameId, cutoffAt, maxAgeHours}),
    spread: gameSpreadSnapshot(db, {gameId, game, cutoffAt, maxAgeHours})};
}

function pairedTotalSnapshot(rows, {market = 'points'} = {}) {
  const latest = new Map();
  for (const row of rows) {
    const key = `${row.line ?? ''}`;
    const current = latest.get(key);
    if (!current) {
      latest.set(key, {...row});
      continue;
    }
    const rowTime = String(row.capturedAt || '');
    const curTime = String(current.capturedAt || '');
    if (rowTime > curTime) {
      latest.set(key, {
        ...current,
        capturedAt: row.capturedAt,
        provider: row.provider,
        sourceUrl: row.sourceUrl,
        overOdds: row.overOdds !== null ? row.overOdds : current.overOdds,
        underOdds: row.underOdds !== null ? row.underOdds : current.underOdds,
      });
    } else if (rowTime === curTime) {
      if (current.overOdds === null && row.overOdds !== null) current.overOdds = row.overOdds;
      if (current.underOdds === null && row.underOdds !== null) current.underOdds = row.underOdds;
    } else {
      // Only fill a missing side from an older row; never overwrite a newer price.
      if (current.overOdds === null && row.overOdds !== null) current.overOdds = row.overOdds;
      if (current.underOdds === null && row.underOdds !== null) current.underOdds = row.underOdds;
    }
  }
  const row = [...latest.values()].sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)))[0];
  if (!row || (row.overOdds === null && row.underOdds === null)) {
    return {available: false, market, capturedAt: row?.capturedAt || null, provider: row?.provider || null, line: row?.line ?? null, over: null, under: null};
  }
  return {
    available: true,
    market,
    capturedAt: row.capturedAt,
    provider: row.provider,
    line: row.line,
    over: row.overOdds === null ? null : {odds: row.overOdds, sourceUrl: row.sourceUrl},
    under: row.underOdds === null ? null : {odds: row.underOdds, sourceUrl: row.sourceUrl},
  };
}

const VERIFIED_SPORTYBET_FULL_GAME_TOTAL_IDS = new Set(['18', '225']);

function isVerifiedGameTotalRow(row) {
  if (String(row?.provider || '').toLowerCase() !== 'sportybet') return true;
  const sourceMarketId = row?.payload?.sourceMarketId ?? row?.payload?.metadata?.sourceMarketId ?? null;
  if (sourceMarketId === null || sourceMarketId === undefined || sourceMarketId === '') return false;
  return VERIFIED_SPORTYBET_FULL_GAME_TOTAL_IDS.has(String(sourceMarketId));
}

function gameTotalSnapshot(db, {gameId, cutoffAt, maxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS} = {}) {
  const rows = listMarketLines(db, {gameId, scope: 'game', market: 'points', selection: 'match', before: cutoffAt, maxAgeHours, limit: 500})
    .filter(isVerifiedGameTotalRow);
  return pairedTotalSnapshot(rows);
}

function gameSpreadSnapshot(db, {gameId, game: providedGame = null, cutoffAt, maxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS} = {}) {
  const unavailable = {
    available: false, market: 'spread', capturedAt: null, provider: null,
    absSpread: null, homeLine: null, awayLine: null, homeOdds: null, awayOdds: null,
  };
  const game = providedGame || db.prepare('SELECT home_team_id AS homeTeamId, away_team_id AS awayTeamId FROM games WHERE id = ?').get(gameId);
  if (!game) return unavailable;
  const rows = listMarketLines(db, {gameId, scope: 'team', market: 'spread', before: cutoffAt, maxAgeHours, limit: 500})
    .filter(row => row.teamId && finite(row.line) !== null && finite(row.odds) !== null && row.odds > 1);
  if (!rows.length) return unavailable;
  const latestAt = rows[0].capturedAt;
  const pairs = new Map();
  for (const row of rows) {
    if (row.capturedAt !== latestAt) continue;
    const absKey = String(Math.abs(row.line));
    const entry = pairs.get(absKey) || {absLine: Math.abs(row.line), home: null, away: null};
    if (row.teamId === game.homeTeamId && !entry.home) entry.home = row;
    else if (row.teamId === game.awayTeamId && !entry.away) entry.away = row;
    pairs.set(absKey, entry);
  }
  let best = null;
  for (const entry of pairs.values()) {
    const score = entry.home && entry.away
      ? Math.abs(entry.home.odds - entry.away.odds)
      : 1 + Math.abs(1 / (entry.home || entry.away).odds - 0.525);
    if (!best || score < best.score) best = {...entry, score};
  }
  if (!best) return unavailable;
  const provider = best.home && best.away && best.home.provider !== best.away.provider
    ? 'mixed'
    : (best.home || best.away).provider;
  return {
    available: true,
    market: 'spread',
    capturedAt: latestAt,
    provider,
    absSpread: round(best.absLine, 2),
    homeLine: best.home ? best.home.line : null,
    awayLine: best.away ? best.away.line : null,
    homeOdds: best.home ? best.home.odds : null,
    awayOdds: best.away ? best.away.odds : null,
  };
}

function teamMarketSnapshot(db, {gameId, teamId, cutoffAt, maxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS} = {}) {
  return pairedTotalSnapshot(listMarketLines(db, {gameId, teamId, scope: 'team', market: 'points', before: cutoffAt, maxAgeHours, limit: 500}), {market: 'points'});
}

const SPARSE_NOISY_MARKETS = new Set(['turnovers', 'personalFouls', 'blocks', 'steals']);
const COMBO_AND_THREE_MARKETS = new Set(['pointsAssists', 'pointsRebounds', 'assistsRebounds', 'stealsBlocks', 'pra', 'threes']);

function marketModelWeight(market) {
  if (SPARSE_NOISY_MARKETS.has(market)) return 0.35;
  if (COMBO_AND_THREE_MARKETS.has(market)) return 0.50;
  return 0.55;
}

/** Shrink raw rolling-form probabilities toward fair market odds (or 0.50), preserving non-push probability mass. */
function calibrateMarketProbability(rawProbability, fairImpliedProbability = null, {market = null, pushProbability = 0} = {}) {
  const raw = finite(rawProbability);
  if (raw === null) return null;
  const push = Math.min(0.99, Math.max(0, finite(pushProbability) ?? 0));
  const nonPushMass = 1 - push;
  const rawCond = Math.min(1, Math.max(0, raw / nonPushMass));
  const weight = marketModelWeight(market);
  const fair = finite(fairImpliedProbability);
  const blendedCond = fair !== null && fair > 0 && fair < 1
    ? (weight * rawCond) + ((1 - weight) * fair)
    : 0.5 + (weight * (rawCond - 0.5));
  const clampedCond = Math.min(0.99, Math.max(0.01, blendedCond));
  return round(clampedCond * nonPushMass, 4);
}

function marketComparisons(db, {gameId, playerId = null, teamId = null, scope = null, selection = null, production = {}, cutoffAt, maxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS} = {}) {
  const resolvedScope = scope || (playerId ? 'player' : teamId ? 'team' : null);
  const rows = listMarketLines(db, {gameId, playerId, teamId, scope: resolvedScope, selection, before: cutoffAt, maxAgeHours, limit: 500});
  // A dropdown may expose several distinct lines, but repeated captures of the
  // same provider/selection/line are history, not live alternatives. Keep only
  // the newest quote for each identity before building the forecast snapshot.
  const latestByIdentity = new Map();
  for (const row of rows) {
    const identity = [row.provider, row.selection ?? '', row.line ?? ''].join('|');
    if (!latestByIdentity.has(`${row.market}|${identity}`)) latestByIdentity.set(`${row.market}|${identity}`, row);
  }
  const grouped = new Map();
  for (const row of latestByIdentity.values()) {
    if (!grouped.has(row.market)) grouped.set(row.market, []);
    grouped.get(row.market).push(row);
  }
  for (const marketRows of grouped.values()) marketRows.sort((left, right) => String(right.capturedAt).localeCompare(String(left.capturedAt))
    || (left.line === null ? 1 : right.line === null ? -1 : Number(left.line) - Number(right.line))
    || String(right.id).localeCompare(String(left.id)));
  const output = {};
  for (const [market, marketRows] of grouped) {
    const comparisons = marketRows.map(row => {
      const forecast = production[market];
      const estimate = finite(forecast?.estimate);
      const deviation = finite(forecast?.deviation);
      const normalized = normalizeTwoWayOdds(row.overOdds, row.underOdds);
      const poissonOutcome = row.line !== null && estimate !== null && deviation !== null && POISSON_MARKETS.has(row.market)
        ? negativeBinomialOverUnderProbabilities(estimate, deviation * deviation, row.line)
        : null;
      const rawOverProbability = row.line === null || estimate === null || deviation === null
        ? null
        : poissonOutcome
          ? poissonOutcome.overProbability
          : probabilityAtLeast(estimate, deviation, row.line);
      const rawUnderProbability = rawOverProbability === null
        ? null
        : poissonOutcome
          ? poissonOutcome.underProbability
          : round(1 - rawOverProbability, 4);
      const pushProbability = poissonOutcome ? poissonOutcome.pushProbability : 0;
      const overProbability = calibrateMarketProbability(rawOverProbability, normalized?.overProbability, {market, pushProbability});
      const underProbability = calibrateMarketProbability(rawUnderProbability, normalized?.underProbability, {market, pushProbability});
      return {
        ...row,
        estimate,
        over: row.overOdds === null ? null : {odds: row.overOdds, rawModelProbability: rawOverProbability, modelProbability: overProbability, ...marketEdge({modelProbability: overProbability, pushProbability, odds: row.overOdds, fairImpliedProbability: normalized?.overProbability, line: row.line, estimate, capturedAt: row.capturedAt, cutoffAt, maxAgeHours})},
        under: row.underOdds === null ? null : {odds: row.underOdds, rawModelProbability: rawUnderProbability, modelProbability: underProbability, ...marketEdge({modelProbability: underProbability, pushProbability, odds: row.underOdds, fairImpliedProbability: normalized?.underProbability, line: row.line, estimate, capturedAt: row.capturedAt, cutoffAt, maxAgeHours})},
      };
    });
    const [primary, ...alternatives] = comparisons;
    output[market] = alternatives.length ? {...primary, alternatives} : primary;
  }
  return output;
}

function marketCoverageSummary(markets, recommendations = []) {
  const options = Object.values(markets || {}).flatMap(comparison => [comparison, ...(Array.isArray(comparison?.alternatives) ? comparison.alternatives : [])]);
  const valid = options.filter(option => option && option.line !== null && option.line !== undefined);
  const staleLines = valid.filter(option => option.stale).length;
  const freshLines = valid.length - staleLines;
  return {
    status: !valid.length ? 'unavailable' : freshLines ? 'available' : 'stale',
    lines: valid.length,
    freshLines,
    staleLines,
    markets: Object.keys(markets || {}).length,
    recommendations: Array.isArray(recommendations) ? recommendations.length : 0,
  };
}

function selectMarketRecommendations(markets, {
  minEdge = 0.03,
  minExpectedValue = 0,
  minProbability = 0.5,
  allowStale = false,
} = {}) {
  const edgeFloor = Number.isFinite(Number(minEdge)) ? Number(minEdge) : 0.03;
  const expectedValueFloor = Number.isFinite(Number(minExpectedValue)) ? Number(minExpectedValue) : 0;
  const probabilityFloor = Number.isFinite(Number(minProbability)) ? Number(minProbability) : 0.5;
  const recommendations = [];
  for (const [market, comparison] of Object.entries(markets || {})) {
    const noisyMarket = SPARSE_NOISY_MARKETS.has(market);
    const marketEdgeFloor = noisyMarket ? Math.max(edgeFloor, 0.06) : edgeFloor;
    const marketProbFloor = noisyMarket ? Math.max(probabilityFloor, 0.55) : probabilityFloor;
    const options = [comparison, ...(Array.isArray(comparison?.alternatives) ? comparison.alternatives : [])];
    for (const option of options) {
      const line = finite(option?.line);
      if (line === null) continue;
      for (const side of ['over', 'under']) {
        const quote = option?.[side];
        const odds = finite(quote?.odds);
        const modelProbability = finite(quote?.modelProbability);
        const edge = finite(quote?.edge);
        const expectedValue = finite(quote?.expectedValue);
        const stale = Boolean(option?.stale || quote?.stale);
        if (line === null || odds === null || odds <= 1 || modelProbability === null || edge === null || expectedValue === null) continue;
        if (!allowStale && stale) continue;
        if (modelProbability < marketProbFloor || edge < marketEdgeFloor || expectedValue < expectedValueFloor) continue;
        recommendations.push({market, side, line, odds, modelProbability, edge, expectedValue, stale});
      }
    }
  }
  return recommendations.sort((left, right) => right.edge - left.edge
    || right.expectedValue - left.expectedValue
    || left.market.localeCompare(right.market)
    || left.side.localeCompare(right.side));
}

module.exports = {calibrateMarketProbability, importMarketLines, listMarketLines, marketRow, marketComparisons, marketCoverageSummary, gameMarketSnapshot, gameTotalSnapshot, gameSpreadSnapshot, teamMarketSnapshot, selectMarketRecommendations, DEFAULT_MARKET_MAX_AGE_HOURS};

