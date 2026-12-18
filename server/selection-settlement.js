#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {appendSelectionResult} = require('./prediction-selections');

function round4(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(Number(value).toFixed(4));
}

function parseJson(text, fallback = null) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function evaluateSelectionOutcome(selection, actual) {
  if (!actual || typeof actual !== 'object') {
    return {ok: false, reason: 'missing_actual_json'};
  }
  if (actual.played === false) {
    return {
      ok: true,
      status: 'void',
      actualValue: null,
      payout: 1,
      profit: 0,
      notes: actual.reason || 'did-not-play',
    };
  }
  const rawStat = actual[selection.market];
  if (rawStat === null || rawStat === undefined || rawStat === '' || !Number.isFinite(Number(rawStat))) {
    return {ok: false, reason: 'missing_actual_stat'};
  }
  const actualValue = Number(rawStat);
  const line = selection.line === null || selection.line === undefined ? null : Number(selection.line);
  if (line === null || !Number.isFinite(line)) {
    return {ok: false, reason: 'missing_line'};
  }

  let status;
  if (selection.side === 'over') {
    status = actualValue > line ? 'won' : actualValue < line ? 'lost' : 'push';
  } else if (selection.side === 'under') {
    status = actualValue < line ? 'won' : actualValue > line ? 'lost' : 'push';
  } else {
    return {ok: false, reason: 'unsupported_side'};
  }

  if (status === 'won') {
    const odds = selection.odds === null || selection.odds === undefined ? null : Number(selection.odds);
    if (odds === null || !Number.isFinite(odds) || odds <= 1) {
      return {ok: false, reason: 'missing_or_invalid_odds'};
    }
    return {ok: true, status, actualValue, payout: round4(odds), profit: round4(odds - 1), notes: null};
  }
  if (status === 'lost') {
    return {ok: true, status, actualValue, payout: 0, profit: -1, notes: null};
  }
  return {ok: true, status: 'push', actualValue, payout: 1, profit: 0, notes: null};
}

function sameSettlement(latest, outcome) {
  if (!latest || !latest.revision) return false;
  return latest.status === outcome.status
    && round4(latest.actualValue) === round4(outcome.actualValue)
    && round4(latest.payout) === round4(outcome.payout)
    && round4(latest.profit) === round4(outcome.profit);
}

/** Reconcile completed-game prediction selections against settled player_predictions.actual_json, preserving revisions. */
function settleSelections(db, {now = new Date().toISOString(), sport = 'basketball', season = null, source = 'boxscore-reconciliation'} = {}) {
  const args = [sport];
  let seasonClause = '';
  if (season) {
    seasonClause = ' AND pr.season = ?';
    args.push(season);
  }
  args.unshift(now);
  args.push(now, now, now, now);
  const rows = db.prepare(`WITH latest_results AS (
      SELECT res.selection_id, res.revision, res.status, res.actual_value AS actualValue,
        res.payout, res.profit,
        ROW_NUMBER() OVER (PARTITION BY res.selection_id ORDER BY res.revision DESC) AS rr
      FROM prediction_selection_results res
      WHERE julianday(res.graded_at) <= julianday(?)
    )
    SELECT s.id AS selectionId, s.game_id AS gameId, s.player_id AS playerId,
      s.market, s.side, s.line, s.odds, pp.actual_json AS actualJson,
      lr.revision, lr.status AS latestStatus, lr.actualValue AS latestActualValue,
      lr.payout AS latestPayout, lr.profit AS latestProfit
    FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN games g ON g.id = s.game_id
    JOIN player_predictions pp ON pp.id = s.prediction_id
    LEFT JOIN latest_results lr ON lr.selection_id = s.id AND lr.rr = 1
    WHERE pr.sport = ?${seasonClause}
      AND g.status = 'final'
      AND julianday(g.scheduled_at) <= julianday(?)
      AND julianday(pr.cutoff_at) < julianday(g.scheduled_at)
      AND pp.actual_recorded_at IS NOT NULL
      AND julianday(pp.actual_recorded_at) <= julianday(?)
      AND julianday(s.created_at) <= julianday(pr.cutoff_at)
      AND julianday(s.quote_captured_at) <= julianday(pr.cutoff_at)
      AND julianday(s.created_at) <= julianday(?)
      AND julianday(s.quote_captured_at) <= julianday(?)
    ORDER BY g.scheduled_at ASC, s.created_at ASC, s.id ASC`).all(...args);

  let settled = 0;
  let unchanged = 0;
  const failures = [];

  for (const row of rows) {
    const actual = parseJson(row.actualJson, null);
    const outcome = evaluateSelectionOutcome(row, actual);
    if (!outcome.ok) {
      failures.push({
        selectionId: row.selectionId,
        gameId: row.gameId,
        playerId: row.playerId,
        market: row.market,
        reason: outcome.reason,
      });
      continue;
    }
    const latest = row.revision ? {
      revision: row.revision,
      status: row.latestStatus,
      actualValue: row.latestActualValue,
      payout: row.latestPayout,
      profit: row.latestProfit,
    } : null;
    if (sameSettlement(latest, outcome)) {
      unchanged++;
      continue;
    }
    appendSelectionResult(db, {
      selectionId: row.selectionId,
      status: outcome.status,
      actualValue: outcome.actualValue,
      payout: outcome.payout,
      profit: outcome.profit,
      gradedAt: now,
      source,
      notes: outcome.notes,
      payload: {
        market: row.market,
        side: row.side,
        line: row.line,
        odds: row.odds,
        played: actual?.played ?? null,
        reconciledFrom: 'player_predictions.actual_json',
      },
    });
    settled++;
  }

  return {
    totalFinalSelections: rows.length,
    settled,
    unchanged,
    failedCount: failures.length,
    failures,
  };
}

function main() {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(dbPath);
  try {
    const result = settleSelections(db);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    db.close();
  }
}

if (require.main === module) main();

module.exports = {
  evaluateSelectionOutcome,
  settleSelections,
};
