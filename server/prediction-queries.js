'use strict';

const {attachRangeBases, mapPrediction, mapRun, parseJson, finite, round, mean} = require('./prediction-core');
const {projectTeamMarkets} = require('./team-prediction');
const {localDateKey, utcBoundsForLocalDate} = require('./prediction-schedule');
const {compactPayloadObject} = require('./payload-compact');

function actualWasPlayed(actual) {
  return Boolean(actual) && actual.played !== false && actual.status !== 'did-not-play';
}

function listPredictions(db, {
  sport = 'basketball', season = '2026/27', runId = null, limit = 100, offset = 0,
  date = null, teamId = null, playerId = null, compact = false, timeZone = 'Africa/Lagos',
} = {}) {
  const runRow = runId
    ? db.prepare(`SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
        horizon, generated_at AS generatedAt, cutoff_at AS cutoffAt, status, config_json AS configJson
      FROM prediction_runs WHERE id = ? AND sport = ? AND season = ?`).get(runId, sport, season)
    : db.prepare(`SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
        horizon, generated_at AS generatedAt, cutoff_at AS cutoffAt, status, config_json AS configJson
      FROM prediction_runs WHERE sport = ? AND season = ? ORDER BY generated_at DESC, id DESC LIMIT 1`).get(sport, season);
  if (!runRow) return {run: null, predictions: [], pagination: {limit, offset, total: 0, hasMore: false}};
  const conditions = ['pp.run_id = ?'];
  const args = [runRow.id];
  if (date) {
    const bounds = utcBoundsForLocalDate(date, timeZone);
    conditions.push('g.scheduled_at >= ? AND g.scheduled_at < ?');
    args.push(bounds.start, bounds.end);
  }
  if (teamId) { conditions.push("COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = ?"); args.push(teamId); }
  if (playerId) { conditions.push('pp.player_id = ?'); args.push(playerId); }
  const where = conditions.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS total
    FROM player_predictions pp
    JOIN games g ON g.id = pp.game_id
    LEFT JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    WHERE ${where}`).get(...args).total;
  const rows = db.prepare(`SELECT pp.id, pp.run_id AS runId, pp.game_id AS gameId, g.scheduled_at AS scheduledAt,
      pp.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName,
      COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) AS teamId,
      team.name AS teamName,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id THEN g.away_team_id ELSE g.home_team_id END AS opponentId,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id THEN away.name ELSE home.name END AS opponentName,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName,
      pp.feature_snapshot_json AS featureSnapshotJson, pp.minutes_json AS minutesJson,
      pp.production_json AS productionJson, pp.probabilities_json AS probabilitiesJson,
      pp.actual_json AS actualJson, pp.actual_recorded_at AS actualRecordedAt
    FROM player_predictions pp
    JOIN games g ON g.id = pp.game_id
    JOIN canonical_players p ON p.id = pp.player_id
    LEFT JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    LEFT JOIN canonical_teams team ON team.id = COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId'))
    WHERE ${where}
    ORDER BY g.scheduled_at ASC, COALESCE(p.preferred_name, p.display_name) ASC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return {
    run: mapRun(runRow),
    predictions: rows.map(row => mapPrediction(row, {compact})),
    pagination: {limit, offset, total, hasMore: offset + rows.length < total},
  };
}

function getPredictionDetail(db, {sport = 'basketball', season = '2026/27', predictionId} = {}) {
  const row = db.prepare(`SELECT pp.id, pp.run_id AS runId, pp.game_id AS gameId, g.scheduled_at AS scheduledAt,
      pp.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName,
      COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) AS teamId,
      team.name AS teamName,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id THEN g.away_team_id ELSE g.home_team_id END AS opponentId,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id THEN away.name ELSE home.name END AS opponentName,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName,
      pp.feature_snapshot_json AS featureSnapshotJson, pp.minutes_json AS minutesJson,
      pp.production_json AS productionJson, pp.probabilities_json AS probabilitiesJson,
      pp.actual_json AS actualJson, pp.actual_recorded_at AS actualRecordedAt
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id AND pr.sport = ? AND pr.season = ?
    JOIN games g ON g.id = pp.game_id
    JOIN canonical_players p ON p.id = pp.player_id
    LEFT JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    LEFT JOIN canonical_teams team ON team.id = COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId'))
    WHERE pp.id = ?`).get(sport, season, predictionId);
  return row ? mapPrediction(row) : null;
}

