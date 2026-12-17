'use strict';

const {countsFromJson} = require('./prediction-core');

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function mean(values) {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}

function pairKey(left, right) {
  return [String(left), String(right)].sort().join('|');
}

function seededRandom(seed = 1) {
  let state = Number.isSafeInteger(Number(seed)) ? Number(seed) >>> 0 : 1;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function normalCdf(value) {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const polynomial = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * polynomial);
}

function normalSample(random) {
  const first = Math.max(random(), Number.EPSILON);
  const second = random();
  return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
}

function matrixValue(matrix, left, right) {
  if (!matrix) return null;
  const key = pairKey(left, right);
  const direct = finite(matrix[key]);
  if (direct !== null) return direct;
  return finite(matrix[left]?.[right]) ?? finite(matrix[right]?.[left]);
}

function cholesky(matrix) {
  const size = matrix.length;
  for (const jitter of [0, 1e-8, 1e-5, 1e-3, 0.01, 0.05, 0.1, 0.2, 0.5, 1, 2, 5]) {
    const lower = Array.from({length: size}, () => Array(size).fill(0));
    let valid = true;
    for (let row = 0; row < size && valid; row++) {
      for (let column = 0; column <= row; column++) {
        let value = matrix[row][column] + (row === column ? jitter : 0);
        for (let previous = 0; previous < column; previous++) value -= lower[row][previous] * lower[column][previous];
        if (row === column) {
          if (value <= 0) { valid = false; break; }
          lower[row][column] = Math.sqrt(value);
        } else {
          lower[row][column] = value / lower[column][column];
        }
      }
    }
    if (valid) {
      // Jitter repairs an invalid covariance matrix by lifting its diagonal.
      // Normalize the repaired covariance back to a correlation matrix so the
      // reported pair correlations describe the distribution we simulated.
      const effective = Array.from({length: size}, (_, row) => Array.from({length: size}, (_, column) => {
        const covariance = lower[row].reduce((sum, value, index) => sum + value * lower[column][index], 0);
        const rowVariance = lower[row].reduce((sum, value) => sum + value * value, 0);
        const columnVariance = lower[column].reduce((sum, value) => sum + value * value, 0);
        const rowScale = Math.sqrt(Math.max(rowVariance, Number.EPSILON));
        const columnScale = Math.sqrt(Math.max(columnVariance, Number.EPSILON));
        return covariance / (rowScale * columnScale);
      }));
      // The normalized matrix is itself positive definite. Re-factor it to
      // keep the draw path aligned with the matrix exposed to callers.
      const normalizedLower = Array.from({length: size}, () => Array(size).fill(0));
      let normalizedValid = true;
      for (let row = 0; row < size && normalizedValid; row++) {
        for (let column = 0; column <= row; column++) {
          let value = effective[row][column];
          for (let previous = 0; previous < column; previous++) value -= normalizedLower[row][previous] * normalizedLower[column][previous];
          if (row === column) {
            if (value <= 0) { normalizedValid = false; break; }
            normalizedLower[row][column] = Math.sqrt(value);
          } else {
            normalizedLower[row][column] = value / normalizedLower[column][column];
          }
        }
      }
      if (normalizedValid) return {lower: normalizedLower, matrix: effective, repaired: jitter > 0, jitter};
    }
  }
  return {
    lower: matrix.map((_, index) => matrix.map((__, column) => index === column ? 1 : 0)),
    matrix: matrix.map((_, index) => matrix.map((__, column) => index === column ? 1 : 0)),
    repaired: true,
    jitter: null,
  };
}

function legSideSign(side) {
  return String(side || '').trim().toLowerCase() === 'under' ? -1 : 1;
}

function learnedPairCorrelation(leg, other, correlationMatrix) {
  const explicit = matrixValue(correlationMatrix, leg.id, other.id);
  if (explicit !== null) return clamp(explicit, -0.95, 0.95);
  const base = mean([leg.correlation, other.correlation].filter(value => Number.isFinite(value))) ?? 0.25;
  return clamp(base * legSideSign(leg.side) * legSideSign(other.side), -0.95, 0.95);
}

function sameGameQualityGate(legs, jointProbability, {
  minLegProbability = 0.55,
  minJointProbability = 0.25,
  minLegs = 2,
  maxRecommendedLegs = 4,
  minEdge = 0.03,
} = {}) {
  const reasons = [];
  if (legs.length < minLegs) reasons.push(`at least ${minLegs} legs are required`);
  if (legs.length > maxRecommendedLegs) reasons.push(`no more than ${maxRecommendedLegs} legs are recommended`);
  if (legs.some(leg => leg.probability < minLegProbability)) reasons.push(`every leg must have probability >= ${minLegProbability}`);
  if (jointProbability < minJointProbability) reasons.push(`joint probability must be >= ${minJointProbability}`);
  const suppliedEdges = legs.filter(leg => leg.edge !== null && leg.edge !== undefined);
  if (suppliedEdges.length && (suppliedEdges.length !== legs.length || suppliedEdges.some(leg => leg.edge < minEdge))) {
    reasons.push(`every priced leg must have edge >= ${minEdge}`);
  }
  return {
    eligible: reasons.length === 0,
    reasons,
    minLegProbability,
    minJointProbability,
    minLegs,
    maxRecommendedLegs,
    minEdge,
  };
}

