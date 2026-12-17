'use strict';

const {RANGE_BASES, attachRangeBases, parseJson, finite, round, mean, mapRun, clamp, probabilityAtLeast} = require('./prediction-core');

const EVALUATION_KEYS = ['minutes', 'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];
const CONFIDENCE_BANDS = [
  {band: '<50%', minConfidence: 0, maxConfidence: 0.5},
  {band: '50 to 59%', minConfidence: 0.5, maxConfidence: 0.6},
  {band: '60 to 69%', minConfidence: 0.6, maxConfidence: 0.7},
  {band: '70 to 79%', minConfidence: 0.7, maxConfidence: 0.8},
  {band: '80%+', minConfidence: 0.8, maxConfidence: 1.01},
];

function emptyEvaluationMetric() {
  return {count: 0, mae: null, rmse: null, bias: null, intervalCoverage: null};
}

function probabilityCalibration(rows, {bucketCount = 10} = {}) {
  const count = Number.isSafeInteger(Number(bucketCount)) && Number(bucketCount) > 0 ? Number(bucketCount) : 10;
  const numeric = value => value === null || value === undefined || value === '' ? null : finite(value);
  const usable = (Array.isArray(rows) ? rows : []).map(row => ({
    probability: numeric(row?.probability),
    outcome: numeric(row?.outcome),
  })).filter(row => row.probability !== null && row.probability >= 0 && row.probability <= 1 && (row.outcome === 0 || row.outcome === 1));
  if (!usable.length) return {count: 0, brier: null, buckets: []};
  const groups = Array.from({length: count}, () => []);
  for (const row of usable) groups[Math.min(count - 1, Math.floor(row.probability * count))].push(row);
  return {
    count: usable.length,
    brier: round(mean(usable.map(row => (row.probability - row.outcome) ** 2))),
    buckets: groups.map((group, index) => ({
      bucket: index,
      lower: round(index / count, 4),
      upper: round((index + 1) / count, 4),
      count: group.length,
      meanProbability: group.length ? round(mean(group.map(row => row.probability))) : null,
      observedRate: group.length ? round(mean(group.map(row => row.outcome))) : null,
      calibrationError: group.length ? round(Math.abs(mean(group.map(row => row.probability)) - mean(group.map(row => row.outcome)))) : null,
    })).filter(bucket => bucket.count > 0),
  };
}

const PROBABILITY_MARKETS = {
  pointsOver10: {production: 'points', threshold: 10},
  reboundsOver5: {production: 'rebounds', threshold: 5},
  assistsOver5: {production: 'assists', threshold: 5},
  threesOver2: {production: 'threes', threshold: 2},
  praOver20: {production: 'pra', threshold: 20},
  pointsAssistsOver15: {production: 'pointsAssists', threshold: 16, pushThreshold: 15},
  turnoversOver2: {production: 'turnovers', threshold: 2},
  blocksOver1: {production: 'blocks', threshold: 1},
  pointsReboundsOver15: {production: 'pointsRebounds', threshold: 15},
  assistsReboundsOver8: {production: 'assistsRebounds', threshold: 8},
  stealsBlocksOver1_5: {production: 'stealsBlocks', threshold: 1.5},
  firstQuarterPointsOver4: {production: 'firstQuarterPoints', threshold: 4},
  personalFoulsOver2: {production: 'personalFouls', threshold: 2},
};

function calibrationProbability(row, key, definition) {
  const probability = finite(row.probabilities?.[key]);
  if (probability === null || definition.pushThreshold === undefined) return probability;
  const forecast = row.production?.[definition.production] || {};
  const estimate = finite(forecast.estimate);
  const deviation = finite(forecast.deviation);
  if (estimate === null || deviation === null) return probability;
  const strictOver = probabilityAtLeast(estimate, deviation, definition.threshold);
  const atPushOrMore = probabilityAtLeast(estimate, deviation, definition.pushThreshold);
  if (strictOver === null || atPushOrMore === null) return probability;
  const pushProbability = clamp(atPushOrMore - strictOver, 0, 0.9999);
  return round(strictOver / Math.max(1 - pushProbability, Number.EPSILON), 4);
}

function probabilityCalibrationForPredictions(rows) {
  return Object.fromEntries(Object.entries(PROBABILITY_MARKETS).map(([key, definition]) => {
    const observations = rows.map(row => {
      const actual = finite(row.actual?.[definition.production]);
      return {
        probability: calibrationProbability(row, key, definition),
        outcome: actualWasPlayed(row.actual) && Number.isFinite(actual)
          ? (definition.pushThreshold !== undefined && actual === definition.pushThreshold
            ? null
            : actual >= definition.threshold ? 1 : 0)
          : null,
      };
    });
    const calibration = probabilityCalibration(observations);
    if (definition.pushThreshold === undefined) return [key, calibration];
    const playedValues = rows
      .filter(row => actualWasPlayed(row.actual))
      .map(row => finite(row.actual?.[definition.production]))
      .filter(value => value !== null);
    const pushes = playedValues.filter(value => value === definition.pushThreshold).length;
    return [key, {
      ...calibration,
      conditionalOnNoPush: true,
      pushes,
      pushRate: playedValues.length ? round(pushes / playedValues.length) : null,
    }];
  }));
}

function marketCalibrationForPredictions(rows) {
  const observations = [];
  for (const row of rows) {
    if (!actualWasPlayed(row.actual)) continue;
    for (const [market, comparison] of Object.entries(row.snapshot?.markets || {})) {
      const options = [comparison, ...(Array.isArray(comparison?.alternatives) ? comparison.alternatives : [])];
      for (const option of options) {
        const actual = Number(row.actual?.[market]);
        const line = Number(option.line);
        if (!Number.isFinite(actual) || !Number.isFinite(line) || actual === line) continue;
        for (const side of ['over', 'under']) {
          const probability = Number(option[side]?.modelProbability);
          if (!Number.isFinite(probability)) continue;
          observations.push({probability, outcome: side === 'over' ? (actual > line ? 1 : 0) : (actual < line ? 1 : 0)});
        }
      }
    }
  }
  return probabilityCalibration(observations);
}

function emptyMarketSidePerformance() {
  return {
    predictions: 0,
    settled: 0,
    played: 0,
    didNotPlay: 0,
    wins: 0,
    losses: 0,
    pushes: 0,
    hitRate: null,
    averageEdge: null,
    averageExpectedValue: null,
    stale: 0,
    _edgeTotal: 0,
    _edgeCount: 0,
    _expectedValueTotal: 0,
    _expectedValueCount: 0,
  };
}

function finalizeMarketSidePerformance(side) {
  const decisions = side.wins + side.losses;
  return {
    predictions: side.predictions,
    settled: side.settled,
    played: side.played,
    didNotPlay: side.didNotPlay,
    wins: side.wins,
    losses: side.losses,
    pushes: side.pushes,
    hitRate: decisions ? round(side.wins / decisions) : null,
    averageEdge: side._edgeCount ? round(side._edgeTotal / side._edgeCount) : null,
    averageExpectedValue: side._expectedValueCount ? round(side._expectedValueTotal / side._expectedValueCount) : null,
    stale: side.stale,
  };
}

function marketFamilyName(market) {
  const name = String(market || '');
  if (['pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks'].includes(name)) return 'player-combo';
  if (['points', 'rebounds', 'assists'].includes(name)) return 'player-stat';
  if (['threes', 'steals', 'blocks', 'turnovers', 'firstQuarterPoints', 'personalFouls'].includes(name)) return 'player-count';
  if (/quarter|half/i.test(name)) return 'period';
  if (/^team/i.test(name)) return 'team';
  return 'other';
}

function marketPerformanceByKey(rows, keyForMarket) {
  const output = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const markets = row?.snapshot?.markets || {};
    for (const [market, comparison] of Object.entries(markets)) {
      const options = [comparison, ...(Array.isArray(comparison?.alternatives) ? comparison.alternatives : [])];
      for (const option of options) {
        const line = finite(option?.line);
        if (line === null) continue;
        const family = keyForMarket(market);
        const scope = option.scope || 'player';
        const key = scope === 'player' ? family : `${scope}:${family}`;
        const sides = output[key] || {over: emptyMarketSidePerformance(), under: emptyMarketSidePerformance()};
        output[key] = sides;
        for (const sideName of ['over', 'under']) {
          const quote = option?.[sideName];
          if (!quote) continue;
          const side = sides[sideName];
          if (option.stale) {
            side.stale += 1;
            continue;
          }
          side.predictions += 1;
          if (row.actual) side.settled += 1;
          const edge = finite(quote.edge);
          if (edge !== null) { side._edgeTotal += edge; side._edgeCount += 1; }
          const expectedValue = finite(quote.expectedValue);
          if (expectedValue !== null) { side._expectedValueTotal += expectedValue; side._expectedValueCount += 1; }
          if (!actualWasPlayed(row.actual)) {
            if (row.actual) side.didNotPlay += 1;
            continue;
          }
          const actual = finite(row.actual?.[market]);
          if (actual === null) continue;
          side.played += 1;
          if (actual === line) side.pushes += 1;
          else if (sideName === 'over' ? actual > line : actual < line) side.wins += 1;
          else side.losses += 1;
        }
      }
    }
  }
  return Object.fromEntries(Object.entries(output).map(([market, sides]) => [market, {
    over: finalizeMarketSidePerformance(sides.over),
    under: finalizeMarketSidePerformance(sides.under),
  }]));
}

