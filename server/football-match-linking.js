'use strict';

// Source matches, match dedupe and the one-source-per-match selection that every read relies on.

const crypto = require('node:crypto');
const {shiftDate, normalizeKickoff} = require('./football-normalize');
const {resolve} = require('./football-entities');

const LINES_PRIORITY = Object.freeze(['fbref', 'flashscore', 'statsbomb', 'transfermarkt']);
const LINEUPS_PRIORITY = Object.freeze(['statsbomb', 'flashscore', 'transfermarkt']);
const SCORE_PRIORITY = Object.freeze(['fbref', 'flashscore', 'football-data', 'transfermarkt', 'statsbomb']);
const STATUSES = new Set(['scheduled', 'live', 'finished', 'postponed', 'cancelled']);

function stableSourceMatchId(source, value) {
  const id = String(value || '');
  return source === 'flashscore' ? id.replace(/^flashscore-football-match-/, '') : id;
}

function rank(priority, source) {
  const index = priority.indexOf(source);
  return index === -1 ? priority.length : index;
}

function byPriority(priority, rows) {
  return [...rows].sort((a, b) => rank(priority, a.source) - rank(priority, b.source) || String(a.source).localeCompare(String(b.source)));
}

// Older Flashscore imports stored the provider prefix in source_match_id. Rename such a row to the bare id so a
// re-import updates it instead of staging a second source match, which would attach to a second canonical match.
function healLegacySourceMatchId(db, source, sourceMatchId) {
  if (source !== 'flashscore') return;
  const legacy = `flashscore-football-match-${sourceMatchId}`;
  const hasBare = db.prepare('SELECT 1 AS found FROM football_source_matches WHERE source = ? AND source_match_id = ?').get(source, sourceMatchId);
  if (hasBare) return;
  db.prepare('UPDATE football_source_matches SET source_match_id = ? WHERE source = ? AND source_match_id = ?').run(sourceMatchId, source, legacy);
}

function stageSourceMatch(db, row) {
  if (!STATUSES.has(row.status)) throw new Error(`unknown match status "${row.status}" for ${row.source} ${row.sourceMatchId}`);
  const sourceMatchId = stableSourceMatchId(row.source, row.sourceMatchId);
  healLegacySourceMatchId(db, row.source, sourceMatchId);
  db.prepare(`INSERT INTO football_source_matches (source, source_match_id, match_id, previous_match_id, season_id, season_label, match_date,
      kickoff_time, home_source_team_id, away_source_team_id, home_source_team_name, away_source_team_name, neutral_venue,
      home_score, away_score, status, source_url)
    VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source, source_match_id) DO UPDATE SET
      match_id = CASE WHEN football_source_matches.home_source_team_id = excluded.home_source_team_id
        AND football_source_matches.away_source_team_id = excluded.away_source_team_id THEN football_source_matches.match_id ELSE NULL END,
      previous_match_id = CASE WHEN football_source_matches.home_source_team_id = excluded.home_source_team_id
        AND football_source_matches.away_source_team_id = excluded.away_source_team_id THEN NULL
        ELSE COALESCE(football_source_matches.previous_match_id, football_source_matches.match_id) END,
      season_id = excluded.season_id, season_label = excluded.season_label, match_date = excluded.match_date,
      kickoff_time = excluded.kickoff_time, home_source_team_id = excluded.home_source_team_id,
      away_source_team_id = excluded.away_source_team_id, home_source_team_name = excluded.home_source_team_name,
      away_source_team_name = excluded.away_source_team_name, neutral_venue = excluded.neutral_venue,
      home_score = excluded.home_score, away_score = excluded.away_score, status = excluded.status,
      source_url = excluded.source_url`)
    .run(row.source, sourceMatchId, row.seasonId, row.seasonLabel, row.matchDate, row.kickoffTime ?? null,
      String(row.homeSourceTeamId), String(row.awaySourceTeamId), row.homeName, row.awayName, row.neutralVenue ? 1 : 0,
      row.homeScore ?? null, row.awayScore ?? null, row.status, row.sourceUrl ?? null);
}

