'use strict';

const {
  boundedMean,
  overUnderProbabilities,
  negativeBinomialProbabilityAtLeast,
  poissonProbabilityAtLeast,
  tailProbabilities,
} = require('../specialist-distributions');

const DEFAULTS = Object.freeze({
  foulRateHalfLife: 15,
  minutesHalfLife: 4,
  priorMinutes: 240,
  opponentPriorGames: 10,
  lowSampleThreshold: 10,
  recentFormWindow: 5,
  overdispersionPhi: 0.12,
  leagueFoulRate: 3 / 36,
  leagueMinutes: 24,
  maxFouls: 6,
});

const SIGNALS = Object.freeze([
  'HIGH_FOUL_RATE', 'LOW_FOUL_RATE', 'HIGH_FOUL_DRAW_OPPONENT', 'LOW_FOUL_DRAW_OPPONENT',
  'MINUTES_INCREASE', 'MINUTES_REDUCTION', 'FOUL_TROUBLE_RISK', 'RECENT_FOUL_SPIKE',
  'RECENT_FOUL_DECLINE', 'TEAMMATE_OUT_CONTEXT', 'DEFENSIVE_ROLE_CHANGE', 'HIGH_CONTACT_MATCHUP',
  'INJURY_QUESTIONABLE', 'INJURY_OUT', 'LOW_SAMPLE_SIZE', 'MISSING_PF_HISTORY',
]);

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clamp(value, lower, upper) { return Math.max(lower, Math.min(upper, value)); }
function round(value, digits = 4) {
  const number = finite(value);
  if (number === null) return null;
  const factor = 10 ** digits;
  return Math.round(number * factor) / factor;
}

function validHistory(history = []) {
  return (Array.isArray(history) ? history : []).filter(row => {
    const minutes = finite(row?.minutes);
    const fouls = finite(row?.pf ?? row?.personalFouls ?? row?.value);
    return minutes !== null && minutes > 0 && fouls !== null && Number.isInteger(fouls) && fouls >= 0;
  }).map(row => ({...row, minutes: Number(row.minutes), pf: Number(row.pf ?? row.personalFouls ?? row.value)}));
}

function weightedRate(history, {
  halfLife = DEFAULTS.foulRateHalfLife,
  leagueRate = DEFAULTS.leagueFoulRate,
  priorMinutes = DEFAULTS.priorMinutes,
} = {}) {
  const rows = validHistory(history);
  const decay = Math.log(2) / Math.max(1, Number(halfLife) || 1);
  let weightedFouls = 0;
  let weightedMinutes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[rows.length - 1 - index];
    const weight = Math.exp(-decay * index);
    weightedFouls += weight * row.pf;
    weightedMinutes += weight * row.minutes;
  }
  const priorRate = Math.max(0, finite(leagueRate) ?? DEFAULTS.leagueFoulRate);
  const prior = Math.max(0, finite(priorMinutes) ?? DEFAULTS.priorMinutes);
  return (weightedFouls + prior * priorRate) / (weightedMinutes + prior);
}

function recentRate(history, window = DEFAULTS.recentFormWindow) {
  const rows = validHistory(history).slice(-Math.max(1, Number(window) || 1));
  const minutes = rows.reduce((sum, row) => sum + row.minutes, 0);
  const fouls = rows.reduce((sum, row) => sum + row.pf, 0);
  return minutes > 0 ? fouls / minutes : null;
}

function weightedMinutes(history, halfLife = DEFAULTS.minutesHalfLife, fallback = DEFAULTS.leagueMinutes) {
  const rows = validHistory(history);
  if (!rows.length) return fallback;
  const decay = Math.log(2) / Math.max(1, Number(halfLife) || 1);
  let totalWeight = 0;
  let totalMinutes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const weight = Math.exp(-decay * index);
    totalWeight += weight;
    totalMinutes += rows[rows.length - 1 - index].minutes * weight;
  }
  return totalWeight > 0 ? totalMinutes / totalWeight : fallback;
}

