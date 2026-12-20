#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentEvidence, recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_HORIZON_HOURS = 24;
const MAX_HORIZON_HOURS = 72;
const DEFAULT_PRIOR_ATTEMPTS = 250;
const DEFAULT_PRIOR_MINUTES = 180;
const DEFAULT_RATE_HALF_LIFE = 12;
const DEFAULT_MIN_HALF_LIFE = 10;
const DEFAULT_OPPONENT_PRIOR_GAMES = 20;
const DEFAULT_OVERDISPERSION_PHI = 0.12;
const DEFAULT_MIN_EV = 0;

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function round(value, digits = 4) {
  return value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Math.round(value * (10 ** digits)) / (10 ** digits);
}

function timestamp(value, field) {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return result.toISOString();
}

function hours(value) {
  const result = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(result) || result <= 0 || result > MAX_HORIZON_HOURS) {
    throw new Error(`hours must be between 1 and ${MAX_HORIZON_HOURS}`);
  }
  return result;
}

function poissonProbAtLeast(mean, k) {
  if (k <= 0) return 1;
  if (mean <= 0) return 0;
  let term = Math.exp(-mean);
  let cdf = term;
  for (let i = 1; i < k; i++) {
    term *= mean / i;
    cdf += term;
  }
  return clamp(1 - cdf, 0, 1);
}

function negbinProbAtLeast(mean, k, phi = DEFAULT_OVERDISPERSION_PHI) {
  if (k <= 0) return 1;
  if (mean <= 0) return 0;
  if (phi <= 1e-9) return poissonProbAtLeast(mean, k);
  const r = 1 / phi;
  const pSucc = r / (r + mean);
  const pFail = 1 - pSucc;
  let term = Math.exp(r * Math.log(pSucc));
  let cdf = term;
  for (let i = 1; i < k; i++) {
    term *= ((r + i - 1) / i) * pFail;
    cdf += term;
  }
  return clamp(1 - cdf, 0, 1);
}

function shrinkThreePointPct(priorTpm, priorTpa, leagueTpp, priorAttempts = DEFAULT_PRIOR_ATTEMPTS) {
  const base = clamp(leagueTpp, 0.05, 0.65);
  const alpha0 = priorAttempts * base;
  const beta0 = priorAttempts * (1 - base);
  return clamp((Math.max(0, priorTpm) + alpha0) / (Math.max(0, priorTpa) + alpha0 + beta0), 0.05, 0.65);
}

function weightedRate(history, numKey, denKey, halfLife, leagueRate, priorDen) {
  let wNum = 0;
  let wDen = 0;
  const decay = Math.log(2) / Math.max(1, halfLife);
  for (let idx = 0; idx < history.length; idx++) {
    const row = history[history.length - 1 - idx];
    const weight = Math.exp(-decay * idx);
    wNum += weight * row[numKey];
    wDen += weight * row[denKey];
  }
  return (wNum + priorDen * leagueRate) / (wDen + priorDen);
}

function weightedMean(history, key, halfLife, fallback) {
  if (!history.length) return fallback;
  let totalW = 0;
  let totalV = 0;
  const decay = Math.log(2) / Math.max(1, halfLife);
  for (let idx = 0; idx < history.length; idx++) {
    const row = history[history.length - 1 - idx];
    const weight = Math.exp(-decay * idx);
    totalW += weight;
    totalV += weight * row[key];
  }
  return totalW > 0 ? totalV / totalW : fallback;
}

function powerDevigOver(overOdds, underOdds) {
  if (!(overOdds > 1 && underOdds > 1)) return null;
  const q1 = 1 / overOdds;
  const q2 = 1 / underOdds;
  // Solve q1^k + q2^k = 1 by bisection on k in [0.5, 4].
  let lo = 0.5;
  let hi = 4.0;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const sum = (q1 ** mid) + (q2 ** mid);
    if (sum > 1) lo = mid;
    else hi = mid;
  }
  return clamp(q1 ** ((lo + hi) / 2), 0, 1);
}