function chooseLineupsSource(db, matchId, homeTeamId, awayTeamId) {
  const rows = db.prepare(`SELECT source, team_id AS teamId, SUM(role = 'starter') AS starters, COUNT(*) AS n
    FROM football_lineups WHERE match_id = ? GROUP BY source, team_id`).all(matchId);
  const bySource = new Map();
  for (const row of rows) {
    const entry = bySource.get(row.source) || {source: row.source, home: 0, away: 0, total: 0};
    if (row.teamId === homeTeamId) entry.home = row.starters;
    if (row.teamId === awayTeamId) entry.away = row.starters;
    entry.total += row.n;
    bySource.set(row.source, entry);
  }
  const ranked = byPriority(LINEUPS_PRIORITY, [...bySource.values()]);
  const complete = ranked.find(entry => entry.home === 11 && entry.away === 11);
  if (complete) return complete.source;
  let best = null;
  for (const entry of ranked) if (!best || entry.total > best.total) best = entry;
  return best ? best.source : null;
}

// The source row whose score a match shows: the highest-priority source with both sides scored, or none.
function scoredSource(rows) {
  return byPriority(SCORE_PRIORITY, rows).find(row => row.homeScore !== null && row.awayScore !== null) || null;
}

function recomputeMatch(db, matchId, {resultObservedAt = null} = {}) {
  const match = db.prepare('SELECT home_team_id AS home, away_team_id AS away, result_observed_at AS resultObservedAt FROM football_matches WHERE id = ?').get(matchId);
  if (!match) throw new Error(`no football match ${matchId}`);
  const sources = byPriority(SCORE_PRIORITY, db.prepare(`SELECT source, match_date AS matchDate, kickoff_time AS kickoffTime,
      home_score AS homeScore, away_score AS awayScore, status FROM football_source_matches WHERE match_id = ?`).all(matchId));
  if (!sources.length) throw new Error(`football match ${matchId} has no source match`);
  const primary = sources[0];
  const scored = scoredSource(sources);
  const kickoff = sources.find(row => normalizeKickoff(row.kickoffTime));
  const withLines = new Set(db.prepare('SELECT DISTINCT source FROM football_player_lines WHERE match_id = ?').all(matchId).map(row => row.source));
  const linesSource = LINES_PRIORITY.find(source => withLines.has(source)) ?? [...withLines].sort()[0] ?? null;
  const status = scored ? (scored.status === 'live' ? 'live' : 'finished') : primary.status;
  const nextResultObservedAt = status === 'finished' ? (match.resultObservedAt || resultObservedAt || null) : null;
  db.prepare(`UPDATE football_matches SET match_date = ?, kickoff_time = ?, status = ?, home_score = ?, away_score = ?,
      score_source = ?, lines_source = ?, lineups_source = ?, result_observed_at = ? WHERE id = ?`)
    .run(primary.matchDate, kickoff ? normalizeKickoff(kickoff.kickoffTime) : null, status,
      scored ? scored.homeScore : null, scored ? scored.awayScore : null, scored ? scored.source : null,
      linesSource, chooseLineupsSource(db, matchId, match.home, match.away), nextResultObservedAt, matchId);
}

function hasMergeConflict(db, fromId, intoId, table) {
  return db.prepare(`SELECT a.source, a.source_player_id AS sourcePlayerId FROM ${table} a
    JOIN ${table} b ON b.match_id = ? AND b.source = a.source AND b.source_player_id = a.source_player_id
    WHERE a.match_id = ? LIMIT 1`).get(fromId, intoId);
}

function mergeCanonicalMatches(db, fromId, intoId) {
  if (fromId === intoId) return intoId;
  for (const table of ['football_player_lines', 'football_lineups']) {
    const conflict = hasMergeConflict(db, fromId, intoId, table);
    if (conflict) throw new Error(`cannot reconcile football matches ${fromId} and ${intoId}: duplicate ${conflict.source} ${conflict.sourcePlayerId}`);
  }
  db.prepare('UPDATE football_source_matches SET match_id = ? WHERE match_id = ?').run(intoId, fromId);
  db.prepare('UPDATE football_player_lines SET match_id = ? WHERE match_id = ?').run(intoId, fromId);
  db.prepare('UPDATE football_lineups SET match_id = ? WHERE match_id = ?').run(intoId, fromId);
  db.prepare('DELETE FROM football_matches WHERE id = ?').run(fromId);
  return intoId;
}