function marketPerformanceForPredictions(rows) {
  return marketPerformanceByKey(rows, market => market);
}

function marketFamilyPerformanceForPredictions(rows) {
  return marketPerformanceByKey(rows, marketFamilyName);
}

function emptyMarketProfitability() {
  return {
    predictions: 0,
    settled: 0,
    played: 0,
    didNotPlay: 0,
    wins: 0,
    losses: 0,
    pushes: 0,
    stake: 1,
    turnover: 0,
    profit: 0,
    roi: null,
    yield: null,
    stale: 0,
  };
}

function marketProfitabilityForPredictions(rows, {stake = 1, recommendationsOnly = false} = {}) {
  const unitStake = Number.isFinite(Number(stake)) && Number(stake) > 0 ? Number(stake) : 1;
  const output = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const markets = row?.snapshot?.markets || {};
    for (const [market, comparison] of Object.entries(markets)) {
      const options = [comparison, ...(Array.isArray(comparison?.alternatives) ? comparison.alternatives : [])];
      for (const option of options) {
        const line = finite(option?.line);
        if (line === null) continue;
        const sides = output[market] || {over: emptyMarketProfitability(), under: emptyMarketProfitability()};
        output[market] = sides;
        for (const sideName of ['over', 'under']) {
          const quote = option?.[sideName];
          if (recommendationsOnly && !(row.snapshot?.recommendedMarkets || []).some(recommendation => recommendation.market === market
            && recommendation.side === sideName && Number(recommendation.line) === Number(line) && Number(recommendation.odds) === Number(quote?.odds))) continue;
          const odds = finite(quote?.odds);
          const side = sides[sideName];
          if (odds === null || odds <= 1) continue;
          if (option.stale || quote.stale) { side.stale += 1; continue; }
          side.predictions += 1;
          if (row.actual) side.settled += 1;
          if (!actualWasPlayed(row.actual)) {
            if (row.actual) side.didNotPlay += 1;
            continue;
          }
          const actual = finite(row.actual?.[market]);
          if (actual === null) continue;
          side.played += 1;
          side.turnover += unitStake;
          if (actual === line) side.pushes += 1;
          else if (sideName === 'over' ? actual > line : actual < line) {
            side.wins += 1;
            side.profit += unitStake * (odds - 1);
          } else {
            side.losses += 1;
            side.profit -= unitStake;
          }
        }
      }
    }
  }
  return Object.fromEntries(Object.entries(output).map(([market, sides]) => [market, Object.fromEntries(Object.entries(sides).map(([sideName, side]) => {
    const profit = round(side.profit);
    const turnover = round(side.turnover);
    return [sideName, {...side, stake: unitStake, turnover, profit, roi: turnover ? round(profit / turnover) : null, yield: turnover ? round(profit / turnover) : null}];
  }))]));
}

