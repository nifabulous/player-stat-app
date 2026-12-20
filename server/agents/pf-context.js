'use strict';

const {loadSpecialistAvailabilityResolver} = require('../nba-specialist-availability');
const {loadLatestRosterByTeam} = require('../nba-specialist-roster');
const {RECENT_TEAM_GAME_WINDOW} = require('../nba-specialist-minutes');
const {finite, parseCounts} = require('../nba-specialist-history');

function timestamp(value, field) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return parsed.toISOString();
}

function loadUpcomingGames(db, {season, asOf, horizonHours = 24, gameId = null} = {}) {
  const end = new Date(Date.parse(asOf) + Number(horizonHours) * 60 * 60 * 1000).toISOString();
  const clauses = ["g.sport = 'basketball'", "g.league = 'NBA'", 'g.season = ?', "g.status = 'scheduled'",
    'g.scheduled_at >= ?', 'g.scheduled_at < ?', 'g.updated_at <= ?'];
  const args = [season, asOf, end, asOf];
  if (gameId) { clauses.push('g.id = ?'); args.push(gameId); }
  return db.prepare(`
    SELECT g.id AS gameId, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
           g.scheduled_at AS scheduledAt, ht.name AS homeTeamName, at.name AS awayTeamName
    FROM games g JOIN canonical_teams ht ON ht.id = g.home_team_id JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE ${clauses.join(' AND ')} ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(...args);
}

function loadHistoricalRows(db, {season, asOf} = {}) {
  return db.prepare(`
    SELECT g.id AS gameId, g.scheduled_at AS scheduledAt, g.home_team_id AS homeTeamId,
           g.away_team_id AS awayTeamId, pgl.player_id AS playerId, pgl.team_id AS teamId,
           pgl.minutes, pgl.started, pgl.counts_json AS countsJson,
           pfo.player_id AS observedPlayerId, pfo.personalFouls AS observedPersonalFouls,
           pfa_any.player_id AS observedAnyPlayerId
    FROM player_game_lines pgl JOIN games g ON g.id = pgl.game_id
    LEFT JOIN (
      SELECT game_id, player_id, personal_fouls AS personalFouls
      FROM (
        SELECT game_id, player_id, personal_fouls, observed_at, imported_at,
               ROW_NUMBER() OVER (PARTITION BY game_id, player_id ORDER BY imported_at DESC, observed_at DESC, id DESC) AS rn
        FROM personal_foul_observations
        WHERE imported_at <= ? AND observed_at <= ?
      ) ranked WHERE rn = 1
    ) pfo ON pfo.game_id = pgl.game_id AND pfo.player_id = pgl.player_id
    LEFT JOIN (
      SELECT game_id, player_id FROM personal_foul_observations
      WHERE imported_at <= ? AND observed_at <= ?
      GROUP BY game_id, player_id
    ) pfa
      ON pfa.game_id = pgl.game_id AND pfa.player_id = pgl.player_id
    LEFT JOIN (SELECT game_id, player_id FROM personal_foul_observations GROUP BY game_id, player_id) pfa_any
      ON pfa_any.game_id = pgl.game_id AND pfa_any.player_id = pgl.player_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
      AND (pfa.game_id IS NULL OR pfo.player_id IS NOT NULL)
      AND COALESCE(pgl.played, 1) = 1 AND pgl.minutes > 0
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(asOf, asOf, asOf, asOf, season, asOf, asOf, asOf);
}

function loadPfContext(db, {season = '2026/27', asOf = new Date().toISOString(), horizonHours = 24, gameId = null} = {}) {
  const cutoff = timestamp(asOf, 'asOf');
  const games = loadUpcomingGames(db, {season, asOf: cutoff, horizonHours, gameId});
  const rows = loadHistoricalRows(db, {season, asOf: cutoff});
  const playerHistory = new Map();
  const playerMissing = new Map();
  const playerPlayedGameIds = new Map();
  const teamGames = new Map();
  const opponentDraw = new Map();
  const opponentDrawGames = new Map();
  const teamGameStats = new Map();
  const teamGameCoverage = new Map();
  let leagueFouls = 0;
  let leagueMinutes = 0;
  let totalPlayedMinutes = 0;
  let totalPlayedRows = 0;
  let leagueGames = 0;
  let validFoulRows = 0;
  const seenGames = new Set();
  for (const row of rows) {
    const minutes = finite(row.minutes);
    if (!(minutes > 0)) continue;
    totalPlayedMinutes += minutes;
    totalPlayedRows += 1;
    if (!seenGames.has(row.gameId)) { seenGames.add(row.gameId); leagueGames += 1; }
    if (!teamGames.has(row.teamId)) teamGames.set(row.teamId, []);
    if (!teamGames.get(row.teamId).includes(row.gameId)) teamGames.get(row.teamId).push(row.gameId);
    const counts = parseCounts(row.countsJson);
    const pf = row.observedAnyPlayerId
      ? (row.observedPlayerId ? finite(row.observedPersonalFouls) : null)
      : finite(counts.pf ?? counts.personalFouls);
    const playerKey = `${row.teamId}:${row.playerId}`;
    if (!playerPlayedGameIds.has(playerKey)) playerPlayedGameIds.set(playerKey, new Set());
    playerPlayedGameIds.get(playerKey).add(row.gameId);
    const coverageKey = `${row.teamId}:${row.gameId}`;
    if (!teamGameCoverage.has(coverageKey)) teamGameCoverage.set(coverageKey, {teamId: row.teamId, gameId: row.gameId, playedRows: 0, validRows: 0, foulTotal: 0});
    const coverage = teamGameCoverage.get(coverageKey);
    coverage.playedRows += 1;
    if (!playerHistory.has(row.playerId)) playerHistory.set(row.playerId, []);
    if (!playerMissing.has(row.playerId)) playerMissing.set(row.playerId, 0);
    if (pf === null || pf < 0) { playerMissing.set(row.playerId, playerMissing.get(row.playerId) + 1); continue; }
    coverage.validRows += 1;
    validFoulRows += 1;
    coverage.foulTotal += pf;
    const history = playerHistory.get(row.playerId);
    history.push({gameId: row.gameId, scheduledAt: row.scheduledAt, minutes, pf, started: row.started === 1, home: row.teamId === row.homeTeamId, teamId: row.teamId});
    leagueFouls += pf;
    leagueMinutes += minutes;
    const key = `${row.teamId}:${row.gameId}`;
    if (!teamGameStats.has(key)) teamGameStats.set(key, new Map());
    teamGameStats.get(key).set(row.playerId, {minutes, pf});
  }
  // The personal fouls committed by the defence in a game approximate the
  // opponent's contact pressure.  Null PF rows are excluded rather than read as 0.
  const gameById = new Map(rows.map(row => [row.gameId, row]));
  let completeTeamGames = 0;
  let completeOpponentFouls = 0;
  for (const coverage of teamGameCoverage.values()) {
    // Opponent pressure is only comparable when every played row in the
    // team-game has a personal-foul value. Partial box scores are excluded
    // rather than silently understating fouls drawn.
    if (!coverage.playedRows || coverage.validRows !== coverage.playedRows) continue;
    completeTeamGames += 1;
    completeOpponentFouls += coverage.foulTotal;
    const {teamId, gameId} = coverage;
    const game = gameById.get(gameId);
    if (!game) continue;
    const opponentId = teamId === game.homeTeamId ? game.awayTeamId : game.homeTeamId;
    const total = coverage.foulTotal;
    opponentDraw.set(opponentId, (opponentDraw.get(opponentId) || 0) + total);
    opponentDrawGames.set(opponentId, (opponentDrawGames.get(opponentId) || 0) + 1);
  }
  const teamRecentGameIds = new Map([...teamGames.entries()].map(([teamId, ids]) => [teamId, ids.slice(-RECENT_TEAM_GAME_WINDOW)]));
  const leagueFoulRate = leagueMinutes > 0 ? leagueFouls / leagueMinutes : 3 / 36;
  // opponentDraw is measured per defending team-game, so the league prior must
  // use the same denominator rather than both teams' fouls per fixture.
  const leagueOppFoulsPerGame = completeTeamGames > 0 ? completeOpponentFouls / completeTeamGames : 20;
  const opponentFactorFor = opponentId => {
    const gamesCount = opponentDrawGames.get(opponentId) || 0;
    const total = opponentDraw.get(opponentId) || 0;
    const prior = 10;
    const shrunk = (total + prior * leagueOppFoulsPerGame) / (gamesCount + prior);
    return leagueOppFoulsPerGame > 0 ? Math.max(0.85, Math.min(1.15, shrunk / leagueOppFoulsPerGame)) : 1;
  };
  const rosterByTeam = loadLatestRosterByTeam(db, {season, asOf: cutoff});
  const injuryFor = loadSpecialistAvailabilityResolver(db, {season, asOf: cutoff, gameIds: games.map(game => game.gameId)});
  return {
    asOf: cutoff, games, rows, playerHistory, playerMissing, playerPlayedGameIds, teamGames,
    teamRecentGameIds, teamGameStats, rosterByTeam, injuryFor, opponentFactorFor,
    leagueFoulRate, leagueMinutes: totalPlayedRows > 0 ? totalPlayedMinutes / totalPlayedRows : 24,
    leagueOppFoulsPerGame, coverage: {
      historyRows: rows.length,
      // Count valid values (including genuine zero-foul games and observation
      // overrides) directly from the rows the model actually consumes.
      foulRows: validFoulRows,
      missingFoulRows: Math.max(0, rows.length - validFoulRows),
    },
  };
}

module.exports = {loadHistoricalRows, loadPfContext, loadUpcomingGames, timestamp};