function splitRate(history, predicate) {
  const rows = validHistory(history).filter(predicate);
  const minutes = rows.reduce((sum, row) => sum + row.minutes, 0);
  return minutes > 0 ? rows.reduce((sum, row) => sum + row.pf, 0) / minutes : null;
}

function dataReliability(games, missing) {
  if (games >= 20 && missing === 0) return 'High';
  if (games >= DEFAULTS.lowSampleThreshold && missing <= Math.max(1, Math.floor(games * 0.1))) return 'Medium';
  return 'Low';
}

function reasonCodesFor({games, missing, foulRate, leagueRate, recent, expectedMinutes, baseMinutes, opponentFactor, history, position, defensiveRoleChangeSupported = false}) {
  const codes = [];
  if (games < DEFAULTS.lowSampleThreshold) codes.push('LOW_SAMPLE_SIZE');
  if (missing > 0) codes.push('MISSING_PF_HISTORY');
  if (foulRate >= leagueRate * 1.2) codes.push('HIGH_FOUL_RATE');
  if (foulRate <= leagueRate * 0.8) codes.push('LOW_FOUL_RATE');
  if (opponentFactor >= 1.03) { codes.push('HIGH_FOUL_DRAW_OPPONENT'); codes.push('HIGH_CONTACT_MATCHUP'); }
  if (opponentFactor <= 0.97) codes.push('LOW_FOUL_DRAW_OPPONENT');
  if (baseMinutes > 0 && expectedMinutes >= baseMinutes + 2) codes.push('MINUTES_INCREASE');
  if (baseMinutes > 0 && expectedMinutes <= baseMinutes - 2) codes.push('MINUTES_REDUCTION');
  if (recent !== null && recent >= foulRate * 1.2) codes.push('RECENT_FOUL_SPIKE');
  if (recent !== null && recent <= foulRate * 0.8) codes.push('RECENT_FOUL_DECLINE');
  const foulOuts = history.filter(row => Number(row.pf) >= 6).length;
  const foulTrouble = history.some(row => Number(row.pf) >= 5) || foulOuts >= 1;
  if (foulTrouble) codes.push('FOUL_TROUBLE_RISK');
  if (defensiveRoleChangeSupported && position && ['C', 'PF'].includes(String(position).toUpperCase()) && opponentFactor >= 1.03) codes.push('DEFENSIVE_ROLE_CHANGE');
  return [...new Set(codes.filter(code => SIGNALS.includes(code)))];
}

