'use strict';

// Shadow-mode Football Low-Odds Daily Slip Builder.
// Targets a flexible 10x-20x combined odds band using strictly team/game
// markets priced inside [1.08, 1.35], with zero player props, single-provider
// isolation, max 1 leg per match, strict point-in-time cutoff checks, and
// positive push-aware edge (no filler legs). Supports Leo-style parlay +
// singles stake tracking.

const {parseStrictUtcMs} = require('./ledger-sequence');
const {calculatePushAwareEv} = require('./prediction-robustness');

const ALLOWED_TEAM_MARKETS = new Set([
  'total_goals',
  'home_goals_total',
  'away_goals_total',
  'double_chance',
  'corners_total',
  'home_corners_total',
  'away_corners_total',
  'cards_total',
  'cards_first_half',
  'cards_second_half',
  'handicap',
  'handicap_3way',
  'result',
  'btts',
]);

const LINE_REQUIRED_MARKETS = new Set([
  'total_goals',
  'home_goals_total',
  'away_goals_total',
  'corners_total',
  'home_corners_total',
  'away_corners_total',
  'cards_total',
  'cards_first_half',
  'cards_second_half',
  'handicap',
  'handicap_3way',
]);

const PUSH_ELIGIBLE_MARKETS = new Set([
  'total_goals',
  'home_goals_total',
  'away_goals_total',
  'corners_total',
  'home_corners_total',
  'away_corners_total',
  'cards_total',
  'cards_first_half',
  'cards_second_half',
  'handicap',
]);

const DEFAULT_MIN_ODDS = 1.08;
const DEFAULT_MAX_ODDS = 1.35;
const DEFAULT_MIN_TARGET_ODDS = 10;
const DEFAULT_MAX_TARGET_ODDS = 20;
const DEFAULT_MIN_EDGE = 0.02;
const DEFAULT_MAX_LEGS = 25;
const MAX_SUPPORTED_LINE = 100;

function finite(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value, digits = 4) {
  const numeric = finite(value);
  if (numeric === null) return null;
  const factor = 10 ** digits;
  return Math.round(numeric * factor) / factor;
}

function poissonPmf(lambda, k) {
  if (!(lambda >= 0) || !Number.isInteger(k) || k < 0) return 0;
  let logFact = 0;
  for (let i = 2; i <= k; i += 1) logFact += Math.log(i);
  return Math.exp(k * Math.log(Math.max(lambda, 1e-12)) - lambda - logFact);
}

function poissonAtLeast(lambda, threshold) {
  const minK = Math.ceil(threshold);
  if (minK <= 0) return 1;
  let cdf = 0;
  for (let k = 0; k < minK; k += 1) cdf += poissonPmf(lambda, k);
  return Math.min(1, Math.max(0, 1 - cdf));
}

function poissonAtMost(lambda, threshold) {
  const maxK = Math.floor(threshold);
  if (maxK < 0) return 0;
  let cdf = 0;
  for (let k = 0; k <= maxK; k += 1) cdf += poissonPmf(lambda, k);
  return Math.min(1, Math.max(0, cdf));
}

function isIntegerOrHalfLine(line) {
  return line !== null && Number.isFinite(line) && Math.abs(line * 2 - Math.round(line * 2)) < 1e-9;
}

const TOTAL_MARKETS = new Set([
  'total_goals', 'home_goals_total', 'away_goals_total',
  'corners_total', 'home_corners_total', 'away_corners_total',
]);
const CARD_MARKETS = new Set(['cards_total', 'cards_first_half', 'cards_second_half']);
const DOUBLE_CHANCE_SELECTIONS = new Set(['home or draw', 'draw or away', 'home or away', '1x', 'x2', '12']);
const RESULT_SELECTIONS = new Set(['home', 'draw', 'away', 'home win', 'away win', '1', 'x', '2']);

function isValidMarketSelection(market, selection, numLine) {
  const sel = String(selection || '').trim().toLowerCase();
  if (!sel) return false;
  if (TOTAL_MARKETS.has(market)) {
    const m = /^(?:over|under)\s+(-?\d+(?:\.\d+)?)$/.exec(sel);
    return Boolean(m && numLine !== null && Math.abs(Number(m[1]) - numLine) < 1e-9);
  }
  if (CARD_MARKETS.has(market)) {
    const ou = /^(?:over|under)\s+(-?\d+(?:\.\d+)?)$/.exec(sel);
    if (ou) return numLine !== null && Math.abs(Number(ou[1]) - numLine) < 1e-9;
    const plus = /^(\d+)\+$/.exec(sel);
    if (plus) return numLine === null || Math.abs(Number(plus[1]) - numLine) < 1e-9;
    return false;
  }
  if (market === 'btts') return sel === 'yes' || sel === 'no';
  if (market === 'double_chance') return DOUBLE_CHANCE_SELECTIONS.has(sel);
  if (market === 'result') return RESULT_SELECTIONS.has(sel);
  if (market === 'handicap' || market === 'handicap_3way') return /^(home|away|draw)\b/.test(sel);
  return false;
}

