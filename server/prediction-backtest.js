'use strict';

const {finite, round, parseJson} = require('./prediction-core');
const {createBacktestRun, completeBacktestRun, appendSelectionResult} = require('./prediction-selections');

function gradeSelection(selection, actual) {
  if (!actual) return null;
  if (actual.played === false || actual.status === 'did-not-play') return {status: 'void', actualValue: null, profit: 0};
  const value = finite(actual[selection.market]);
  if (value === null) return null;
  if (value === selection.line) return {status: 'push', actualValue: value, profit: 0};
  const won = selection.side === 'over' ? value > selection.line : selection.side === 'under' ? value < selection.line : null;
  if (won === null) return null;
  return {status: won ? 'won' : 'lost', actualValue: value, profit: won ? selection.odds - 1 : -1};
}

function runSelectionBacktest(db, {
  id, sport = 'basketball', league = 'NBA', season, modelName, modelVersion,
  from = null, to = null, startedAt = new Date().toISOString(), completedAt = new Date().toISOString(), stake = 1,
} = {}) {
  const unitStake = finite(stake);
  if (unitStake === null || unitStake <= 0) throw new Error('backtest stake must be positive');
  createBacktestRun(db, {id, sport, league, season, modelName, modelVersion, startedAt, config: {from, to, stake: unitStake}});
  const clauses = ['pr.sport = ?', 'pr.league = ?', 'pr.season = ?'];
  const params = [sport, league, season];
  if (from) { clauses.push('g.scheduled_at >= ?'); params.push(from); }
  if (to) { clauses.push('g.scheduled_at < ?'); params.push(to); }
  if (modelName) { clauses.push('pr.model_name = ?'); params.push(modelName); }
  if (modelVersion) { clauses.push('pr.model_version = ?'); params.push(modelVersion); }
  const rows = db.prepare(`SELECT s.id, s.line, s.odds, s.side, s.market, pp.actual_json AS actualJson
    FROM prediction_selections s
    JOIN player_predictions pp ON pp.id = s.prediction_id
    JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN games g ON g.id = s.game_id
    WHERE ${clauses.join(' AND ')}
      AND pp.cutoff_at < g.scheduled_at
      AND s.created_at < g.scheduled_at
      AND s.quote_captured_at < g.scheduled_at
      AND s.created_at <= pp.cutoff_at
      AND s.quote_captured_at < pp.cutoff_at
      AND s.quote_captured_at <> ''
    ORDER BY s.created_at ASC, s.id ASC`).all(...params);
  const summary = {selections: 0, wins: 0, losses: 0, pushes: 0, voids: 0, stake: 0, profit: 0, roi: null};
  for (const row of rows) {
    const grade = gradeSelection(row, parseJson(row.actualJson, null));
    if (!grade) continue;
    const profit = grade.profit * unitStake;
    appendSelectionResult(db, {
      selectionId: row.id, status: grade.status, actualValue: grade.actualValue, profit,
      gradedAt: completedAt, source: `backtest:${id}`, payload: {stake: unitStake},
    });
    summary.selections++;
    summary[grade.status === 'won' ? 'wins' : grade.status === 'lost' ? 'losses' : grade.status === 'push' ? 'pushes' : 'voids']++;
    if (grade.status !== 'void') summary.stake += unitStake;
    summary.profit += profit;
  }
  summary.profit = round(summary.profit);
  summary.stake = round(summary.stake);
  summary.roi = summary.stake ? round(summary.profit / summary.stake) : null;
  const completed = completeBacktestRun(db, {id, status: 'succeeded', completedAt, summary});
  return {run: completed, summary};
}

module.exports = {gradeSelection, runSelectionBacktest};
