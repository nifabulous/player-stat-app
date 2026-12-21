'use strict';

// Forward-looking football availability context. FPL is the only current public
// source, so this module keeps the source status and its uncertainty visible and
// never infers a starting XI from an injury feed.

const {teamKey} = require('./football-normalize');
const {memoByDbVersion} = require('./read-cache');

const STATUS_MAP = Object.freeze({
  a: 'available', available: 'available',
  d: 'questionable', doubtful: 'questionable',
  i: 'out', injured: 'out',
  s: 'out', suspended: 'out',
  u: 'out', n: 'out', unavailable: 'out',
});

function normalizedStatus(value) {
  return STATUS_MAP[String(value || '').trim().toLowerCase()] || 'unknown';
}

function finiteChance(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed / 100 : null;
}

function chanceOfPlaying(row) {
  const status = normalizedStatus(row.status);
  if (status === 'out') return 0;
  const reported = finiteChance(row.chanceOfPlayingNextRound) ?? finiteChance(row.chanceOfPlayingThisRound);
  if (reported !== null) return reported;
  if (status === 'available') return 1;
  if (status === 'questionable') return 0.5;
  return null;
}

function validCutoff(value, label) {
  const parsed = Date.parse(String(value || ''));
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be an ISO timestamp`);
  return new Date(parsed).toISOString();
}

function matchObservedAt(row) {
  const kickoff = String(row.kickoffTime || '');
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(kickoff) && row.matchDate) return `${row.matchDate}T${kickoff.length === 5 ? `${kickoff}:00` : kickoff}Z`;
  if (Number.isFinite(Date.parse(kickoff))) return new Date(Date.parse(kickoff)).toISOString();
  return row.matchDate ? `${row.matchDate}T12:00:00.000Z` : null;
}

function latestStatusRows(db, {seasonLabel, cutoffAt, teamIds = [], playerIds = []} = {}) {
  // One season holds every daily snapshot and each forecast reads it, so the ordered rows are shared.
  const rows = memoByDbVersion(db, `fpl-status-rows|${seasonLabel}`, () => db.prepare(`SELECT s.captured_at AS capturedAt, s.source_player_id AS sourcePlayerId,
      s.player_id AS playerId, p.display_name AS playerName, s.team_source_id AS teamSourceId,
      team.entity_id AS teamId, team.source_name AS teamName, s.status, s.news,
      s.chance_of_playing_next_round AS chanceOfPlayingNextRound,
      s.chance_of_playing_this_round AS chanceOfPlayingThisRound
    FROM football_player_status_snapshots s
    JOIN football_players p ON p.id = s.player_id
    LEFT JOIN football_source_ids team
      ON team.source = 'fpl' AND team.kind = 'team'
      AND team.source_id = s.season_label || ':' || s.team_source_id
    WHERE s.source = 'fpl' AND s.season_label = ? AND s.captured_at IS NOT NULL
      AND s.player_id IS NOT NULL
    ORDER BY s.captured_at DESC, s.source_player_id DESC`).all(seasonLabel));
  const wantedTeams = new Set(teamIds.filter(Boolean));
  const wantedPlayers = new Set(playerIds.filter(Boolean));
  const latest = new Map();
  for (const row of rows) {
    if (row.capturedAt > cutoffAt) continue;
    if (wantedTeams.size && !wantedTeams.has(row.teamId)) continue;
    if (wantedPlayers.size && !wantedPlayers.has(row.playerId)) continue;
    if (!latest.has(row.playerId)) latest.set(row.playerId, row);
  }
  return [...latest.values()].sort((a, b) => String(a.playerName).localeCompare(String(b.playerName)));
}

function historicalLineupRows(db, players, cutoffAt) {
  if (!players.length) return [];
  const names = [...new Set(players.map(row => row.playerName).filter(Boolean))];
  if (!names.length) return [];
  const placeholders = names.map(() => '?').join(',');
  return db.prepare(`SELECT p.display_name AS playerName, l.role, m.match_date AS matchDate,
      m.kickoff_time AS kickoffTime,
      CASE WHEN l.source_team_id = sm.home_source_team_id THEN sm.home_source_team_name
        WHEN l.source_team_id = sm.away_source_team_id THEN sm.away_source_team_name END AS sourceTeamName
    FROM football_players p INDEXED BY football_players_display_name_idx
    JOIN football_lineups l INDEXED BY football_lineups_player_idx ON p.id = l.player_id
    JOIN football_matches m ON m.id = l.match_id AND m.status = 'finished' AND l.source = m.lineups_source
    LEFT JOIN football_source_matches sm ON sm.match_id = m.id AND sm.source = l.source
    WHERE p.display_name IN (${placeholders}) AND m.match_date < substr(?, 1, 10)
    ORDER BY m.match_date DESC, m.kickoff_time DESC`).all(...names, cutoffAt);
}

function lineupStats(db, players, cutoffAt) {
  const rows = historicalLineupRows(db, players, cutoffAt);
  const byName = new Map();
  for (const row of rows) {
    const key = String(row.playerName || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(row);
  }
  const stats = new Map();
  for (const player of players) {
    const key = String(player.playerName || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const candidates = byName.get(key) || [];
    const wantedTeam = teamKey(player.teamName || '');
    const exactTeam = candidates.filter(row => row.sourceTeamName && teamKey(row.sourceTeamName) === wantedTeam);
    const selected = exactTeam.length ? exactTeam : candidates;
    if (!selected.length) continue;
    const starts = selected.filter(row => row.role === 'starter').length;
    const unused = selected.filter(row => row.role === 'sub_unused').length;
    const subUsed = selected.filter(row => row.role === 'sub_used').length;
    const starterRate = starts / selected.length;
    stats.set(player.playerId, {
      appearances: selected.length, starts, subUsed, unused,
      starterRate: Number(starterRate.toFixed(4)),
      lastRole: selected[0].role || null,
      lastObservedAt: matchObservedAt(selected[0]),
    });
  }
  return stats;
}

function expectedRole(status, historical) {
  if (status === 'out') return 'out';
  if (!historical) return null;
  if (historical.starterRate >= 0.65) return 'starter-likely';
  if (historical.starterRate >= 0.35) return 'rotation';
  return 'bench-likely';
}

function emptyConfirmedLineup(matchId) {
  return {
    matchId, confirmed: false, source: null, observedAt: null,
    teams: {home: {teamId: null, teamName: null, starters: [], subUsed: [], subUnused: []},
      away: {teamId: null, teamName: null, starters: [], subUsed: [], subUnused: []}},
  };
}

function getConfirmedFootballLineup(db, {matchId, cutoffAt = new Date().toISOString()} = {}) {
  if (!matchId) throw new Error('matchId is required');
  const cutoff = validCutoff(cutoffAt, 'cutoffAt');
  const match = db.prepare(`SELECT m.id AS matchId, m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId,
      home.name AS homeTeamName, away.name AS awayTeamName, m.lineups_source AS source,
      m.lineups_observed_at AS observedAt
    FROM football_matches m
    JOIN football_teams home ON home.id = m.home_team_id
    JOIN football_teams away ON away.id = m.away_team_id
    WHERE m.id = ?`).get(String(matchId));
  if (!match) return emptyConfirmedLineup(String(matchId));
  const result = emptyConfirmedLineup(match.matchId);
  result.teams.home.teamId = match.homeTeamId;
  result.teams.home.teamName = match.homeTeamName;
  result.teams.away.teamId = match.awayTeamId;
  result.teams.away.teamName = match.awayTeamName;
  if (!match.source || !match.observedAt || Date.parse(match.observedAt) > Date.parse(cutoff)) return result;
  const rows = db.prepare(`SELECT l.source_player_id AS sourcePlayerId, l.player_id AS playerId,
      p.display_name AS playerName, l.source_team_id AS sourceTeamId, l.team_id AS teamId, l.role
    FROM football_lineups l JOIN football_players p ON p.id = l.player_id
    WHERE l.match_id = ? AND l.source = ? ORDER BY l.team_id, l.role, p.display_name`).all(match.matchId, match.source);
  if (!rows.length) return result;
  result.confirmed = true;
  result.source = match.source;
  result.observedAt = match.observedAt;
  for (const row of rows) {
    const side = row.teamId === match.homeTeamId ? result.teams.home : row.teamId === match.awayTeamId ? result.teams.away : null;
    if (!side) continue;
    const player = {sourcePlayerId: row.sourcePlayerId, playerId: row.playerId, playerName: row.playerName, sourceTeamId: row.sourceTeamId, role: row.role};
    if (row.role === 'starter') side.starters.push(player);
    else if (row.role === 'sub_used') side.subUsed.push(player);
    else side.subUnused.push(player);
  }
  return result;
}

function getUpcomingFootballAvailability(db, {
  seasonLabel,
  cutoffAt = new Date().toISOString(),
  teamIds = [],
  playerIds = [],
  now = new Date().toISOString(),
  staleAfterHours = 48,
} = {}) {
  if (!seasonLabel || typeof seasonLabel !== 'string') throw new Error('seasonLabel is required');
  const asOf = validCutoff(cutoffAt, 'cutoffAt');
  const observedNow = validCutoff(now, 'now');
  const rows = latestStatusRows(db, {seasonLabel, cutoffAt: asOf, teamIds, playerIds});
  const historical = lineupStats(db, rows, asOf);
  const players = rows.map(row => {
    const status = normalizedStatus(row.status);
    const chance = chanceOfPlaying(row);
    const historicalLineup = historical.get(row.playerId) || null;
    return {
      playerId: row.playerId,
      playerName: row.playerName,
      teamId: row.teamId || null,
      status,
      rawStatus: row.status || null,
      chanceOfPlaying: chance,
      news: row.news || null,
      expectedRole: expectedRole(status, historicalLineup),
      starterStatus: historicalLineup ? (historicalLineup.starterRate >= 0.65 ? 'likely' : historicalLineup.starterRate >= 0.35 ? 'rotation' : 'unlikely') : 'unknown',
      starterStatusBasis: historicalLineup ? 'historical-lineups' : null,
      historicalLineup,
      source: 'fpl',
      observedAt: row.capturedAt,
    };
  });
  const capturedAt = rows.length ? rows.reduce((latest, row) => String(row.capturedAt) > String(latest) ? row.capturedAt : latest, rows[0].capturedAt) : null;
  const ageHours = capturedAt === null ? null : Math.max(0, (Date.parse(observedNow) - Date.parse(capturedAt)) / 3600000);
  const coverage = {
    players: players.length,
    available: players.filter(row => row.status === 'available').length,
    questionable: players.filter(row => row.status === 'questionable').length,
    out: players.filter(row => row.status === 'out').length,
    unknown: players.filter(row => row.status === 'unknown').length,
  };
  return {
    source: players.length ? 'fpl' : null,
    season: seasonLabel,
    asOf,
    capturedAt,
    freshness: {ageHours: ageHours === null ? null : Number(ageHours.toFixed(2)), stale: ageHours === null ? true : ageHours > staleAfterHours},
    coverage,
    players,
  };
}

function recentTeamRedCardSuspensions(db, {teamId, cutoffAt}) {
  const cutoffDate = String(cutoffAt || '').slice(0, 10);
  const lastMatch = db.prepare(`SELECT m.id AS matchId, m.match_date AS matchDate
    FROM football_matches m
    WHERE (m.home_team_id = ? OR m.away_team_id = ?) AND m.status = 'finished'
      AND m.match_date < ?
    ORDER BY m.match_date DESC, COALESCE(m.kickoff_time, '') DESC, m.id DESC LIMIT 1`).get(teamId, teamId, cutoffDate);
  if (!lastMatch) return [];
  return db.prepare(`SELECT l.player_id AS playerId, p.display_name AS playerName, l.minutes
    FROM football_player_lines l JOIN football_players p ON p.id = l.player_id
    WHERE l.match_id = ? AND l.team_id = ? AND COALESCE(l.red_cards, 0) > 0
    GROUP BY l.player_id`).all(lastMatch.matchId, teamId);
}

function recentRegularStarterCount(db, {teamId, cutoffAt, minStarts = 3}) {
  const cutoffDate = String(cutoffAt || '').slice(0, 10);
  const recentMatches = db.prepare(`SELECT m.id
    FROM football_matches m
    WHERE (m.home_team_id = ? OR m.away_team_id = ?) AND m.status = 'finished'
      AND m.lineups_source IS NOT NULL AND m.match_date < ?
    ORDER BY m.match_date DESC, COALESCE(m.kickoff_time, '') DESC, m.id DESC LIMIT 5`).all(teamId, teamId, cutoffDate);
  if (recentMatches.length < 3) return [];
  const ids = recentMatches.map(row => row.id);
  return db.prepare(`SELECT l.player_id AS playerId, COUNT(*) AS starts
    FROM football_lineups l
    JOIN football_matches m ON m.id = l.match_id AND l.source = m.lineups_source
    WHERE l.match_id IN (${ids.map(() => '?').join(',')}) AND l.team_id = ? AND l.role = 'starter'
    GROUP BY l.player_id HAVING COUNT(*) >= ?`).all(...ids, teamId, minStarts);
}

function getTeamMatchAvailability(db, {matchId = null, teamId, seasonLabel = '2026/27', cutoffAt = new Date().toISOString()} = {}) {
  const unknown = {
    source: null, capturedAt: null, stale: true, players: 0, available: 0, questionable: 0, out: 0, unknown: 0,
    chanceOfPlaying: null, status: 'unknown', lineupConfirmed: false, suspendedCount: 0, missingRegularStarters: 0,
  };
  if (!teamId) return unknown;
  const asOf = validCutoff(cutoffAt, 'cutoffAt');

  let lineupConfirmed = false;
  let lineupObservedAt = null;
  let lineupSource = null;
  let missingRegularStarters = 0;
  if (matchId) {
    const lineup = getConfirmedFootballLineup(db, {matchId, cutoffAt: asOf});
    if (lineup.confirmed) {
      const side = lineup.teams.home.teamId === teamId ? lineup.teams.home
        : lineup.teams.away.teamId === teamId ? lineup.teams.away : null;
      if (side && side.starters.length) {
        lineupConfirmed = true;
        lineupObservedAt = lineup.observedAt;
        lineupSource = lineup.source;
        const starterSet = new Set(side.starters.map(player => player.playerId));
        const regulars = recentRegularStarterCount(db, {teamId, cutoffAt: asOf});
        missingRegularStarters = regulars.filter(row => !starterSet.has(row.playerId)).length;
      }
    }
  }

  let fpl = null;
  try {
    const candidate = getUpcomingFootballAvailability(db, {seasonLabel, cutoffAt: asOf, now: asOf, teamIds: [teamId]});
    if (candidate.players.length) fpl = candidate;
  } catch {
    fpl = null;
  }

  const redCarded = recentTeamRedCardSuspensions(db, {teamId, cutoffAt: asOf});
  if (fpl) {
    const fplOutIds = new Set(fpl.players.filter(p => p.status === 'out').map(p => p.playerId));
    const extraSuspended = redCarded.filter(p => !fplOutIds.has(p.playerId)).length;
    const out = fpl.coverage.out + extraSuspended;
    const chances = fpl.players.map(p => p.chanceOfPlaying).filter(v => v !== null && v !== undefined);
    return {
      source: lineupConfirmed ? `${fpl.source}+${lineupSource}` : fpl.source,
      capturedAt: lineupObservedAt || fpl.capturedAt,
      stale: lineupConfirmed ? false : fpl.freshness.stale,
      players: fpl.coverage.players,
      available: fpl.coverage.available,
      questionable: fpl.coverage.questionable,
      out,
      unknown: fpl.coverage.unknown,
      chanceOfPlaying: chances.length ? Number((chances.reduce((s, v) => s + v, 0) / chances.length).toFixed(4)) : null,
      status: lineupConfirmed ? 'lineup-confirmed' : fpl.freshness.stale ? 'stale' : out > 0 ? 'out-risk' : 'tracked',
      lineupConfirmed,
      suspendedCount: redCarded.length,
      missingRegularStarters,
    };
  }

  if (lineupConfirmed || redCarded.length > 0) {
    return {
      source: lineupConfirmed ? lineupSource : 'recent-match-discipline',
      capturedAt: lineupObservedAt || asOf,
      stale: false,
      players: lineupConfirmed ? 11 : redCarded.length,
      available: lineupConfirmed ? 11 : 0,
      questionable: 0,
      out: lineupConfirmed ? missingRegularStarters : redCarded.length,
      unknown: 0,
      chanceOfPlaying: null,
      status: lineupConfirmed ? 'lineup-confirmed' : 'suspension-risk',
      lineupConfirmed,
      suspendedCount: redCarded.length,
      missingRegularStarters,
    };
  }
  return unknown;
}

function latestFplSeason(db) {
  return db.prepare(`SELECT season_label AS season
    FROM football_player_status_snapshots WHERE source = 'fpl'
    ORDER BY captured_at DESC, season_label DESC LIMIT 1`).get()?.season || null;
}

function handleFootballAvailabilityRequest(db, url, send, cacheControl) {
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
  const season = seasonText || latestFplSeason(db);
  if (!season) return send(404, {error: 'no FPL availability snapshot has been imported'});
  const cutoffText = url.searchParams.get('cutoff');
  const cutoff = cutoffText || new Date().toISOString();
  if (cutoffText !== null && !Number.isFinite(Date.parse(cutoffText))) return send(400, {error: 'cutoff must be an ISO timestamp'});
  const parseIds = name => {
    const text = url.searchParams.get(name);
    if (text === null || text === '') return [];
    const values = text.split(',').map(value => value.trim());
    if (values.some(value => !/^[A-Za-z0-9._~-]+$/.test(value))) throw new Error(`${name} contains an invalid id`);
    return [...new Set(values)];
  };
  let teamIds;
  let playerIds;
  try {
    teamIds = parseIds('teamId');
    playerIds = parseIds('playerId');
    const result = getUpcomingFootballAvailability(db, {seasonLabel: season, cutoffAt: cutoff, teamIds, playerIds});
    return send(200, result, 'application/json; charset=utf-8', {cacheControl});
  } catch (error) {
    return send(400, {error: error.message});
  }
}

function handleFootballLineupRequest(db, url, send, cacheControl) {
  const matchId = url.searchParams.get('matchId');
  if (!matchId || !/^[A-Za-z0-9._~-]+$/.test(matchId)) return send(400, {error: 'matchId is required and must be a valid id'});
  const cutoffText = url.searchParams.get('cutoff');
  if (cutoffText !== null && !Number.isFinite(Date.parse(cutoffText))) return send(400, {error: 'cutoff must be an ISO timestamp'});
  try {
    const result = getConfirmedFootballLineup(db, {matchId, cutoffAt: cutoffText || new Date().toISOString()});
    if (result.teams.home.teamId === null) return send(404, {error: 'football match not found'});
    return send(200, result, 'application/json; charset=utf-8', {cacheControl});
  } catch (error) {
    return send(400, {error: error.message});
  }
}

module.exports = {
  STATUS_MAP, normalizedStatus, chanceOfPlaying, latestStatusRows, latestFplSeason,
  getUpcomingFootballAvailability, getConfirmedFootballLineup, getTeamMatchAvailability,
  handleFootballAvailabilityRequest, handleFootballLineupRequest,
};