// Derives a baseline Poisson probability for supported team/game goal, corner,
// and card markets from a `football_predictions` forecast object. Returns null
// when the forecast lacks the required lambda or the market/line is unsupported.
function estimateTeamMarketProbability(forecast, {market, line, selection} = {}) {
  if (!forecast || typeof forecast !== 'object') return null;
  const sel = String(selection || '').trim().toLowerCase();
  const numLine = finite(line);
  if (numLine !== null && !isIntegerOrHalfLine(numLine)) return null;
  if (numLine !== null && (numLine < 0 || numLine > MAX_SUPPORTED_LINE)) return null;
  if (!isValidMarketSelection(market, sel, numLine)) return null;
  const xgHome = finite(forecast.expectedGoals?.home);
  const xgAway = finite(forecast.expectedGoals?.away);
  const xgTotal = finite(forecast.expectedGoals?.total) ?? (xgHome !== null && xgAway !== null ? xgHome + xgAway : null);

  if (market === 'total_goals' || market === 'home_goals_total' || market === 'away_goals_total') {
    const lambda = market === 'total_goals' ? xgTotal : (market === 'home_goals_total' ? xgHome : xgAway);
    if (lambda === null || lambda < 0 || numLine === null || !Number.isFinite(numLine)) return null;
    if (sel.startsWith('over')) {
      return Number.isInteger(numLine)
        ? {probability: poissonAtLeast(lambda, numLine + 1), pushProbability: poissonPmf(lambda, numLine)}
        : {probability: poissonAtLeast(lambda, numLine), pushProbability: 0};
    }
    if (sel.startsWith('under')) {
      return Number.isInteger(numLine)
        ? {probability: poissonAtMost(lambda, numLine - 1), pushProbability: poissonPmf(lambda, numLine)}
        : {probability: poissonAtMost(lambda, numLine), pushProbability: 0};
    }
    return null;
  }

  if (market === 'corners_total' || market === 'home_corners_total' || market === 'away_corners_total') {
    const cHome = finite(forecast.expectedCorners?.home);
    const cAway = finite(forecast.expectedCorners?.away);
    const cTotal = finite(forecast.expectedCorners?.total) ?? (cHome !== null && cAway !== null ? cHome + cAway : null);
    const lambda = market === 'corners_total' ? cTotal : (market === 'home_corners_total' ? cHome : cAway);
    if (lambda === null || lambda < 0 || numLine === null) return null;
    if (sel.startsWith('over')) {
      return Number.isInteger(numLine)
        ? {probability: poissonAtLeast(lambda, numLine + 1), pushProbability: poissonPmf(lambda, numLine)}
        : {probability: poissonAtLeast(lambda, numLine), pushProbability: 0};
    }
    if (sel.startsWith('under')) {
      return Number.isInteger(numLine)
        ? {probability: poissonAtMost(lambda, numLine - 1), pushProbability: poissonPmf(lambda, numLine)}
        : {probability: poissonAtMost(lambda, numLine), pushProbability: 0};
    }
    return null;
  }

  if (market === 'cards_total') {
    const lambda = finite(forecast.expectedCards?.total);
    if (lambda === null || lambda < 0) return null;
    const plusMatch = /^(\d+)\+$/.exec(sel);
    if (plusMatch) {
      const threshold = Number(plusMatch[1]);
      if (!Number.isSafeInteger(threshold) || threshold < 0 || threshold > MAX_SUPPORTED_LINE) return null;
      return {probability: poissonAtLeast(lambda, threshold), pushProbability: 0};
    }
    if (numLine === null) return null;
    if (sel.startsWith('over')) {
      return Number.isInteger(numLine)
        ? {probability: poissonAtLeast(lambda, numLine + 1), pushProbability: poissonPmf(lambda, numLine)}
        : {probability: poissonAtLeast(lambda, numLine), pushProbability: 0};
    }
    if (sel.startsWith('under')) {
      return Number.isInteger(numLine)
        ? {probability: poissonAtMost(lambda, numLine - 1), pushProbability: poissonPmf(lambda, numLine)}
        : {probability: poissonAtMost(lambda, numLine), pushProbability: 0};
    }
    return null;
  }

  if (market === 'btts' && xgHome !== null && xgAway !== null) {
    const pYes = (1 - Math.exp(-xgHome)) * (1 - Math.exp(-xgAway));
    if (sel === 'yes') return {probability: pYes, pushProbability: 0};
    if (sel === 'no') return {probability: 1 - pYes, pushProbability: 0};
    return null;
  }

  if (market === 'double_chance' && forecast.probabilities) {
    const pHome = finite(forecast.probabilities.homeWin ?? forecast.probabilities.home);
    const pDraw = finite(forecast.probabilities.draw);
    const pAway = finite(forecast.probabilities.awayWin ?? forecast.probabilities.away);
    if (pHome === null || pDraw === null || pAway === null) return null;
    if (sel === 'home or draw' || sel === '1x') return {probability: Math.min(1, pHome + pDraw), pushProbability: 0};
    if (sel === 'draw or away' || sel === 'x2') return {probability: Math.min(1, pDraw + pAway), pushProbability: 0};
    if (sel === 'home or away' || sel === '12') return {probability: Math.min(1, pHome + pAway), pushProbability: 0};
  }

  return null;
}

