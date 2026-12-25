#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentEvidence, recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');
const {loadSpecialistAvailabilityResolver} = require('../nba-specialist-availability');
const {loadLatestRosterByTeam} = require('../nba-specialist-roster');
const {RECENT_TEAM_GAME_WINDOW, reconcileTeamMinutes} = require('../nba-specialist-minutes');
const {finite, parseCounts} = require('../nba-specialist-history');
const {resolveStatSpec, listSupportedStats, extractStatValue} = require('./basketball-stat-specs');
const {scoreStatPlayer} = require('./basketball-stat-model');

const AGENT_VERSION = '1';
const DEFAULT_HORIZON_HOURS = 24;
const MAX_HORIZON_HOURS = 72;

function timestamp(value, field) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return parsed.toISOString();
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function round(value, digits = 3) {
  if (!Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function loadUpcomingGames(db, {season, asOf, horizonHours = DEFAULT_HORIZON_HOURS, gameId = null}) {
  const end = new Date(Date.parse(asOf) + Number(horizonHours) * 60 * 60 * 1000).toISOString();
  const clauses = [
    "g.sport = 'basketball'", "g.league = 'NBA'", 'g.season = ?', "g.status = 'scheduled'",
    'g.scheduled_at >= ?', 'g.scheduled_at < ?', 'g.updated_at <= ?',
  ];
  const args = [season, asOf, end, asOf];
  if (gameId) { clauses.push('g.id = ?'); args.push(gameId); }
  return db.prepare(`
    SELECT g.id AS gameId, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
           g.scheduled_at AS scheduledAt, ht.name AS homeTeamName, at.name AS awayTeamName
    FROM games g
    JOIN canonical_teams ht ON ht.id = g.home_team_id
    JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(...args);
}

function loadHistoricalRows(db, {season, asOf}) {
  return db.prepare(`
    SELECT g.id AS gameId, g.scheduled_at AS scheduledAt, g.home_team_id AS homeTeamId,
           g.away_team_id AS awayTeamId, pgl.player_id AS playerId, pgl.team_id AS teamId,
           pgl.minutes, pgl.points, pgl.started, pgl.counts_json AS countsJson
    FROM player_game_lines pgl
    JOIN games g ON g.id = pgl.game_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
      AND COALESCE(pgl.played, 1) = 1 AND pgl.minutes > 0
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(season, asOf, asOf, asOf);
}

function buildContext(db, spec, {season, asOf, horizonHours, gameId}) {
  const games = loadUpcomingGames(db, {season, asOf, horizonHours, gameId});
  const rows = loadHistoricalRows(db, {season, asOf});
  const playerHistory = new Map();
  const playerMissing = new Map();
  const playerPlayedGameIds = new Map();
  const teamGames = new Map();
  const gameById = new Map();
  const teamGameCoverage = new Map();
  let leagueStat = 0;
  let leagueMinutes = 0;
  let validRows = 0;

  for (const row of rows) {
    const minutes = finite(row.minutes);
    if (!(minutes > 0)) continue;
    gameById.set(row.gameId, row);
    if (!teamGames.has(row.teamId)) teamGames.set(row.teamId, []);
    if (!teamGames.get(row.teamId).includes(row.gameId)) teamGames.get(row.teamId).push(row.gameId);
    const playKey = `${row.teamId}:${row.playerId}`;
    if (!playerPlayedGameIds.has(playKey)) playerPlayedGameIds.set(playKey, new Set());
    playerPlayedGameIds.get(playKey).add(row.gameId);

    const covKey = `${row.teamId}:${row.gameId}`;
    if (!teamGameCoverage.has(covKey)) {
      teamGameCoverage.set(covKey, {teamId: row.teamId, gameId: row.gameId, playedRows: 0, validRows: 0, total: 0});
    }
    const cov = teamGameCoverage.get(covKey);
    cov.playedRows += 1;

    const counts = parseCounts(row.countsJson);
    const value = extractStatValue(counts, spec, row);
    if (!playerHistory.has(row.playerId)) playerHistory.set(row.playerId, []);
    if (!playerMissing.has(row.playerId)) playerMissing.set(row.playerId, 0);
    if (value === null) {
      playerMissing.set(row.playerId, playerMissing.get(row.playerId) + 1);
      continue;
    }
    cov.validRows += 1;
    cov.total += value;
    validRows += 1;
    leagueStat += value;
    leagueMinutes += minutes;
    playerHistory.get(row.playerId).push({
      gameId: row.gameId,
      scheduledAt: row.scheduledAt,
      minutes,
      value,
      started: row.started === 1,
      home: row.teamId === row.homeTeamId,
      teamId: row.teamId,
    });
  }

  // Opponent-allowed factors use only complete team-games (no missing values
  // treated as zero). For steals/turnovers, we track what opponents committed
  // against this defense; for rebounds/assists/blocks, what opponents allowed.
  const opponentTotals = new Map();
  const opponentCounts = new Map();
  let completeTeamGames = 0;
  let completeStatSum = 0;
  for (const cov of teamGameCoverage.values()) {
    if (!cov.playedRows || cov.validRows !== cov.playedRows) continue;
    completeTeamGames += 1;
    completeStatSum += cov.total;
    const game = gameById.get(cov.gameId);
    if (!game) continue;
    const opponentTeamId = cov.teamId === game.homeTeamId ? game.awayTeamId : game.homeTeamId;
    opponentTotals.set(opponentTeamId, (opponentTotals.get(opponentTeamId) || 0) + cov.total);
    opponentCounts.set(opponentTeamId, (opponentCounts.get(opponentTeamId) || 0) + 1);
  }

  const leagueRate = leagueMinutes > 0 ? leagueStat / leagueMinutes : spec.fallbackLeagueRate;
  const leaguePerGame = completeTeamGames > 0 ? completeStatSum / completeTeamGames : spec.fallbackLeagueRate * 240;

  const teamIds = [...new Set(games.flatMap(g => [g.homeTeamId, g.awayTeamId]))];
  const rosterByTeam = loadLatestRosterByTeam(db, {season, asOf, teamIds});
  const resolveAvailability = loadSpecialistAvailabilityResolver(db, {
    gameIds: games.map(g => g.gameId),
    season,
    asOf,
  });

  const playerNames = new Map();
  for (const row of db.prepare('SELECT id, COALESCE(preferred_name, display_name) AS name FROM canonical_players').all()) {
    playerNames.set(row.id, row.name);
  }

  function opponentFactorFor(opponentTeamId) {
    const gamesPlayed = opponentCounts.get(opponentTeamId) || 0;
    const total = opponentTotals.get(opponentTeamId) || 0;
    const prior = spec.opponentPriorGames;
    if (!(leaguePerGame > 0) || gamesPlayed === 0) return 1;
    const shrunk = (total + prior * leaguePerGame) / (gamesPlayed + prior);
    return clamp(shrunk / leaguePerGame, 0.85, 1.15);
  }

  function recentTeamGameIds(teamId) {
    return (teamGames.get(teamId) || []).slice(-RECENT_TEAM_GAME_WINDOW);
  }

  return {
    games,
    leagueRate,
    validRows,
    completeTeamGames,
    rosterByTeam,
    resolveAvailability,
    playerHistory,
    playerMissing,
    playerPlayedGameIds,
    playerNames,
    opponentFactorFor,
    recentTeamGameIds,
  };
}

function runBasketballStatSpecialist(db, {
  stat,
  sport = 'basketball',
  competition = 'global',
  season = '2026/27',
  gameId = null,
  now = new Date().toISOString(),
  horizonHours = DEFAULT_HORIZON_HOURS,
} = {}) {
  const spec = resolveStatSpec(stat);
  assertGlobalCompetition(competition, spec.agentName);
  const asOf = timestamp(now, 'now');
  const horizon = Number(horizonHours);
  if (!Number.isFinite(horizon) || horizon <= 0 || horizon > MAX_HORIZON_HOURS) {
    throw new Error(`horizonHours must be between 1 and ${MAX_HORIZON_HOURS}`);
  }

  return runAgent(db, {
    agentName: spec.agentName,
    agentVersion: AGENT_VERSION,
    sport,
    competition,
    season,
    scope: {stat: spec.key, gameId, asOf, horizonHours: horizon, mode: 'shadow', oddsFree: true},
    now: asOf,
    execute: ({id}) => {
      const ctx = buildContext(db, spec, {season, asOf, horizonHours: horizon, gameId});
      if (!ctx.games.length) {
        return {
          status: 'skipped',
          reason: 'no-upcoming-games',
          stat: spec.key,
          label: spec.label,
          shadowOnly: true,
          oddsFree: true,
          asOf,
          analyzed: 0,
          projections: [],
          shortlist: [],
          excluded: [],
        };
      }

      const projections = [];
      const teamReconciliations = [];
      const shortlistKey = `p${spec.shortlistThreshold}Plus`;

      for (const game of ctx.games) {
        const matchup = `${game.awayTeamName} @ ${game.homeTeamName}`;
        for (const side of [
          {teamId: game.homeTeamId, teamName: game.homeTeamName, opponentTeamId: game.awayTeamId, opponentName: game.awayTeamName},
          {teamId: game.awayTeamId, teamName: game.awayTeamName, opponentTeamId: game.homeTeamId, opponentName: game.homeTeamName},
        ]) {
          const rawRoster = ctx.rosterByTeam.get(side.teamId) || [];
          const seenRosterIds = new Set();
          const roster = rawRoster.filter(entry => {
            if (!entry?.playerId || seenRosterIds.has(entry.playerId)) return false;
            seenRosterIds.add(entry.playerId);
            return true;
          });
          const opponentFactor = ctx.opponentFactorFor(side.opponentTeamId);
          const teamItems = roster.map(rosterEntry => {
            const playerId = rosterEntry.playerId;
            const history = ctx.playerHistory.get(playerId) || [];
            const missing = ctx.playerMissing.get(playerId) || 0;
            const avail = ctx.resolveAvailability(game.gameId, playerId);
            const scored = scoreStatPlayer(history, spec, {
              leagueRate: ctx.leagueRate,
              opponentFactor,
              missingGames: missing,
            });
            const codes = [...scored.reasonCodes];
            if (avail?.status === 'out') codes.push('INJURY_OUT');
            else if (avail?.status === 'questionable') codes.push('INJURY_QUESTIONABLE');
            return {
              gameId: game.gameId,
              scheduledAt: game.scheduledAt,
              matchup,
              teamId: side.teamId,
              teamName: side.teamName,
              opponentTeamId: side.opponentTeamId,
              opponentName: side.opponentName,
              playerId,
              playerName: rosterEntry.playerName || ctx.playerNames.get(playerId) || playerId,
              position: rosterEntry.position || null,
              stat: spec.key,
              injuryStatus: avail?.status || null,
              injuryObservedAt: avail?.observedAt || null,
              ...scored,
              reasonCodes: [...new Set(codes)],
              _history: history,
              _missing: missing,
              _opponentFactor: opponentFactor,
            };
          });

          const reconciled = reconcileTeamMinutes(teamItems, {
            teamId: side.teamId,
            teamRecentGameIds: ctx.recentTeamGameIds(side.teamId),
            playerPlayedGameIds: ctx.playerPlayedGameIds,
            onReconcile: (item, minutes) => {
              if (item.reasonCodes.includes('INJURY_OUT')) {
                item.expectedMinutes = 0;
                item.expectedValue = 0;
                item.probabilities = Object.fromEntries(spec.thresholds.map(t => [`p${t}Plus`, 0]));
                return;
              }
              const rescore = scoreStatPlayer(item._history, spec, {
                leagueRate: ctx.leagueRate,
                opponentFactor: item._opponentFactor,
                expectedMinutes: minutes,
                baseMinutes: item.conditionalMinutes,
                missingGames: item._missing,
              });
              const extraCodes = item.reasonCodes.filter(c => c === 'INJURY_QUESTIONABLE' || c === 'INJURY_OUT');
              Object.assign(item, rescore, {reasonCodes: [...new Set([...rescore.reasonCodes, ...extraCodes])]});
            },
          });

          teamReconciliations.push({
            gameId: game.gameId,
            teamId: side.teamId,
            teamName: side.teamName,
            ...reconciled,
          });

          for (const item of teamItems) {
            delete item._history;
            delete item._missing;
            delete item._opponentFactor;
            projections.push(item);
          }
        }
      }

      const seenProjectionKeys = new Set();
      const dedupedProjections = [];
      for (const item of projections) {
        const key = `${item.gameId}:${item.teamId}:${item.playerId}`;
        if (seenProjectionKeys.has(key)) continue;
        seenProjectionKeys.add(key);
        dedupedProjections.push(item);
      }

      const excluded = dedupedProjections.filter(p => p.reasonCodes.includes('INJURY_OUT'));
      const active = dedupedProjections.filter(p => !p.reasonCodes.includes('INJURY_OUT'));
      const shortlist = active
        .filter(p => p.expectedMinutes >= 15 && p.games >= spec.lowSampleThreshold
          && (p.probabilities?.[shortlistKey] ?? 0) >= spec.shortlistMinProb)
        .sort((a, b) => (b.probabilities?.[shortlistKey] ?? 0) - (a.probabilities?.[shortlistKey] ?? 0))
        .slice(0, 50);

      recordAgentEvidence(db, {
        agentRunId: id,
        now: asOf,
        evidence: [{
          sourceType: 'model',
          sourceName: `${spec.agentName}-v${AGENT_VERSION}`,
          observedAt: asOf,
          payload: {
            stat: spec.key,
            games: ctx.games.length,
            leagueRatePerMinute: round(ctx.leagueRate, 5),
            validHistoryRows: ctx.validRows,
            completeTeamGames: ctx.completeTeamGames,
            reconciledTeams: teamReconciliations.length,
            dataCutoff: asOf,
          },
        }],
      });

      if (shortlist.length) {
        recordAgentFindings(db, {
          agentRunId: id,
          now: asOf,
          findings: shortlist.slice(0, 15).map(item => ({
            gameId: item.gameId,
            playerId: item.playerId,
            findingType: `${spec.key}-shortlist`,
            severity: 'informational',
            summary: `${item.playerName} projected for ${item.expectedValue} ${spec.label.toLowerCase()} in ${item.expectedMinutes} min (${Math.round((item.probabilities[shortlistKey] || 0) * 100)}% for ${spec.shortlistThreshold}+)`,
            recommendation: 'Shadow-only projection; wait for 30+ game days of pregame evaluation before trusting.',
          })),
        });
      }

      return {
        status: 'completed',
        stat: spec.key,
        label: spec.label,
        shortLabel: spec.shortLabel,
        agentName: spec.agentName,
        agentVersion: AGENT_VERSION,
        shadowOnly: true,
        oddsFree: true,
        asOf,
        horizonHours: horizon,
        rosterSource: 'latest-pre-cutoff-game',
        coverage: {
          games: ctx.games.length,
          validHistoryRows: ctx.validRows,
          completeTeamGames: ctx.completeTeamGames,
          leagueRatePerMinute: round(ctx.leagueRate, 5),
        },
        analyzed: dedupedProjections.length,
        shortlistThreshold: spec.shortlistThreshold,
        shortlistMinProb: spec.shortlistMinProb,
        shortlist,
        excluded,
        teamReconciliations,
        projections: dedupedProjections,
      };
    },
  });
}

function formatRun(run) {
  if (!run) return null;
  const result = parseJson(run.result_json, {});
  return {
    runId: run.id,
    agentName: run.agent_name,
    agentVersion: run.agent_version,
    status: run.status,
    sport: run.sport,
    season: run.season,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    ...result,
  };
}

function getLatestBasketballStatReport(db, {stat, sport = 'basketball', season = '2026/27'} = {}) {
  const spec = resolveStatSpec(stat);
  const run = db.prepare(`
    SELECT * FROM agent_runs
    WHERE agent_name = ? AND sport = ? AND season = ?
    ORDER BY started_at DESC, id DESC LIMIT 1
  `).get(spec.agentName, sport, season);
  return formatRun(run) || {status: 'none', stat: spec.key, label: spec.label, agentName: spec.agentName, projections: [], shortlist: [], excluded: []};
}

function getBasketballStatReportByRunId(db, {stat, runId, sport = 'basketball', season = '2026/27'} = {}) {
  const spec = resolveStatSpec(stat);
  const run = db.prepare(`
    SELECT * FROM agent_runs
    WHERE id = ? AND agent_name = ? AND sport = ? AND season = ?
    LIMIT 1
  `).get(runId, spec.agentName, sport, season);
  return formatRun(run);
}

if (require.main === module) {
  loadDotEnv();
  const args = process.argv.slice(2);
  let stat = null;
  let season = '2026/27';
  let horizonHours = DEFAULT_HORIZON_HOURS;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--stat') stat = args[++i];
    else if (args[i]?.startsWith('--stat=')) stat = args[i].slice('--stat='.length);
    else if (args[i] === '--season') season = args[++i];
    else if (args[i] === '--hours') horizonHours = Number(args[++i]);
  }
  const dbPath = process.env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db');
  const db = openDb(dbPath);
  const targets = stat ? [stat] : listSupportedStats();
  const summary = targets.map(key => {
    const run = runBasketballStatSpecialist(db, {stat: key, season, horizonHours});
    const res = run.result || {};
    return {stat: key, runId: run.id, status: run.status, analyzed: res.analyzed || 0, shortlist: (res.shortlist || []).length, excluded: (res.excluded || []).length};
  });
  console.log(JSON.stringify(summary, null, 2));
  db.close();
}

module.exports = {
  AGENT_VERSION,
  runBasketballStatSpecialist,
  getLatestBasketballStatReport,
  getBasketballStatReportByRunId,
};
