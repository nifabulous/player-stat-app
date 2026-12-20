'use strict';

// Count distributions shared by specialist agents.  Personal fouls are capped
// at six in an NBA player-game because a player leaves after the sixth foul.

function clamp(value, lower = 0, upper = 1) {
  return Math.max(lower, Math.min(upper, value));
}

function finite(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value))
    ? Number(value) : null;
}

function poissonProbabilityAtLeast(mean, threshold) {
  const mu = finite(mean);
  const k = finite(threshold);
  if (mu === null || k === null) return null;
  if (k <= 0) return 1;
  if (mu <= 0) return 0;
  const first = Math.ceil(k);
  let term = Math.exp(-mu);
  let cdf = term;
  for (let count = 1; count < first; count += 1) {
    term *= mu / count;
    cdf += term;
  }
  return clamp(1 - cdf);
}

function negativeBinomialProbabilityAtLeast(mean, threshold, phi = 0.12) {
  const mu = finite(mean);
  const k = finite(threshold);
  const dispersion = finite(phi);
  if (mu === null || k === null) return null;
  if (k <= 0) return 1;
  if (mu <= 0) return 0;
  if (dispersion === null || dispersion <= 1e-9) return poissonProbabilityAtLeast(mu, k);
  const r = 1 / dispersion;
  const p = r / (r + mu);
  const first = Math.ceil(k);
  let term = Math.exp(r * Math.log(p));
  let cdf = term;
  for (let count = 1; count < first; count += 1) {
    term *= ((r + count - 1) / count) * (1 - p);
    cdf += term;
  }
  return clamp(1 - cdf);
}

function negativeBinomialMasses(mean, phi = 0.12, maxCount = 6) {
  const mu = Math.max(0, Number(mean) || 0);
  const dispersion = Number(phi);
  if (!(dispersion > 1e-9)) {
    const masses = [];
    let term = Math.exp(-mu);
    let total = term;
    masses.push(term);
    for (let count = 1; count < maxCount; count += 1) {
      term *= mu / count;
      masses.push(term);
      total += term;
    }
    masses.push(Math.max(0, 1 - total));
    return masses;
  }
  const r = 1 / dispersion;
  const p = r / (r + mu);
  const masses = [];
  let term = Math.exp(r * Math.log(p));
  let total = term;
  masses.push(term);
  for (let count = 1; count < maxCount; count += 1) {
    term *= ((r + count - 1) / count) * (1 - p);
    masses.push(term);
    total += term;
  }
  masses.push(Math.max(0, 1 - total));
  return masses;
}

function boundedProbabilityAtLeast(mean, threshold, {phi = 0.12, maxCount = 6} = {}) {
  const k = finite(threshold);
  if (k === null) return null;
  if (k <= 0) return 1;
  if (k > maxCount) return 0;
  if (k < maxCount) return negativeBinomialProbabilityAtLeast(mean, k, phi);
  return negativeBinomialProbabilityAtLeast(mean, maxCount, phi);
}

function boundedMean(mean, {phi = 0.12, maxCount = 6} = {}) {
  const masses = negativeBinomialMasses(mean, phi, maxCount);
  return masses.reduce((sum, mass, count) => sum + mass * count, 0);
}

function tailProbabilities(mean, {
  phi = 0.12,
  maxCount = 6,
  model = 'bounded-negative-binomial',
  thresholds = Array.from({length: maxCount}, (_, index) => index + 1),
} = {}) {
  const probability = model === 'poisson'
    ? (threshold => poissonProbabilityAtLeast(mean, threshold))
    : model === 'negative-binomial'
      ? (threshold => negativeBinomialProbabilityAtLeast(mean, threshold, phi))
      : (threshold => boundedProbabilityAtLeast(mean, threshold, {phi, maxCount}));
  return Object.fromEntries(thresholds.map(threshold => [
    `p${threshold}Plus`, clamp(probability(threshold) ?? 0),
  ]));
}

function exactProbability(mean, count, {phi = 0.12, maxCount = 6} = {}) {
  const masses = negativeBinomialMasses(mean, phi, maxCount);
  const index = Math.max(0, Math.min(maxCount, Math.floor(Number(count))));
  return masses[index] ?? 0;
}

function overUnderProbabilities(mean, line, options = {}) {
  const numericLine = finite(line);
  if (numericLine === null) return null;
  const maxCount = options.maxCount ?? 6;
  const overThreshold = Math.floor(numericLine) + 1;
  const overProbability = boundedProbabilityAtLeast(mean, overThreshold, options);
  const underThreshold = Math.ceil(numericLine);
  const underProbability = numericLine % 1 === 0
    ? clamp(1 - boundedProbabilityAtLeast(mean, numericLine, options))
    : clamp(1 - boundedProbabilityAtLeast(mean, underThreshold, options));
  const pushProbability = numericLine % 1 === 0 && numericLine >= 0
    ? exactProbability(mean, numericLine, options)
    : clamp(1 - overProbability - underProbability);
  return {
    overProbability: clamp(overProbability ?? 0),
    underProbability,
    pushProbability: clamp(pushProbability),
    threshold: overThreshold,
    maxCount,
  };
}

module.exports = {
  boundedMean,
  boundedProbabilityAtLeast,
  exactProbability,
  negativeBinomialMasses,
  negativeBinomialProbabilityAtLeast,
  overUnderProbabilities,
  poissonProbabilityAtLeast,
  tailProbabilities,
};