function simulateSameGameMulti(legs, {
  iterations = 10000,
  seed = 1,
  correlationMatrix = null,
  correlationModel = null,
  requireQuality = false,
  qualityOptions = {},
} = {}) {
  if (!Array.isArray(legs) || !legs.length) throw new Error('at least one leg is required');
  if (legs.length > 12) throw new Error('at most 12 legs are supported');
  const ids = new Set();
  const normalized = legs.map((leg, index) => {
    const id = String(leg?.id || `leg-${index + 1}`);
    if (ids.has(id)) throw new Error('leg ids must be unique');
    ids.add(id);
    const probability = finite(leg?.probability);
    if (probability === null || probability <= 0 || probability >= 1) throw new Error('leg probability must be between 0 and 1');
    const correlation = finite(leg?.correlation) ?? 0.25;
    if (correlation < -0.95 || correlation > 0.95) throw new Error('leg correlation must be between -0.95 and 0.95');
    return {
      id,
      probability,
      correlation,
      side: leg?.side ? String(leg.side).trim().toLowerCase() : null,
      edge: finite(leg?.edge),
      label: leg?.label || null,
      playerId: leg?.playerId || null,
      metric: leg?.metric || leg?.stat || null,
    };
  });
  if (!Number.isSafeInteger(Number(iterations)) || iterations < 100 || iterations > 100000) throw new Error('iterations must be between 100 and 100000');
  const count = Number(iterations);
  const random = seededRandom(seed);
  const correlations = Array.from({length: normalized.length}, (_, row) => Array.from({length: normalized.length}, (_, column) => {
    if (row === column) return 1;
    return learnedPairCorrelation(normalized[row], normalized[column], correlationMatrix);
  }));
  const decomposition = cholesky(correlations);
  const lower = decomposition.lower;
  const effectiveCorrelations = decomposition.matrix;
  const hits = new Map(normalized.map(leg => [leg.id, 0]));
  let joint = 0;
  for (let iteration = 0; iteration < count; iteration++) {
    const latent = normalized.map(() => normalSample(random));
    let all = true;
    for (let index = 0; index < normalized.length; index++) {
      const leg = normalized[index];
      const correlated = latent.slice(0, index + 1).reduce((total, value, column) => total + lower[index][column] * value, 0);
      const hit = normalCdf(correlated) < leg.probability;
      if (hit) hits.set(leg.id, hits.get(leg.id) + 1);
      if (!hit) all = false;
    }
    if (all) joint++;
  }
  const jointProbability = joint / count;
  const pairCorrelations = [];
  for (let row = 0; row < normalized.length; row++) {
    for (let column = row + 1; column < normalized.length; column++) {
      pairCorrelations.push({legs: [normalized[row].id, normalized[column].id], correlation: effectiveCorrelations[row][column]});
    }
  }
  const qualityGate = sameGameQualityGate(normalized, jointProbability, qualityOptions);
  if (requireQuality && !qualityGate.eligible) throw new Error(`same-game multi quality gate: ${qualityGate.reasons.join('; ')}`);
  return {
    iterations: count,
    seed: Number(seed),
    jointProbability,
    fairOdds: jointProbability > 0 ? 1 / jointProbability : null,
    correlationModel: correlationModel || (correlationMatrix ? 'provided-pair-matrix' : 'leg-defaults'),
    correlationMatrixRepaired: decomposition.repaired,
    correlationMatrixJitter: decomposition.jitter,
    pairCorrelations,
    qualityGate,
    legs: normalized.map(leg => ({...leg, simulatedProbability: hits.get(leg.id) / count})),
  };
}

function statValue(row, metric) {
  const counts = countsFromJson(row.countsJson);
  const points = finite(row.points);
  if (metric === 'points') return points;
  if (metric === 'rebounds') return counts.rebounds;
  if (metric === 'assists') return counts.assists;
  if (metric === 'threes') return counts.threes;
  if (metric === 'turnovers') return counts.turnovers;
  if (metric === 'blocks') return counts.blocks;
  if (metric === 'steals') return counts.steals;
  if (metric === 'pointsRebounds') return points !== null && counts.rebounds !== null ? points + counts.rebounds : null;
  if (metric === 'pointsAssists') return points !== null && counts.assists !== null ? points + counts.assists : null;
  if (metric === 'pra') return points !== null && counts.rebounds !== null && counts.assists !== null ? points + counts.rebounds + counts.assists : null;
  if (metric === 'assistsRebounds') return counts.assists !== null && counts.rebounds !== null ? counts.assists + counts.rebounds : null;
  if (metric === 'stealsBlocks') return counts.steals !== null && counts.blocks !== null ? counts.steals + counts.blocks : null;
  if (metric === 'firstQuarterPoints') return counts.firstQuarterPoints;
  if (metric === 'personalFouls') return counts.personalFouls;
  return null;
}

