'use strict';

const {MODEL_NAME, MODEL_VERSION} = require('./prediction-core');
const {CAPTURE_WINDOWS, captureWindowForGame} = require('./market-capture');

function loadForecasts(db, season) {
  const rows = db.prepare(`SELECT p.id, p.game_id AS gameId, p.player_id AS playerId,
      g.scheduled_at AS scheduledAt, p.cutoff_at AS cutoffAt, p.generated_at AS generatedAt,
      p.actual_recorded_at AS recordedAt, p.actual_json AS actual, p.minutes_json AS minutes,
      p.production_json AS production, json_extract(p.feature_snapshot_json,'$.teammateAbsence.usageFactor') AS usageFactor,
      json_extract(p.feature_snapshot_json,'$.recent') AS recent
    FROM player_predictions p JOIN games g ON g.id=p.game_id JOIN prediction_runs r ON r.id=p.run_id
    WHERE g.sport='basketball' AND g.league='NBA' AND g.status='final' AND g.season=?
      AND r.model_name=? AND r.model_version=? AND p.actual_json IS NOT NULL AND p.excluded_reason IS NULL
    ORDER BY julianday(p.generated_at), p.id`).all(season, MODEL_NAME, MODEL_VERSION);
  return eligibleForecasts(rows.map(row => ({...row, actual: JSON.parse(row.actual),
    production: JSON.parse(row.production), minutes: JSON.parse(row.minutes), recent: JSON.parse(row.recent)})));
}

function eligibleForecasts(rows) {
  return rows.flatMap(row => {
    const actual = row.actual;
    const tip = Date.parse(row.scheduledAt);
    const cutoff = Date.parse(row.cutoffAt);
    const generated = Date.parse(row.generatedAt);
    const recorded = Date.parse(row.recordedAt);
    if (!(cutoff <= generated && generated < tip && tip < recorded) ||
        actual?.played === false || actual?.status === 'did-not-play' || !(actual?.minutes > 0)) return [];
    const recent = (row.recent || []).filter(line => line.gameId !== row.gameId
      && Date.parse(line.scheduledAt) < cutoff && Number.isFinite(line.minutes) && line.minutes > 0);
    return [{...row, cutoff, recorded, actual, recent, production: row.production, minutes: row.minutes?.estimate}];
  });
}

function average(items) {
  return items.length ? items.reduce((sum, n) => sum + n, 0) / items.length : null;
}

