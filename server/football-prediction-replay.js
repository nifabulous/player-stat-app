'use strict';

// Point-in-time football training export. The replay walks canonical matches in chronological order,
// emits features from the state accumulated before each match, then adds that match to the state.
// It never mutates the database and deliberately keeps provider-missing values as null.

const fs = require('node:fs');
const path = require('node:path');
const {normalizeText, teamKey} = require('./football-normalize');

const REPLAY_SCHEMA_VERSION = 1;
const TARGET_KEYS = Object.freeze([
  'minutes', 'goals', 'assists', 'shots', 'shotsOnTarget', 'shotsOutsideBox', 'keyPasses', 'passes',
  'passesCompleted', 'tackles', 'interceptions', 'aerialsAttempted', 'aerialsWon', 'fouls', 'offsides',
  'yellowCards', 'redCards', 'xg', 'xa', 'shotsOnTargetFaced', 'xgotFaced', 'saves', 'rating',
]);
const STAT_COLUMNS = Object.freeze([
  'goals', 'own_goals', 'assists', 'shots', 'shots_on_target', 'shots_outside_box', 'key_passes', 'passes',
  'passes_completed', 'tackles', 'interceptions', 'aerials_attempted', 'aerials_won', 'fouls', 'offsides',
  'yellow_cards', 'red_cards', 'xg', 'xa', 'shots_on_target_faced', 'xgot_faced', 'saves', 'rating',
]);

function numberOrNull(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
}

function seasonStartYear(label) {
  const match = String(label || '').match(/^(\d{4})/);
  return match ? Number(match[1]) : null;
}