function slateTeamContext(forecasts, teamId, side) {
  for (const forecast of forecasts) {
    const matchup = forecast.teamContext;
    if (!matchup) continue;
    if (forecast.team?.id === teamId && matchup.team) return matchup.team;
    if (forecast.opponent?.id === teamId && matchup.opponent) return matchup.opponent;
  }
  return {games: 0, pointsPerGame: null, pointsAllowedPerGame: null, attackRank: null, defenseRank: null, side};
}

const SLATE_BAND_METRICS = new Set(['minutes', 'points', 'rebounds', 'assists', 'threes', 'pra']);

function compactSlateProduction(production) {
  if (!production || typeof production !== 'object') return {};
  const compact = {};
  for (const [key, metric] of Object.entries(production)) {
    if (!metric || typeof metric !== 'object') continue;
    const bands = SLATE_BAND_METRICS.has(key) && metric.bands
      ? {
          ...(metric.bands.band50 ? {band50: metric.bands.band50} : {}),
          ...(key === 'points' && metric.bands.band80 ? {band80: metric.bands.band80} : {}),
        }
      : null;
    compact[key] = {
      estimate: metric.estimate ?? null,
      lower: metric.lower ?? null,
      upper: metric.upper ?? null,
      ...(metric.rangeBasis ? {rangeBasis: metric.rangeBasis} : {}),
      ...(bands && Object.keys(bands).length ? {bands} : {}),
    };
  }
  return compact;
}

function mapSlateForecast(prediction) {
  const rawAvail = prediction.featureSnapshot?.availability;
  const availability = {
    status: rawAvail?.assessment || rawAvail?.status || 'unknown',
    expectedRole: rawAvail?.expectedRole ?? null,
    starterStatus: rawAvail?.starterStatus || 'unknown',
  };
  return {
    id: prediction.id,
    playerId: prediction.playerId,
    playerName: prediction.playerName,
    team: prediction.team,
    opponent: prediction.opponent,
    scheduledAt: prediction.scheduledAt,
    minutes: compactSlateProduction({minutes: prediction.minutes}).minutes,
    production: compactSlateProduction(prediction.production),
    confidence: finite(prediction.probabilities?.confidence),
    availability,
    teamContext: prediction.featureSnapshot?.teamContext || null,
    actual: prediction.actual,
  };
}

function previewSlateForecasts(forecasts, perTeam = 8) {
  const limit = Math.max(1, Math.min(20, Number(perTeam) || 8));
  const groups = new Map();
  for (const forecast of Array.isArray(forecasts) ? forecasts : []) {
    const teamId = forecast.team?.id || 'unknown';
    const group = groups.get(teamId) || [];
    group.push(forecast);
    groups.set(teamId, group);
  }
  return [...groups.values()].flatMap(group => group
    .sort((a, b) => (b.minutes?.estimate || 0) - (a.minutes?.estimate || 0)
      || (b.production?.points?.estimate || 0) - (a.production?.points?.estimate || 0)
      || String(a.playerName || '').localeCompare(String(b.playerName || '')))
    .slice(0, limit));
}

