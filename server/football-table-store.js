'use strict';

// Read model for the canonical football tables. Legacy blobs remain a compatibility source until
// the cleanup gates are explicitly approved, but every football season and match route can now be
// served from this module.

const {buildLiveDataset} = require('./aggregate');
const {normalizeSeason, competitionId: lookupCompetitionId} = require('./football-normalize');

const SEASON_FLOOR = 1000001;
const SOURCE_PRIORITY = Object.freeze(['fbref', 'flashscore', 'statsbomb', 'transfermarkt']);

function hasCanonicalTables(db) {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'football_seasons'").get());
}

function canonicalSeason(db, id) {
  return db.prepare(`SELECT s.id, s.competition_id AS competitionId, s.label, s.season_format AS seasonFormat,
      c.name AS competition, c.country
    FROM football_seasons s JOIN football_competitions c ON c.id = s.competition_id WHERE s.id = ?`).get(id) || null;
}

function seasonImportedAt(db, season) {
  return db.prepare(`SELECT MAX(finished_at) AS importedAt FROM football_import_runs
    WHERE competition_id = ? AND season_label = ? AND status = 'succeeded'`).get(season.competitionId, season.label).importedAt || null;
}

function sourceForSeason(db, seasonId) {
  const row = db.prepare(`SELECT lines_source AS source
    FROM football_matches WHERE season_id = ? AND lines_source IS NOT NULL GROUP BY lines_source
    ORDER BY COUNT(*) DESC, source LIMIT 1`).get(seasonId);
  return row?.source || 'flashscore-football';
}

function seasonListing(db) {
  if (!hasCanonicalTables(db)) return [];
  // Each count is grouped on its own. One joined query multiplies every player line by every import run.
  return db.prepare(`WITH match_counts AS (
    SELECT season_id, COUNT(lines_source) AS withLines FROM football_matches GROUP BY season_id
  ), player_counts AS (
    SELECT m.season_id, COUNT(DISTINCT l.player_id) AS players FROM football_matches m
      JOIN football_player_lines l ON l.match_id = m.id AND l.source = m.lines_source GROUP BY m.season_id
  ), sources AS (
    SELECT season_id, lines_source, ROW_NUMBER() OVER (PARTITION BY season_id ORDER BY COUNT(*) DESC, lines_source) AS place
    FROM football_matches WHERE lines_source IS NOT NULL GROUP BY season_id, lines_source
  ), imports AS (
    SELECT competition_id, season_label, MAX(finished_at) AS finishedAt FROM football_import_runs WHERE status = 'succeeded' GROUP BY competition_id, season_label
  )
  SELECT s.id, s.competition_id AS competitionId, s.label, c.name AS competition, COALESCE(i.finishedAt, '') AS importedAt,
    mc.withLines AS matches, COALESCE(pc.players, 0) AS players, COALESCE(src.lines_source, 'flashscore-football') AS source
  FROM football_seasons s JOIN football_competitions c ON c.id = s.competition_id
    JOIN match_counts mc ON mc.season_id = s.id
    LEFT JOIN player_counts pc ON pc.season_id = s.id
    LEFT JOIN sources src ON src.season_id = s.id AND src.place = 1
    LEFT JOIN imports i ON i.competition_id = s.competition_id AND i.season_label = s.label
  ORDER BY s.id`).all()
    .map(row => ({id: row.id, sport: 'football', source: row.source, competition: row.competition,
      season: row.label, importedAt: row.importedAt || null, players: row.players, matches: row.matches}));
}

function sourceMatches(db, matchId) {
  return db.prepare(`SELECT source, source_match_id AS sourceMatchId, source_url AS sourceUrl,
      home_score AS homeScore, away_score AS awayScore, status, kickoff_time AS kickoffTime
    FROM football_source_matches WHERE match_id = ?`).all(matchId);
}

