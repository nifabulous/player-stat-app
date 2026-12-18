'use strict';

const {finite, lineValues, round} = require('../prediction-core');
const {resolveBasketballCompetition} = require('./competitions');

const PLAYER_METRIC_KEYS = new Set([
  'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'steals',
  'pointsRebounds', 'pointsAssists', 'assistsRebounds', 'stealsBlocks', 'pra',
  'personalFouls', 'firstQuarterPoints',
]);

const TEAM_MARKET_KEYS = new Set([
  'total', 'totals', 'match_total', 'team_total', 'team_totals',
  'spread', 'handicap', 'moneyline', 'winner',
]);

function actualPlayerMetric(lineRow, market) {
  if (!lineRow || !PLAYER_METRIC_KEYS.has(market)) return null;
  const derived = lineValues(lineRow);
  const value = derived[market];
  return finite(value);
}

function settleSideVsLine(actualValue, side, line) {
  const numericActual = finite(actualValue);
  const numericLine = finite(line);
  if (numericActual === null || numericLine === null) return null;
  const normalized = String(side || '').trim().toLowerCase();
  if (normalized === 'over' || normalized === 'o') {
    if (numericActual > numericLine) return 'won';
    if (numericActual < numericLine) return 'lost';
    return 'push';
  }
  if (normalized === 'under' || normalized === 'u') {
    if (numericActual < numericLine) return 'won';
    if (numericActual > numericLine) return 'lost';
    return 'push';
  }
  return null;
}

