'use strict';

const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');
const {powerDevigOver} = require('./three-pm-specialist');

const THRESHOLDS = [
  [1, 'p1Plus'],
  [2, 'p2Plus'],
  [3, 'p3Plus'],
  [4, 'p4Plus'],
];
const LINE_TO_THRESHOLD = new Map([
  [0.5, [1, 'p1Plus']],
  [1.5, [2, 'p2Plus']],
  [2.5, [3, 'p3Plus']],
  [3.5, [4, 'p4Plus']],
]);

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round(v, d = 6) {
  if (!Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function parseMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function logLoss(y, p) {
  const pc = clamp(p, 1e-12, 1 - 1e-12);
  return -(y * Math.log(pc) + (1 - y) * Math.log(1 - pc));
}

function classifyProduct(payloadProduct, sourceUrl) {
  const prod = String(payloadProduct || '').trim().toLowerCase();
  if (prod === 'sgm' || prod === 'standalone') return prod;
  if (String(sourceUrl || '').toLowerCase().includes('/sgm')) return 'sgm';
  return 'unspecified';
}

function probMetrics(pairs) {
  if (!pairs.length) {
    return {count: 0, observedRate: null, meanPredicted: null, logLoss: null, brier: null};
  }
  const n = pairs.length;
  let sumY = 0;
  let sumP = 0;
  let sumLl = 0;
  let sumBr = 0;
  for (const [y, p] of pairs) {
    sumY += y;
    sumP += p;
    sumLl += logLoss(y, p);
    sumBr += (p - y) ** 2;
  }
  return {
    count: n,
    observedRate: round(sumY / n),
    meanPredicted: round(sumP / n),
    logLoss: round(sumLl / n),
    brier: round(sumBr / n),
  };
}

function marketMetrics(entries, includeBetting = true) {
  if (!entries.length) {
    return {
      count: 0, days: 0, marketLogLoss: null, frozenLogLoss: null,
      deltaLogLoss: null, marketBrier: null, frozenBrier: null,
      overValueBets: 0, overProfitUnits: 0, overSimulatedRoi: null,
    };
  }
  const n = entries.length;
  let mLl = 0;
  let fLl = 0;
  let mBr = 0;
  let fBr = 0;
  let valueBets = 0;
  let profit = 0;
  const days = new Set();
  for (const e of entries) {
    days.add(e.day);
    mLl += e.mLoss;
    fLl += e.fLoss;
    mBr += (e.mProb - e.y) ** 2;
    fBr += (e.fProb - e.y) ** 2;
    if (includeBetting && e.product === 'standalone' && e.fProb * e.overOdds > 1) {
      valueBets += 1;
      profit += e.y >= 1 ? e.overOdds - 1 : -1;
    }
  }
  return {
    count: n,
    days: days.size,
    marketLogLoss: round(mLl / n),
    frozenLogLoss: round(fLl / n),
    deltaLogLoss: round((fLl - mLl) / n),
    marketBrier: round(mBr / n),
    frozenBrier: round(fBr / n),
    overValueBets: valueBets,
    overProfitUnits: round(profit, 4),
    overSimulatedRoi: valueBets > 0 ? round(profit / valueBets) : null,
  };
}

function evaluateFrozenThreePm(db, {season = '2026/27', agentVersion = null} = {}) {
  const games = new Map();
  for (const r of db.prepare(
    "SELECT id, scheduled_at AS scheduledAt, status FROM games WHERE sport = 'basketball' AND league = 'NBA' AND season = ?",
  ).all(season)) {
    games.set(r.id, {scheduledAt: r.scheduledAt, scheduledMs: parseMs(r.scheduledAt), status: r.status});
  }

  const runClauses = [
    "agent_name = 'three-pm-specialist'", "sport = 'basketball'", 'season = ?',
    "status = 'completed'", 'completed_at IS NOT NULL',
  ];
  const runArgs = [season];
  if (agentVersion !== null) {
    runClauses.push('agent_version = ?');
    runArgs.push(String(agentVersion));
  }
  const parsedRuns = db.prepare(
    `SELECT id, agent_version AS agentVersion, completed_at AS completedAt, result_json AS resultJson FROM agent_runs WHERE ${runClauses.join(' AND ')}`,
  ).all(...runArgs)
    .map(r => ({...r, completedMs: parseMs(r.completedAt)}))
    .filter(r => r.completedMs !== null)
    .sort((a, b) => a.completedMs - b.completedMs || String(a.id).localeCompare(String(b.id)));

  const actuals = new Map();
  for (const r of db.prepare(`
    SELECT pgl.game_id AS gameId, pgl.player_id AS playerId, pgl.played, pgl.minutes, pgl.counts_json AS countsJson
    FROM player_game_lines pgl
    JOIN games g ON g.id = pgl.game_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
  `).all(season)) {
    const counts = parseJson(r.countsJson, null);
    const rawTpm = counts && typeof counts === 'object' ? counts.tpm : null;
    const tpm = typeof rawTpm === 'number' && Number.isFinite(rawTpm) && rawTpm >= 0 ? rawTpm : null;
    actuals.set(`${r.gameId}:${r.playerId}`, {played: Number(r.played || 0), minutes: Number(r.minutes || 0), tpm});
  }

  const frozen = new Map();
  const frozenByVersion = new Map();
  let postTipoff = 0;
  for (const run of parsedRuns) {
    const payload = parseJson(run.resultJson, {});
    const shortlisted = new Set((payload.overCandidates || []).map(c => `${c.gameId}:${c.playerId}`));
    for (const item of payload.projections || []) {
      const game = games.get(item.gameId);
      if (!item.gameId || !item.playerId || !game || game.scheduledMs === null) continue;
      if (run.completedMs >= game.scheduledMs) { postTipoff += 1; continue; }
      const entry = {
        runId: run.id,
        agentVersion: String(run.agentVersion),
        completedMs: run.completedMs,
        scheduledDay: new Date(game.scheduledMs).toISOString().slice(0, 10),
        isShortlisted: shortlisted.has(`${item.gameId}:${item.playerId}`),
        item,
      };
      frozen.set(`${item.gameId}:${item.playerId}`, entry);
      frozenByVersion.set(`${entry.agentVersion}:${item.gameId}:${item.playerId}`, entry);
    }
  }

  const byVersionAcc = new Map();
  const getVer = v => {
    if (!byVersionAcc.has(v)) {
      byVersionAcc.set(v, {
        settledPlayerGames: 0, pendingPlayerGames: 0, confirmedDnp: 0,
        missingPlayerGameRecord: 0, malformedOrMissingTpm: 0,
        games: new Set(), gameDays: new Set(), pairs: [], shortlistedPairs: [],
      });
    }
    return byVersionAcc.get(v);
  };

  let settledPlayerGames = 0;
  let pendingPlayerGames = 0;
  let confirmedDnp = 0;
  let missingPlayerGameRecord = 0;
  let malformedOrMissingTpm = 0;
  const allPairs = [];
  const shortlistedPairs = [];

  for (const [key, entry] of frozen.entries()) {
    const game = games.get(entry.item.gameId);
    if (game.status !== 'final') { pendingPlayerGames += 1; continue; }
    const actual = actuals.get(key);
    if (!actual) { missingPlayerGameRecord += 1; continue; }
    if (actual.played !== 1 || actual.minutes <= 0) { confirmedDnp += 1; continue; }
    if (actual.tpm === null) { malformedOrMissingTpm += 1; continue; }

    let hasAny = false;
    for (const [k, field] of THRESHOLDS) {
      const prob = entry.item[field];
      if (typeof prob !== 'number' || !Number.isFinite(prob)) continue;
      hasAny = true;
      const pair = [actual.tpm >= k ? 1 : 0, clamp(prob, 0, 1)];
      allPairs.push(pair);
      if (entry.isShortlisted) shortlistedPairs.push(pair);
    }
    if (hasAny) settledPlayerGames += 1;
  }

  for (const entry of frozenByVersion.values()) {
    const vb = getVer(entry.agentVersion);
    const game = games.get(entry.item.gameId);
    if (game.status !== 'final') { vb.pendingPlayerGames += 1; continue; }
    const actual = actuals.get(`${entry.item.gameId}:${entry.item.playerId}`);
    if (!actual) { vb.missingPlayerGameRecord += 1; continue; }
    if (actual.played !== 1 || actual.minutes <= 0) { vb.confirmedDnp += 1; continue; }
    if (actual.tpm === null) { vb.malformedOrMissingTpm += 1; continue; }
    let hasAny = false;
    for (const [k, field] of THRESHOLDS) {
      const prob = entry.item[field];
      if (typeof prob !== 'number' || !Number.isFinite(prob)) continue;
      hasAny = true;
      const pair = [actual.tpm >= k ? 1 : 0, clamp(prob, 0, 1)];
      vb.pairs.push(pair);
      if (entry.isShortlisted) vb.shortlistedPairs.push(pair);
    }
    if (hasAny) {
      vb.settledPlayerGames += 1;
      vb.games.add(entry.item.gameId);
      vb.gameDays.add(entry.scheduledDay);
    }
  }

  // Market comparison (strictly pre-tipoff captured_at & imported_at; SGM kept separate)
  const latestQuotes = new Map();
  for (const q of db.prepare(`
    SELECT ml.id, ml.provider, ml.game_id AS gameId, ml.player_id AS playerId, ml.line,
           ml.over_odds AS overOdds, ml.under_odds AS underOdds,
           ml.captured_at AS capturedAt, ml.imported_at AS importedAt, ml.source_url AS sourceUrl,
           json_extract(ml.payload_json, '$.product') AS product
    FROM market_lines ml
    JOIN games g ON g.id = ml.game_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND ml.market = 'threes' AND ml.scope = 'player'
      AND ml.over_odds IS NOT NULL AND ml.under_odds IS NOT NULL
  `).all(season)) {
    const line = Number(q.line);
    if (!LINE_TO_THRESHOLD.has(line)) continue;
    const fkey = `${q.gameId}:${q.playerId}`;
    if (!frozen.has(fkey)) continue;
    const game = games.get(q.gameId);
    const capMs = parseMs(q.capturedAt);
    const impMs = parseMs(q.importedAt);
    if (!game || game.scheduledMs === null || capMs === null || capMs >= game.scheduledMs || impMs === null || impMs >= game.scheduledMs) continue;
    const overOdds = Number(q.overOdds);
    const underOdds = Number(q.underOdds);
    if (!(overOdds > 1 && underOdds > 1)) continue;
    const product = classifyProduct(q.product, q.sourceUrl);
    const mkey = `${q.provider}:${product}:${q.gameId}:${q.playerId}:${line}`;
    const prev = latestQuotes.get(mkey);
    if (!prev || capMs > prev.capMs || (capMs === prev.capMs && String(q.id) > String(prev.id))) {
      latestQuotes.set(mkey, {...q, line, overOdds, underOdds, product, capMs, impMs});
    }
  }

  const mktStandalone = [];
  const mktUnspecified = [];
  const mktNonSgm = [];
  const mktSgm = [];
  let pendingQuotes = 0;
  let sameCutoffQuotes = 0;
  let postForecastPreTipoffQuotes = 0;
  for (const q of latestQuotes.values()) {
    const fkey = `${q.gameId}:${q.playerId}`;
    const game = games.get(q.gameId);
    if (game.status !== 'final') { pendingQuotes += 1; continue; }
    const actual = actuals.get(fkey);
    if (!actual || actual.played !== 1 || actual.minutes <= 0 || actual.tpm === null) continue;
    const [k, field] = LINE_TO_THRESHOLD.get(q.line);
    const fentry = frozen.get(fkey);
    const fprob = fentry.item[field];
    if (typeof fprob !== 'number' || !Number.isFinite(fprob)) continue;
    if (q.capMs <= fentry.completedMs && q.impMs <= fentry.completedMs) sameCutoffQuotes += 1;
    else postForecastPreTipoffQuotes += 1;
    const fprobC = clamp(fprob, 0, 1);
    const mprob = clamp(powerDevigOver(q.overOdds, q.underOdds), 0, 1);
    const y = actual.tpm >= k ? 1 : 0;
    const rec = {day: fentry.scheduledDay, product: q.product, y, mProb: mprob, fProb: fprobC, mLoss: logLoss(y, mprob), fLoss: logLoss(y, fprobC), overOdds: q.overOdds};
    if (q.product === 'sgm') {
      mktSgm.push(rec);
    } else {
      mktNonSgm.push(rec);
      if (q.product === 'standalone') mktStandalone.push(rec);
      else mktUnspecified.push(rec);
    }
  }

  const byVersion = {};
  for (const ver of [...byVersionAcc.keys()].sort()) {
    const vb = byVersionAcc.get(ver);
    byVersion[ver] = {
      settledPlayerGames: vb.settledPlayerGames,
      pendingPlayerGames: vb.pendingPlayerGames,
      uniqueGames: vb.games.size,
      uniqueGameDays: vb.gameDays.size,
      exclusions: {
        confirmedDnp: vb.confirmedDnp,
        missingPlayerGameRecord: vb.missingPlayerGameRecord,
        malformedOrMissingTpm: vb.malformedOrMissingTpm,
      },
      overall: probMetrics(vb.pairs),
      shortlisted: probMetrics(vb.shortlistedPairs),
    };
  }

  return {
    season,
    completedRuns: parsedRuns.length,
    frozenPlayerGames: frozen.size,
    settledPlayerGames,
    pendingPlayerGames,
    exclusions: {postTipoff, confirmedDnp, missingPlayerGameRecord, malformedOrMissingTpm},
    overall: probMetrics(allPairs),
    byCohort: {all: probMetrics(allPairs), shortlisted: probMetrics(shortlistedPairs)},
    byVersion,
    market: {
      benchmark: 'closing-pre-tipoff-market',
      sameCutoffQuotes,
      postForecastPreTipoffQuotes,
      pendingQuotes,
      standalone: marketMetrics(mktStandalone, true),
      unspecified: marketMetrics(mktUnspecified, false),
      nonSgm: marketMetrics(mktNonSgm, true),
      sgm: marketMetrics(mktSgm, false),
    },
  };
}

function runThreePmEval(db, {sport = 'basketball', competition = 'global', season = '2026/27', now = new Date().toISOString()} = {}) {
  assertGlobalCompetition(competition, 'three-pm-eval');
  return runAgent(db, {
    agentName: 'three-pm-eval',
    agentVersion: '1',
    sport,
    competition,
    season,
    scope: {season, asOf: now},
    now,
    execute: () => ({status: 'completed', shadowOnly: true, asOf: now, ...evaluateFrozenThreePm(db, {season})}),
  });
}

module.exports = {classifyProduct, evaluateFrozenThreePm, runThreePmEval};