function moveDependentRows(db, table, fromId, intoId) {
  const exists = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return;
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);
  if (!columns.includes('match_id')) return;
  const rows = db.prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE match_id = ?`).all(fromId);
  if (!rows.length) return;
  const placeholders = columns.map(() => '?').join(', ');
  const insert = db.prepare(`INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`);
  for (const row of rows) insert.run(...columns.map(column => column === 'match_id' ? intoId : row[column]));
  db.prepare(`DELETE FROM ${table} WHERE match_id = ?`).run(fromId);
}

function dedupeCanonicalMatches(db, {seasonId = null} = {}) {
  const where = seasonId ? 'WHERE m.season_id = ?' : '';
  const groups = db.prepare(`SELECT m.season_id AS seasonId, m.match_date AS matchDate, m.home_team_id AS homeTeamId,
      m.away_team_id AS awayTeamId, COUNT(*) AS count
    FROM football_matches m ${where}
    GROUP BY m.season_id, m.match_date, m.home_team_id, m.away_team_id HAVING COUNT(*) > 1`).all(...(seasonId ? [seasonId] : []));
  let merged = 0;
  for (const group of groups) {
    const rows = db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.status,
        (SELECT COUNT(*) FROM football_source_matches sm WHERE sm.match_id = m.id) AS sourceCount
      FROM football_matches m WHERE m.season_id = ? AND m.match_date = ? AND m.home_team_id = ? AND m.away_team_id = ?
      ORDER BY (m.kickoff_time IS NOT NULL) DESC, (m.status = 'finished') DESC, sourceCount DESC, m.id`).all(
      group.seasonId, group.matchDate, group.homeTeamId, group.awayTeamId);
    const keeper = rows.shift()?.id;
    if (!keeper) continue;
    for (const duplicate of rows) {
      for (const table of ['football_player_lines', 'football_lineups', 'football_match_team_stats', 'football_match_odds', 'football_predictions']) {
        moveDependentRows(db, table, duplicate.id, keeper);
      }
      mergeCanonicalMatches(db, duplicate.id, keeper);
      merged += 1;
    }
    recomputeMatch(db, keeper);
  }
  return {groups: groups.length, merged};
}

function updateSourceTeamRows(db, {matchId, source, sourceTeamId, entityTeamId}) {
  db.prepare('UPDATE football_player_lines SET team_id = ? WHERE match_id = ? AND source = ? AND source_team_id = ?')
    .run(entityTeamId, matchId, source, String(sourceTeamId));
  db.prepare('UPDATE football_lineups SET team_id = ? WHERE match_id = ? AND source = ? AND source_team_id = ?')
    .run(entityTeamId, matchId, source, String(sourceTeamId));
}

// A source can move a fixture to another season of the same competition, for example when its season page rolled over
// while the old label was still configured. The match follows once no source still files it under the old season.
function followSourceSeason(db, matchId, seasonId) {
  db.prepare(`UPDATE football_matches SET season_id = ?
    WHERE id = ? AND season_id <> ?
      AND (SELECT competition_id FROM football_seasons WHERE id = football_matches.season_id)
        = (SELECT competition_id FROM football_seasons WHERE id = ?)
      AND NOT EXISTS (SELECT 1 FROM football_source_matches x WHERE x.match_id = football_matches.id AND x.season_id <> ?)`)
    .run(seasonId, matchId, seasonId, seasonId, seasonId);
}

