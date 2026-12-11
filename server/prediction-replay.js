'use strict';

const {
  buildForecast,
  buildTeamStrengthMap,
  playersForGame,
  lineValues,
} = require('./prediction-generation');
const {
  MODEL_NAME,
  MODEL_VERSION,
  DEFAULT_THRESHOLDS,
  countsFromJson,
  finite,
} = require('./prediction-core');
const {loadHistoricalPriors, previousSeasonLabel} = require('./prediction-history');
const {playerNameKeys} = require('./player-names');
const {buildResidualCalibrationFromRows} = require('./prediction-calibration');
const {gameMarketSnapshot} = require('./market-lines');

function replayCutoff(scheduledAt, leadTimeMs = 60 * 60 * 1000) {
  const timestamp = Date.parse(scheduledAt);
  if (!Number.isFinite(timestamp)) throw new Error(`invalid replay scheduledAt: ${scheduledAt}`);
  return new Date(timestamp - leadTimeMs).toISOString();
}

function actualFromLine(line) {
  if (!line) return null;
  const counts = countsFromJson(line.countsJson);
  const points = finite(line.points);
  const played = line.played === null || line.played === undefined ? true : Boolean(line.played);
  const status = line.availabilityStatus || (played ? 'played' : 'did-not-play');
  return {
    played,
    status,
    reason: line.notPlayedReason ?? null,
    minutes: finite(line.minutes),
    points,
    ...lineValues(line),
  };
}

function replayGames(db, {sport = 'basketball', season, from = null, to = null, limit = null} = {}) {
  const clauses = ['g.sport = ?', 'g.league = \'NBA\'', 'g.season = ?', "g.status = 'final'"];
  const params = [sport, season];
  if (from) { clauses.push('g.scheduled_at >= ?'); params.push(from); }
  if (to) { clauses.push('g.scheduled_at < ?'); params.push(to); }
  const limitClause = limit === null ? '' : ' LIMIT ?';
  if (limit !== null) params.push(limit);
  const rows = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY g.scheduled_at ASC, g.id ASC${limitClause}`).all(...params);
  // hoopR's historical feed stores date-only values. Normalize them before
  // writing training rows so Python's aware timestamp comparisons stay safe.
  return rows.map(row => ({...row, scheduledAt: new Date(Date.parse(row.scheduledAt)).toISOString()}));
}

function replaySeason(db, {
  sport = 'basketball',
  season = '2025/26',
  from = null,
  to = null,
  limit = null,
  thresholds = DEFAULT_THRESHOLDS,
  leadTimeMs = 60 * 60 * 1000,
  actualDelayMs = 6 * 60 * 60 * 1000,
  historicalSource = 'hoopR-nba-stats',
  intervalCalibrationMinSamples = 50,
} = {}) {
  if (sport !== 'basketball') throw new Error('prediction replay currently supports basketball only');
  // A bounded replay still needs the pre-window rows as a calibration warm-up.
  // They are used only as historical state and are not returned as training
  // output, so `from` remains an output filter rather than a data leak.
  const selectedGames = replayGames(db, {sport, season, from, to, limit});
  const historyGames = from ? replayGames(db, {sport, season, to: from}) : [];
  const games = [...historyGames, ...selectedGames];
  const selectedGameIds = new Set(selectedGames.map(game => game.gameId));
  const strengthsByCutoff = new Map();
  const calibrationByBucket = new Map();
  const historicalPriors = loadHistoricalPriors(db, {season: previousSeasonLabel(season), source: historicalSource});
  const nameKeysById = playerNameKeys(db);
  const line = db.prepare(`SELECT minutes, points, counts_json AS countsJson, played,
      availability_status AS availabilityStatus, not_played_reason AS notPlayedReason
    FROM player_game_lines WHERE game_id = ? AND player_id = ?`);
  const rows = [];
  const outputRows = [];

  for (const game of games) {
    const cutoffAt = replayCutoff(game.scheduledAt, leadTimeMs);
    if (!strengthsByCutoff.has(cutoffAt)) {
      strengthsByCutoff.set(cutoffAt, buildTeamStrengthMap(db, {season, before: cutoffAt}));
    }
    const strengths = strengthsByCutoff.get(cutoffAt);
    // Replay calibration is intentionally conservative: outcomes are only
    // admitted at a six-hour bucket boundary, never from the same bucket as
    // the forecast. This prevents a same-day box score from leaking forward.
    const cutoffMs = Date.parse(cutoffAt);
    const calibrationBucket = Number.isFinite(cutoffMs)
      ? new Date(Math.floor(cutoffMs / (6 * 60 * 60 * 1000)) * 6 * 60 * 60 * 1000).toISOString()
      : cutoffAt;
    if (!calibrationByBucket.has(calibrationBucket)) {
      calibrationByBucket.set(calibrationBucket, buildResidualCalibrationFromRows(rows, {
        before: calibrationBucket, minSamples: intervalCalibrationMinSamples,
      }));
    }
    const intervalCalibration = calibrationByBucket.get(calibrationBucket);
    const sides = [
      {teamId: game.homeTeamId, teamName: game.homeTeamName, opponentId: game.awayTeamId, opponentName: game.awayTeamName},
      {teamId: game.awayTeamId, teamName: game.awayTeamName, opponentId: game.homeTeamId, opponentName: game.homeTeamName},
    ];
    const sideByTeam = new Map(sides.map(side => [side.teamId, side]));
    const players = playersForGame(db, {teamIds: sides.map(side => side.teamId), season, before: cutoffAt});
    const gameMarkets = gameMarketSnapshot(db, {
      gameId: game.gameId,
      game: {homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId},
      cutoffAt,
    });
    const recordedAt = new Date(Date.parse(game.scheduledAt) + actualDelayMs).toISOString();
    for (const player of players) {
      const side = sideByTeam.get(player.teamId);
      const forecast = buildForecast(db, {
        game,
        player,
        teamId: side.teamId,
        teamName: side.teamName,
        opponentId: side.opponentId,
        season,
        cutoffAt,
        thresholds: {...DEFAULT_THRESHOLDS, ...thresholds},
        strengths,
        historicalPriors,
        nameKeysById,
        intervalCalibration,
        gameMarkets,
      });
      if (!forecast) continue;
      const actual = actualFromLine(line.get(game.gameId, player.playerId));
      // Historical box scores do not contain a roster-level DNP feed. Do not
      // manufacture a zero outcome for a player absent from the raw box score.
      if (!actual) continue;
      const replayRow = {
        schemaVersion: 3,
        predictionId: `replay:${season}:${game.gameId}:${player.playerId}`,
        runId: `replay:${season}`,
        gameId: game.gameId,
        playerId: player.playerId,
        playerName: player.playerName,
        sport,
        league: 'NBA',
        season,
        scheduledAt: game.scheduledAt,
        generatedAt: cutoffAt,
        cutoffAt,
        modelName: MODEL_NAME,
        modelVersion: MODEL_VERSION,
        featureSnapshot: forecast.featureSnapshot,
        forecast: {
          minutes: forecast.minutes,
          production: forecast.production,
          probabilities: forecast.probabilities,
        },
        actual,
        actualRecordedAt: recordedAt,
      };
      rows.push(replayRow);
      if (selectedGameIds.has(game.gameId)) outputRows.push(replayRow);
    }
  }
  return outputRows;
}

module.exports = {replaySeason, replayGames, replayCutoff, actualFromLine};
