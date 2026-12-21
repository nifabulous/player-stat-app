#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentEvidence} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');
const {DEFAULTS, fitLeagueState, predictMatchup, evaluateChronologicalBacktest} = require('./basketball-game-model');

const AGENT_NAME = 'bball-game-specialist';
const AGENT_VERSION = '1';
const DEFAULT_HORIZON_HOURS = 48;
const MAX_HORIZON_HOURS = 168;

function timestamp(value, field) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return parsed.toISOString();
}

function normalizeTeamKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\blos angeles\b/g, 'la')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function listSupportedLeagues(db, {asOf = new Date().toISOString()} = {}) {
  return db.prepare(`
    SELECT league, COUNT(*) AS finalGames
    FROM games
    WHERE sport = 'basketball' AND status = 'final'
      AND home_score IS NOT NULL AND away_score IS NOT NULL
      AND scheduled_at < ?
    GROUP BY league
    ORDER BY finalGames DESC, league ASC
  `).all(asOf);
}

function loadFinalGamesByLeague(db, {league = null, asOf}) {
  const clauses = [
    "g.sport = 'basketball'", "g.status = 'final'",
    'g.home_score IS NOT NULL', 'g.away_score IS NOT NULL',
    'g.scheduled_at < ?', 'g.updated_at <= ?',
  ];
  const args = [asOf, asOf];
  if (league && league !== 'all') {
    clauses.push('LOWER(g.league) = LOWER(?)');
    args.push(league);
  }
  const rows = db.prepare(`
    SELECT g.id AS gameId, g.league, g.season, g.scheduled_at AS scheduledAt,
           g.updated_at AS updatedAt,
           g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
           g.home_score AS homeScore, g.away_score AS awayScore
    FROM games g
    WHERE ${clauses.join(' AND ')}
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(...args);
  const byLeague = new Map();
  for (const row of rows) {
    if (!byLeague.has(row.league)) byLeague.set(row.league, []);
    byLeague.get(row.league).push(row);
  }
  return byLeague;
}

function loadUpcomingGames(db, {league = null, asOf, horizonHours = DEFAULT_HORIZON_HOURS}) {
  const end = new Date(Date.parse(asOf) + Number(horizonHours) * 60 * 60 * 1000).toISOString();
  const clauses = [
    "g.sport = 'basketball'", "g.status = 'scheduled'",
    'g.scheduled_at >= ?', 'g.scheduled_at < ?', 'g.updated_at <= ?',
  ];
  const args = [asOf, end, asOf];
  if (league && league !== 'all') {
    clauses.push('LOWER(g.league) = LOWER(?)');
    args.push(league);
  }
  const rows = db.prepare(`
    SELECT g.id AS gameId, g.league, g.season, g.scheduled_at AS scheduledAt,
           g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
           g.selected_source AS selectedSource,
           ht.name AS homeTeamName, at.name AS awayTeamName
    FROM games g
    JOIN canonical_teams ht ON ht.id = g.home_team_id
    JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY g.scheduled_at ASC, g.league ASC, g.id ASC
  `).all(...args);

  // Deduplicate identical matchups ingested from multiple sources (e.g.
  // espn-schedule vs sportybet using "Los Angeles" vs "LA").
  const seen = new Set();
  const unique = [];
  for (const row of rows) {
    const day = String(row.scheduledAt || '').slice(0, 10);
    const key = `${row.league}:${day}:${normalizeTeamKey(row.homeTeamName)}:${normalizeTeamKey(row.awayTeamName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

function loadLatestMoneyline(db, {gameId, asOf}) {
  const rows = db.prepare(`
    SELECT provider, LOWER(market) AS market, selection, odds, captured_at AS capturedAt
    FROM market_lines
    WHERE game_id = ? AND scope = 'game'
      AND LOWER(market) IN ('moneyline', 'winner', 'h2h', '1x2', '2way')
      AND odds > 1 AND captured_at <= ? AND imported_at <= ?
    ORDER BY captured_at DESC
    LIMIT 40
  `).all(gameId, asOf, asOf);
  const snapshots = new Map();
  for (const r of rows) {
    const key = `${r.provider}\0${r.market}\0${r.capturedAt}`;
    if (!snapshots.has(key)) {
      snapshots.set(key, {provider: r.provider, market: r.market, capturedAt: r.capturedAt, homeOdds: null, awayOdds: null});
    }
    const snap = snapshots.get(key);
    const sel = String(r.selection || '').toLowerCase();
    if (snap.homeOdds === null && (sel === 'home' || sel === '1')) snap.homeOdds = Number(r.odds);
    if (snap.awayOdds === null && (sel === 'away' || sel === '2')) snap.awayOdds = Number(r.odds);
  }
  const complete = [...snapshots.values()]
    .filter(s => s.homeOdds > 1 && s.awayOdds > 1)
    .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
  if (!complete.length) return null;
  const {provider, capturedAt, homeOdds, awayOdds} = complete[0];
  const invH = 1 / homeOdds;
  const invA = 1 / awayOdds;
  const margin = invH + invA;
  return {
    provider,
    capturedAt,
    homeOdds,
    awayOdds,
    marketHomeProb: Math.round((invH / margin) * 10000) / 10000,
    marketAwayProb: Math.round((invA / margin) * 10000) / 10000,
    marginPct: Math.round((margin - 1) * 10000) / 100,
  };
}

function compareWithMarket(pred, market) {
  if (!market) return {available: false, flag: null};
  const diff = Math.abs(pred.homeWinProb - market.marketHomeProb);
  const recheck = diff >= DEFAULTS.disagreementThreshold;
  const homeEdge = Math.round((pred.homeWinProb * market.homeOdds - 1) * 10000) / 10000;
  const awayEdge = Math.round((pred.awayWinProb * market.awayOdds - 1) * 10000) / 10000;
  return {
    available: true,
    ...market,
    homeEdge,
    awayEdge,
    disagreementPts: Math.round(diff * 1000) / 10,
    flag: recheck ? 'RECHECK' : 'OK',
  };
}

function runBasketballGameSpecialist(db, {
  league = 'all',
  sport = 'basketball',
  competition = 'global',
  season = '2026/27',
  now = new Date().toISOString(),
  horizonHours = DEFAULT_HORIZON_HOURS,
} = {}) {
  assertGlobalCompetition(competition, AGENT_NAME);
  const asOf = timestamp(now, 'now');
  const horizon = Number(horizonHours);
  if (!Number.isFinite(horizon) || horizon <= 0 || horizon > MAX_HORIZON_HOURS) {
    throw new Error(`horizonHours must be between 1 and ${MAX_HORIZON_HOURS}`);
  }

  return runAgent(db, {
    agentName: AGENT_NAME,
    agentVersion: AGENT_VERSION,
    sport,
    competition,
    season,
    scope: {league, asOf, horizonHours: horizon, mode: 'shadow', level: 'game-team'},
    now: asOf,
    execute: ({id}) => {
      const finalsByLeague = loadFinalGamesByLeague(db, {league, asOf});
      const upcoming = loadUpcomingGames(db, {league, asOf, horizonHours: horizon});
      const stateByLeague = new Map();
      for (const [lg, games] of finalsByLeague.entries()) {
        stateByLeague.set(lg, fitLeagueState(games));
      }

      const predictions = [];
      for (const game of upcoming) {
        const state = stateByLeague.get(game.league);
        if (!state || state.gamesCount < 5) continue;
        const forecast = predictMatchup(state, {
          homeTeamId: game.homeTeamId,
          awayTeamId: game.awayTeamId,
        });
        const market = compareWithMarket(forecast, loadLatestMoneyline(db, {gameId: game.gameId, asOf}));
        predictions.push({
          gameId: game.gameId,
          league: game.league,
          season: game.season,
          scheduledAt: game.scheduledAt,
          homeTeamId: game.homeTeamId,
          homeTeamName: game.homeTeamName,
          awayTeamId: game.awayTeamId,
          awayTeamName: game.awayTeamName,
          ...forecast,
          market,
        });
      }

      const byLeague = {};
      for (const p of predictions) {
        if (!byLeague[p.league]) byLeague[p.league] = {games: 0, rechecks: 0, withMarket: 0};
        byLeague[p.league].games += 1;
        if (p.market.available) byLeague[p.league].withMarket += 1;
        if (p.market.flag === 'RECHECK') byLeague[p.league].rechecks += 1;
      }

      recordAgentEvidence(db, {
        agentRunId: id,
        now: asOf,
        evidence: [{
          sourceType: 'model',
          sourceName: `${AGENT_NAME}-v${AGENT_VERSION}`,
          observedAt: asOf,
          payload: {league, upcomingGames: predictions.length, leaguesCovered: Object.keys(byLeague).length, dataCutoff: asOf},
        }],
      });

      return {
        status: predictions.length ? 'completed' : 'skipped',
        agentName: AGENT_NAME,
        agentVersion: AGENT_VERSION,
        league,
        shadowOnly: true,
        asOf,
        horizonHours: horizon,
        analyzed: predictions.length,
        byLeague,
        predictions,
      };
    },
  });
}

function runBasketballGameBacktest(db, {league = 'all', asOf = new Date().toISOString()} = {}) {
  const finalsByLeague = loadFinalGamesByLeague(db, {league, asOf});
  const results = [];
  for (const [lg, games] of finalsByLeague.entries()) {
    results.push({league: lg, ...evaluateChronologicalBacktest(games)});
  }
  results.sort((a, b) => b.evaluatedGames - a.evaluatedGames || a.league.localeCompare(b.league));
  return {asOf, league, leagues: results};
}

function formatRun(run) {
  if (!run) return null;
  const result = parseJson(run.result_json, {});
  return {
    runId: run.id,
    agentName: run.agent_name,
    agentVersion: run.agent_version,
    status: run.status,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    ...result,
  };
}

function getLatestBasketballGameReport(db, {sport = 'basketball', season = '2026/27'} = {}) {
  const run = db.prepare(`
    SELECT * FROM agent_runs
    WHERE agent_name = ? AND sport = ? AND season = ?
    ORDER BY started_at DESC, id DESC LIMIT 1
  `).get(AGENT_NAME, sport, season);
  return formatRun(run) || {status: 'none', agentName: AGENT_NAME, analyzed: 0, byLeague: {}, predictions: []};
}

function getBasketballGameReportByRunId(db, {runId, sport = 'basketball', season = '2026/27'} = {}) {
  const run = db.prepare(`
    SELECT * FROM agent_runs
    WHERE id = ? AND agent_name = ? AND sport = ? AND season = ?
    LIMIT 1
  `).get(runId, AGENT_NAME, sport, season);
  return formatRun(run);
}

if (require.main === module) {
  loadDotEnv();
  const args = process.argv.slice(2);
  let league = 'all';
  let horizonHours = DEFAULT_HORIZON_HOURS;
  let backtest = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--league') league = args[++i];
    else if (args[i] === '--hours') horizonHours = Number(args[++i]);
    else if (args[i] === '--backtest') backtest = true;
  }
  const dbPath = process.env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db');
  const db = openDb(dbPath);
  if (backtest) {
    console.log(JSON.stringify(runBasketballGameBacktest(db, {league}), null, 2));
  } else {
    const run = runBasketballGameSpecialist(db, {league, horizonHours});
    console.log(JSON.stringify({runId: run.id, status: run.status, analyzed: run.result?.analyzed || 0, byLeague: run.result?.byLeague || {}}, null, 2));
  }
  db.close();
}

module.exports = {
  AGENT_NAME,
  AGENT_VERSION,
  listSupportedLeagues,
  runBasketballGameSpecialist,
  runBasketballGameBacktest,
  getLatestBasketballGameReport,
  getBasketballGameReportByRunId,
};