function pearson(left, right) {
  if (left.length < 2 || left.length !== right.length) return null;
  const leftMean = mean(left);
  const rightMean = mean(right);
  const numerator = left.reduce((sum, value, index) => sum + (value - leftMean) * (right[index] - rightMean), 0);
  const leftVariance = left.reduce((sum, value) => sum + (value - leftMean) ** 2, 0);
  const rightVariance = right.reduce((sum, value) => sum + (value - rightMean) ** 2, 0);
  if (!leftVariance || !rightVariance) return 0;
  return numerator / Math.sqrt(leftVariance * rightVariance);
}

function collectLegGames(rows, specs, specsByPlayer) {
  const byLeg = new Map(specs.map(spec => [spec.id, new Map()]));
  for (const row of rows) {
    for (const spec of specsByPlayer.get(row.playerId) || []) {
      const value = statValue(row, spec.metric);
      if (value !== null) byLeg.get(spec.id).set(row.gameId, value);
    }
  }
  return byLeg;
}

function learnSameGameCorrelations(db, {
  season = '2026/27',
  before = new Date().toISOString(),
  legs = [],
  minSamples = 20,
  shrinkage = 20,
  crossSeasonFallback = true,
} = {}) {
  const specs = legs.map((leg, index) => ({
    id: String(leg?.id || `leg-${index + 1}`),
    playerId: leg?.playerId || null,
    metric: leg?.metric || leg?.stat || null,
    side: leg?.side ? String(leg.side).trim().toLowerCase() : null,
  }));
  const playerIds = [...new Set(specs.map(spec => spec.playerId).filter(Boolean))];
  if (specs.filter(spec => spec.playerId).length < 2) return {source: 'no player ids supplied', before, minSamples, pairs: [], correlationMatrix: {}};
  const placeholders = playerIds.map(() => '?').join(', ');
  const baseQuery = `SELECT l.player_id AS playerId, l.game_id AS gameId, l.points, l.counts_json AS countsJson
    FROM player_game_lines l JOIN games g ON g.id = l.game_id
    WHERE l.player_id IN (${placeholders}) AND g.sport = 'basketball'
      AND g.league = 'NBA' AND g.status = 'final' AND g.scheduled_at < ?
      AND COALESCE(l.played, 1) = 1`;
  const seasonRows = db.prepare(`${baseQuery} AND g.season = ?`).all(...playerIds, before, season);
  const specsByPlayer = new Map(playerIds.map(playerId => [playerId, []]));
  for (const spec of specs) if (spec.playerId) specsByPlayer.get(spec.playerId).push(spec);
  const byLeg = collectLegGames(seasonRows, specs, specsByPlayer);

  let crossLeg = null;
  let usedCrossSeason = false;
  const correlationMatrix = {};
  const pairs = [];
  for (let left = 0; left < specs.length; left++) {
    for (let right = left + 1; right < specs.length; right++) {
      const one = specs[left];
      const two = specs[right];
      if (!one.playerId || !two.playerId || !byLeg.has(one.id) || !byLeg.has(two.id)) continue;
      const games = [...byLeg.get(one.id).keys()].filter(gameId => byLeg.get(two.id).has(gameId));
      const values = games.map(gameId => [byLeg.get(one.id).get(gameId), byLeg.get(two.id).get(gameId)]);
      let seasonSamples = values.length;
      if (values.length < minSamples && crossSeasonFallback) {
        if (!crossLeg) {
          const priorRows = db.prepare(`${baseQuery} AND g.season < ?`).all(...playerIds, before, season);
          crossLeg = collectLegGames(priorRows, specs, specsByPlayer);
        }
        const seen = new Set(games);
        for (const gameId of crossLeg.get(one.id).keys()) {
          if (seen.has(gameId) || !crossLeg.get(two.id).has(gameId)) continue;
          values.push([crossLeg.get(one.id).get(gameId), crossLeg.get(two.id).get(gameId)]);
        }
        if (values.length > seasonSamples) usedCrossSeason = true;
      }
      const rawStat = pearson(values.map(value => value[0]), values.map(value => value[1]));
      const raw = rawStat === null ? null : rawStat * legSideSign(one.side) * legSideSign(two.side);
      const ready = raw !== null && values.length >= minSamples;
      const correlation = ready ? clamp(raw * values.length / (values.length + shrinkage), -0.95, 0.95) : null;
      if (correlation !== null) correlationMatrix[pairKey(one.id, two.id)] = correlation;
      pairs.push({legs: [one.id, two.id], samples: values.length, seasonSamples, rawCorrelation: raw, correlation, ready});
    }
  }
  const source = usedCrossSeason ? 'settled player-game box scores (cross-season fallback)' : 'settled player-game box scores';
  return {source, before, minSamples, shrinkage, pairs, correlationMatrix};
}

module.exports = {simulateSameGameMulti, sameGameQualityGate, learnSameGameCorrelations, pairKey};