function firstPerPlayerGame(rows) {
  const seen = new Set();
  return rows.filter(row => {
    const key = JSON.stringify([row.gameId, row.playerId]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Hold the minutes assumption fixed when measuring the effect of changing the per-minute rate.
function productionAudit(rows) {
  const keys = ['minutes','points','rebounds','assists','threes'];
  const errors = Object.fromEntries(keys.map(key => [key, []]));
  for (const row of firstPerPlayerGame(rows)) {
    if (!Number.isFinite(row.minutes) || row.minutes <= 0 || row.recent.length < 3) continue;
    const history = row.recent.map(line => line.minutes).sort((a, b) => a - b);
    const median = (history[Math.floor((history.length - 1) / 2)] + history[Math.floor(history.length / 2)]) / 2;
    const minutes = (row.minutes + median) / 2;
    for (const key of keys) {
      const base = key === 'minutes' ? row.minutes : row.production[key]?.estimate;
      const actual = row.actual[key];
      if (!Number.isFinite(base) || !Number.isFinite(actual)) continue;
      let rateOnly = base;
      if (key !== 'minutes') {
        const lines = row.recent.filter(line => Number.isFinite(line[key]));
        if (lines.length < 3) continue;
        const rate = lines.reduce((sum, line) => sum + line[key], 0) / lines.reduce((sum, line) => sum + line.minutes, 0);
        rateOnly = (base + rate * row.minutes) / 2;
      }
      const error = value => Math.abs(value - actual);
      errors[key].push({game: row.gameId, baseline: error(base), minutesOnly: error(base * minutes / row.minutes),
        rateOnly: error(rateOnly), both: error(rateOnly * minutes / row.minutes)});
    }
  }
  return keys.map(key => {
    const group = errors[key];
    const mae = field => average(group.map(item => item[field]));
    return {key, count: group.length, games: new Set(group.map(item => item.game)).size,
      baseline: mae('baseline'), minutesOnly: mae('minutesOnly'),
      rateOnly: key === 'minutes' ? null : mae('rateOnly'), both: mae('both')};
  });
}

// Compare each line with the historical distribution of standardized forecast errors.
// Use the earliest forecast per player/game whose outcome was already available.
function calibrationAudit(rows, entries) {
  const forecasts = new Map(rows.map(row => [row.id, row]));
  const cache = new Map();
  const scored = [];
  for (const pick of entries) {
    const row = forecasts.get(pick.predictionId);
    const metric = row?.production[pick.market];
    if (!row || !['win','loss'].includes(pick.result) || Number.isInteger(pick.line)
      || !Number.isFinite(pick.marketProbability) || !Number.isFinite(metric?.estimate)
      || !(metric.deviation > 0)) continue;
    const key = JSON.stringify([row.cutoff, pick.market]);
    if (!cache.has(key)) {
      const history = firstPerPlayerGame(rows.filter(other => other.recorded <= row.cutoff));
      const residuals = [];
      const games = new Set();
      for (const prior of history) {
        const m = prior.production[pick.market];
        const actual = prior.actual[pick.market];
        if (Number.isFinite(actual) && Number.isFinite(m?.estimate) && m.deviation > 0) {
          residuals.push((actual - m.estimate) / m.deviation);
          games.add(prior.gameId);
        }
      }
      cache.set(key, {residuals, games: games.size});
    }
    const {residuals, games} = cache.get(key);
    if (residuals.length < 50 || games < 5) continue;
    const boundary = (pick.line - metric.estimate) / metric.deviation;
    const hits = residuals.filter(z => z > boundary).length;
    const over = (hits + 1) / (residuals.length + 2);
    scored.push({game: row.gameId, date: row.scheduledAt.slice(0, 10), games,
      model: pick.modelProbability, blend: (pick.modelProbability + pick.marketProbability) / 2, empirical: pick.side === 'over' ? over : 1 - over,
      market: pick.marketProbability, hit: Number(pick.result === 'win')});
  }
  const score = field => ({mean: average(scored.map(x => x[field])),
    brier: average(scored.map(x => (x[field] - x.hit) ** 2))});
  return {count: scored.length, games: new Set(scored.map(x => x.game)).size,
    dates: new Set(scored.map(x => x.date)).size, minPriorGames: scored.length ? Math.min(...scored.map(x => x.games)) : null,
    hitRate: average(scored.map(x => x.hit)), model: score('model'), empirical: score('empirical'), blend: score('blend'), market: score('market')};
}

function coverageAudit(db, season) {
  const rows = db.prepare(`SELECT g.id, g.scheduled_at AS tip, h.name AS home, a.name AS away,
    EXISTS (SELECT 1 FROM player_predictions p WHERE p.game_id=g.id AND p.generated_at<g.scheduled_at
      AND p.excluded_reason IS NULL) AS forecast, ml.captured_at AS capture
    FROM games g JOIN canonical_teams h ON h.id=g.home_team_id JOIN canonical_teams a ON a.id=g.away_team_id
    LEFT JOIN market_lines ml ON ml.game_id=g.id AND ml.scope='player' AND ml.captured_at<g.scheduled_at
      AND ml.over_odds>1 AND ml.under_odds>1 AND ml.line IS NOT NULL
    WHERE g.sport='basketball' AND g.league='NBA' AND g.season=? AND g.status='final'
    GROUP BY g.id, ml.captured_at ORDER BY forecast DESC, g.scheduled_at DESC, g.id`).all(season);
  const missing = [];
  const groups = Array.from(Map.groupBy(rows, row => row.id).values());
  let priced = 0;
  let withForecast = 0;
  let pricedForecast = 0;
  for (const group of groups) {
    const {id, tip, home, away, forecast} = group[0];
    const captures = group.filter(row => row.capture && Date.parse(row.capture) < Date.parse(tip));
    const windows = new Set(captures.map(row => captureWindowForGame({scheduledAt: tip, capturedAt: row.capture})));
    if (captures.length) priced++;
    if (forecast) withForecast++;
    if (forecast && captures.length) pricedForecast++;
    for (const [window, config] of Object.entries(CAPTURE_WINDOWS)) {
      if (!windows.has(window)) missing.push({gameId: id, home, away, hasForecast: Boolean(forecast), window,
        targetAt: new Date(Date.parse(tip) - config.offsetMinutes * 60000).toISOString()});
    }
  }
  return {games: groups.length, priced, withForecast, pricedForecast, missingWindows: missing.length, missing};
}

// Remove only the recorded uplift, leaving the existing additive calibration intact.
function usageAudit(rows) {
  const affected = firstPerPlayerGame(rows).filter(row => row.usageFactor > 1);
  return ['points','rebounds','assists','threes'].map(key => {
    const pairs = [];
    for (const row of affected) {
      const metric = row.production[key];
      const actual = row.actual[key];
      if (![actual, metric?.estimate, metric?.rawEstimate].every(Number.isFinite)) continue;
      const neutral = Math.max(0, metric.rawEstimate / row.usageFactor + (metric.calibrationAdjustment ?? 0));
      pairs.push({game: row.gameId, baseline: Math.abs(metric.estimate - actual), neutral: Math.abs(neutral - actual)});
    }
    return {key, count: pairs.length, games: new Set(pairs.map(item => item.game)).size,
      baseline: average(pairs.map(x => x.baseline)), neutral: average(pairs.map(x => x.neutral))};
  });
}

function forecastAudit(db, season, entries, details = false) {
  const rows = loadForecasts(db, season);
  const coverage = coverageAudit(db, season);
  if (!details) delete coverage.missing;
  const dates = Object.groupBy(rows, row => row.scheduledAt.slice(0, 10));
  const daily = Object.keys(dates).sort().map(date => ({date, metrics: productionAudit(dates[date])}));
  return {modelVersion: MODEL_VERSION, production: productionAudit(rows), daily, usage: usageAudit(rows),
    calibration: calibrationAudit(rows, entries), coverage};
}

module.exports = {eligibleForecasts, forecastAudit, usageAudit, calibrationAudit, productionAudit, coverageAudit};
