'use strict';

function periodKey(index) {
  return index < 4 ? `q${index + 1}` : `ot${index - 3}`;
}

function periodType(key) {
  return key.startsWith('ot') ? 'overtime' : 'quarter';
}

function finiteScore(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function normalizePeriodScores(raw) {
  if (!raw) return [];
  const home = Array.isArray(raw?.home) ? raw.home : null;
  const away = Array.isArray(raw?.away) ? raw.away : null;
  if (home && away) {
    const length = Math.min(home.length, away.length);
    return Array.from({length}, (_, index) => ({
      periodKey: periodKey(index),
      periodIndex: index + 1,
      periodType: periodType(periodKey(index)),
      homePoints: finiteScore(home[index]),
      awayPoints: finiteScore(away[index]),
    })).filter(row => row.homePoints !== null && row.awayPoints !== null);
  }
  const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.periods) ? raw.periods : [];
  return rows.map((row, index) => {
    const key = String(row?.periodKey || row?.period || row?.name || periodKey(index)).toLowerCase().replace(/\s+/g, '');
    const normalizedKey = /^q[1-4]$/.test(key) || /^ot\d+$/.test(key) ? key : periodKey(index);
    return {
      periodKey: normalizedKey,
      periodIndex: index + 1,
      periodType: periodType(normalizedKey),
      homePoints: finiteScore(row?.homePoints ?? row?.homeScore ?? row?.home),
      awayPoints: finiteScore(row?.awayPoints ?? row?.awayScore ?? row?.away),
    };
  }).filter(row => row.homePoints !== null && row.awayPoints !== null);
}

function tableExists(db) {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'basketball_period_scores'").get());
}

function replaceBasketballPeriodScores(db, {gameId, provider, periodScores, updatedAt, sourceUrl = null, payload = null} = {}) {
  if (!tableExists(db)) return 0;
  const rows = normalizePeriodScores(periodScores);
  if (!rows.length) return 0;
  const insert = db.prepare(`INSERT INTO basketball_period_scores
    (game_id, provider, period_key, period_index, period_type, home_points, away_points, source_url, payload_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(game_id, provider, period_key) DO UPDATE SET
      period_index = excluded.period_index,
      period_type = excluded.period_type,
      home_points = excluded.home_points,
      away_points = excluded.away_points,
      source_url = excluded.source_url,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at`);
  for (const row of rows) {
    insert.run(gameId, provider, row.periodKey, row.periodIndex, row.periodType, row.homePoints, row.awayPoints,
      sourceUrl, JSON.stringify(payload || periodScores), updatedAt);
  }
  return rows.length;
}

function listBasketballPeriodScores(db, {gameId = null, league = null, season = null} = {}) {
  const clauses = [];
  const args = [];
  if (gameId) { clauses.push('ps.game_id = ?'); args.push(gameId); }
  if (league || season) {
    const gameClauses = ["g.id = ps.game_id", "g.sport = 'basketball'"];
    if (league) { gameClauses.push('g.league = ?'); args.push(league); }
    if (season) { gameClauses.push('g.season = ?'); args.push(season); }
    clauses.push(`EXISTS (SELECT 1 FROM games g WHERE ${gameClauses.join(' AND ')})`);
  }
  return db.prepare(`SELECT game_id AS gameId, provider, period_key AS periodKey, period_index AS periodIndex,
      period_type AS periodType, home_points AS homePoints, away_points AS awayPoints,
      source_url AS sourceUrl, payload_json AS payloadJson, updated_at AS updatedAt
    FROM basketball_period_scores ps ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY game_id, period_index, provider`).all(...args);
}

module.exports = {listBasketballPeriodScores, normalizePeriodScores, replaceBasketballPeriodScores};