function attachSourceMatch(db, {source, sourceMatchId, resultObservedAt = null}) {
  const stableId = stableSourceMatchId(source, sourceMatchId);
  const row = db.prepare(`SELECT match_id AS matchId, previous_match_id AS previousMatchId, season_id AS seasonId,
      match_date AS matchDate, kickoff_time AS kickoffTime, home_source_team_id AS homeSource,
      away_source_team_id AS awaySource, neutral_venue AS neutral, status
    FROM football_source_matches WHERE source = ? AND source_match_id = ?`).get(source, stableId);
  if (!row) throw new Error(`no staged ${source} match ${sourceMatchId}`);
  if (row.matchId) {
    followSourceSeason(db, row.matchId, row.seasonId);
    recomputeMatch(db, row.matchId, {resultObservedAt});
    return {matchId: row.matchId, held: false};
  }
  const home = resolve(db, source, 'team', row.homeSource);
  const away = resolve(db, source, 'team', row.awaySource);
  if (!home || !away) return {matchId: null, held: true, reason: 'team not linked'};
  if (home === away) return {matchId: null, held: true, reason: 'both sides resolve to one team'};
  const {competitionId} = db.prepare('SELECT competition_id AS competitionId FROM football_seasons WHERE id = ?').get(row.seasonId);
  const candidates = db.prepare(`SELECT m.id FROM football_matches m JOIN football_seasons s ON s.id = m.season_id
    WHERE s.competition_id = ? AND m.match_date BETWEEN ? AND ?
      AND ((m.home_team_id = ? AND m.away_team_id = ?)
        OR ((m.neutral_venue = 1 OR ? = 1) AND m.home_team_id = ? AND m.away_team_id = ?))
      AND NOT EXISTS (SELECT 1 FROM football_source_matches x WHERE x.match_id = m.id AND x.source = ?)`)
    .all(competitionId, shiftDate(row.matchDate, -1), shiftDate(row.matchDate, 1), home, away, row.neutral, away, home, source);
  if (candidates.length > 1) return {matchId: null, held: true, reason: 'several entity matches fit'};
  let matchId = candidates.length ? candidates[0].id : null;
  if (row.previousMatchId) {
    const previous = db.prepare('SELECT id FROM football_matches WHERE id = ?').get(row.previousMatchId);
    if (previous && matchId && matchId !== row.previousMatchId) {
      matchId = mergeCanonicalMatches(db, row.previousMatchId, matchId);
    } else if (previous && !matchId) {
      const otherSources = db.prepare(`SELECT COUNT(*) AS n FROM football_source_matches
        WHERE match_id = ? AND NOT (source = ? AND source_match_id = ?)`)
        .get(row.previousMatchId, source, stableId).n;
      if (otherSources === 0) {
        matchId = row.previousMatchId;
        db.prepare('UPDATE football_matches SET home_team_id = ?, away_team_id = ?, neutral_venue = ? WHERE id = ?')
          .run(home, away, row.neutral, matchId);
      }
    }
  }
  if (!matchId) {
    matchId = `fm_${crypto.randomUUID()}`;
    db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, neutral_venue, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(matchId, row.seasonId, row.matchDate, normalizeKickoff(row.kickoffTime), home, away, row.neutral, row.status);
  }
  updateSourceTeamRows(db, {matchId, source, sourceTeamId: row.homeSource, entityTeamId: home});
  updateSourceTeamRows(db, {matchId, source, sourceTeamId: row.awaySource, entityTeamId: away});
  db.prepare('UPDATE football_source_matches SET match_id = ?, previous_match_id = NULL WHERE source = ? AND source_match_id = ?')
    .run(matchId, source, stableId);
  followSourceSeason(db, matchId, row.seasonId);
  recomputeMatch(db, matchId, {resultObservedAt});
  return {matchId, held: false};
}

function seasonMatchCounts(db, seasonId) {
  const entityMatches = db.prepare(`SELECT COUNT(*) AS n FROM football_matches m
    WHERE m.season_id = ? AND EXISTS (SELECT 1 FROM football_source_matches sm WHERE sm.match_id = m.id)`).get(seasonId).n;
  const bySource = {};
  for (const row of db.prepare(`SELECT source, COUNT(*) AS total, COUNT(match_id) AS attached
    FROM football_source_matches WHERE season_id = ? GROUP BY source`).all(seasonId)) {
    bySource[row.source] = {total: row.total, attached: row.attached, held: row.total - row.attached};
  }
  return {entityMatches, bySource};
}

module.exports = {
  scoredSource,
  LINES_PRIORITY,
  LINEUPS_PRIORITY,
  SCORE_PRIORITY,
  stageSourceMatch,
  attachSourceMatch,
  recomputeMatch,
  seasonMatchCounts,
  mergeCanonicalMatches,
  moveDependentRows,
  dedupeCanonicalMatches,
  stableSourceMatchId,
};