function buildLowOddsFootballSlip(candidates = [], {
  provider = null,
  asOf = null,
  minOdds = DEFAULT_MIN_ODDS,
  maxOdds = DEFAULT_MAX_ODDS,
  minTargetOdds = DEFAULT_MIN_TARGET_ODDS,
  maxTargetOdds = DEFAULT_MAX_TARGET_ODDS,
  minEdge = DEFAULT_MIN_EDGE,
  maxLegs = DEFAULT_MAX_LEGS,
  parlayStake = null,
  singleStake = null,
} = {}) {
  const cutoffMs = parseStrictUtcMs(asOf);
  if (!Number.isFinite(cutoffMs)) throw new Error('asOf must be a valid ISO timestamp');
  if (!(minOdds > 1 && maxOdds >= minOdds)) throw new Error('Invalid per-leg odds band');
  if (!(minTargetOdds > 1 && maxTargetOdds >= minTargetOdds)) throw new Error('Invalid target odds band');
  if (!Number.isFinite(minEdge) || minEdge <= 0) throw new Error('minEdge must be strictly positive');
  const pStake = parlayStake === null || parlayStake === undefined ? null : finite(parlayStake);
  const sStake = singleStake === null || singleStake === undefined ? null : finite(singleStake);
  if (parlayStake !== null && parlayStake !== undefined && (pStake === null || pStake < 0)) {
    throw new Error('parlayStake must be a non-negative finite number');
  }
  if (singleStake !== null && singleStake !== undefined && (sStake === null || sStake < 0)) {
    throw new Error('singleStake must be a non-negative finite number');
  }

  const normalizedProvider = provider ? String(provider).trim().toLowerCase() : null;
  const rejected = {};
  const reject = reason => { rejected[reason] = (rejected[reason] || 0) + 1; };

  const eligible = [];
  for (const raw of Array.isArray(candidates) ? candidates : []) {
    if (!raw || typeof raw !== 'object') { reject('malformed-candidate'); continue; }
    const market = String(raw.market || '').trim().toLowerCase();
    if (raw.entityType === 'player' || market.startsWith('player_') || !ALLOWED_TEAM_MARKETS.has(market)) {
      reject('non-team-market');
      continue;
    }
    const book = String(raw.bookmaker || raw.provider || '').trim().toLowerCase();
    if (!book) { reject('missing-provider'); continue; }
    if (normalizedProvider && book !== normalizedProvider) { reject('wrong-provider'); continue; }
    if (raw.stale === true || raw.suspended === true || raw.observed === false) {
      reject('ineligible-quote-status');
      continue;
    }
    const capMs = parseStrictUtcMs(raw.capturedAt);
    const impMs = parseStrictUtcMs(raw.importedAt);
    const tipMs = parseStrictUtcMs(raw.kickoffTime);
    const forecastMs = parseStrictUtcMs(raw.forecastGeneratedAt);
    const forecastCutoffMs = raw.forecastCutoffAt ? parseStrictUtcMs(raw.forecastCutoffAt) : null;
    if (!Number.isFinite(capMs) || !Number.isFinite(impMs) || !Number.isFinite(tipMs)) {
      reject('invalid-timestamp');
      continue;
    }
    if (!Number.isFinite(forecastMs)) {
      reject('invalid-forecast-timestamp');
      continue;
    }
    if (forecastCutoffMs === null || !Number.isFinite(forecastCutoffMs) || forecastCutoffMs > forecastMs || forecastCutoffMs > cutoffMs || forecastCutoffMs >= tipMs) {
      reject('invalid-forecast-cutoff');
      continue;
    }
    if (capMs > cutoffMs || impMs > cutoffMs) { reject('after-asOf'); continue; }
    if (tipMs <= cutoffMs) { reject('kickoff-passed'); continue; }
    if (forecastMs > cutoffMs) { reject('forecast-after-asOf'); continue; }
    if (capMs >= tipMs || impMs >= tipMs) { reject('post-kickoff'); continue; }
    if (forecastMs >= tipMs) { reject('forecast-post-kickoff'); continue; }

    const odds = finite(raw.odds);
    if (odds === null || odds < minOdds || odds > maxOdds) {
      reject('odds-outside-band');
      continue;
    }
    const selection = String(raw.selection || '').trim();
    if (!selection) {
      reject('missing-selection');
      continue;
    }
    const isCardPlus = CARD_MARKETS.has(market) && /^\d+\+$/.test(selection);
    const numLine = finite(raw.line);
    if (LINE_REQUIRED_MARKETS.has(market) && numLine === null && !isCardPlus) {
      reject('missing-line');
      continue;
    }
    if (numLine !== null && !isIntegerOrHalfLine(numLine)) {
      reject('unsupported-quarter-line');
      continue;
    }
    if (!isValidMarketSelection(market, selection, numLine)) {
      reject('invalid-market-selection');
      continue;
    }

    let prob = null;
    let pushProb = null;
    let probKind = 'unconditional';
    if (raw.forecast && typeof raw.forecast === 'object') {
      const derived = estimateTeamMarketProbability(raw.forecast, {market, line: numLine, selection});
      if (!derived) { reject('missing-model-probability'); continue; }
      prob = finite(derived.probability);
      pushProb = finite(derived.pushProbability);
    } else {
      if (!raw.forecastId) {
        reject('missing-forecast-provenance');
        continue;
      }
      probKind = String(raw.probabilityKind || 'unconditional').trim().toLowerCase();
      if (probKind !== 'unconditional' && probKind !== 'conditional') {
        reject('invalid-probability-kind');
        continue;
      }
      prob = finite(raw.modelProbability);
      pushProb = finite(raw.pushProbability);
    }
    if (prob === null || prob <= 0 || prob >= 1) {
      reject('missing-model-probability');
      continue;
    }
    const isIntegerLine = numLine !== null && Number.isInteger(numLine);
    const canPush = PUSH_ELIGIBLE_MARKETS.has(market) && isIntegerLine && !/^\d+\+$/.test(selection.trim());
    if (!canPush && pushProb !== null && pushProb > 0) {
      reject('invalid-push-probability');
      continue;
    }
    const effectivePush = pushProb !== null ? pushProb : (canPush ? null : 0);
    if (effectivePush === null || effectivePush < 0 || effectivePush >= 1) {
      reject('missing-push-probability');
      continue;
    }
    const nonPushMass = 1 - effectivePush;
    const unconditionalWinProb = probKind === 'conditional' ? prob * nonPushMass : prob;
    if (unconditionalWinProb + effectivePush > 1.0001) {
      reject('missing-push-probability');
      continue;
    }
    const conditionalWinProb = probKind === 'conditional' ? prob : (nonPushMass > 0 ? Math.min(1, prob / nonPushMass) : 0);
    const fairOdds = conditionalWinProb > 0 ? 1 / conditionalWinProb : null;
    const edge = calculatePushAwareEv({conditionalWinProb, pushProb: effectivePush, odds});
    if (!Number.isFinite(edge) || edge <= 0 || edge < minEdge) {
      reject('edge-below-minimum');
      continue;
    }
    const matchId = String(raw.matchId || '').trim();
    if (!matchId) { reject('missing-match-id'); continue; }

    eligible.push({
      matchId,
      fixture: raw.fixture || null,
      kickoffTime: new Date(tipMs).toISOString(),
      provider: book,
      market,
      line: numLine,
      selection,
      odds: round(odds, 3),
      rawOdds: odds,
      modelProbability: round(unconditionalWinProb, 4),
      conditionalWinProbability: round(conditionalWinProb, 4),
      probabilityKind: probKind,
      pushProbability: round(effectivePush, 4),
      fairOdds: round(fairOdds, 3),
      edge: round(edge, 4),
      capturedAt: new Date(capMs).toISOString(),
      forecastGeneratedAt: new Date(forecastMs).toISOString(),
      forecastCutoffAt: new Date(forecastCutoffMs).toISOString(),
      forecastId: raw.forecastId || null,
    });
  }

  // Enforce single provider when caller did not specify one.
  const lockedProvider = normalizedProvider || eligible[0]?.provider || null;
  const sameProvider = eligible.filter(item => {
    if (item.provider === lockedProvider) return true;
    reject('mixed-provider');
    return false;
  });

  // At most 1 leg per match (keep the highest-edge leg).
  const bestByMatch = new Map();
  for (const leg of sameProvider) {
    const prev = bestByMatch.get(leg.matchId);
    if (!prev || leg.edge > prev.edge || (leg.edge === prev.edge && leg.modelProbability > prev.modelProbability)) {
      bestByMatch.set(leg.matchId, leg);
    }
  }
  const ranked = [...bestByMatch.values()].sort(
    (a, b) => b.edge - a.edge || b.modelProbability - a.modelProbability || a.matchId.localeCompare(b.matchId),
  );

  // Greedily build a flexible 10x-20x slip without exceeding maxTargetOdds.
  const legs = [];
  let combinedOdds = 1;
  let allLegsWinProb = 1;
  let allLegsNonLossProb = 1;
  let allLegsPushProb = 1;
  for (const leg of ranked) {
    if (legs.length >= maxLegs) break;
    if (combinedOdds * leg.rawOdds > maxTargetOdds) continue;
    legs.push({
      matchId: leg.matchId,
      fixture: leg.fixture,
      kickoffTime: leg.kickoffTime,
      provider: leg.provider,
      market: leg.market,
      line: leg.line,
      selection: leg.selection,
      odds: leg.odds,
      modelProbability: leg.modelProbability,
      pushProbability: leg.pushProbability,
      fairOdds: leg.fairOdds,
      edge: leg.edge,
      capturedAt: leg.capturedAt,
      forecastGeneratedAt: leg.forecastGeneratedAt,
    });
    combinedOdds *= leg.rawOdds;
    allLegsWinProb *= leg.modelProbability;
    allLegsNonLossProb *= Math.min(1, leg.modelProbability + leg.pushProbability);
    allLegsPushProb *= leg.pushProbability;
    if (combinedOdds >= minTargetOdds && combinedOdds <= maxTargetOdds) {
      // Stop once we hit the flexible 10x-20x target band with clean edge legs.
      break;
    }
  }

  const profitableTicketProb = legs.length ? Math.max(0, allLegsNonLossProb - allLegsPushProb) : null;
  const reachedMinTarget = combinedOdds >= minTargetOdds;
  const hasPushLeg = legs.some(leg => leg.pushProbability > 0);
  const stakePlan = (pStake !== null || sStake !== null)
    ? {
        parlayStake: round(pStake ?? 0, 2),
        singleStakePerLeg: round(sStake ?? 0, 2),
        totalSinglesStake: round((sStake ?? 0) * legs.length, 2),
        totalStaked: round((pStake ?? 0) + (sStake ?? 0) * legs.length, 2),
        parlayPotentialPayout: legs.length ? round((pStake ?? 0) * combinedOdds, 2) : 0,
        singlesPotentialProfit: round(legs.reduce((sum, l) => sum + (sStake ?? 0) * (l.odds - 1), 0), 2),
      }
    : null;

  return {
    shadowOnly: true,
    provider: lockedProvider,
    oddsBand: {minOdds, maxOdds},
    targetOddsBand: {minTargetOdds, maxTargetOdds},
    minEdge,
    legCount: legs.length,
    combinedOdds: legs.length ? round(combinedOdds, 2) : null,
    estimatedCombinedWinProb: profitableTicketProb !== null ? round(profitableTicketProb, 4) : null,
    estimatedAllLegsWinProb: legs.length ? round(allLegsWinProb, 4) : null,
    estimatedProfitableTicketProb: profitableTicketProb !== null ? round(profitableTicketProb, 4) : null,
    fairParlayOdds: legs.length && !hasPushLeg && allLegsWinProb > 0 ? round(1 / allLegsWinProb, 2) : null,
    reachedMinTarget,
    shortfallReason: reachedMinTarget ? null : (legs.length ? 'below-min-target-no-filler-legs' : 'no-positive-edge-team-legs'),
    eligibleMatches: ranked.length,
    rejectedByReason: rejected,
    stakePlan,
    legs,
  };
}

module.exports = {
  ALLOWED_TEAM_MARKETS,
  DEFAULT_MAX_LEGS,
  DEFAULT_MAX_ODDS,
  DEFAULT_MAX_TARGET_ODDS,
  DEFAULT_MIN_EDGE,
  DEFAULT_MIN_ODDS,
  DEFAULT_MIN_TARGET_ODDS,
  buildLowOddsFootballSlip,
  estimateTeamMarketProbability,
};