function listDailySlate(db, {
  sport = 'basketball',
  season = '2026/27',
  date = null,
  limit = 100,
  runId = null,
  timeZone = 'Africa/Lagos',
} = {}) {
  const runRow = runId
    ? db.prepare(`SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
        horizon, generated_at AS generatedAt, cutoff_at AS cutoffAt, status, config_json AS configJson
      FROM prediction_runs WHERE id = ? AND sport = ? AND season = ?`).get(runId, sport, season)
    : db.prepare(`SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
        horizon, generated_at AS generatedAt, cutoff_at AS cutoffAt, status, config_json AS configJson
      FROM prediction_runs WHERE sport = ? AND season = ? ORDER BY generated_at DESC, id DESC LIMIT 1`).get(sport, season);
  const empty = {
    season,
    date: null,
    availableDates: [],
    run: runRow ? mapRun(runRow) : null,
    games: [],
    // Preserve the empty response contract when no prediction run exists.
    totals: {games: 0, forecastRows: 0, predictedGames: 0, settledRows: 0, pendingRows: 0},
  };
  if (!runRow) return empty;

  // Match Center is the source of truth for fixture coverage. A game remains a
  // slate item even when the model has no eligible player history for it yet.
  const availableDateRows = db.prepare(`SELECT g.scheduled_at AS scheduledAt
      FROM games g
      WHERE g.sport = ? AND g.league = 'NBA' AND g.season = ? AND g.scheduled_at IS NOT NULL
        AND g.status IN ('scheduled', 'live')
      UNION
      SELECT g.scheduled_at AS scheduledAt
      FROM player_predictions pp JOIN games g ON g.id = pp.game_id
      WHERE pp.run_id = ? AND g.scheduled_at IS NOT NULL
    ORDER BY scheduledAt ASC`).all(sport, season, runRow.id);
  const availableDates = [...new Set(availableDateRows.map(row => localDateKey(row.scheduledAt, timeZone)))].sort();
  const selectedDate = date || availableDates[0] || null;
  const dateBounds = selectedDate ? utcBoundsForLocalDate(selectedDate, timeZone) : null;
  const dateCondition = dateBounds ? ' AND g.scheduled_at >= ? AND g.scheduled_at < ?' : '';
  const rowArgs = dateBounds ? [runRow.id, dateBounds.start, dateBounds.end] : [runRow.id];
  const rows = db.prepare(`SELECT pp.id, pp.run_id AS runId, pp.game_id AS gameId,
      g.scheduled_at AS scheduledAt, g.status AS gameStatus,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName, g.home_score AS homeScore,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName, g.away_score AS awayScore,
      pp.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName,
      COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) AS teamId,
      team.name AS teamName,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id THEN g.away_team_id ELSE g.home_team_id END AS opponentId,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id THEN away.name ELSE home.name END AS opponentName,
      pp.feature_snapshot_json AS featureSnapshotJson, pp.minutes_json AS minutesJson,
      pp.production_json AS productionJson, pp.probabilities_json AS probabilitiesJson,
      pp.actual_json AS actualJson, pp.actual_recorded_at AS actualRecordedAt
    FROM player_predictions pp
    JOIN games g ON g.id = pp.game_id
    JOIN canonical_players p ON p.id = pp.player_id
    LEFT JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    LEFT JOIN canonical_teams team ON team.id = COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId'))
    WHERE pp.run_id = ?${dateCondition}
    ORDER BY g.scheduled_at ASC, COALESCE(p.preferred_name, p.display_name) ASC`).all(...rowArgs);
  const selectedRows = selectedDate ? rows : [];
  const games = new Map();
  if (selectedDate) {
    const fixtureRows = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt, g.status AS gameStatus,
        g.home_team_id AS homeTeamId, home.name AS homeTeamName, g.home_score AS homeScore,
        g.away_team_id AS awayTeamId, away.name AS awayTeamName, g.away_score AS awayScore
      FROM games g
      JOIN canonical_teams home ON home.id = g.home_team_id
      JOIN canonical_teams away ON away.id = g.away_team_id
      WHERE g.sport = ? AND g.league = 'NBA' AND g.season = ?
        AND g.scheduled_at >= ? AND g.scheduled_at < ?
      ORDER BY g.scheduled_at ASC, g.id ASC`).all(sport, season, dateBounds.start, dateBounds.end);
    for (const row of fixtureRows) {
      games.set(row.gameId, {
        gameId: row.gameId,
        scheduledAt: row.scheduledAt,
        status: row.gameStatus,
        home: {id: row.homeTeamId, name: row.homeTeamName, score: row.homeScore === null || row.homeScore === undefined ? null : finite(row.homeScore)},
        away: {id: row.awayTeamId, name: row.awayTeamName, score: row.awayScore === null || row.awayScore === undefined ? null : finite(row.awayScore)},
        teamContext: {},
        forecasts: [],
      });
    }
  }
  for (const row of selectedRows) {
      const prediction = mapPrediction(row, {compact: true});
    const game = games.get(row.gameId) || {
      gameId: row.gameId,
      scheduledAt: row.scheduledAt,
      status: row.gameStatus,
      home: {id: row.homeTeamId, name: row.homeTeamName, score: row.homeScore === null || row.homeScore === undefined ? null : finite(row.homeScore)},
      away: {id: row.awayTeamId, name: row.awayTeamName, score: row.awayScore === null || row.awayScore === undefined ? null : finite(row.awayScore)},
      teamContext: {},
      forecasts: [],
    };
    game.forecasts.push(mapSlateForecast(prediction));
    games.set(row.gameId, game);
  }
  const gameRows = [...games.values()].slice(0, Math.max(1, Math.min(200, Number(limit) || 100))).map(game => {
    game.forecasts.sort((a, b) => (b.production?.points?.estimate || 0) - (a.production?.points?.estimate || 0) || a.playerName.localeCompare(b.playerName));
    game.teamContext = {
      home: slateTeamContext(game.forecasts, game.home.id, 'home'),
      away: slateTeamContext(game.forecasts, game.away.id, 'away'),
    };
    game.forecastCount = game.forecasts.length;
    const excludedStatus = ['postponed', 'cancelled'].includes(game.status);
    game.predictionAvailable = !excludedStatus && game.forecastCount > 0;
    game.coverageReason = excludedStatus
      ? 'excluded-status'
      : game.predictionAvailable ? 'forecasted' : 'no-eligible-player-history';
    game.settledCount = game.forecasts.filter(forecast => forecast.actual).length;
    game.pendingCount = game.forecasts.length - game.settledCount;
    game.injuries = game.forecasts.filter(forecast => ['out', 'questionable'].includes(forecast.availability?.status)).length;
    try {
      game.teamProjection = projectTeamMarkets(db, {gameId: game.gameId, season, cutoffAt: runRow.cutoffAt});
    } catch {
      game.teamProjection = null;
    }
    game.forecasts = previewSlateForecasts(game.forecasts, 8).map(({teamContext: _tc, ...rest}) => rest);
    return game;
  });
  const forecastRows = gameRows.reduce((sum, game) => sum + game.forecastCount, 0);
  const settledRows = gameRows.reduce((sum, game) => sum + game.settledCount, 0);
  const pendingRows = gameRows.reduce((sum, game) => sum + game.pendingCount, 0);
  const gamesWithForecasts = gameRows.filter(game => game.predictionAvailable).length;
  const gamesWithoutForecasts = gameRows.length - gamesWithForecasts;
  return {
    season,
    date: selectedDate,
    availableDates,
    run: mapRun(runRow),
    games: gameRows,
    totals: {
      games: gameRows.length,
      fixtures: gameRows.length,
      forecastRows,
      predictedGames: gamesWithForecasts,
      gamesWithForecasts,
      gamesWithoutForecasts,
      coverage: gameRows.length ? round(gamesWithForecasts / gameRows.length) : 0,
      settledRows,
      pendingRows,
    },
  };
}

function predictionError(forecast, actual, key) {
  if (!actualWasPlayed(actual)) return null;
  const estimate = Number(forecast?.[key]?.estimate);
  const observed = Number(actual?.[key]);
  return Number.isFinite(estimate) && Number.isFinite(observed) ? round(observed - estimate) : null;
}

function mapPredictionHistory(row) {
  const production = parseJson(row.productionJson, {});
  const forecast = {
    minutes: parseJson(row.minutesJson, {}),
    points: production.points || {},
    rebounds: production.rebounds || {},
    assists: production.assists || {},
    threes: production.threes || {},
    turnovers: production.turnovers || {},
    blocks: production.blocks || {},
    pointsRebounds: production.pointsRebounds || {},
    pointsAssists: production.pointsAssists || {},
    pra: production.pra || {},
    assistsRebounds: production.assistsRebounds || {},
    stealsBlocks: production.stealsBlocks || {},
    firstQuarterPoints: production.firstQuarterPoints || {},
    personalFouls: production.personalFouls || {},
  };
  attachRangeBases(forecast.minutes, forecast, parseJson(row.recentJson, []));
  const actual = row.actualJson ? parseJson(row.actualJson, null) : null;
  return {
    id: row.id,
    runId: row.runId,
    gameId: row.gameId,
    scheduledAt: row.scheduledAt,
    generatedAt: row.generatedAt,
    cutoffAt: row.cutoffAt,
    actualRecordedAt: row.actualRecordedAt || null,
    model: {name: row.modelName, version: row.modelVersion},
    team: {id: row.teamId, name: row.teamName},
    opponent: {id: row.opponentId, name: row.opponentName},
    forecast,
    probabilities: parseJson(row.probabilitiesJson, {}),
    actual,
    errors: Object.fromEntries(['minutes', 'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls']
      .map(key => [key, predictionError(forecast, actual, key)])),
  };
}

const PLAYER_HISTORY_METRICS = ['minutes', 'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];

function historyMetricSummary(rows, key) {
  const values = rows.map(row => {
    if (!actualWasPlayed(row.actual)) return null;
    const forecast = row.forecast?.[key];
    const estimate = Number(forecast?.estimate);
    const observed = Number(row.actual?.[key]);
    if (!Number.isFinite(estimate) || !Number.isFinite(observed)) return null;
    const inInterval = Number.isFinite(Number(forecast?.lower)) && Number.isFinite(Number(forecast?.upper))
      ? observed >= Number(forecast.lower) && observed <= Number(forecast.upper) : null;
    return {absoluteError: Math.abs(observed - estimate), squaredError: (observed - estimate) ** 2, signedError: observed - estimate, inInterval};
  }).filter(Boolean);
  if (!values.length) return {count: 0, mae: null, rmse: null, bias: null, intervalCoverage: null};
  const intervalValues = values.filter(value => value.inInterval !== null);
  return {
    count: values.length,
    mae: round(mean(values.map(value => value.absoluteError))),
    rmse: round(Math.sqrt(mean(values.map(value => value.squaredError)))),
    bias: round(mean(values.map(value => value.signedError))),
    intervalCoverage: intervalValues.length ? round(mean(intervalValues.map(value => value.inInterval ? 1 : 0))) : null,
  };
}

function historyModelSummaries(rows) {
  const groups = new Map();
  for (const row of rows) {
    const name = row.model?.name || 'unknown';
    const version = row.model?.version || 'unknown';
    const key = `${name}:${version}`;
    if (!groups.has(key)) groups.set(key, {name, version, rows: []});
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].map(group => {
    const settled = group.rows.filter(row => row.actual);
    const played = settled.filter(row => actualWasPlayed(row.actual));
    return {
      name: group.name,
      version: group.version,
      predictions: group.rows.length,
      settled: settled.length,
      played: played.length,
      didNotPlay: settled.length - played.length,
      pending: group.rows.length - settled.length,
      metrics: Object.fromEntries(PLAYER_HISTORY_METRICS.map(key => [key, historyMetricSummary(group.rows, key)])),
    };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function historyDisagreement(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.gameId)) groups.set(row.gameId, new Map());
    const models = groups.get(row.gameId);
    const modelKey = `${row.model?.name || 'unknown'}:${row.model?.version || 'unknown'}`;
    const existing = models.get(modelKey);
    if (!existing || String(row.generatedAt || '') > String(existing.generatedAt || '')) models.set(modelKey, row);
  }
  const comparisons = [...groups.entries()]
    .filter(([, models]) => models.size > 1)
    .map(([gameId, models]) => {
      const modelRows = [...models.values()].sort((a, b) => `${a.model?.name}:${a.model?.version}`.localeCompare(`${b.model?.name}:${b.model?.version}`));
      const differences = Object.fromEntries(PLAYER_HISTORY_METRICS.map(key => {
        const estimates = modelRows.map(row => Number(row.forecast?.[key]?.estimate)).filter(Number.isFinite);
        return [key, estimates.length > 1 ? round(Math.max(...estimates) - Math.min(...estimates)) : null];
      }));
      return {
        gameId,
        scheduledAt: modelRows[0].scheduledAt,
        models: modelRows.map(row => ({name: row.model?.name || 'unknown', version: row.model?.version || 'unknown', forecast: {
          points: row.forecast?.points?.estimate ?? null,
          pra: row.forecast?.pra?.estimate ?? null,
        }})),
        differences,
      };
    })
    .sort((a, b) => String(b.scheduledAt).localeCompare(String(a.scheduledAt)));
  return {groups: comparisons.length, comparisons: comparisons.slice(0, 10)};
}

function playerPredictionHistorySummary(rows) {
  const settled = rows.filter(row => row.actual);
  const recent = rows.filter(row => actualWasPlayed(row.actual)).slice(0, 10).map(row => ({
    gameId: row.gameId,
    scheduledAt: row.scheduledAt,
    model: {...row.model},
    errors: Object.fromEntries(PLAYER_HISTORY_METRICS.map(key => [key, row.errors[key]])),
  }));
  return {
    metrics: Object.fromEntries(PLAYER_HISTORY_METRICS.map(key => [key, historyMetricSummary(rows, key)])),
    models: historyModelSummaries(rows),
    recent,
    disagreement: historyDisagreement(rows),
    settled: settled.length,
    played: settled.filter(row => actualWasPlayed(row.actual)).length,
    didNotPlay: settled.filter(row => !actualWasPlayed(row.actual)).length,
    pending: rows.length - settled.length,
  };
}

function listPlayerPredictionHistory(db, {
  sport = 'basketball',
  season = '2026/27',
  playerId,
  limit = 50,
} = {}) {
  const player = db.prepare(`SELECT id, COALESCE(preferred_name, display_name) AS name
    FROM canonical_players WHERE id = ? AND sport = ?`).get(playerId, sport) || null;
  if (!player) {
    return {
      player: null,
      season,
      rows: [],
      totals: {predictions: 0, settled: 0, played: 0, didNotPlay: 0, pending: 0},
    };
  }
  const rows = db.prepare(`SELECT pp.id, pp.run_id AS runId, pp.game_id AS gameId,
      g.scheduled_at AS scheduledAt, pp.actual_recorded_at AS actualRecordedAt,
      pr.generated_at AS generatedAt, pr.cutoff_at AS cutoffAt,
      json_extract(pp.feature_snapshot_json, '$.recent') AS recentJson,
      pr.model_name AS modelName, pr.model_version AS modelVersion,
      COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) AS teamId,
      team.name AS teamName,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id
        THEN g.away_team_id ELSE g.home_team_id END AS opponentId,
      CASE WHEN COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId')) = g.home_team_id
        THEN away.name ELSE home.name END AS opponentName,
      pp.minutes_json AS minutesJson, pp.production_json AS productionJson,
      pp.probabilities_json AS probabilitiesJson, pp.actual_json AS actualJson
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id
    JOIN games g ON g.id = pp.game_id
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    LEFT JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    LEFT JOIN canonical_teams team ON team.id = COALESCE(l.team_id, json_extract(pp.feature_snapshot_json, '$.teamId'))
    WHERE pp.player_id = ? AND pr.sport = ? AND pr.season = ? AND pp.excluded_reason IS NULL
    ORDER BY g.scheduled_at DESC, pp.id DESC LIMIT ?`).all(playerId, sport, season, limit)
    .map(mapPredictionHistory);
  const settled = rows.filter(row => row.actual);
  const played = settled.filter(row => actualWasPlayed(row.actual));
  return {
    player: {...player},
    season,
    rows,
    summary: playerPredictionHistorySummary(rows),
    totals: {
      predictions: rows.length,
      settled: settled.length,
      played: played.length,
      didNotPlay: settled.length - played.length,
      pending: rows.length - settled.length,
    },
  };
}

function putAvailabilityEvidence(db, value) {
  const status = value.status || 'unknown';
  if (!['available', 'questionable', 'out', 'unknown'].includes(status)) throw new Error('availability status is invalid');
  const starterStatus = value.starterStatus || 'unknown';
  if (!['confirmed', 'projected', 'not_expected', 'unknown'].includes(starterStatus)) throw new Error('starter status is invalid');
  db.prepare(`INSERT INTO player_availability_evidence
    (game_id, player_id, status, expected_role, starter_status, source, source_url, observed_at, confidence, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(game_id, player_id, source, observed_at) DO UPDATE SET status = excluded.status,
      expected_role = excluded.expected_role, starter_status = excluded.starter_status, source_url = excluded.source_url,
      confidence = excluded.confidence, payload_json = excluded.payload_json`).run(
    value.gameId, value.playerId, status, value.expectedRole ?? null, starterStatus, value.source, value.sourceUrl ?? null,
    value.observedAt, value.confidence ?? null, JSON.stringify(compactPayloadObject(value.payload ?? {})));
  return db.prepare(`SELECT id, game_id AS gameId, player_id AS playerId, status, expected_role AS expectedRole,
      starter_status AS starterStatus, source, source_url AS sourceUrl, observed_at AS observedAt, confidence
    FROM player_availability_evidence WHERE game_id = ? AND player_id = ? AND source = ? AND observed_at = ?`).get(
    value.gameId, value.playerId, value.source, value.observedAt);
}


module.exports = {listPredictions, getPredictionDetail, listDailySlate, previewSlateForecasts, listPlayerPredictionHistory, putAvailabilityEvidence};

