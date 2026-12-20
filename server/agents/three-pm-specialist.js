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
const DEFAULT_PRIOR_MINUTES = 15;
const DEFAULT_RATE_HALF_LIFE = 30;
const DEFAULT_MIN_HALF_LIFE = 4;
const DEFAULT_OPPONENT_PRIOR_GAMES = 10;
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

  const p1Plus = negbinProbAtLeast(expTpm, 1, phi);
  const p2Plus = negbinProbAtLeast(expTpm, 2, phi);
  const p3Plus = negbinProbAtLeast(expTpm, 3, phi);
  const p4Plus = negbinProbAtLeast(expTpm, 4, phi);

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
    p1Plus: round(p1Plus, 6),
    p2Plus: round(p2Plus, 6),
    p3Plus: round(p3Plus, 6),
    p4Plus: round(p4Plus, 6),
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
    l5TpmGames: l5.map(r => r.tpm),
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
  const playerPlayedGameIds = new Map();
  const teamGameChrono = new Map();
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
    const playerTeamKey = `${row.teamId}:${row.playerId}`;
    if (!playerPlayedGameIds.has(playerTeamKey)) playerPlayedGameIds.set(playerTeamKey, new Set());
    playerPlayedGameIds.get(playerTeamKey).add(row.gameId);
    if (!teamGameChrono.has(row.teamId)) teamGameChrono.set(row.teamId, []);
    const teamGames = teamGameChrono.get(row.teamId);
    if (teamGames[teamGames.length - 1] !== row.gameId && !teamGames.includes(row.gameId)) {
      teamGames.push(row.gameId);
    }
    leagueTpa += tpa;
    leagueTpm += tpm;
    leagueMin += minutes;
    const oppTeamId = row.teamId === row.homeTeamId ? row.awayTeamId : row.homeTeamId;
    const key = `${row.gameId}:${oppTeamId}`;
    teamGameAccum.set(key, {oppTeamId, tpa: (teamGameAccum.get(key)?.tpa || 0) + tpa});
  }

  const teamRecentGameIds = new Map();
  for (const [tid, gids] of teamGameChrono.entries()) {
    teamRecentGameIds.set(tid, gids.slice(-RECENT_TEAM_GAME_WINDOW));
  }

  for (const {oppTeamId, tpa} of teamGameAccum.values()) {
    teamAllowedTpa.set(oppTeamId, (teamAllowedTpa.get(oppTeamId) || 0) + tpa);
    teamAllowedGames.set(oppTeamId, (teamAllowedGames.get(oppTeamId) || 0) + 1);
  }

  const leagueGames = teamGameAccum.size;
  return {
    playerHistory,
    playerPlayedGameIds,
    teamRecentGameIds,
    teamAllowedTpa,
    teamAllowedGames,
    leagueTpp: leagueTpa > 0 ? leagueTpm / leagueTpa : 0.355,
    leagueTpaPerMin: leagueMin > 0 ? leagueTpa / leagueMin : 0.14,
    leagueTeamTpaPerGame: leagueGames > 0 ? leagueTpa / leagueGames : 35,
    leagueMinutes: rows.length > 0 ? leagueMin / rows.length : 24,
  };
}