function scoreThreePmPlayer(history, {
  leagueTpp = 0.355,
  leagueTpaPerMin = 0.14,
  leagueMinutes = 24,
  oppFactor = 1,
  line = 1.5,
  overOdds = null,
  underOdds = null,
  priorAttempts = DEFAULT_PRIOR_ATTEMPTS,
  priorMinutes = DEFAULT_PRIOR_MINUTES,
  phi = DEFAULT_OVERDISPERSION_PHI,
} = {}) {
  const games = history.length;
  const expMinutes = games ? weightedMean(history, 'minutes', DEFAULT_MIN_HALF_LIFE, leagueMinutes) : leagueMinutes;
  const tpaPerMin = weightedRate(history, 'tpa', 'minutes', DEFAULT_RATE_HALF_LIFE, leagueTpaPerMin, priorMinutes);
  const clampedOpp = clamp(oppFactor, 0.88, 1.12);
  const expTpa = Math.max(0, expMinutes * tpaPerMin * clampedOpp);
  const totalTpa = history.reduce((sum, r) => sum + r.tpa, 0);
  const totalTpm = history.reduce((sum, r) => sum + r.tpm, 0);
  const expTpp = shrinkThreePointPct(totalTpm, totalTpa, leagueTpp, priorAttempts);
  const expTpm = expTpa * expTpp;
  const threshold = Math.floor(line) + 1;
  const isIntegerLine = Number.isInteger(Number(line));
  const overProbability = negbinProbAtLeast(expTpm, threshold, phi);
  const pushProbability = isIntegerLine && Number(line) >= 0
    ? clamp(negbinProbAtLeast(expTpm, Number(line), phi) - overProbability, 0, 1)
    : 0;
  const underProbability = clamp(1 - overProbability - pushProbability, 0, 1);
  const nonPushMass = overProbability + underProbability;
  const conditionalOverProbability = nonPushMass > 0 ? overProbability / nonPushMass : 0;
  const marketOverProbability = powerDevigOver(overOdds, underOdds);
  const overEdge = marketOverProbability === null ? null : conditionalOverProbability - marketOverProbability;
  const overEv = overOdds > 1 ? (overProbability * (overOdds - 1)) - underProbability : null;

  const reasonCodes = [];
  if (games < 10) reasonCodes.push('LOW_SAMPLE_SIZE');
  const l5 = history.slice(-5);
  const l5Tpa = l5.reduce((sum, r) => sum + r.tpa, 0);
  const l5Tpm = l5.reduce((sum, r) => sum + r.tpm, 0);
  const l5Tpp = l5Tpa >= 10 ? l5Tpm / l5Tpa : null;
  if (l5Tpp !== null) {
    if (l5Tpp <= expTpp - 0.10 && expTpa >= 3.5) reasonCodes.push('BUY_LOW_COLD_STREAK');
    else if (l5Tpp >= expTpp + 0.12) reasonCodes.push('HOT_STREAK_REGRESSION_RISK');
  }
  if (l5.length && games >= 8) {
    const l5AvgTpa = l5Tpa / l5.length;
    const seasonAvgTpa = totalTpa / games;
    if (seasonAvgTpa > 0 && l5AvgTpa >= seasonAvgTpa * 1.15 && l5AvgTpa >= 4) {
      reasonCodes.push('VOLUME_SURGE');
    }
  }
  if (clampedOpp >= 1.03) reasonCodes.push('OPPONENT_3PA_ALLOWANCE');
  if (expTpa < 2) reasonCodes.push('LOW_VOLUME');

  return {
    games,
    expectedMinutes: round(expMinutes, 2),
    projectedTpaPerMin: round(tpaPerMin, 4),
    opponentFactor: round(clampedOpp, 4),
    expectedTpa: round(expTpa, 3),
    expectedTpp: round(expTpp, 4),
    expectedTpm: round(expTpm, 3),
    line: Number(line),
    threshold,
    overProbability: round(overProbability, 6),
    underProbability: round(underProbability, 6),
    pushProbability: round(pushProbability, 6),
    marketOverProbability: round(marketOverProbability, 6),
    overEdge: round(overEdge, 6),
    overExpectedValue: round(overEv, 6),
    l5Tpa: round(l5Tpa, 1),
    l5Tpm: round(l5Tpm, 1),
    l5Tpp: round(l5Tpp, 4),
    reasonCodes,
  };
}