function dateValue(value) {
  const text = String(value || '');
  if (!text) return null;
  const parsed = Date.parse(text.includes('T') ? text : `${text}T12:00:00Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

function scheduledAt(row) {
  const parsed = dateValue(row.kickoffTime) ?? dateValue(row.matchDate);
  return parsed === null ? null : new Date(parsed).toISOString();
}

function cutoffAt(scheduled, leadTimeMs) {
  const parsed = dateValue(scheduled);
  return parsed === null ? null : new Date(parsed - leadTimeMs).toISOString();
}

function daysBetween(later, earlier) {
  if (later === null || earlier === null || later < earlier) return null;
  return Number(((later - earlier) / 86400000).toFixed(2));
}

function statValue(row, key) {
  const sourceKey = {
    minutes: 'minutes', goals: 'goals', assists: 'assists', shots: 'shots', shotsOnTarget: 'shotsOnTarget',
    shotsOutsideBox: 'shotsOutsideBox', keyPasses: 'keyPasses', passes: 'passes', passesCompleted: 'passesCompleted',
    tackles: 'tackles', interceptions: 'interceptions', aerialsAttempted: 'aerialsAttempted', aerialsWon: 'aerialsWon',
    fouls: 'fouls', offsides: 'offsides', yellowCards: 'yellowCards', redCards: 'redCards', xg: 'xg', xa: 'xa',
    shotsOnTargetFaced: 'shotsOnTargetFaced', xgotFaced: 'xgotFaced', saves: 'saves', rating: 'rating',
  }[key] || key;
  return numberOrNull(row[sourceKey]);
}

function targetFromLine(line) {
  return Object.fromEntries(TARGET_KEYS.map(key => [key, statValue(line, key)]));
}

function measuredAverage(entries, key) {
  const values = entries.map(entry => entry[key]).filter(value => value !== null && value !== undefined && Number.isFinite(Number(value)));
  if (!values.length) return null;
  return Number((values.reduce((total, value) => total + Number(value), 0) / values.length).toFixed(4));
}

function measuredSum(entries, key) {
  const values = entries.map(entry => entry[key]).filter(value => value !== null && value !== undefined && Number.isFinite(Number(value)));
  return values.length ? values.reduce((total, value) => total + Number(value), 0) : null;
}

function rollingStats(entries) {
  return {
    minutes: measuredAverage(entries, 'minutes'),
    goals: measuredSum(entries, 'goals'),
    assists: measuredSum(entries, 'assists'),
    shots: measuredSum(entries, 'shots'),
    shotsOnTarget: measuredSum(entries, 'shotsOnTarget'),
    rating: measuredAverage(entries, 'rating'),
  };
}

function teamState() {
  return {matches: 0, goalsFor: 0, goalsAgainst: 0, points: 0, lastAt: null};
}

function playerState() {
  return {appearances: [], starts: 0, unused: 0, lineupApps: 0, lastLineupRole: null, lastAppearanceAt: null, lastLineupAt: null};
}

function availabilityKey(competitionId, playerName, teamName = null) {
  const name = normalizeText(playerName);
  const scope = teamKey(teamName) || normalizeText(teamName);
  return name ? `${competitionId}:${scope || '?'}:${name}` : null;
}

function teamFeature(state, at) {
  const priorMatches = state?.matches || 0;
  return {
    priorMatches,
    priorGoalsFor: priorMatches ? state.goalsFor : 0,
    priorGoalsAgainst: priorMatches ? state.goalsAgainst : 0,
    priorPoints: priorMatches ? state.points : 0,
    goalsForPerMatch: priorMatches ? Number((state.goalsFor / priorMatches).toFixed(4)) : null,
    goalsAgainstPerMatch: priorMatches ? Number((state.goalsAgainst / priorMatches).toFixed(4)) : null,
    pointsPerMatch: priorMatches ? Number((state.points / priorMatches).toFixed(4)) : null,
    restDays: daysBetween(at, state?.lastAt),
  };
}

function playerFeature(state, opponentId, at, windowSize, availability = state) {
  const appearances = state?.appearances || [];
  const last5 = appearances.slice(-windowSize);
  const versus = appearances.filter(entry => entry.opponentId === opponentId);
  const lineupApps = availability?.lineupApps || 0;
  return {
    priorAppearances: appearances.length,
    priorMinutes: measuredSum(appearances, 'minutes'),
    last5: rollingStats(last5),
    vsOpponent: {
      priorAppearances: versus.length,
      minutes: measuredSum(versus, 'minutes'),
      goals: measuredSum(versus, 'goals'),
      assists: measuredSum(versus, 'assists'),
    },
    priorStarterRate: lineupApps ? Number(((availability.starts || 0) / lineupApps).toFixed(4)) : null,
    priorLineupApps: lineupApps,
    priorStarts: availability?.starts || 0,
    priorUnused: availability?.unused || 0,
    priorUnusedRate: lineupApps ? Number(((availability.unused || 0) / lineupApps).toFixed(4)) : null,
    lastLineupRole: availability?.lastLineupRole || null,
    lineupRestDays: daysBetween(at, availability?.lastLineupAt),
    restDays: daysBetween(at, state?.lastAppearanceAt),
  };
}

function competitionFilter(db, competition) {
  if (!competition) return null;
  const row = db.prepare(`SELECT id FROM football_competitions
    WHERE id = ? OR lower(name) = lower(?) LIMIT 1`).get(String(competition), String(competition));
  if (!row) throw new Error(`unknown football competition "${competition}"`);
  return row.id;
}

function loadMatches(db, {competition = null, season = null, fromSeason = null, toSeason = null} = {}) {
  const competitionId = competitionFilter(db, competition);
  const clauses = ["m.status = 'finished'", 'm.home_score IS NOT NULL', 'm.away_score IS NOT NULL'];
  const params = [];
  if (competitionId) { clauses.push('s.competition_id = ?'); params.push(competitionId); }
  if (season) { clauses.push('s.label = ?'); params.push(String(season)); }
  const rows = db.prepare(`SELECT m.id AS gameId, sm.source_match_id AS sourceMatchId,
      s.id AS seasonId, s.label AS season, s.competition_id AS competitionId, c.name AS competition,
      m.match_date AS matchDate, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId,
      home.name AS homeTeamName, m.away_team_id AS awayTeamId, away.name AS awayTeamName,
      m.home_score AS homeScore, m.away_score AS awayScore, m.lines_source AS linesSource,
      m.lineups_source AS lineupsSource
    FROM football_matches m
    JOIN football_seasons s ON s.id = m.season_id
    JOIN football_competitions c ON c.id = s.competition_id
    JOIN football_teams home ON home.id = m.home_team_id
    JOIN football_teams away ON away.id = m.away_team_id
    LEFT JOIN football_source_matches sm ON sm.match_id = m.id AND sm.source = m.lines_source
    WHERE ${clauses.join(' AND ')}
    ORDER BY m.match_date ASC, COALESCE(m.kickoff_time, '') ASC, m.id ASC`).all(...params);
  const minYear = fromSeason === null ? null : Number(fromSeason);
  const maxYear = toSeason === null ? null : Number(toSeason);
  return rows.filter(row => {
    const year = seasonStartYear(row.season);
    return (minYear === null || year === null || year >= minYear) && (maxYear === null || year === null || year <= maxYear);
  }).map(row => ({...row, scheduledAt: scheduledAt(row)}));
}

function loadLines(db, matches) {
  if (!matches.length) return new Map();
  const matchIds = matches.map(row => row.gameId);
  const placeholders = matchIds.map(() => '?').join(',');
  const lines = db.prepare(`SELECT l.match_id AS gameId, l.player_id AS playerId, p.display_name AS playerName,
      l.team_id AS teamId, t.name AS teamName,
      CASE WHEN l.source_team_id = sm.home_source_team_id THEN 'home'
        WHEN l.source_team_id = sm.away_source_team_id THEN 'away' END AS teamSide,
      CASE WHEN l.source_team_id = sm.home_source_team_id THEN sm.home_source_team_name
        WHEN l.source_team_id = sm.away_source_team_id THEN sm.away_source_team_name END AS sourceTeamName,
      l.position, l.minutes, ${STAT_COLUMNS.map(column => `l.${column} AS ${column}`).join(', ')}
    FROM football_player_lines l
    JOIN football_players p ON p.id = l.player_id
    LEFT JOIN football_teams t ON t.id = l.team_id
    JOIN football_matches m ON m.id = l.match_id AND l.source = m.lines_source
    LEFT JOIN football_source_matches sm ON sm.match_id = m.id AND sm.source = l.source
    WHERE l.match_id IN (${placeholders})
    ORDER BY l.match_id, l.player_id`).all(...matchIds);
  const grouped = new Map();
  for (const line of lines) {
    if (!grouped.has(line.gameId)) grouped.set(line.gameId, []);
    grouped.get(line.gameId).push(line);
  }
  return grouped;
}

function loadLineups(db, matches) {
  if (!matches.length) return new Map();
  const matchIds = matches.map(row => row.gameId);
  const placeholders = matchIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT l.match_id AS gameId, l.player_id AS playerId, p.display_name AS playerName,
      l.team_id AS teamId, t.name AS teamName,
      CASE WHEN l.source_team_id = sm.home_source_team_id THEN 'home'
        WHEN l.source_team_id = sm.away_source_team_id THEN 'away' END AS teamSide,
      CASE WHEN l.source_team_id = sm.home_source_team_id THEN sm.home_source_team_name
        WHEN l.source_team_id = sm.away_source_team_id THEN sm.away_source_team_name END AS sourceTeamName,
      l.role
    FROM football_lineups l JOIN football_players p ON p.id = l.player_id
      LEFT JOIN football_teams t ON t.id = l.team_id
      JOIN football_matches m ON m.id = l.match_id AND l.source = m.lineups_source
      LEFT JOIN football_source_matches sm ON sm.match_id = m.id AND sm.source = l.source
    WHERE l.match_id IN (${placeholders})`).all(...matchIds);
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.gameId)) grouped.set(row.gameId, []);
    grouped.get(row.gameId).push(row);
  }
  return grouped;
}

