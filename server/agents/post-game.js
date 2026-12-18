#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {runAgent} = require('./runner');
const {competitionLeague, resolveAgentAdapter} = require('./sport-adapters');

function json(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function settledRows(db, {sport = 'basketball', competition = 'global', season = '2026/27', runId, gameId = null, asOf = new Date().toISOString()} = {}) {
  const clauses = [];
  const args = [asOf, asOf, sport, season, sport, season];
  clauses.push('pr.sport = ?', 'pr.season = ?', 'g.sport = ?', 'g.season = ?');
  const league = competitionLeague(competition);
  if (league) { clauses.push('pr.league = ?', 'g.league = ?'); args.push(league, league); }
  if (runId) { clauses.push('s.run_id = ?'); args.push(runId); }
  if (gameId) { clauses.push('s.game_id = ?'); args.push(gameId); }
  clauses.push('s.created_at <= ?', 's.quote_captured_at <= ?', 'pr.generated_at <= ?', 'g.scheduled_at <= ?', 'g.updated_at <= ?',
    '(p.actual_recorded_at IS NULL OR p.actual_recorded_at <= ?)', 's.created_at <= r.graded_at',
    's.quote_captured_at <= r.graded_at', 's.created_at <= p.cutoff_at', 's.quote_captured_at <= p.cutoff_at',
    'p.generated_at <= r.graded_at', 'p.cutoff_at <= r.graded_at');
  args.push(asOf, asOf, asOf, asOf, asOf, asOf);
  return db.prepare(`SELECT s.id AS selectionId, s.prediction_id AS predictionId, s.game_id AS gameId, s.player_id AS playerId,
      s.market, s.side, s.line, s.odds, r.status AS resultStatus, r.actual_value AS actualValue,
      p.minutes_json AS minutesJson, p.production_json AS productionJson,
      CASE WHEN p.actual_recorded_at IS NOT NULL THEN p.actual_json ELSE NULL END AS actualJson,
      p.actual_recorded_at AS actualRecordedAt,
      p.feature_snapshot_json AS snapshotJson, g.home_score AS homeScore, g.away_score AS awayScore,
      g.scheduled_at AS scheduledAt
    FROM prediction_selections s JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN player_predictions p ON p.id = s.prediction_id
    JOIN games g ON g.id = s.game_id
    JOIN prediction_selection_results r ON r.selection_id = s.id
      AND r.graded_at <= ?
      AND r.revision = (SELECT MAX(r2.revision) FROM prediction_selection_results r2
        WHERE r2.selection_id = s.id AND r2.graded_at <= ?)
    WHERE ${clauses.join(' AND ')} ORDER BY s.id`).all(...args);
}

function finiteOrNull(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function classify(row) {
  const actual = json(row.actualJson, {});
  const minutes = json(row.minutesJson, {});
  const production = json(row.productionJson, {});
  const snapshot = json(row.snapshotJson, {});
  const actualMinutes = finiteOrNull(actual.minutes);
  const projectedMinutes = finiteOrNull(minutes.estimate);
  const actualValue = finiteOrNull(row.actualValue);
  const metric = production[row.market] || {};
  const projectedValue = finiteOrNull(metric.estimate);
  const deviation = finiteOrNull(metric.deviation);
  const homeScore = finiteOrNull(row.homeScore);
  const awayScore = finiteOrNull(row.awayScore);
  const margin = homeScore !== null && awayScore !== null ? Math.abs(homeScore - awayScore) : null;
  const codes = [];
  if (!Number.isFinite(actualValue)) codes.push('UNKNOWN');
  if (Number.isFinite(actualValue) && !Number.isFinite(projectedValue)) codes.push('UNKNOWN');
  const minutesDelta = Number.isFinite(projectedMinutes) && Number.isFinite(actualMinutes) ? projectedMinutes - actualMinutes : null;
  if (minutesDelta !== null && Math.abs(minutesDelta) >= 5) codes.push('MINUTES_ERROR');
  if (margin !== null && margin >= 20 && minutesDelta !== null && minutesDelta >= 5) codes.push('BLOWOUT');
  if (Number.isFinite(projectedValue) && Number.isFinite(actualValue)) {
    const threshold = Math.max(5, Number.isFinite(deviation) && deviation > 0 ? deviation * 1.5 : 5);
    codes.push(Math.abs(projectedValue - actualValue) <= threshold ? 'NORMAL_VARIANCE' : 'LARGE_VARIANCE');
  }
  if (!codes.length) codes.push('NORMAL_VARIANCE');
  return {
    selectionId: row.selectionId, predictionId: row.predictionId, gameId: row.gameId, playerId: row.playerId,
    market: row.market, resultStatus: row.resultStatus, codes: [...new Set(codes)], inference: null,
    facts: {
      line: row.line, odds: row.odds, actualValue: Number.isFinite(actualValue) ? actualValue : null,
      projectedValue: Number.isFinite(projectedValue) ? projectedValue : null,
      projectedMinutes: Number.isFinite(projectedMinutes) ? projectedMinutes : null,
      actualMinutes: Number.isFinite(actualMinutes) ? actualMinutes : null,
      gameMargin: margin, availability: snapshot.availability?.status || null,
    },
  };
}

function runPostGameAnalyst(db, {sport = 'basketball', competition = 'global', season = '2026/27', runId = null, gameId = null, now = new Date().toISOString()} = {}) {
  const adapter = resolveAgentAdapter({sport, competition});
  const normalizedSport = adapter.sport;
  const scopedCompetition = adapter.competition;
  const asOf = new Date(now).toISOString();
  const rows = runId || gameId ? settledRows(db, {sport: normalizedSport, competition: scopedCompetition, season, runId, gameId, asOf}) : [];
  const revision = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return runAgent(db, {
    agentName: 'post-game', agentVersion: '1', sport: normalizedSport, competition: scopedCompetition, season,
    scope: {competition: scopedCompetition, runId, gameId, revision}, now,
    execute: () => {
      const findings = rows.map(classify);
      return {status: 'completed', analyzed: findings.length, findings, summary: {
      selections: rows.length, wins: rows.filter(row => row.resultStatus === 'won').length,
      losses: rows.filter(row => row.resultStatus === 'lost').length,
      codes: Object.fromEntries([...new Set(findings.flatMap(item => item.codes))].map(code => [code, findings.filter(item => item.codes.includes(code)).length])),
    }};
    },
  });
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--season') args.season = argv[++index];
    else if (argv[index] === '--run-id') args.runId = argv[++index];
    else if (argv[index] === '--game-id') args.gameId = argv[++index];
    else throw new Error(`unknown argument: ${argv[index]}`);
  }
  if (!args.runId && !args.gameId) throw new Error('post-game analyst requires --run-id or --game-id');
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runPostGameAnalyst(db, {sport: 'basketball', season, runId: args.runId || null, gameId: args.gameId || null});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Post-game analyst failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {classify, main, runPostGameAnalyst, settledRows};