function loadPriorContext(db, {season, asOf}) {
  const rows = db.prepare(`
    SELECT g.id AS gameId, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
           pgl.player_id AS playerId, pgl.team_id AS teamId, pgl.minutes AS minutes,
           CAST(json_extract(pgl.counts_json, '$.tpa') AS REAL) AS tpa,
           CAST(json_extract(pgl.counts_json, '$.tpm') AS REAL) AS tpm
    FROM player_game_lines pgl
    JOIN games g ON g.id = pgl.game_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
      AND pgl.played = 1 AND pgl.minutes > 0
      AND json_extract(pgl.counts_json, '$.tpa') IS NOT NULL
      AND json_extract(pgl.counts_json, '$.tpm') IS NOT NULL
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(season, asOf, asOf, asOf);

  const playerHistory = new Map();
  const teamAllowedTpa = new Map();
  const teamAllowedGames = new Map();
  const teamGameAccum = new Map();
  let leagueTpa = 0;
  let leagueTpm = 0;
  let leagueMin = 0;

  for (const row of rows) {
    const minutes = Number(row.minutes);
    const tpa = Number(row.tpa);
    const tpm = Number(row.tpm);
    if (!(Number.isFinite(minutes) && minutes > 0 && Number.isFinite(tpa) && tpa >= 0 && Number.isFinite(tpm) && tpm >= 0)) continue;
    if (!playerHistory.has(row.playerId)) playerHistory.set(row.playerId, []);
    playerHistory.get(row.playerId).push({minutes, tpa, tpm});
    leagueTpa += tpa;
    leagueTpm += tpm;
    leagueMin += minutes;
    const oppTeamId = row.teamId === row.homeTeamId ? row.awayTeamId : row.homeTeamId;
    const key = `${row.gameId}:${oppTeamId}`;
    teamGameAccum.set(key, {oppTeamId, tpa: (teamGameAccum.get(key)?.tpa || 0) + tpa});
  }

  for (const {oppTeamId, tpa} of teamGameAccum.values()) {
    teamAllowedTpa.set(oppTeamId, (teamAllowedTpa.get(oppTeamId) || 0) + tpa);
    teamAllowedGames.set(oppTeamId, (teamAllowedGames.get(oppTeamId) || 0) + 1);
  }

  const leagueGames = teamGameAccum.size;
  return {
    playerHistory,
    teamAllowedTpa,
    teamAllowedGames,
    leagueTpp: leagueTpa > 0 ? leagueTpm / leagueTpa : 0.355,
    leagueTpaPerMin: leagueMin > 0 ? leagueTpa / leagueMin : 0.14,
    leagueTeamTpaPerGame: leagueGames > 0 ? leagueTpa / leagueGames : 35,
    leagueMinutes: rows.length > 0 ? leagueMin / rows.length : 24,
  };
}

function loadUpcomingThreesLines(db, {season, gameId, asOf, horizonHours}) {
  const end = new Date(Date.parse(asOf) + hours(horizonHours) * 60 * 60 * 1000).toISOString();
  const clauses = [
    "g.sport = 'basketball'", "g.league = 'NBA'", 'g.season = ?', "g.status = 'scheduled'",
    'g.scheduled_at >= ?', 'g.scheduled_at < ?',
    "ml.market = 'threes'", "ml.scope = 'player'",
    'ml.over_odds IS NOT NULL', 'ml.under_odds IS NOT NULL',
    'ml.captured_at <= ?', 'ml.captured_at < g.scheduled_at',
  ];
  const args = [season, asOf, end, asOf];
  if (gameId) { clauses.push('g.id = ?'); args.push(gameId); }
  return db.prepare(`
    WITH ranked AS (
      SELECT ml.game_id AS gameId, ml.player_id AS playerId, ml.line AS line,
             ml.over_odds AS overOdds, ml.under_odds AS underOdds,
             ml.captured_at AS capturedAt, ml.provider AS provider,
             g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
             g.scheduled_at AS scheduledAt,
             COALESCE(p.preferred_name, p.display_name) AS playerName,
             ROW_NUMBER() OVER (PARTITION BY ml.game_id, ml.player_id, ml.line ORDER BY ml.captured_at DESC, ml.id DESC) AS rn
      FROM market_lines ml
      JOIN games g ON g.id = ml.game_id
      JOIN canonical_players p ON p.id = ml.player_id
      WHERE ${clauses.join(' AND ')}
    )
    SELECT gameId, playerId, playerName, homeTeamId, awayTeamId, scheduledAt, line, overOdds, underOdds, capturedAt, provider
    FROM ranked WHERE rn = 1
    ORDER BY scheduledAt ASC, playerName ASC, line ASC
  `).all(...args);
}

function resolvePlayerTeamId(db, {gameId, playerId, homeTeamId, awayTeamId, season, asOf}) {
  const row = db.prepare(`
    SELECT pgl.team_id AS teamId FROM player_game_lines pgl
    JOIN games g ON g.id = pgl.game_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
      AND pgl.player_id = ? AND pgl.game_id != ?
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT 1
  `).get(season, asOf, asOf, asOf, playerId, gameId);
  if (row?.teamId === homeTeamId) return homeTeamId;
  if (row?.teamId === awayTeamId) return awayTeamId;
  return null;
}

function runThreePmSpecialist(db, {
  sport = 'basketball', competition = 'global', season = '2026/27', gameId = null,
  now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS, minEv = DEFAULT_MIN_EV,
} = {}) {
  assertGlobalCompetition(competition, 'three-pm-specialist');
  const asOf = timestamp(now, 'now');
  const scope = {gameId, asOf, horizonHours: hours(horizonHours), minEv: Number(minEv)};
  return runAgent(db, {
    agentName: 'three-pm-specialist',
    agentVersion: '1',
    sport,
    competition,
    season,
    scope,
    now: asOf,
    execute: ({id}) => {
      const lines = loadUpcomingThreesLines(db, {season, gameId, asOf, horizonHours});
      if (!lines.length) {
        return {
          status: 'skipped',
          reason: 'no-upcoming-threes-lines',
          shadowOnly: true,
          asOf,
          analyzed: 0,
          overCandidates: [],
          avoidHotStreaks: [],
        };
      }
      const ctx = loadPriorContext(db, {season, asOf});
      const assessments = [];
      const evidenceItems = [];
      const findings = [];

      for (const row of lines) {
        const hist = ctx.playerHistory.get(row.playerId) || [];
        const teamId = resolvePlayerTeamId(db, {...row, season, asOf});
        const oppTeamId = teamId === row.homeTeamId ? row.awayTeamId : teamId === row.awayTeamId ? row.homeTeamId : null;
        let oppFactor = 1;
        if (oppTeamId && ctx.leagueTeamTpaPerGame > 0) {
          const allowedSum = ctx.teamAllowedTpa.get(oppTeamId) || 0;
          const allowedGames = ctx.teamAllowedGames.get(oppTeamId) || 0;
          const shrunk = (allowedSum + DEFAULT_OPPONENT_PRIOR_GAMES * ctx.leagueTeamTpaPerGame)
            / (allowedGames + DEFAULT_OPPONENT_PRIOR_GAMES);
          oppFactor = clamp(shrunk / ctx.leagueTeamTpaPerGame, 0.88, 1.12);
        }
        const scored = scoreThreePmPlayer(hist, {
          leagueTpp: ctx.leagueTpp,
          leagueTpaPerMin: ctx.leagueTpaPerMin,
          leagueMinutes: ctx.leagueMinutes,
          oppFactor,
          line: row.line,
          overOdds: row.overOdds,
          underOdds: row.underOdds,
        });
        const item = {
          gameId: row.gameId,
          scheduledAt: row.scheduledAt,
          playerId: row.playerId,
          playerName: row.playerName,
          provider: row.provider,
          capturedAt: row.capturedAt,
          overOdds: row.overOdds,
          underOdds: row.underOdds,
          ...scored,
        };
        assessments.push(item);

        evidenceItems.push({
          sport,
          season,
          gameId: row.gameId,
          playerId: row.playerId,
          sourceType: 'model',
          sourceName: 'three-pm-specialist-v1',
          observedAt: asOf,
          freshnessSeconds: 0,
          payload: item,
        });

        if (item.reasonCodes.includes('BUY_LOW_COLD_STREAK') && item.overExpectedValue !== null && item.overExpectedValue > minEv) {
          findings.push({
            gameId: row.gameId,
            playerId: row.playerId,
            findingType: 'three-pm-buy-low',
            severity: 'informational',
            summary: `${row.playerName} Over ${row.line} 3PM: cold L5 shooting (${round(item.l5Tpp * 100, 1)}%) vs shrunk ${round(item.expectedTpp * 100, 1)}% on ${item.expectedTpa} proj 3PA`,
            recommendation: 'Review as a buy-low Over 3PM candidate (shadow only).',
          });
        } else if (item.reasonCodes.includes('HOT_STREAK_REGRESSION_RISK')) {
          findings.push({
            gameId: row.gameId,
            playerId: row.playerId,
            findingType: 'three-pm-regression-risk',
            severity: 'low',
            summary: `${row.playerName} Over ${row.line} 3PM: hot L5 shooting (${round(item.l5Tpp * 100, 1)}%) above shrunk ${round(item.expectedTpp * 100, 1)}%`,
            recommendation: 'Avoid chasing Over 3PM on recent shooting variance alone.',
          });
        }
      }

      if (evidenceItems.length) recordAgentEvidence(db, {agentRunId: id, evidence: evidenceItems, now: asOf});
      if (findings.length) recordAgentFindings(db, {agentRunId: id, findings, now: asOf});

      const overCandidates = assessments
        .filter(a => a.overExpectedValue !== null && a.overExpectedValue > minEv && !a.reasonCodes.includes('HOT_STREAK_REGRESSION_RISK'))
        .sort((a, b) => (b.overExpectedValue ?? -99) - (a.overExpectedValue ?? -99));
      const avoidHotStreaks = assessments
        .filter(a => a.reasonCodes.includes('HOT_STREAK_REGRESSION_RISK'))
        .sort((a, b) => (b.l5Tpp ?? 0) - (a.l5Tpp ?? 0));

      return {
        status: 'completed',
        shadowOnly: true,
        asOf,
        horizonHours: hours(horizonHours),
        analyzed: assessments.length,
        overCandidatesCount: overCandidates.length,
        avoidHotStreaksCount: avoidHotStreaks.length,
        overCandidates,
        avoidHotStreaks,
      };
    },
  });
}

function getLatestThreePmReport(db, {sport = 'basketball', season = '2026/27'} = {}) {
  const row = db.prepare(`
    SELECT id, sport, season, status, started_at AS startedAt, completed_at AS completedAt,
           error_message AS errorMessage, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs
    WHERE agent_name = 'three-pm-specialist' AND sport = ? AND season = ?
    ORDER BY started_at DESC, id DESC
    LIMIT 1
  `).get(sport, season);
  if (!row) {
    return {
      sport,
      season,
      shadowOnly: true,
      hasRun: false,
      status: 'never-run',
      runId: null,
      startedAt: null,
      completedAt: null,
      result: {
        status: 'never-run',
        shadowOnly: true,
        analyzed: 0,
        overCandidatesCount: 0,
        avoidHotStreaksCount: 0,
        overCandidates: [],
        avoidHotStreaks: [],
      },
    };
  }
  return {
    sport: row.sport,
    season: row.season,
    shadowOnly: true,
    hasRun: true,
    status: row.status,
    runId: row.id,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    errorMessage: row.errorMessage || null,
    scope: parseJson(row.scopeJson, {}),
    result: parseJson(row.resultJson, {}),
  };
}

function main() {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  const db = openDb(process.env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = readSport(db, 'basketball').meta.season || '2026/27';
    const result = runThreePmSpecialist(db, {season});
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`3PM specialist failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {
  getLatestThreePmReport,
  negbinProbAtLeast,
  poissonProbAtLeast,
  powerDevigOver,
  runThreePmSpecialist,
  scoreThreePmPlayer,
  shrinkThreePointPct,
};