function scorePfPlayer(history = [], {
  leagueFoulRate = DEFAULTS.leagueFoulRate,
  leagueMinutes = DEFAULTS.leagueMinutes,
  expectedMinutes = null,
  opponentFactor = 1,
  baseMinutes = null,
  line = null,
  foulRateHalfLife = DEFAULTS.foulRateHalfLife,
  minutesHalfLife = DEFAULTS.minutesHalfLife,
  priorMinutes = DEFAULTS.priorMinutes,
  overdispersionPhi = DEFAULTS.overdispersionPhi,
  maxFouls = DEFAULTS.maxFouls,
  recentFormWindow = DEFAULTS.recentFormWindow,
  model = 'bounded-negative-binomial',
  missingGames = 0,
  position = null,
  defensiveRoleChangeSupported = false,
} = {}) {
  const rawHistory = Array.isArray(history) ? history : [];
  const rows = validHistory(rawHistory);
  const missing = Math.max(0, Number(missingGames) || rawHistory.filter(row => validHistory([row]).length === 0).length);
  const rate = weightedRate(rows, {halfLife: foulRateHalfLife, leagueRate: leagueFoulRate, priorMinutes});
  const minutesFallback = finite(leagueMinutes) ?? DEFAULTS.leagueMinutes;
  const baselineMinutes = finite(baseMinutes) ?? weightedMinutes(rows, minutesHalfLife, minutesFallback);
  const minutes = Math.max(0, finite(expectedMinutes) ?? baselineMinutes);
  const opponent = clamp(finite(opponentFactor) ?? 1, 0.85, 1.15);
  const adjustedRate = Math.max(0, rate * opponent);
  const rawExpected = minutes * adjustedRate;
  const expected = model === 'bounded-negative-binomial'
    ? boundedMean(rawExpected, {phi: overdispersionPhi, maxCount: maxFouls}) : rawExpected;
  const probabilities = model === 'poisson'
    ? tailProbabilities(rawExpected, {model, maxCount: maxFouls})
    : tailProbabilities(rawExpected, {model, phi: overdispersionPhi, maxCount: maxFouls});
  const recent = recentRate(rows, recentFormWindow);
  const codes = reasonCodesFor({games: rows.length, missing, foulRate: rate, leagueRate: leagueFoulRate,
    recent, expectedMinutes: minutes, baseMinutes: baselineMinutes, opponentFactor: opponent, history: rows, position, defensiveRoleChangeSupported});
  const result = {
    games: rows.length,
    missingGames: missing,
    expectedMinutes: round(minutes, 2),
    conditionalMinutes: round(baselineMinutes, 2),
    foulRatePerMinute: round(rate, 6),
    adjustedFoulRatePerMinute: round(adjustedRate, 6),
    foulsPer36: round(adjustedRate * 36, 3),
    opponentFactor: round(opponent, 4),
    opponentAdjustmentPct: round((opponent - 1) * 100, 2),
    rawExpectedPersonalFouls: round(rawExpected, 4),
    expectedPersonalFouls: round(expected, 4),
    recentFoulRatePerMinute: recent === null ? null : round(recent, 6),
    recentFoulsPer36: recent === null ? null : round(recent * 36, 3),
    foulOutRate: rows.length ? round(rows.filter(row => row.pf >= 6).length / rows.length, 4) : null,
    lastFiveFouls: rows.slice(-5).map(row => row.pf),
    lastTenFouls: rows.slice(-10).map(row => row.pf),
    lastTwentyFouls: rows.slice(-20).map(row => row.pf),
    starterFoulRatePerMinute: splitRate(rows, row => row.started === true),
    benchFoulRatePerMinute: splitRate(rows, row => row.started === false),
    homeFoulRatePerMinute: splitRate(rows, row => row.home === true),
    awayFoulRatePerMinute: splitRate(rows, row => row.home === false),
    probabilities,
    dataReliability: dataReliability(rows.length, missing),
    reasonCodes: codes,
    model,
    maxFouls,
  };
  for (const [key, value] of Object.entries(probabilities)) result[key] = value;
  result.expectedFouls = result.expectedPersonalFouls;
  if (line !== null && line !== undefined) result.market = overUnderProbabilities(rawExpected, line, {phi: overdispersionPhi, maxCount: maxFouls});
  return result;
}

function recalculateAfterMinutes(item, minutes, options = {}) {
  const result = scorePfPlayer(item.history || [], {...options, expectedMinutes: minutes, baseMinutes: item.conditionalMinutes});
  const contextCodes = (item.reasonCodes || []).filter(code => ['INJURY_QUESTIONABLE', 'INJURY_OUT', 'TEAMMATE_OUT_CONTEXT'].includes(code));
  Object.assign(item, result, {reasonCodes: [...new Set([...result.reasonCodes, ...contextCodes])]});
  return item;
}

module.exports = {
  DEFAULTS,
  SIGNALS,
  boundedMean,
  finite,
  negbinProbAtLeast: negativeBinomialProbabilityAtLeast,
  poissonProbAtLeast: poissonProbabilityAtLeast,
  recalculateAfterMinutes,
  scorePfPlayer,
  scorePersonalFouls: scorePfPlayer,
  weightedMinutes,
  weightedRate,
};