function comparePredictionModels(rows) {
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = row.modelName || 'unknown';
    const version = row.modelVersion || 'unknown';
    const key = `${name}:${version}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()].map(([key, group]) => {
    const settled = group.filter(row => row.actual);
    const played = settled.filter(row => actualWasPlayed(row.actual));
    return {
      name: group[0].modelName || key.split(':')[0],
      version: group[0].modelVersion || key.split(':').slice(1).join(':') || 'unknown',
      predictions: group.length,
      settled: settled.length,
      played: played.length,
      didNotPlay: settled.length - played.length,
      unsettled: group.length - settled.length,
      points: metricSummary(group, 'points'),
      pra: metricSummary(group, 'pra'),
      rebounds: metricSummary(group, 'rebounds'),
      assists: metricSummary(group, 'assists'),
    };
  }).sort((left, right) => (left.points.mae ?? Infinity) - (right.points.mae ?? Infinity)
    || left.name.localeCompare(right.name) || left.version.localeCompare(right.version));
}

function actualWasPlayed(actual) {
  return Boolean(actual) && actual.played !== false && actual.status !== 'did-not-play';
}

const insideBand = (band, observed) => (band && Number.isFinite(Number(band.lower)) && Number.isFinite(Number(band.upper))
  ? observed >= Number(band.lower) && observed <= Number(band.upper) : null);

function metricSummary(rows, key) {
  const values = rows.map(row => {
    const forecast = key === 'minutes' ? row.minutes : row.production?.[key];
    const actual = row.actual?.[key];
    if (!actualWasPlayed(row.actual) || !Number.isFinite(Number(forecast?.estimate)) || !Number.isFinite(Number(actual))) return null;
    const estimate = Number(forecast.estimate);
    const observed = Number(actual);
    return {
      absoluteError: Math.abs(observed - estimate),
      squaredError: (observed - estimate) ** 2,
      signedError: observed - estimate,
      inInterval: insideBand(forecast, observed),
      // Hit or miss for each range basis the page can show. The 80% band is the stored range.
      // intervalCoverage above stays on the stored model range; these follow the ranges the page shows.
      inBand: Object.fromEntries(RANGE_BASES.map(basis => [basis, insideBand(forecast.bands?.[basis] ?? (basis === 'band80' ? forecast : null), observed)])),
    };
  }).filter(Boolean);
  const settled = rows.filter(row => row.actual);
  const played = settled.filter(row => actualWasPlayed(row.actual));
  const metric = {played: played.length, didNotPlay: settled.length - played.length, settled: settled.length};
  if (!values.length) return {...emptyEvaluationMetric(), ...metric};
  const intervalValues = values.filter(value => value.inInterval !== null);
  return {
    ...metric,
    count: values.length,
    mae: round(mean(values.map(value => value.absoluteError))),
    rmse: round(Math.sqrt(mean(values.map(value => value.squaredError)))),
    bias: round(mean(values.map(value => value.signedError))),
    intervalCoverage: intervalValues.length
      ? round(mean(intervalValues.map(value => value.inInterval ? 1 : 0))) : null,
    coverage: Object.fromEntries(RANGE_BASES.map(basis => {
      const hits = values.map(value => value.inBand[basis]).filter(hit => hit !== null);
      return [basis, hits.length ? round(mean(hits.map(hit => hit ? 1 : 0))) : null];
    })),
  };
}

function laterOutcome(candidate, current) {
  const candidateCutoff = Date.parse(candidate.cutoffAt || '') || -Infinity;
  const currentCutoff = Date.parse(current.cutoffAt || '') || -Infinity;
  if (candidateCutoff !== currentCutoff) return candidateCutoff > currentCutoff;
  const candidateGenerated = Date.parse(candidate.generatedAt || '') || -Infinity;
  const currentGenerated = Date.parse(current.generatedAt || '') || -Infinity;
  if (candidateGenerated !== currentGenerated) return candidateGenerated > currentGenerated;
  return Number(candidate.id || 0) > Number(current.id || 0);
}

function deduplicateOutcomeRows(rows) {
  const deduped = new Map();
  for (const row of rows) {
    const key = [row.modelName, row.modelVersion, row.playerId, row.gameId].map(value => String(value ?? '')).join(':');
    const current = deduped.get(key);
    if (!current || laterOutcome(row, current)) deduped.set(key, row);
  }
  return [...deduped.values()];
}

function confidenceBand(value) {
  const confidence = finite(value);
  if (confidence === null) return null;
  return CONFIDENCE_BANDS.find(band => confidence >= band.minConfidence && confidence < band.maxConfidence) || CONFIDENCE_BANDS.at(-1);
}

function segmentSummary(rows) {
  const definitions = [
    ['all', () => true],
    ['starter', row => Number(row.snapshot?.opportunity?.starterRate) >= 0.5],
    ['bench', row => Number.isFinite(Number(row.snapshot?.opportunity?.starterRate)) && Number(row.snapshot.opportunity.starterRate) < 0.5],
    ['available', row => row.snapshot?.availability?.status === 'available'],
    ['questionable', row => row.snapshot?.availability?.status === 'questionable'],
    ['unknown', row => !row.snapshot?.availability?.status || row.snapshot.availability.status === 'unknown'],
  ];
  return Object.fromEntries(definitions.map(([name, matches]) => {
    const group = rows.filter(matches);
    const settled = group.filter(row => row.actual);
    const played = settled.filter(row => actualWasPlayed(row.actual));
    return [name, {
      predictions: group.length,
      settled: settled.length,
      played: played.length,
      didNotPlay: settled.length - played.length,
      unsettled: group.length - settled.length,
      points: metricSummary(group, 'points'),
      pra: metricSummary(group, 'pra'),
    }];
  }));
}

function evaluationRuns(db, {sport, season, runId, scope = 'run', modelVersion = null}) {
  const select = `SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
      horizon, generated_at AS generatedAt, cutoff_at AS cutoffAt, status, config_json AS configJson
    FROM prediction_runs`;
  const where = ['sport = ?', 'season = ?'];
  const params = [sport, season];
  if (runId) {
    where.push('id = ?');
    params.push(runId);
  }
  if (modelVersion) {
    where.push('model_version = ?');
    params.push(modelVersion);
  }
  const limit = scope === 'season' ? '' : ' LIMIT 1';
  return db.prepare(`${select} WHERE ${where.join(' AND ')} ORDER BY generated_at DESC, id DESC${limit}`).all(...params);
}

function evaluationDateBounds(from, to) {
  const validate = (value, label) => {
    if (value === null || value === undefined || value === '') return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))) {
      throw new Error(`${label} must be YYYY-MM-DD`);
    }
    return value;
  };
  const fromDate = validate(from, 'from date');
  const toDate = validate(to, 'to date');
  if (fromDate && toDate && fromDate > toDate) throw new Error('from date must be before or equal to date');
  return {
    from: fromDate ? `${fromDate}T00:00:00.000Z` : null,
    to: toDate ? new Date(Date.parse(`${toDate}T00:00:00.000Z`) + 86400000).toISOString() : null,
  };
}

function evaluatePredictions(db, {
  sport = 'basketball',
  season = '2026/27',
  runId = null,
  scope = 'run',
  playerId = null,
  from = null,
  to = null,
  modelVersion = null,
  confidenceBand: confidenceBandFilter = null,
  status = 'all',
} = {}) {
  if (!['run', 'season'].includes(scope)) throw new Error('prediction evaluation scope must be run or season');
  if (!['all', 'settled', 'unsettled'].includes(status)) throw new Error('prediction evaluation status must be all, settled, or unsettled');
  if (confidenceBandFilter && !CONFIDENCE_BANDS.some(band => band.band === confidenceBandFilter)) throw new Error('prediction confidence band is invalid');
  const dateBounds = evaluationDateBounds(from, to);
  const filters = {playerId: playerId || null, from: from || null, to: to || null, modelVersion: modelVersion || null, confidenceBand: confidenceBandFilter || null, status};
  const runRows = evaluationRuns(db, {sport, season, runId, scope, modelVersion});
  const empty = {
    run: null,
    scope,
    runs: 0,
    filters,
    models: [],
    availablePlayers: [],
    totals: {predictions: 0, settled: 0, played: 0, didNotPlay: 0, unsettled: 0, coverage: 0},
    metrics: Object.fromEntries(EVALUATION_KEYS.map(key => [key, emptyEvaluationMetric()])),
    calibration: [],
    probabilityCalibration: Object.fromEntries(Object.keys(PROBABILITY_MARKETS).map(key => [key, probabilityCalibration([])])),
    marketCalibration: probabilityCalibration([]),
    marketPerformance: {},
    marketFamilyPerformance: {},
    marketProfitability: {},
    strategyMarketProfitability: {},
    modelComparison: [],
    segments: segmentSummary([]),
    byPlayer: [],
  };
  if (!runRows.length) return empty;
  const runIds = runRows.map(row => row.id);
  const rowProjection = `pp.id, pp.player_id AS playerId, pp.game_id AS gameId, COALESCE(p.preferred_name, p.display_name) AS playerName,
      g.scheduled_at AS scheduledAt, pp.generated_at AS generatedAt, pp.cutoff_at AS cutoffAt,
      pr.model_name AS modelName, pr.model_version AS modelVersion,
      pp.feature_snapshot_json AS featureSnapshotJson,
      json_extract(pp.feature_snapshot_json, '$.recent') AS recentJson,
      pp.minutes_json AS minutesJson, pp.production_json AS productionJson,
      pp.probabilities_json AS probabilitiesJson, pp.actual_json AS actualJson`;
  const rowSource = scope === 'season'
    ? `WITH ranked_predictions AS (
        SELECT ${rowProjection},
          ROW_NUMBER() OVER (
            PARTITION BY pr.model_name, pr.model_version, pp.player_id, pp.game_id
            ORDER BY pp.cutoff_at DESC, pp.generated_at DESC, pp.id DESC
          ) AS outcome_rank
        FROM player_predictions pp
        JOIN canonical_players p ON p.id = pp.player_id
        JOIN prediction_runs pr ON pr.id = pp.run_id
        JOIN games g ON g.id = pp.game_id
        WHERE pp.excluded_reason IS NULL AND pp.run_id IN (${runIds.map(() => '?').join(', ')})
      )
      SELECT id, playerId, gameId, playerName, scheduledAt, generatedAt, cutoffAt, modelName, modelVersion,
        featureSnapshotJson, recentJson, minutesJson, productionJson, probabilitiesJson, actualJson
      FROM ranked_predictions WHERE outcome_rank = 1`
    : `SELECT ${rowProjection}
    FROM player_predictions pp
    JOIN canonical_players p ON p.id = pp.player_id
    JOIN prediction_runs pr ON pr.id = pp.run_id
    JOIN games g ON g.id = pp.game_id
    WHERE pp.excluded_reason IS NULL AND pp.run_id IN (${runIds.map(() => '?').join(', ')})`;
  const orderSql = scope === 'season' ? 'ORDER BY playerName ASC, id ASC' : 'ORDER BY COALESCE(p.preferred_name, p.display_name) ASC, pp.id ASC';
  const rows = db.prepare(`${rowSource} ${orderSql}`).all(...runIds).map(row => ({
    ...row,
    minutes: parseJson(row.minutesJson, {}),
    production: parseJson(row.productionJson, {}),
    probabilities: parseJson(row.probabilitiesJson, {}),
    actual: row.actualJson ? parseJson(row.actualJson, null) : null,
    snapshot: parseJson(row.featureSnapshotJson, {}),
  }));
  for (const row of rows) attachRangeBases(row.minutes, row.production, parseJson(row.recentJson, []), row.snapshot?.intervalCalibration);
  const availablePlayers = [...new Map(rows.map(row => [row.playerId, {id: row.playerId, name: row.playerName}])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  const models = [...new Map(runRows.map(row => [`${row.modelName}:${row.modelVersion}`, {name: row.modelName, version: row.modelVersion}])).values()];
  const canonicalRows = scope === 'season' ? deduplicateOutcomeRows(rows) : rows;
  const filteredRows = canonicalRows.filter(row => {
    if (playerId && row.playerId !== playerId) return false;
    if (dateBounds.from && row.scheduledAt < dateBounds.from) return false;
    if (dateBounds.to && row.scheduledAt >= dateBounds.to) return false;
    if (status === 'settled' && !row.actual) return false;
    if (status === 'unsettled' && row.actual) return false;
    if (confidenceBandFilter && confidenceBand(row.probabilities?.confidence)?.band !== confidenceBandFilter) return false;
    return true;
  });
  rows.length = 0;
  rows.push(...filteredRows);
  const settled = rows.filter(row => row.actual);
  const played = settled.filter(row => actualWasPlayed(row.actual));
  const didNotPlay = settled.length - played.length;
  const metrics = Object.fromEntries(EVALUATION_KEYS.map(key => [key, metricSummary(rows, key)]));
  const probabilityCalibrationResults = probabilityCalibrationForPredictions(rows);
  const marketCalibration = marketCalibrationForPredictions(rows);
  const marketPerformance = marketPerformanceForPredictions(rows);
  const marketFamilyPerformance = marketFamilyPerformanceForPredictions(rows);
  const marketProfitability = marketProfitabilityForPredictions(rows);
  const strategyMarketProfitability = marketProfitabilityForPredictions(rows, {recommendationsOnly: true});
  const modelComparison = scope === 'season' ? comparePredictionModels(rows) : [];
  const calibration = CONFIDENCE_BANDS.map(band => {
    const bandRows = rows.filter(row => {
      const selected = confidenceBand(row.probabilities?.confidence);
      return selected?.band === band.band;
    });
    const bandSettled = bandRows.filter(row => row.actual);
    const points = metricSummary(bandRows, 'points');
    return {
      ...band,
      predictions: bandRows.length,
      settled: bandSettled.length,
      coverage: bandRows.length ? round(bandSettled.length / bandRows.length) : 0,
      pointsMae: points.mae,
      pointsRmse: points.rmse,
      praMae: metricSummary(bandRows, 'pra').mae,
    };
  }).filter(row => row.predictions > 0);
  const playerGroups = new Map();
  for (const row of rows) {
    const group = playerGroups.get(row.playerId) || {playerId: row.playerId, playerName: row.playerName, predictions: 0, settled: 0, points: [], pra: []};
    group.predictions++;
    if (row.actual) {
      group.settled++;
      const pointsMetric = metricSummary([row], 'points');
      const praMetric = metricSummary([row], 'pra');
      if (pointsMetric.mae !== null) group.points.push(pointsMetric.mae);
      if (praMetric.mae !== null) group.pra.push(praMetric.mae);
    }
    playerGroups.set(row.playerId, group);
  }
  const byPlayer = [...playerGroups.values()].map(group => ({
    playerId: group.playerId,
    playerName: group.playerName,
    predictions: group.predictions,
    settled: group.settled,
    pointsMae: round(mean(group.points)),
    praMae: round(mean(group.pra)),
  })).sort((a, b) => b.settled - a.settled || a.playerName.localeCompare(b.playerName));
  return {
    run: mapRun(runRows[0]),
    scope,
    runs: runRows.length,
    filters,
    models,
    availablePlayers,
    totals: {
      predictions: rows.length,
      settled: settled.length,
      played: played.length,
      didNotPlay,
      unsettled: rows.length - settled.length,
      coverage: rows.length ? round(settled.length / rows.length) : 0,
    },
    metrics,
    calibration,
    probabilityCalibration: probabilityCalibrationResults,
    marketCalibration,
    marketPerformance,
    marketFamilyPerformance,
    marketProfitability,
    strategyMarketProfitability,
    modelComparison,
    segments: segmentSummary(rows),
    byPlayer,
  };
}


module.exports = {evaluatePredictions, probabilityCalibration, probabilityCalibrationForPredictions, marketCalibrationForPredictions, marketPerformanceForPredictions, marketFamilyPerformanceForPredictions, marketProfitabilityForPredictions, marketFamilyName, comparePredictionModels};