function ageAtMatch(row) {
  if (row.ageDays !== null && row.ageDays !== undefined) return Math.max(0, Math.floor(Number(row.ageDays) / 365.25));
  if (!row.birthDate || !row.matchDate) return null;
  const birth = new Date(`${row.birthDate}T00:00:00Z`);
  const match = new Date(`${row.matchDate}T00:00:00Z`);
  if (!Number.isFinite(birth.getTime()) || !Number.isFinite(match.getTime())) return null;
  let age = match.getUTCFullYear() - birth.getUTCFullYear();
  const beforeBirthday = match.getUTCMonth() < birth.getUTCMonth()
    || (match.getUTCMonth() === birth.getUTCMonth() && match.getUTCDate() < birth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age >= 0 ? age : null;
}

function lineCounts(row) {
  const scaled = value => value === null || value === undefined ? null : Number(value) * 10;
  return {
    apps: 1, min: row.minutes, sh: row.shots, sot: row.shotsOnTarget, sob: row.shotsOutsideBox,
    g: row.goals, a: row.assists, kp: row.keyPasses, pa: row.passes, pcomp: row.passesCompleted,
    tk: row.tackles, ic: row.interceptions, awatt: row.aerialsAttempted, awon: row.aerialsWon,
    fo: row.fouls, off: row.offsides, yc: row.yellowCards, rc: row.redCards,
    xgT: scaled(row.xg), xaT: scaled(row.xa), sotf: row.shotsOnTargetFaced, sv: row.saves,
  };
}

function canonicalRows(db, seasonId) {
  const matches = db.prepare(`SELECT m.id, m.match_date AS date, m.kickoff_time AS kickoffTime, m.home_team_id AS homeId,
      m.away_team_id AS awayId, m.status, m.home_score AS homeScore, m.away_score AS awayScore,
      m.score_source AS scoreSource, m.lines_source AS linesSource,
      home.name AS homeName, away.name AS awayName
    FROM football_matches m JOIN football_teams home ON home.id = m.home_team_id
      JOIN football_teams away ON away.id = m.away_team_id WHERE m.season_id = ? ORDER BY m.match_date, m.id`).all(seasonId);
  const linesByMatch = new Map();
  const lines = db.prepare(`SELECT l.match_id AS matchId, l.source, l.source_player_id AS sourcePlayerId,
      l.player_id AS playerId, p.display_name AS name, l.team_id AS teamId, l.position,
      l.minutes, l.rating, l.age_days AS ageDays, p.birth_date AS birthDate,
      l.goals, l.own_goals AS ownGoals, l.assists, l.shots, l.shots_on_target AS shotsOnTarget,
      l.shots_outside_box AS shotsOutsideBox, l.key_passes AS keyPasses, l.passes,
      l.passes_completed AS passesCompleted, l.tackles, l.interceptions,
      l.aerials_attempted AS aerialsAttempted, l.aerials_won AS aerialsWon, l.fouls, l.offsides,
      l.yellow_cards AS yellowCards, l.red_cards AS redCards, l.xg, l.xa,
      l.shots_on_target_faced AS shotsOnTargetFaced, l.saves, l.match_id AS canonicalMatchId,
      m.match_date AS matchDate
    FROM football_player_lines l JOIN football_players p ON p.id = l.player_id
      JOIN football_matches m ON m.id = l.match_id
    WHERE m.season_id = ? AND l.source = m.lines_source ORDER BY l.match_id, l.minutes DESC, name`).all(seasonId);
  for (const line of lines) {
    if (!linesByMatch.has(line.matchId)) linesByMatch.set(line.matchId, []);
    linesByMatch.get(line.matchId).push({
      playerId: line.playerId, name: line.name, teamId: line.teamId, pos: line.position, rating: line.rating,
      points: null, counts: lineCounts(line), age: ageAtMatch(line), sourcePlayerId: line.sourcePlayerId,
    });
  }
  const rows = matches.map(match => {
    const matchLines = linesByMatch.get(match.id) || [];
    const sources = sourceMatches(db, match.id);
    const score = match.homeScore === null || match.awayScore === null ? undefined : {home: match.homeScore, away: match.awayScore};
    const source = sources.find(item => item.source === match.linesSource) || sources.find(item => item.source === match.scoreSource) || sources[0];
    return {
      id: match.id, date: match.date, kickoffTime: match.kickoffTime, teams: [match.homeId, match.awayId],
      lines: matchLines, status: match.status, ...(score ? {score} : {}), sourceUrl: source?.sourceUrl,
      home: {id: match.homeId, name: match.homeName}, away: {id: match.awayId, name: match.awayName},
    };
  });
  return {matches: rows, linesByMatch};
}

function buildFootballSnapshot(db, seasonId, {withMatches = false} = {}) {
  const season = canonicalSeason(db, seasonId);
  if (!season) return null;
  const canonical = canonicalRows(db, seasonId);
  const teamRows = db.prepare(`SELECT t.id, t.name, COUNT(DISTINCT m.id) AS games
    FROM football_teams t JOIN football_matches m ON (m.home_team_id = t.id OR m.away_team_id = t.id)
    WHERE m.season_id = ? GROUP BY t.id ORDER BY t.name`).all(seasonId);
  const ages = {};
  for (const lines of canonical.linesByMatch.values()) for (const line of lines) {
    if (line.age !== null && line.age !== undefined) ages[line.playerId] = line.age;
  }
  const source = sourceForSeason(db, seasonId);
  const dataset = buildLiveDataset({source, sport: 'football', season: season.label,
    teams: teamRows.map(row => ({id: row.id, name: row.name})), matches: canonical.matches,
    ages, finishedMatches: canonical.matches.filter(match => match.status === 'finished').length,
    syncedAt: seasonImportedAt(db, season)});
  // buildLiveDataset historically converts a four-digit year into a split-season label. Canonical
  // seasons already carry the correct competition format, so restore the stored label here.
  dataset.season = season.label;
  const history = {source: dataset.source, competition: season.competition, season: season.label,
    players: dataset.players.length, matches: dataset.coverage.matches};
  const data = {history, dataset};
  if (withMatches) data.matches = canonical.matches.map(match => ({
    id: match.id, date: match.date, teams: match.teams, lines: match.lines,
    ...(match.status ? {status: match.status} : {}), ...(match.score ? {score: match.score} : {}),
    ...(match.sourceUrl ? {sourceUrl: match.sourceUrl} : {}),
  }));
  return {id: season.id, sport: 'football', source: dataset.source, competition: season.competition,
    season: season.label, importedAt: history ? seasonImportedAt(db, season) : null, data};
}

function readFootballSeason(db, id, options = {}) {
  if (!hasCanonicalTables(db)) return null;
  return buildFootballSnapshot(db, id, options);
}

function redirectSeasonId(db, id) {
  if (!hasCanonicalTables(db)) return null;
  return db.prepare('SELECT season_id AS seasonId FROM football_blob_migrations WHERE blob_id = ? AND season_id IS NOT NULL AND parity_status = \'passed\'').get(id)?.seasonId || null;
}

function listFootballMatchDatasets(db) {
  const canonical = db.prepare(`SELECT s.id, s.label AS season, c.name AS competition,
      COALESCE(MAX(r.finished_at), '') AS importedAt, COUNT(DISTINCT m.id) AS matchCount,
      COALESCE((SELECT fm.lines_source FROM football_matches fm
        WHERE fm.season_id = s.id AND fm.lines_source IS NOT NULL
        GROUP BY fm.lines_source ORDER BY COUNT(*) DESC, fm.lines_source LIMIT 1), 'flashscore-football') AS source
    FROM football_seasons s JOIN football_competitions c ON c.id = s.competition_id
    LEFT JOIN football_matches m ON m.season_id = s.id
    LEFT JOIN football_import_runs r ON r.competition_id = s.competition_id AND r.season_label = s.label AND r.status = 'succeeded'
    GROUP BY s.id HAVING COUNT(DISTINCT m.id) > 0 ORDER BY s.id`).all().map(row => ({
    id: row.id, competition: row.competition, season: row.season, source: row.source,
    importedAt: row.importedAt || null, matchCount: row.matchCount,
  }));
  return canonical;
}

module.exports = {
  SEASON_FLOOR, hasCanonicalTables, canonicalSeason, seasonListing, readFootballSeason,
  redirectSeasonId, listFootballMatchDatasets, buildFootballSnapshot,
};
