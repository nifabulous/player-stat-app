'use strict';

// Chronological probability calibration suite (Recovery Plan Phase 2, PR 8).
// Compares raw probabilities against logistic (Platt), isotonic (PAVA), and
// small-sample shrinkage calibrators using strictly chronological splits, and
// produces the three separated probabilities: raw, calibrated, marketAdjusted.

const {parseStrictUtcMs} = require('./ledger-sequence');
const {blendWithMarket} = require('./pick-gate');

function clampProb(p) {
  return Math.max(0.001, Math.min(0.999, p));
}

function logit(p) {
  const c = clampProb(p);
  return Math.log(c / (1 - c));
}

function sigmoid(x) {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

function round(value, digits = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function cleanObservation(obs) {
  if (!obs || typeof obs !== 'object') return null;
  if (obs.push === true || obs.outcome === 'push' || obs.result === 'push' || obs.won === null) return null;
  if (obs.won !== true && obs.won !== false && obs.won !== 1 && obs.won !== 0) return null;
  if (typeof obs.probability !== 'number' || !Number.isFinite(obs.probability) || obs.probability < 0 || obs.probability > 1) return null;
  const atMs = parseStrictUtcMs(obs.at);
  if (!Number.isFinite(atMs)) return null;
  const obsMs = parseStrictUtcMs(obs.observedAt);
  if (!Number.isFinite(obsMs)) return null;
  return {
    atMs,
    obsMs,
    p: clampProb(obs.probability),
    won: obs.won === true || obs.won === 1 ? 1 : 0,
    market: obs.market || null,
    side: obs.side || null,
  };
}

function splitChronologically(rows, {trainRatio = 0.6, valRatio = 0.2} = {}) {
  const sorted = [...rows].sort((a, b) => a.atMs - b.atMs || a.obsMs - b.obsMs);
  const trainEnd = Math.floor(sorted.length * trainRatio);
  const valEnd = Math.floor(sorted.length * (trainRatio + valRatio));
  const train = sorted.slice(0, trainEnd);
  const validation = sorted.slice(trainEnd, valEnd);
  const test = sorted.slice(valEnd);
  // Bound train against the first validation forecast (or test start if no validation rows)
  // so outcomes unavailable at validation time never leak into validation scores.
  const valStartMs = validation.length ? validation[0].atMs : (test.length ? test[0].atMs : Infinity);
  const testStartMs = test.length ? test[0].atMs : Infinity;
  const safeTrain = train.filter(row => row.obsMs <= valStartMs);
  const safeVal = validation.filter(row => row.obsMs <= testStartMs);
  return {train: safeTrain, validation: safeVal, test};
}

function fitLogisticCalibrator(rows, {steps = 300, lr = 0.08, l2 = 0.05} = {}) {
  if (!rows.length) return {method: 'logistic', a: 1, b: 0, predict: p => clampProb(p)};
  let a = 1;
  let b = 0;
  const n = rows.length;
  for (let step = 0; step < steps; step += 1) {
    let gradA = l2 * (a - 1);
    let gradB = l2 * b;
    for (const row of rows) {
      const x = logit(row.p);
      const pred = sigmoid(a * x + b);
      const diff = pred - row.won;
      gradA += (diff * x) / n;
      gradB += diff / n;
    }
    a -= lr * gradA;
    b -= lr * gradB;
  }
  return {
    method: 'logistic',
    a: round(a, 4),
    b: round(b, 4),
    predict: p => clampProb(sigmoid(a * logit(p) + b)),
  };
}

function fitIsotonicCalibrator(rows) {
  if (!rows.length) return {method: 'isotonic', blocks: [], predict: p => clampProb(p)};
  // Group identical probabilities into weighted blocks before PAVA so ties
  // always receive their pooled empirical rate regardless of row order.
  const byP = new Map();
  for (const row of rows) {
    const existing = byP.get(row.p);
    if (existing) {
      existing.sumY += row.won;
      existing.count += 1;
    } else {
      byP.set(row.p, {minP: row.p, maxP: row.p, sumY: row.won, count: 1});
    }
  }
  const blocks = [...byP.values()].sort((a, b) => a.minP - b.minP);
  // Pool Adjacent Violators Algorithm (monotonic non-decreasing).
  let i = 0;
  while (i < blocks.length - 1) {
    const leftMean = blocks[i].sumY / blocks[i].count;
    const rightMean = blocks[i + 1].sumY / blocks[i + 1].count;
    if (leftMean > rightMean) {
      blocks[i] = {
        minP: blocks[i].minP,
        maxP: blocks[i + 1].maxP,
        sumY: blocks[i].sumY + blocks[i + 1].sumY,
        count: blocks[i].count + blocks[i + 1].count,
      };
      blocks.splice(i + 1, 1);
      if (i > 0) i -= 1;
    } else {
      i += 1;
    }
  }
  const fitted = blocks.map(blk => ({minP: blk.minP, maxP: blk.maxP, value: clampProb(blk.sumY / blk.count)}));
  return {
    method: 'isotonic',
    blocks: fitted.map(b => ({minP: round(b.minP, 4), maxP: round(b.maxP, 4), value: round(b.value, 4)})),
    predict: p => {
      const target = clampProb(p);
      if (target <= fitted[0].maxP) return fitted[0].value;
      for (const blk of fitted) {
        if (target <= blk.maxP) return blk.value;
      }
      return fitted[fitted.length - 1].value;
    },
  };
}

function fitShrinkageCalibrator(rows, {priorStrength = 50} = {}) {
  if (!rows.length) return {method: 'shrinkage', baseRate: 0.5, weight: 0, predict: p => clampProb(p)};
  const baseRate = rows.reduce((sum, r) => sum + r.won, 0) / rows.length;
  const weight = rows.length / (rows.length + Math.max(0, priorStrength));
  return {
    method: 'shrinkage',
    baseRate: round(baseRate, 4),
    weight: round(weight, 4),
    predict: p => clampProb(weight * clampProb(p) + (1 - weight) * baseRate),
  };
}

function scoreCalibrator(rows, predict) {
  if (!rows.length) return {n: 0, brierScore: null, logLoss: null, meanPredicted: null, observedRate: null, calibrationGap: null};
  let brier = 0;
  let loss = 0;
  let predSum = 0;
  let actualSum = 0;
  for (const row of rows) {
    const p = clampProb(predict(row.p));
    brier += (p - row.won) ** 2;
    loss += -(row.won * Math.log(p) + (1 - row.won) * Math.log(1 - p));
    predSum += p;
    actualSum += row.won;
  }
  const meanPredicted = predSum / rows.length;
  const observedRate = actualSum / rows.length;
  return {
    n: rows.length,
    brierScore: round(brier / rows.length, 4),
    logLoss: round(loss / rows.length, 4),
    meanPredicted: round(meanPredicted, 4),
    observedRate: round(observedRate, 4),
    calibrationGap: round(Math.abs(meanPredicted - observedRate), 4),
  };
}

function evaluateCalibrators(observations = [], {market = null, side = null, priorStrength = 50} = {}) {
  const cleaned = (Array.isArray(observations) ? observations : [])
    .map(cleanObservation)
    .filter(Boolean)
    .filter(row => (market === null || row.market === market))
    .filter(row => (side === null || row.side === side));

  const {train, validation, test} = splitChronologically(cleaned);
  const raw = {method: 'raw', predict: p => clampProb(p)};
  const logistic = fitLogisticCalibrator(train);
  const isotonic = fitIsotonicCalibrator(train);
  const shrinkage = fitShrinkageCalibrator(train, {priorStrength});
  const candidates = [raw, logistic, isotonic, shrinkage];

  const scores = {};
  for (const cal of candidates) {
    scores[cal.method] = {
      validation: scoreCalibrator(validation, cal.predict),
      test: scoreCalibrator(test, cal.predict),
    };
  }
  // Select solely on validation log loss so the test split remains an unbiased holdout.
  const selectedByValidationLogLoss = candidates
    .filter(c => scores[c.method].validation.logLoss !== null)
    .sort((a, b) => scores[a.method].validation.logLoss - scores[b.method].validation.logLoss || a.method.localeCompare(b.method))[0]?.method || null;

  return {
    market,
    side,
    counts: {total: cleaned.length, train: train.length, validation: validation.length, test: test.length},
    selectedByValidationLogLoss,
    scores,
    calibrators: {logistic, isotonic, shrinkage},
  };
}

function applyCalibrationTriplet({rawProbability, marketProbability = null, modelWeight = 0, calibrator = null} = {}) {
  const raw = typeof rawProbability === 'number' && Number.isFinite(rawProbability) && rawProbability >= 0 && rawProbability <= 1
    ? round(rawProbability, 4)
    : null;
  const calibrated = raw !== null
    ? round(calibrator && typeof calibrator.predict === 'function' ? calibrator.predict(raw) : raw, 4)
    : null;
  const validMarket = typeof marketProbability === 'number' && Number.isFinite(marketProbability) && marketProbability > 0 && marketProbability < 1;
  const validWeight = typeof modelWeight === 'number' && Number.isFinite(modelWeight) && modelWeight >= 0 && modelWeight <= 1 ? modelWeight : 0;
  const marketAdjusted = calibrated !== null && validMarket
    ? blendWithMarket(marketProbability, clampProb(calibrated), validWeight)
    : null;
  return {raw, calibrated, marketAdjusted};
}

module.exports = {
  applyCalibrationTriplet,
  evaluateCalibrators,
  fitIsotonicCalibrator,
  fitLogisticCalibrator,
  fitShrinkageCalibrator,
  splitChronologically,
};