function parseSnapshot(raw) {
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

function settleTeamMarketSelection(sel) {
  const homeScore = finite(sel.homeScore);
  const awayScore = finite(sel.awayScore);
  if (homeScore === null || awayScore === null) return {status: null, actualValue: null, notes: 'missing-final-score'};
  const market = String(sel.market || '').trim().toLowerCase();
  const snapshot = parseSnapshot(sel.snapshotJson);
  const teamId = snapshot.teamId || null;

  if (market === 'total' || market === 'totals' || market === 'match_total') {
    const total = homeScore + awayScore;
    const status = settleSideVsLine(total, sel.side, sel.line);
    return {status, actualValue: total, notes: `${sel.league}:match-total`};
  }
  if (market === 'team_total' || market === 'team_totals') {
    const isHome = teamId === sel.homeTeamId || snapshot.side === 'home';
    const isAway = teamId === sel.awayTeamId || snapshot.side === 'away';
    if (!isHome && !isAway) return {status: null, actualValue: null, notes: 'unknown-team'};
    const teamPoints = isHome ? homeScore : awayScore;
    const status = settleSideVsLine(teamPoints, sel.side, sel.line);
    return {status, actualValue: teamPoints, notes: `${sel.league}:team-total`};
  }
  if (market === 'spread' || market === 'handicap') {
    const line = finite(sel.line);
    if (line === null) return {status: null, actualValue: null, notes: 'missing-line'};
    const isHome = teamId === sel.homeTeamId || snapshot.side === 'home';
    const isAway = teamId === sel.awayTeamId || snapshot.side === 'away';
    if (!isHome && !isAway) return {status: null, actualValue: null, notes: 'unknown-team'};
    const margin = isHome ? homeScore - awayScore : awayScore - homeScore;
    const adjusted = margin + line;
    const status = adjusted > 0 ? 'won' : adjusted < 0 ? 'lost' : 'push';
    return {status, actualValue: margin, notes: `${sel.league}:spread`};
  }
  if (market === 'moneyline' || market === 'winner') {
    const isHome = teamId === sel.homeTeamId || snapshot.side === 'home';
    const isAway = teamId === sel.awayTeamId || snapshot.side === 'away';
    if (!isHome && !isAway) return {status: null, actualValue: null, notes: 'unknown-team'};
    const margin = isHome ? homeScore - awayScore : awayScore - homeScore;
    const status = margin > 0 ? 'won' : margin < 0 ? 'lost' : 'push';
    return {status, actualValue: margin, notes: `${sel.league}:moneyline`};
  }
  return {status: null, actualValue: null, notes: 'unsupported-team-market'};
}

/**
 * Settles basketball prediction_selections into prediction_selection_results
 * for a given competition (or all basketball competitions when league is omitted):
 * - DNP (played = 0) and postponed/cancelled fixtures settle as 'void'
 * - Missing optional stats (e.g. personalFouls when unreported) are skipped instead of 0
 * - Supports settlement revisions when provider box scores are corrected
 */
function settleBasketballSelections(db, {
  league = null,
  season = null,
  now = new Date().toISOString(),
} = {}) {
  const competition = league ? resolveBasketballCompetition(league) : null;
  const clauses = [
    "g.sport = 'basketball'",
    "g.status IN ('final', 'postponed', 'cancelled')",
    'g.updated_at IS NOT NULL',
    'julianday(g.updated_at) <= julianday(?)',
    "(g.status != 'final' OR julianday(g.scheduled_at) <= julianday(?))",
    'ps.created_at IS NOT NULL',
    'julianday(ps.created_at) <= julianday(?)',
    'ps.quote_captured_at IS NOT NULL',
    'julianday(ps.quote_captured_at) <= julianday(?)',
    'julianday(ps.quote_captured_at) < julianday(g.scheduled_at)',
    'julianday(ps.created_at) < julianday(g.scheduled_at)',
    "(g.status != 'final' OR (julianday(ps.quote_captured_at) < julianday(COALESCE((SELECT MIN(gso.observed_at) FROM game_source_observations gso JOIN game_sources gs ON gs.provider = gso.provider AND gs.provider_game_id = gso.provider_game_id WHERE gs.game_id = g.id AND gso.status = 'final'), g.updated_at)) AND julianday(ps.created_at) < julianday(COALESCE((SELECT MIN(gso.observed_at) FROM game_source_observations gso JOIN game_sources gs ON gs.provider = gso.provider AND gs.provider_game_id = gso.provider_game_id WHERE gs.game_id = g.id AND gso.status = 'final'), g.updated_at))))",
  ];
  const args = [now, now, now, now];
  if (competition) {
    clauses.push('g.league = ?');
    args.push(competition.league);
  }
  if (season) {
    clauses.push('g.season = ?');
    args.push(season);
  }

  const selections = db.prepare(`SELECT ps.id, ps.game_id AS gameId, ps.player_id AS playerId,
      ps.market, ps.side, ps.line, ps.odds, ps.snapshot_json AS snapshotJson,
      ps.created_at AS createdAt, ps.quote_captured_at AS quoteCapturedAt,
      g.league, g.status AS gameStatus, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      g.home_score AS homeScore, g.away_score AS awayScore,
      COALESCE((SELECT MIN(gso.observed_at) FROM game_source_observations gso JOIN game_sources gs ON gs.provider = gso.provider AND gs.provider_game_id = gso.provider_game_id WHERE gs.game_id = g.id AND gso.status = 'final'), g.updated_at) AS finalObservedAt,
      (SELECT r.revision FROM prediction_selection_results r WHERE r.selection_id = ps.id ORDER BY r.revision DESC LIMIT 1) AS latestRevision,
      (SELECT r.status FROM prediction_selection_results r WHERE r.selection_id = ps.id ORDER BY r.revision DESC LIMIT 1) AS latestStatus,
      (SELECT r.actual_value FROM prediction_selection_results r WHERE r.selection_id = ps.id ORDER BY r.revision DESC LIMIT 1) AS latestActual
    FROM prediction_selections ps
    JOIN games g ON g.id = ps.game_id
    WHERE ${clauses.join(' AND ')}`).all(...args);

  const lineQuery = db.prepare(`SELECT minutes, points, counts_json AS countsJson, played, availability_status AS availabilityStatus,
      updated_at AS updatedAt
    FROM player_game_lines
    WHERE game_id = ? AND player_id = ? AND updated_at IS NOT NULL AND julianday(updated_at) <= julianday(?)`);
  const insertResult = db.prepare(`INSERT INTO prediction_selection_results
    (selection_id, revision, status, actual_value, payout, profit, graded_at, source, notes, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  let settled = 0;
  let voided = 0;
  let skipped = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const sel of selections) {
      let nextStatus = null;
      let actualValue = null;
      let notes = null;

      if (sel.gameStatus === 'postponed' || sel.gameStatus === 'cancelled') {
        nextStatus = 'void';
        notes = `fixture-${sel.gameStatus}`;
      } else if (sel.playerId && !TEAM_MARKET_KEYS.has(String(sel.market || '').trim().toLowerCase())) {
        const line = lineQuery.get(sel.gameId, sel.playerId, now);
        if (!line) {
          skipped += 1;
          continue;
        }
        const lineUpdatedMs = Date.parse(line.updatedAt || '');
        const finalObservedMs = Date.parse(sel.finalObservedAt || '');
        const quoteCapturedMs = Date.parse(sel.quoteCapturedAt || '');
        const createdMs = Date.parse(sel.createdAt || '');
        if (!Number.isFinite(lineUpdatedMs) || !Number.isFinite(finalObservedMs)
          || !Number.isFinite(quoteCapturedMs) || !Number.isFinite(createdMs)
          || lineUpdatedMs < finalObservedMs
          || quoteCapturedMs >= lineUpdatedMs || createdMs >= lineUpdatedMs) {
          skipped += 1;
          continue;
        }
        if (line.played === 0 || line.availabilityStatus === 'did-not-play') {
          nextStatus = 'void';
          notes = 'player-did-not-play';
        } else {
          actualValue = actualPlayerMetric(line, sel.market);
          if (actualValue === null) {
            skipped += 1;
            continue;
          }
          nextStatus = settleSideVsLine(actualValue, sel.side, sel.line);
          notes = `${sel.league}:settled`;
        }
      } else {
        const teamResult = settleTeamMarketSelection(sel);
        if (!teamResult.status) {
          skipped += 1;
          continue;
        }
        nextStatus = teamResult.status;
        actualValue = teamResult.actualValue;
        notes = teamResult.notes;
      }

      if (!nextStatus) {
        skipped += 1;
        continue;
      }
      if (sel.latestStatus === nextStatus && sel.latestActual === actualValue) {
        continue;
      }

      const odds = finite(sel.odds);
      if ((nextStatus === 'won' || nextStatus === 'lost') && (odds === null || odds <= 1)) {
        skipped += 1;
        continue;
      }
      const payout = nextStatus === 'won' ? round(odds, 4)
        : nextStatus === 'push' || nextStatus === 'void' ? 1
          : 0;
      const profit = nextStatus === 'won' ? round(odds - 1, 4)
        : nextStatus === 'lost' ? -1
          : 0;
      const revision = (sel.latestRevision || 0) + 1;

      insertResult.run(
        sel.id,
        revision,
        nextStatus,
        actualValue,
        payout,
        profit,
        now,
        'basketball-settlement',
        notes,
        JSON.stringify({league: sel.league, gameStatus: sel.gameStatus, market: sel.market, side: sel.side, line: sel.line, actualValue}),
      );
      if (nextStatus === 'void') voided += 1;
      else settled += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return {
    league: competition?.league || 'all',
    checked: selections.length,
    settled,
    voided,
    skipped,
    settledAt: now,
  };
}

module.exports = {
  actualPlayerMetric,
  settleSideVsLine,
  settleBasketballSelections,
};
