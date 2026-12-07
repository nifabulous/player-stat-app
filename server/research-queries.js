'use strict';

const {listImportRuns} = require('./canonical-store');
const {localDateKey} = require('./prediction-schedule');

const COUNT_KEYS = ['gp', 'min', 'fga', 'fgm', 'tpa', 'tpm', 'fta', 'ftm', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf', 'q1pts'];

function parseCounts(json) {
  let value = {};
  try {
    value = JSON.parse(json || '{}');
  } catch {
    value = {};
  }
  return Object.fromEntries(COUNT_KEYS.map(key => [key, value[key] ?? null]));
}

function positionText(primary, secondary) {
  return [primary, secondary].filter(Boolean).join(' / ') || null;
}

function resultFor(status, teamScore, opponentScore) {
  if (status !== 'final') return null;
  if (teamScore === null || teamScore === undefined || opponentScore === null || opponentScore === undefined) return null;
  if (teamScore === opponentScore) return 'T';
  return teamScore > opponentScore ? 'W' : 'L';
}

function readMeta(db, key) {
  return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
}

function readCoverage(db) {
  const raw = readMeta(db, 'basketball.coverage');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function scheduleRow(row) {
  return {
    gameId: row.gameId,
    scheduledAt: row.scheduledAt,
    status: row.status,
    homeTeam: row.homeTeamId ? {id: row.homeTeamId, name: row.homeTeamName} : null,
    awayTeam: row.awayTeamId ? {id: row.awayTeamId, name: row.awayTeamName} : null,
    homeScore: row.homeScore ?? null,
    awayScore: row.awayScore ?? null,
  };
}

function gameLogRow(row) {
  const lineIsHome = row.teamId === row.homeTeamId;
  const teamScore = lineIsHome ? row.homeScore : row.awayScore;
  const opponentScore = lineIsHome ? row.awayScore : row.homeScore;
  const opponentId = lineIsHome ? row.awayTeamId : row.homeTeamId;
  const opponentName = lineIsHome ? row.awayTeamName : row.homeTeamName;
  return {
    gameId: row.gameId,
    scheduledAt: row.scheduledAt,
    status: row.status,
    team: {id: row.teamId, name: row.teamName},
    opponent: {id: opponentId, name: opponentName},
    result: resultFor(row.status, teamScore, opponentScore),
    teamScore: teamScore ?? null,
    opponentScore: opponentScore ?? null,
    played: row.played === null || row.played === undefined ? true : Boolean(row.played),
    availabilityStatus: row.availabilityStatus || (row.played === 0 ? 'did-not-play' : 'played'),
    notPlayedReason: row.notPlayedReason ?? null,
    started: row.started === null || row.started === undefined ? null : Boolean(row.started),
    position: positionText(row.position, row.secondaryPosition),
    primaryPosition: row.position ?? null,
    secondaryPosition: row.secondaryPosition ?? null,
    pos: row.position ?? null,
    minutes: row.minutes ?? null,
    points: row.points ?? null,
    counts: parseCounts(row.countsJson),
    rating: row.rating ?? null,
    sourceUrl: row.sourceUrl ?? null,
  };
}

function playerRows(db, playerId, season, {limit = null, offset = 0} = {}) {
  const pageClause = Number.isInteger(limit) ? ' LIMIT ? OFFSET ?' : '';
  const pageArgs = Number.isInteger(limit) ? [limit, offset] : [];
  return db.prepare(`SELECT l.game_id AS gameId, g.scheduled_at AS scheduledAt, g.status,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName, g.away_team_id AS awayTeamId, away.name AS awayTeamName,
      l.team_id AS teamId, team.name AS teamName, g.home_score AS homeScore, g.away_score AS awayScore,
      l.started, l.played, l.availability_status AS availabilityStatus, l.not_played_reason AS notPlayedReason,
      COALESCE(pp.primary_position, l.position) AS position, pp.secondary_position AS secondaryPosition, l.minutes, l.points, l.counts_json AS countsJson,
      l.rating, COALESCE(l.source_url, selected_source.source_url) AS sourceUrl
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    JOIN canonical_players p ON p.id = l.player_id
    JOIN canonical_teams team ON team.id = l.team_id
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    LEFT JOIN player_positions pp ON pp.player_id = l.player_id AND pp.season = g.season
    LEFT JOIN game_sources selected_source ON selected_source.game_id = g.id AND selected_source.provider = g.selected_source
    WHERE l.player_id = ? AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND (l.team_id = g.home_team_id OR l.team_id = g.away_team_id)
    ORDER BY g.scheduled_at DESC, g.id DESC${pageClause}`).all(playerId, season, ...pageArgs);
}

function playerGameCount(db, playerId, season) {
  return db.prepare(`SELECT COUNT(*) AS total
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    WHERE l.player_id = ? AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND (l.team_id = g.home_team_id OR l.team_id = g.away_team_id)`).get(playerId, season).total;
}

function teamSchedule(db, teamId, season, now) {
  if (!teamId) return {previous: [], upcoming: []};
  const previous = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt, g.status,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName, g.away_team_id AS awayTeamId, away.name AS awayTeamName,
      g.home_score AS homeScore, g.away_score AS awayScore
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      AND (g.home_team_id = ? OR g.away_team_id = ?) AND g.scheduled_at <= ?
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT 5`).all(season, teamId, teamId, now).map(scheduleRow);
  const upcoming = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt, g.status,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName, g.away_team_id AS awayTeamId, away.name AS awayTeamName,
      g.home_score AS homeScore, g.away_score AS awayScore
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND (g.home_team_id = ? OR g.away_team_id = ?)
      AND (g.status = 'live' OR (g.status IN ('scheduled', 'postponed', 'cancelled') AND g.scheduled_at >= ?))
    ORDER BY CASE WHEN g.status = 'live' THEN 0 ELSE 1 END, g.scheduled_at ASC, g.id ASC LIMIT 5`).all(season, teamId, teamId, now).map(scheduleRow);
  return {previous, upcoming};
}

// Lightweight season catalog used by Match Center before a user chooses a game.
// Player lines are hydrated by getGameCenter only after a fixture is opened.
function listBasketballGames(db, {season, query = '', from = null, to = null, status = null, limit = 2000, timeZone = 'Africa/Lagos'} = {}) {
  const clauses = ["g.sport = 'basketball'", "g.league = 'NBA'"];
  const args = [];
  if (season) { clauses.push('g.season = ?'); args.push(season); }
  if (status) { clauses.push('g.status = ?'); args.push(status); }
  if (from) { clauses.push('g.scheduled_at >= ?'); args.push(from); }
  if (to) { clauses.push('g.scheduled_at < ?'); args.push(to); }
  const trimmedQuery = String(query || '').trim().toLowerCase();
  if (trimmedQuery) {
    clauses.push('(lower(home.name) LIKE ? OR lower(away.name) LIKE ?)');
    const pattern = `%${trimmedQuery}%`;
    args.push(pattern, pattern);
  }
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 && limit <= 5000 ? limit : 2000;
  args.push(safeLimit);
  const rows = db.prepare(`SELECT g.id AS gameId, g.season, g.scheduled_at AS scheduledAt, g.status,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName,
      g.home_score AS homeScore, g.away_score AS awayScore,
      (SELECT COUNT(*) FROM player_game_lines l WHERE l.game_id = g.id AND l.team_id = g.home_team_id) AS homePlayers,
      (SELECT COUNT(*) FROM player_game_lines l WHERE l.game_id = g.id AND l.team_id = g.away_team_id) AS awayPlayers
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT ?`).all(...args);
  return {
    sport: 'basketball',
    league: 'NBA',
    season: season || rows[0]?.season || null,
    syncedAt: readMeta(db, 'basketball.syncedAt'),
    games: rows.map(row => ({
      gameId: row.gameId,
      scheduledAt: row.scheduledAt,
      localDate: localDateKey(row.scheduledAt, timeZone),
      status: row.status,
      homeTeam: row.homeTeamId ? {id: row.homeTeamId, name: row.homeTeamName} : null,
      awayTeam: row.awayTeamId ? {id: row.awayTeamId, name: row.awayTeamName} : null,
      homeScore: row.homeScore ?? null,
      awayScore: row.awayScore ?? null,
      homePlayers: Number(row.homePlayers || 0),
      awayPlayers: Number(row.awayPlayers || 0),
      lineupAvailable: Number(row.homePlayers || 0) + Number(row.awayPlayers || 0) > 0,
    })),
  };
}

// Pre-game team context for Match Center. This intentionally uses only completed
// games before the fixture, so the display cannot leak the result being reviewed.
function teamContextBeforeGame(db, {season, before}) {
  const rows = db.prepare(`SELECT g.home_team_id AS teamId, g.home_score AS teamScore, g.away_score AS opponentScore
    FROM games g WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND g.status = 'final' AND g.scheduled_at < ? AND g.home_score IS NOT NULL AND g.away_score IS NOT NULL
    UNION ALL
    SELECT g.away_team_id AS teamId, g.away_score AS teamScore, g.home_score AS opponentScore
    FROM games g WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND g.status = 'final' AND g.scheduled_at < ? AND g.home_score IS NOT NULL AND g.away_score IS NOT NULL`).all(season, before, season, before);
  const byTeam = new Map();
  for (const row of rows) {
    const current = byTeam.get(row.teamId) || {games: 0, scored: 0, allowed: 0};
    current.games++;
    current.scored += Number(row.teamScore) || 0;
    current.allowed += Number(row.opponentScore) || 0;
    byTeam.set(row.teamId, current);
  }
  const stats = [...byTeam.entries()].map(([teamId, value]) => ({
    teamId,
    games: value.games,
    pointsPerGame: value.games ? Number((value.scored / value.games).toFixed(1)) : null,
    pointsAllowedPerGame: value.games ? Number((value.allowed / value.games).toFixed(1)) : null,
  }));
  const attackRank = [...stats].sort((a, b) => (b.pointsPerGame ?? -Infinity) - (a.pointsPerGame ?? -Infinity) || a.teamId.localeCompare(b.teamId));
  const defenseRank = [...stats].sort((a, b) => (a.pointsAllowedPerGame ?? Infinity) - (b.pointsAllowedPerGame ?? Infinity) || a.teamId.localeCompare(b.teamId));
  const ranks = new Map(stats.map(stat => [stat.teamId, {
    ...stat,
    attackRank: attackRank.findIndex(value => value.teamId === stat.teamId) + 1,
    defenseRank: defenseRank.findIndex(value => value.teamId === stat.teamId) + 1,
  }]));
  return teamId => ranks.get(teamId) || {games: 0, pointsPerGame: null, pointsAllowedPerGame: null, attackRank: null, defenseRank: null};
}

function getPlayerGameLog(db, {playerId, season, limit = 50, offset = 0, now = new Date().toISOString()}) {
  const player = db.prepare('SELECT id, COALESCE(preferred_name, display_name) AS name, birth_date AS birthDate FROM canonical_players WHERE id = ?').get(playerId);
  if (!player) return {notFound: true};
  const total = playerGameCount(db, playerId, season);
  const rows = playerRows(db, playerId, season, {limit, offset});
  const recentRows = playerRows(db, playerId, season, {limit: 5, offset: 0});
  const syncedAt = readMeta(db, 'basketball.syncedAt');
  const coverage = total > 0
    ? {available: true, games: total}
    : {available: false};
  const games = rows.map(gameLogRow);
  const currentTeam = (recentRows[0] ? gameLogRow(recentRows[0]) : games[0])?.team || null;
  return {
    player: {...player, team: currentTeam},
    season,
    syncedAt,
    coverage,
    pagination: {limit, offset, total, hasMore: offset + games.length < total},
    games,
    recentForm: recentRows.map(gameLogRow),
    teamSchedule: teamSchedule(db, currentTeam?.id, season, now),
  };
}

function getGameCenter(db, {gameId}) {
  const game = db.prepare(`SELECT g.id, g.sport, g.league, g.season, g.scheduled_at AS scheduledAt, g.status,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName, g.away_team_id AS awayTeamId, away.name AS awayTeamName,
      g.home_score AS homeScore, g.away_score AS awayScore, g.selected_source AS selectedProvider, g.updated_at AS updatedAt
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.id = ? AND g.sport = 'basketball' AND g.league = 'NBA'`).get(gameId);
  if (!game) return {notFound: true};
  const contextFor = teamContextBeforeGame(db, {season: game.season, before: game.scheduledAt});
  const availability = db.prepare(`SELECT status, COUNT(*) AS count
    FROM player_availability_evidence WHERE game_id = ? GROUP BY status`).all(gameId);
  const availabilitySummary = Object.fromEntries(availability.map(row => [row.status, Number(row.count || 0)]));
  const sourceRows = db.prepare(`SELECT DISTINCT provider, source_url AS sourceUrl, fetched_at AS fetchedAt
    FROM game_sources WHERE game_id = ? ORDER BY fetched_at DESC, source_url`).all(gameId);
  const sourceUrls = sourceRows.filter(row => row.sourceUrl).map(row => row.sourceUrl);
  const selectedSource = sourceRows.find(row => row.provider === game.selectedProvider) || sourceRows[0] || null;
  const lines = db.prepare(`SELECT l.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName, l.team_id AS teamId,
      COALESCE(pp.primary_position, l.position) AS position, pp.secondary_position AS secondaryPosition, l.started, l.played, l.availability_status AS availabilityStatus,
      l.not_played_reason AS notPlayedReason, l.minutes, l.points,
      l.counts_json AS countsJson, l.rating, COALESCE(l.source_url, gs.source_url) AS sourceUrl
    FROM player_game_lines l
    JOIN canonical_players p ON p.id = l.player_id
    LEFT JOIN player_positions pp ON pp.player_id = l.player_id AND pp.season = ?
    LEFT JOIN game_sources gs ON gs.game_id = l.game_id AND gs.provider = ?
    WHERE l.game_id = ?
    ORDER BY CASE WHEN l.points IS NULL THEN 1 ELSE 0 END, l.points DESC,
      CASE WHEN l.minutes IS NULL THEN 1 ELSE 0 END, l.minutes DESC, COALESCE(p.preferred_name, p.display_name) ASC`).all(game.season, game.selectedProvider, gameId);
  const homePlayers = [];
  const awayPlayers = [];
  let excludedPlayerLines = 0;
  for (const row of lines) {
    const formatted = {
      playerId: row.playerId,
      name: row.playerName,
      position: positionText(row.position, row.secondaryPosition),
      primaryPosition: row.position ?? null,
      secondaryPosition: row.secondaryPosition ?? null,
      pos: row.position ?? null,
      started: row.started === null || row.started === undefined ? null : Boolean(row.started),
      played: row.played === null || row.played === undefined ? true : Boolean(row.played),
      availabilityStatus: row.availabilityStatus || (row.played === 0 ? 'did-not-play' : 'played'),
      notPlayedReason: row.notPlayedReason ?? null,
      minutes: row.minutes ?? null,
      points: row.points ?? null,
      counts: parseCounts(row.countsJson),
      rating: row.rating ?? null,
      sourceUrl: row.sourceUrl ?? null,
    };
    if (row.teamId === game.homeTeamId) homePlayers.push(formatted);
    else if (row.teamId === game.awayTeamId) awayPlayers.push(formatted);
    else excludedPlayerLines++;
  }
  return {
    game: {
      id: game.id,
      sport: game.sport,
      league: game.league,
      season: game.season,
      scheduledAt: game.scheduledAt,
      status: game.status,
      homeScore: game.homeScore ?? null,
      awayScore: game.awayScore ?? null,
      selectedProvider: game.selectedProvider,
      updatedAt: game.updatedAt ?? null,
      teamContext: {
        home: contextFor(game.homeTeamId),
        away: contextFor(game.awayTeamId),
      },
      availabilitySummary,
    },
    sourceUrls,
    sourceMeta: selectedSource ? {provider: selectedSource.provider, fetchedAt: selectedSource.fetchedAt ?? null, sourceUrl: selectedSource.sourceUrl ?? null} : null,
    home: {team: {id: game.homeTeamId, name: game.homeTeamName}, players: homePlayers},
    away: {team: {id: game.awayTeamId, name: game.awayTeamName}, players: awayPlayers},
    dataQuality: {excludedPlayerLines},
  };
}

function parseMetaJson(db, key) {
  const raw = readMeta(db, key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function numberOrZero(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function freshnessFor(value, now) {
  const timestamp = Date.parse(value || '');
  const nowTimestamp = Date.parse(now || '');
  if (!Number.isFinite(timestamp) || !Number.isFinite(nowTimestamp)) return {ageHours: null, stale: false};
  const ageHours = Math.max(0, (nowTimestamp - timestamp) / 3600000);
  return {ageHours: Number(ageHours.toFixed(1)), stale: ageHours > 48};
}

function footballCanonicalHealth(db) {
  const games = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'finished' THEN 1 ELSE 0 END) AS final,
      SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) AS scheduled,
      SUM(CASE WHEN status = 'live' THEN 1 ELSE 0 END) AS live,
      SUM(CASE WHEN status = 'postponed' THEN 1 ELSE 0 END) AS postponed,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
      SUM(CASE WHEN status = 'finished' AND (home_score IS NULL OR away_score IS NULL) THEN 1 ELSE 0 END) AS finalMissingScores
    FROM football_matches`).get();
  const lineCoverage = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN position IS NULL THEN 1 ELSE 0 END) AS unknownPositions
    FROM football_player_lines`).get();
  const players = db.prepare('SELECT COUNT(*) AS n FROM football_players').get().n;
  const teams = db.prepare('SELECT COUNT(*) AS n FROM football_teams').get().n;
  const unknownPositions = numberOrZero(lineCoverage.unknownPositions);
  const unknownPositionPlayers = unknownPositions === 0 ? [] : db.prepare(`SELECT p.id, COALESCE(p.display_name, '') AS name, COUNT(*) AS lineCount
    FROM football_player_lines l JOIN football_players p ON p.id = l.player_id
    WHERE l.position IS NULL GROUP BY p.id, p.display_name
    ORDER BY lineCount DESC, p.display_name ASC LIMIT 10`).all()
    .map(row => ({id: row.id, name: row.name, lines: numberOrZero(row.lineCount)}));
  const lastUpdatedAt = db.prepare(`SELECT MAX(finished_at) AS lastUpdatedAt
    FROM football_import_runs WHERE status = 'succeeded'`).get().lastUpdatedAt || null;
  return {
    games: {
      total: numberOrZero(games.total),
      final: numberOrZero(games.final),
      scheduled: numberOrZero(games.scheduled),
      live: numberOrZero(games.live),
      postponed: numberOrZero(games.postponed),
      cancelled: numberOrZero(games.cancelled),
      finalMissingScores: numberOrZero(games.finalMissingScores),
    },
    playerLines: numberOrZero(lineCoverage.total),
    players: numberOrZero(players),
    teams: numberOrZero(teams),
    lastUpdatedAt,
  };
}

function canonicalHealth(db, sport, now) {
  const legacySource = readMeta(db, `${sport}.source`);
  const legacySeason = readMeta(db, `${sport}.season`);
  const legacySyncedAt = readMeta(db, `${sport}.syncedAt`);
  const legacyFreshness = freshnessFor(legacySyncedAt, now);
  const games = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'final' THEN 1 ELSE 0 END) AS final,
      SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) AS scheduled,
      SUM(CASE WHEN status = 'live' THEN 1 ELSE 0 END) AS live,
      SUM(CASE WHEN status = 'postponed' THEN 1 ELSE 0 END) AS postponed,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
      SUM(CASE WHEN status = 'final' AND (home_score IS NULL OR away_score IS NULL) THEN 1 ELSE 0 END) AS finalMissingScores,
      MAX(updated_at) AS lastUpdatedAt
    FROM games WHERE sport = ?`).get(sport);
  const playerLines = db.prepare(`SELECT COUNT(*) AS n FROM player_game_lines l
    JOIN games g ON g.id = l.game_id WHERE g.sport = ?`).get(sport).n;
  const players = db.prepare('SELECT COUNT(*) AS n FROM canonical_players WHERE sport = ?').get(sport).n;
  const teams = db.prepare('SELECT COUNT(*) AS n FROM canonical_teams WHERE sport = ?').get(sport).n;
  const unknownPositions = db.prepare(`SELECT COUNT(*) AS n FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    LEFT JOIN player_positions pp ON pp.player_id = l.player_id AND pp.season = g.season
    WHERE g.sport = ? AND COALESCE(pp.primary_position, l.position) IS NULL`).get(sport).n;
  const unknownPositionPlayers = db.prepare(`SELECT p.id, COALESCE(p.preferred_name, p.display_name) AS name, COUNT(*) AS lineCount
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    JOIN canonical_players p ON p.id = l.player_id
    LEFT JOIN player_positions pp ON pp.player_id = l.player_id AND pp.season = g.season
    WHERE g.sport = ? AND COALESCE(pp.primary_position, l.position) IS NULL
    GROUP BY p.id, p.display_name, p.preferred_name ORDER BY lineCount DESC, COALESCE(p.preferred_name, p.display_name) ASC LIMIT 10`).all(sport)
    .map(row => ({id: row.id, name: row.name, lines: numberOrZero(row.lineCount)}));
  const unresolvedIdentities = db.prepare(`SELECT COUNT(*) AS n FROM player_aliases a
    JOIN canonical_players p ON p.id = a.canonical_player_id
    WHERE p.sport = ? AND a.resolution = 'unresolved'`).get(sport).n;
  const canonical = sport === 'football' ? footballCanonicalHealth(db) : {
    games: {
      total: numberOrZero(games.total),
      final: numberOrZero(games.final),
      scheduled: numberOrZero(games.scheduled),
      live: numberOrZero(games.live),
      postponed: numberOrZero(games.postponed),
      cancelled: numberOrZero(games.cancelled),
      finalMissingScores: numberOrZero(games.finalMissingScores),
    },
    playerLines: numberOrZero(playerLines),
    players: numberOrZero(players),
    teams: numberOrZero(teams),
    lastUpdatedAt: games.lastUpdatedAt || null,
  };
  return {
    legacy: {
      source: legacySource,
      season: legacySeason,
      syncedAt: legacySyncedAt,
      ageHours: legacyFreshness.ageHours,
      stale: legacyFreshness.stale,
      coverage: parseMetaJson(db, `${sport}.coverage`),
    },
    canonical,
    unresolvedIdentities: numberOrZero(unresolvedIdentities),
    unknownPositions: numberOrZero(unknownPositions),
    unknownPositionPlayers,
  };
}

function importRunWarnings(run) {
  const messages = Array.isArray(run.summary?.warnings) ? run.summary.warnings : [];
  const grouped = new Map();
  for (const warning of messages) {
    if (warning && typeof warning === 'object') {
      const type = String(warning.type || warning.kind || 'warning');
      const current = grouped.get(`type:${type}`) || {label: type, count: 0};
      current.count += 1;
      grouped.set(`type:${type}`, current);
      continue;
    }
    const message = String(warning);
    const current = grouped.get(`message:${message}`) || {label: message, count: 0};
    current.count += 1;
    grouped.set(`message:${message}`, current);
  }
  return [...grouped.values()].map(({label, count}) => ({
    severity: 'warning',
    kind: 'import-run',
    runId: run.id,
    message: count > 1 ? `${count} ${label} warning(s)` : label,
  }));
}

function getDataHealth(db, {now = new Date().toISOString(), runLimit = 20} = {}) {
  const sports = Object.fromEntries(['football', 'basketball'].map(sport => [sport, canonicalHealth(db, sport, now)]));
  const sources = db.prepare(`SELECT g.sport, gs.provider, COUNT(DISTINCT gs.game_id) AS games,
      MAX(gs.fetched_at) AS lastFetchedAt
    FROM game_sources gs JOIN games g ON g.id = gs.game_id
    GROUP BY g.sport, gs.provider
    ORDER BY lastFetchedAt DESC, g.sport ASC, gs.provider ASC`).all().map(row => ({
    sport: row.sport,
    provider: row.provider,
    games: numberOrZero(row.games),
    lastFetchedAt: row.lastFetchedAt || null,
  }));
  const runs = listImportRuns(db).slice().reverse().slice(0, runLimit);
  const warnings = [];
  for (const run of runs) {
    warnings.push(...importRunWarnings(run));
  }
  for (const [sport, health] of Object.entries(sports)) {
    if (health.legacy.stale && health.legacy.source && health.legacy.source !== 'sample') {
      warnings.push({severity: 'warning', kind: 'stale-legacy-source', sport, message: `${sport} legacy data is stale (${health.legacy.ageHours} hours old)`});
    }
    if (health.canonical.games.total === 0 && health.legacy.source && health.legacy.source !== 'sample') {
      warnings.push({severity: 'warning', kind: 'no-canonical-coverage', sport, message: `${sport} has no canonical games; legacy ${health.legacy.source} data is not available to canonical views`});
    }
    if (health.canonical.games.finalMissingScores > 0) {
      warnings.push({severity: 'error', kind: 'missing-final-score', sport, message: `${health.canonical.games.finalMissingScores} final game(s) have missing scores`});
    }
    if (health.unresolvedIdentities > 0) {
      warnings.push({severity: 'warning', kind: 'unresolved-identity', sport, message: `${health.unresolvedIdentities} player identity(ies) remain unresolved`});
    }
    if (health.unknownPositions > 0) {
      warnings.push({severity: 'info', kind: 'unknown-position', sport, message: `${health.unknownPositions} player-game line(s) have no resolved position`});
    }
  }
  return {generatedAt: now, sports, sources, runs, warnings};
}

module.exports = {COUNT_KEYS, parseCounts, resultFor, getPlayerGameLog, getGameCenter, listBasketballGames, getDataHealth};