function replayFootballSeason(db, {
  competition = null, season = null, fromSeason = null, toSeason = null, from = null, to = null,
  leadTimeMs = 60 * 60 * 1000, rollingWindow = 5, onRow = null,
} = {}) {
  if (!Number.isSafeInteger(rollingWindow) || rollingWindow < 1) throw new Error('rollingWindow must be a positive integer');
  if (!Number.isSafeInteger(leadTimeMs) || leadTimeMs < 0) throw new Error('leadTimeMs must be a non-negative integer');
  const matches = loadMatches(db, {competition, season, fromSeason, toSeason});
  const linesByMatch = loadLines(db, matches);
  const lineupsByMatch = loadLineups(db, matches);
  const teams = new Map();
  const players = new Map();
  // Provider lineups and stat lines can point at different canonical player rows. Keep a
  // conservative name-keyed availability state so historical roles are not silently lost.
  const availability = new Map();
  const output = [];
  const fromAt = from ? dateValue(from) : null;
  const toAt = to ? dateValue(to) : null;
  if (from && fromAt === null) throw new Error(`invalid replay from date: ${from}`);
  if (to && toAt === null) throw new Error(`invalid replay to date: ${to}`);
  const keyForTeam = (competitionId, teamId) => `${competitionId}:${teamId}`;
  const keyForPlayer = (competitionId, playerId) => `${competitionId}:${playerId}`;
  const getTeam = (competitionId, teamId) => {
    const key = keyForTeam(competitionId, teamId);
    if (!teams.has(key)) teams.set(key, teamState());
    return teams.get(key);
  };
  const getPlayer = (competitionId, playerId) => {
    const key = keyForPlayer(competitionId, playerId);
    if (!players.has(key)) players.set(key, playerState());
    return players.get(key);
  };
  const getAvailability = (competitionId, playerName, teamName) => {
    const key = availabilityKey(competitionId, playerName, teamName);
    if (!key) return null;
    if (!availability.has(key)) availability.set(key, playerState());
    return availability.get(key);
  };
  let matchesSeen = 0;
  let matchesWithLines = 0;
  let rows = 0;
  for (const match of matches) {
    const at = dateValue(match.scheduledAt);
    if (at === null) continue;
    matchesSeen += 1;
    const cutoff = cutoffAt(match.scheduledAt, leadTimeMs);
    const homeTeam = getTeam(match.competitionId, match.homeTeamId);
    const awayTeam = getTeam(match.competitionId, match.awayTeamId);
    const targetLines = linesByMatch.get(match.gameId) || [];
    if (targetLines.length) matchesWithLines += 1;
    const targetWindow = (fromAt === null || at >= fromAt) && (toAt === null || at < toAt);
    const sides = new Map([
      [match.homeTeamId, {team: homeTeam, opponent: awayTeam, home: true, teamName: match.homeTeamName, opponentName: match.awayTeamName}],
      [match.awayTeamId, {team: awayTeam, opponent: homeTeam, home: false, teamName: match.awayTeamName, opponentName: match.homeTeamName}],
    ]);
    for (const line of targetLines) {
      if (!targetWindow) continue;
      const side = line.teamSide === 'home' ? sides.get(match.homeTeamId)
        : line.teamSide === 'away' ? sides.get(match.awayTeamId) : sides.get(line.teamId);
      if (!side) continue;
      const player = getPlayer(match.competitionId, line.playerId);
      const playerAvailability = getAvailability(match.competitionId, line.playerName,
        line.sourceTeamName || line.teamName || line.teamSide || (line.teamId === match.homeTeamId ? 'home' : 'away'));
      const row = {
        schemaVersion: REPLAY_SCHEMA_VERSION,
        sport: 'football',
        replayId: `football-replay:${match.gameId}:${line.playerId}`,
        gameId: match.gameId,
        sourceMatchId: match.sourceMatchId || null,
        competitionId: match.competitionId,
        competition: match.competition,
        seasonId: match.seasonId,
        season: match.season,
        playerId: line.playerId,
        playerName: line.playerName,
        teamId: line.teamId,
        teamName: side.teamName,
        opponentId: match.homeTeamId === line.teamId ? match.awayTeamId : match.homeTeamId,
        opponentName: side.opponentName,
        scheduledAt: match.scheduledAt,
        cutoffAt: cutoff,
        generatedAt: cutoff,
        featureSnapshot: {
          home: side.home,
          position: line.position || null,
          player: playerFeature(player, side.home ? match.awayTeamId : match.homeTeamId,
            at, rollingWindow, playerAvailability || player),
          team: teamFeature(side.team, at),
          opponent: teamFeature(side.opponent, at),
        },
        target: targetFromLine(line),
      };
      rows += 1;
      if (onRow) onRow(row);
      else output.push(row);
    }
    // Add the target match to the state only after every forecast row has been emitted.
    const homePoints = match.homeScore > match.awayScore ? 3 : match.homeScore === match.awayScore ? 1 : 0;
    const awayPoints = match.awayScore > match.homeScore ? 3 : match.homeScore === match.awayScore ? 1 : 0;
    homeTeam.matches += 1; homeTeam.goalsFor += match.homeScore; homeTeam.goalsAgainst += match.awayScore; homeTeam.points += homePoints; homeTeam.lastAt = at;
    awayTeam.matches += 1; awayTeam.goalsFor += match.awayScore; awayTeam.goalsAgainst += match.homeScore; awayTeam.points += awayPoints; awayTeam.lastAt = at;
    for (const line of targetLines) {
      const state = getPlayer(match.competitionId, line.playerId);
      const entry = Object.fromEntries(TARGET_KEYS.map(key => [key, statValue(line, key)]));
      entry.opponentId = line.teamSide === 'home' || line.teamId === match.homeTeamId ? match.awayTeamId : match.homeTeamId;
      entry.at = at;
      state.appearances.push(entry);
      state.lastAppearanceAt = at;
    }
    for (const lineup of lineupsByMatch.get(match.gameId) || []) {
      const state = getPlayer(match.competitionId, lineup.playerId);
      const availabilityState = getAvailability(match.competitionId, lineup.playerName,
        lineup.sourceTeamName || lineup.teamName || lineup.teamSide);
      state.lineupApps += 1;
      if (lineup.role === 'starter') state.starts += 1;
      if (lineup.role === 'sub_unused') state.unused += 1;
      state.lastLineupRole = lineup.role;
      state.lastLineupAt = state.lastLineupAt === null ? at : Math.max(state.lastLineupAt, at);
      if (availabilityState && availabilityState !== state) {
        availabilityState.lineupApps += 1;
        if (lineup.role === 'starter') availabilityState.starts += 1;
        if (lineup.role === 'sub_unused') availabilityState.unused += 1;
        availabilityState.lastLineupRole = lineup.role;
        availabilityState.lastLineupAt = availabilityState.lastLineupAt === null ? at : Math.max(availabilityState.lastLineupAt, at);
      }
    }
  }
  return onRow ? {rows, matchesSeen, matchesWithLines} : output;
}