function loadUpcomingGames(db, {season, gameId, asOf, horizonHours}) {
  const end = new Date(Date.parse(asOf) + hours(horizonHours) * 60 * 60 * 1000).toISOString();
  const clauses = [
    "g.sport = 'basketball'", "g.league = 'NBA'", 'g.season = ?', "g.status = 'scheduled'",
    'g.scheduled_at >= ?', 'g.scheduled_at < ?', 'g.updated_at <= ?',
  ];
  const args = [season, asOf, end, asOf];
  if (gameId) { clauses.push('g.id = ?'); args.push(gameId); }
  return db.prepare(`
    SELECT g.id AS gameId, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
           g.scheduled_at AS scheduledAt,
           ht.name AS homeTeamName, at.name AS awayTeamName
    FROM games g
    JOIN canonical_teams ht ON ht.id = g.home_team_id
    JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(...args);
}

const {loadGameInjuryResolver} = require('./three-pm-injury');
const {RECENT_TEAM_GAME_WINDOW, reconcileTeamMinutes} = require('./three-pm-minutes');

function loadLatestRosterByTeam(db, {season, asOf}) {
  const rows = db.prepare(`
    WITH ranked AS (
      SELECT pgl.player_id AS playerId, pgl.team_id AS teamId,
             COALESCE(p.preferred_name, p.display_name) AS playerName,
             ROW_NUMBER() OVER (PARTITION BY pgl.player_id ORDER BY g.scheduled_at DESC, g.id DESC) AS rn
      FROM player_game_lines pgl
      JOIN games g ON g.id = pgl.game_id
      JOIN canonical_players p ON p.id = pgl.player_id
      WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
        AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
        AND pgl.played = 1 AND pgl.minutes > 0
    )
    SELECT playerId, teamId, playerName FROM ranked WHERE rn = 1
    ORDER BY playerName ASC, playerId ASC
  `).all(season, asOf, asOf, asOf);
  const byTeam = new Map();
  for (const row of rows) {
    if (!byTeam.has(row.teamId)) byTeam.set(row.teamId, []);
    byTeam.get(row.teamId).push({playerId: row.playerId, playerName: row.playerName});
  }
  return byTeam;
}

function runThreePmSpecialist(db, {
  sport = 'basketball', competition = 'global', season = '2026/27', gameId = null,
  now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS,
} = {}) {
  assertGlobalCompetition(competition, 'three-pm-specialist');
  const asOf = timestamp(now, 'now');
  const scope = {gameId, asOf, horizonHours: hours(horizonHours), mode: 'odds-free'};
  return runAgent(db, {
    agentName: 'three-pm-specialist',
    agentVersion: '5',
    sport,
    competition,
    season,
    scope,
    now: asOf,
    execute: ({id}) => {
      const games = loadUpcomingGames(db, {season, gameId, asOf, horizonHours});
      if (!games.length) {
        return {
          status: 'skipped',
          reason: 'no-upcoming-games',
          shadowOnly: true,
          oddsFree: true,
          injuryAware: true,
          asOf,
          gamesCount: 0,
          analyzed: 0,
          overCandidatesCount: 0,
          avoidHotStreaksCount: 0,
          injuryExcludedCount: 0,
          projections: [],
          overCandidates: [],
          avoidHotStreaks: [],
          injuryExcluded: [],
        };
      }
      const ctx = loadPriorContext(db, {season, asOf});
      const rosterByTeam = loadLatestRosterByTeam(db, {season, asOf});
      const injuryFor = loadGameInjuryResolver(db, {season, asOf, gameIds: games.map(g => g.gameId)});
      const projections = [];
      const teamMinutesSummary = [];
      const evidenceItems = [];
      const findings = [];

      const oppFactorFor = oppTeamId => {
        if (!oppTeamId || ctx.leagueTeamTpaPerGame <= 0) return 1;
        const allowedSum = ctx.teamAllowedTpa.get(oppTeamId) || 0;
        const allowedGames = ctx.teamAllowedGames.get(oppTeamId) || 0;
        const shrunk = (allowedSum + DEFAULT_OPPONENT_PRIOR_GAMES * ctx.leagueTeamTpaPerGame)
          / (allowedGames + DEFAULT_OPPONENT_PRIOR_GAMES);
        return clamp(shrunk / ctx.leagueTeamTpaPerGame, 0.88, 1.12);
      };

      for (const game of games) {
        const matchup = `${game.awayTeamName} @ ${game.homeTeamName}`;
        const teamPairs = [
          {teamId: game.homeTeamId, teamName: game.homeTeamName, oppTeamId: game.awayTeamId, oppTeamName: game.awayTeamName},
          {teamId: game.awayTeamId, teamName: game.awayTeamName, oppTeamId: game.homeTeamId, oppTeamName: game.homeTeamName},
        ];
        for (const side of teamPairs) {
          const players = rosterByTeam.get(side.teamId) || [];
          const oppFactor = oppFactorFor(side.oppTeamId);
          const teamItems = [];
          const outShooters = [];
          for (const player of players) {
            const hist = ctx.playerHistory.get(player.playerId) || [];
            if (!hist.length) continue;
            const scored = scoreThreePmPlayer(hist, {
              leagueTpp: ctx.leagueTpp,
              leagueTpaPerMin: ctx.leagueTpaPerMin,
              leagueMinutes: ctx.leagueMinutes,
              oppFactor,
              line: 1.5,
            });
            const injury = injuryFor(game.gameId, player.playerId);
            const injuryStatus = injury?.status || null;
            const isOut = injuryStatus === 'out' || injuryStatus === 'doubtful';
            const isQuestionable = injuryStatus === 'questionable';
            const reasonCodes = [...scored.reasonCodes];
            if (isOut) reasonCodes.push('INJURY_OUT');
            else if (isQuestionable) reasonCodes.push('INJURY_QUESTIONABLE');
            const item = {
              gameId: game.gameId,
              scheduledAt: game.scheduledAt,
              matchup,
              playerId: player.playerId,
              playerName: player.playerName,
              teamName: side.teamName,
              teamSource: 'latest-pre-cutoff-game',
              opponentName: side.oppTeamName,
              games: scored.games,
              expectedMinutes: scored.expectedMinutes,
              projectedTpaPerMin: scored.projectedTpaPerMin,
              opponentFactor: scored.opponentFactor,
              expectedTpa: scored.expectedTpa,
              expectedTpp: scored.expectedTpp,
              expectedTpm: scored.expectedTpm,
              p1Plus: scored.p1Plus,
              p2Plus: scored.p2Plus,
              p3Plus: scored.p3Plus,
              p4Plus: scored.p4Plus,
              l5Tpa: scored.l5Tpa,
              l5Tpm: scored.l5Tpm,
              l5Tpp: scored.l5Tpp,
              l5TpmGames: scored.l5TpmGames,
              injuryStatus,
              injuryReport: injury ? {
                reportedStatus: injury.reportedStatus,
                shortComment: injury.shortComment,
                source: injury.source,
                observedAt: injury.observedAt,
              } : null,
              beneficiaryOf: [],
              reasonCodes,
            };
            teamItems.push(item);
          }

          const teamSummary = reconcileTeamMinutes(teamItems, {
            teamId: side.teamId,
            teamRecentGameIds: ctx.teamRecentGameIds.get(side.teamId) || [],
            playerPlayedGameIds: ctx.playerPlayedGameIds,
            phi: DEFAULT_OVERDISPERSION_PHI,
            negbinProbAtLeast,
          });
          teamMinutesSummary.push({gameId: game.gameId, matchup, teamName: side.teamName, ...teamSummary});

          for (const item of teamItems) {
            const rawTpa = item.rawExpectedMinutes * (item.projectedTpaPerMin || 0) * (item.opponentFactor || 1);
            if (item.reasonCodes.includes('INJURY_OUT') && rawTpa >= 3.0) {
              outShooters.push(item.playerName);
            }
          }

          for (const item of teamItems) {
            if (outShooters.length && !item.reasonCodes.includes('INJURY_OUT') && item.expectedTpa >= 2.0) {
              item.beneficiaryOf = [...outShooters];
              item.reasonCodes.push('TEAMMATE_OUT_CONTEXT');
            }
            projections.push(item);
            evidenceItems.push({
              gameId: game.gameId,
              playerId: item.playerId,
              sourceType: 'model',
              sourceName: 'three-pm-specialist-v3',
              observedAt: asOf,
              payload: item,
            });
            const rawTpa = item.rawExpectedMinutes * (item.projectedTpaPerMin || 0) * (item.opponentFactor || 1);
            if (item.reasonCodes.includes('INJURY_OUT') && rawTpa >= 3.0) {
              findings.push({
                gameId: game.gameId,
                playerId: item.playerId,
                findingType: 'three-pm-injury-excluded',
                severity: 'low',
                summary: `${item.playerName} (${side.teamName}): excluded from Over 3PM candidates (${item.injuryReport?.reportedStatus || item.injuryStatus})`,
                recommendation: 'Skip until availability clears.',
              });
            } else if (item.reasonCodes.includes('BUY_LOW_COLD_STREAK') && !item.reasonCodes.includes('INJURY_OUT')) {
              findings.push({
                gameId: game.gameId,
                playerId: item.playerId,
                findingType: 'three-pm-buy-low',
                severity: 'informational',
                summary: `${item.playerName} (${side.teamName}): cold L5 shooting (${round(item.l5Tpp * 100, 1)}%) vs shrunk ${round(item.expectedTpp * 100, 1)}% on ${item.expectedTpa} proj 3PA`,
                recommendation: 'Strong pure-projection buy-low Over 3PM candidate (no odds used).',
              });
            } else if (item.reasonCodes.includes('HOT_STREAK_REGRESSION_RISK') && !item.reasonCodes.includes('INJURY_OUT')) {
              findings.push({
                gameId: game.gameId,
                playerId: item.playerId,
                findingType: 'three-pm-regression-risk',
                severity: 'low',
                summary: `${item.playerName} (${side.teamName}): hot L5 shooting (${round(item.l5Tpp * 100, 1)}%) above shrunk ${round(item.expectedTpp * 100, 1)}%`,
                recommendation: 'Avoid chasing recent hot-streak shooting variance.',
              });
            }
          }
        }
      }

      if (evidenceItems.length) recordAgentEvidence(db, {agentRunId: id, evidence: evidenceItems, now: asOf});
      if (findings.length) recordAgentFindings(db, {agentRunId: id, findings, now: asOf});

      projections.sort((a, b) => (b.expectedTpm ?? 0) - (a.expectedTpm ?? 0));
      const injuryExcluded = projections.filter(a => a.reasonCodes.includes('INJURY_OUT'));
      const overCandidates = projections
        .filter(a => a.expectedTpa >= 3.0 && !a.reasonCodes.includes('INJURY_OUT') && !a.reasonCodes.includes('HOT_STREAK_REGRESSION_RISK'))
        .slice(0, 50);
      const avoidHotStreaks = projections
        .filter(a => !a.reasonCodes.includes('INJURY_OUT') && a.reasonCodes.includes('HOT_STREAK_REGRESSION_RISK'))
        .sort((a, b) => (b.l5Tpp ?? 0) - (a.l5Tpp ?? 0));

      return {
        status: 'completed',
        shadowOnly: true,
        oddsFree: true,
        injuryAware: true,
        rosterSource: 'latest-pre-cutoff-game',
        asOf,
        horizonHours: hours(horizonHours),
        gamesCount: games.length,
        analyzed: projections.length,
        overCandidatesCount: overCandidates.length,
        avoidHotStreaksCount: avoidHotStreaks.length,
        injuryExcludedCount: injuryExcluded.length,
        overCandidates,
        avoidHotStreaks,
        injuryExcluded,
        teamMinutesSummary,
        projections,
      };
    },
  });
}

function formatThreePmReport(row, {sport, season}) {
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

function getThreePmReportByRunId(db, {runId, sport = 'basketball', season = '2026/27'} = {}) {
  const id = String(runId || '').trim();
  if (!id) return null;
  const row = db.prepare(`
    SELECT id, sport, season, status, started_at AS startedAt, completed_at AS completedAt,
           error_message AS errorMessage, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs
    WHERE agent_name = 'three-pm-specialist' AND id = ? AND sport = ? AND season = ?
    LIMIT 1
  `).get(id, sport, season);
  return row ? formatThreePmReport(row, {sport, season}) : null;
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
  return formatThreePmReport(row, {sport, season});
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
  getThreePmReportByRunId,
  negbinProbAtLeast,
  poissonProbAtLeast,
  powerDevigOver,
  runThreePmSpecialist,
  scoreThreePmPlayer,
  shrinkThreePointPct,
};