function writeFootballReplayExport(db, {outputPath, ...options} = {}) {
  if (typeof outputPath !== 'string' || !outputPath.trim()) throw new Error('outputPath is required');
  const resolvedPath = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolvedPath), {recursive: true});
  if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).size > 0) {
    // The replay is reproducible, but replacing a non-empty export should still be explicit.
    if (options.replaceExisting !== true) throw new Error(`refusing to replace non-empty replay export ${resolvedPath}; pass --replace`);
  }
  const temporaryPath = `${resolvedPath}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(temporaryPath, 'w');
  let buffer = '';
  const flush = () => { if (buffer) { fs.writeSync(fd, buffer); buffer = ''; } };
  try {
    const summary = replayFootballSeason(db, {...options, onRow: row => {
      buffer += `${JSON.stringify(row)}\n`;
      if (buffer.length >= 1024 * 1024) flush();
    }});
    flush();
    fs.closeSync(fd);
    fs.renameSync(temporaryPath, resolvedPath);
    return {...summary, schemaVersion: REPLAY_SCHEMA_VERSION, outputPath: resolvedPath};
  } catch (error) {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(temporaryPath); } catch {}
    throw error;
  }
}

module.exports = {
  REPLAY_SCHEMA_VERSION,
  TARGET_KEYS,
  replayFootballSeason,
  writeFootballReplayExport,
  seasonStartYear,
  targetFromLine,
};
