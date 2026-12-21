'use strict';

const {judgePick} = require('./pick-gate');
const {simulateSameGameMulti, learnSameGameCorrelations} = require('./same-game-multi');
const {calculatePushAwareEv, evaluatePredictionRobustness} = require('./prediction-robustness');
const {hydrateTicketLegsWithRobustness} = require('./robustness-resolver');

const DEFAULT_TICKET_LIMITS = {
  maxLegs: 3,
  maxMultiLegs: 3,
  maxSameGameLegs: 3,
  maxPerPlayer: 1,
  maxSingles: 8,
  minProbability: 0.55,
  minEdge: 0.03,
  minExpectedValue: 0,
};

function finite(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

function normalizeLeg(raw, index) {
  const leg = raw && typeof raw === 'object' ? {...raw} : {};
  const odds = finite(leg.odds);
  const modelProbability = finite(leg.modelProbability ?? leg.probability);
  const rawPush = leg.pushProbability;
  const pushSupplied = rawPush !== undefined && rawPush !== null;
  const parsedPush = pushSupplied ? finite(rawPush) : 0;
  const pushInvalid = pushSupplied && (parsedPush === null || parsedPush < 0 || parsedPush > 1);
  const pushProbability = pushInvalid ? null : parsedPush;
  const computedEv = !pushInvalid && odds !== null && odds > 1 && modelProbability !== null && modelProbability > 0 && modelProbability < 1
    ? calculatePushAwareEv({conditionalWinProb: modelProbability, pushProb: pushProbability, odds})
    : null;
  return {
    ...leg,
    id: String(leg.id || `leg-${index + 1}`),
    gameId: leg.gameId ? String(leg.gameId) : null,
    playerId: leg.playerId ? String(leg.playerId) : null,
    provider: leg.provider ? String(leg.provider).trim().toLowerCase() : null,
    product: leg.product ? String(leg.product).trim().toLowerCase() : null,
    market: leg.market ? String(leg.market) : null,
    side: leg.side ? String(leg.side) : null,
    line: finite(leg.line),
    pushProbability,
    odds,
    modelProbability,
    marketProbability: finite(leg.marketProbability),
    edge: finite(leg.edge),
    expectedValue: computedEv !== null ? computedEv : finite(leg.expectedValue),
    suppliedExpectedValue: finite(leg.expectedValue),
    stale: Boolean(leg.stale),
    suspended: Boolean(leg.suspended),
  };
}

function rejectionReasons(leg, limits) {
  if (!leg.gameId) return ['missing-game'];
  if (leg.stale) return ['stale-market'];
  if (leg.suspended) return ['suspended-market'];
  if (leg.playerId && leg.line === null) return ['missing-line'];
  if (leg.pushProbability === null) return ['invalid-push-probability'];
  if (leg.odds === null || leg.odds <= 1) return ['missing-price'];
  if (leg.modelProbability === null || leg.modelProbability <= 0 || leg.modelProbability >= 1) return ['probability-below-floor'];
  if (leg.modelProbability < limits.minProbability) return ['probability-below-floor'];
  if (leg.edge === null || leg.edge < limits.minEdge) return ['edge-below-floor'];
  const effectiveEv = calculatePushAwareEv({conditionalWinProb: leg.modelProbability, pushProb: leg.pushProbability, odds: leg.odds});
  if (effectiveEv === null || effectiveEv <= limits.minExpectedValue) return ['expected-value-below-floor'];
  // Production robustness gate: when projection + history are supplied, block
  // fragile (PASS) or extreme-disagreement (RECHECK) legs automatically.
  const proj = finite(leg.projection);
  const hasRobustnessInputs = proj !== null && leg.line !== null && Array.isArray(leg.history) && leg.history.length > 0 && (leg.side === 'over' || leg.side === 'under');
  if (!hasRobustnessInputs && limits.requireRobustness) return ['missing-robustness-inputs'];
  if (hasRobustnessInputs) {
    const robustness = evaluatePredictionRobustness({
      side: leg.side,
      line: leg.line,
      projection: proj,
      history: leg.history,
      expectedMinutes: finite(leg.expectedMinutes),
      odds: leg.odds,
      modelProbability: leg.modelProbability,
      marketProbability: finite(leg.marketProbability),
      phi: finite(leg.phi) ?? 0.12,
    });
    leg.robustness = robustness;
    if (robustness.decision === 'RECHECK') return ['robustness-recheck'];
    if (robustness.decision === 'PASS') return ['robustness-pass'];
  }
  return [];
}

function sortLegs(left, right) {
  return (right.betExpectedValue ?? -Infinity) - (left.betExpectedValue ?? -Infinity)
    || (right.edge ?? -Infinity) - (left.edge ?? -Infinity)
    || (right.expectedValue ?? -Infinity) - (left.expectedValue ?? -Infinity)
    || (right.modelProbability ?? -Infinity) - (left.modelProbability ?? -Infinity)
    || String(left.gameId).localeCompare(String(right.gameId))
    || String(left.playerId).localeCompare(String(right.playerId))
    || String(left.id).localeCompare(String(right.id));
}

function distinctPlayerLegs(legs, maxPerPlayer) {
  const counts = new Map();
  return legs.filter(leg => {
    const key = leg.playerId
      ? `player:${leg.playerId}`
      : `game-market:${leg.gameId || 'unknown'}:${leg.market || leg.id}`;
    const limit = leg.playerId ? maxPerPlayer : 1;
    const count = counts.get(key) || 0;
    if (count >= limit) return false;
    counts.set(key, count + 1);
    return true;
  });
}

function buildTicketPlan(rawLegs, options = {}) {
  if (!Array.isArray(rawLegs) || !rawLegs.length) throw new Error('at least one leg is required');
  if (rawLegs.length > 100) throw new Error('at most 100 legs are supported');
  const limits = {
    ...DEFAULT_TICKET_LIMITS,
    maxLegs: boundedInteger(options.maxLegs, DEFAULT_TICKET_LIMITS.maxLegs, 2, 3),
    maxMultiLegs: boundedInteger(options.maxMultiLegs, DEFAULT_TICKET_LIMITS.maxMultiLegs, 2, 3),
    maxSameGameLegs: boundedInteger(options.maxSameGameLegs, DEFAULT_TICKET_LIMITS.maxSameGameLegs, 2, 3),
    maxPerPlayer: boundedInteger(options.maxPerPlayer, DEFAULT_TICKET_LIMITS.maxPerPlayer, 1, 3),
    maxSingles: boundedInteger(options.maxSingles, DEFAULT_TICKET_LIMITS.maxSingles, 1, 50),
    minProbability: finite(options.minProbability) ?? DEFAULT_TICKET_LIMITS.minProbability,
    minEdge: finite(options.minEdge) ?? DEFAULT_TICKET_LIMITS.minEdge,
    minExpectedValue: finite(options.minExpectedValue) ?? DEFAULT_TICKET_LIMITS.minExpectedValue,
    requireRobustness: Boolean(options.requireRobustness),
  };
  const evaluatePick = options.evaluatePick || judgePick;
  const normalized = rawLegs.map(normalizeLeg);
  const hydrated = options.db
    ? hydrateTicketLegsWithRobustness(options.db, normalized, {
      season: options.season || '2026/27',
      asOf: options.before || new Date().toISOString(),
    })
    : normalized;
  const ids = new Set();
  const eligible = [];
  const rejected = [];
  for (const raw of hydrated) {
    const {approved, reason, ...verdict} = evaluatePick(raw);
    const leg = {...raw, ...verdict, approved};
    if (ids.has(leg.id)) {
      rejected.push({...leg, reasons: ['duplicate-id']});
      continue;
    }
    ids.add(leg.id);
    const reasons = rejectionReasons(leg, limits);
    if (!reasons.length && !approved) reasons.push(reason);
    if (reasons.length) rejected.push({...leg, reasons});
    else eligible.push(leg);
  }
  eligible.sort(sortLegs);
  rejected.sort((left, right) => String(left.id).localeCompare(String(right.id)));

  const singles = distinctPlayerLegs(eligible, limits.maxPerPlayer).slice(0, limits.maxSingles);
  // Group SGMs by (gameId, provider, product) so legs from different bookmakers
  // or standalone products can never be emitted as a same-game multi.
  const byGameProvider = new Map();
  for (const leg of eligible) {
    if (!leg.provider) continue;
    if (leg.product === 'standalone') continue;
    const prod = leg.product || 'unspecified';
    const key = `${leg.gameId}\0${leg.provider}\0${prod}`;
    if (!byGameProvider.has(key)) byGameProvider.set(key, {gameId: leg.gameId, provider: leg.provider, product: prod, legs: []});
    byGameProvider.get(key).legs.push(leg);
  }
  const sameGameMultis = [...byGameProvider.values()]
    .map(group => ({...group, legs: distinctPlayerLegs(group.legs, limits.maxPerPlayer).slice(0, limits.maxSameGameLegs)}))
    .filter(group => group.legs.length >= 2)
    .sort((left, right) => String(left.gameId).localeCompare(String(right.gameId)) || String(left.provider).localeCompare(String(right.provider)) || String(left.product).localeCompare(String(right.product)))
    .map(group => {
      const simLegs = group.legs.map(leg => ({
        ...leg,
        probability: Math.min(0.999, Math.max(0.001, leg.betProbability ?? leg.modelProbability)),
      }));
      const correlationModel = options.db
        ? learnSameGameCorrelations(options.db, {
          season: options.season || '2026/27',
          before: options.before || new Date().toISOString(),
          legs: simLegs,
          ...(options.minSamples !== undefined ? {minSamples: options.minSamples} : {}),
        })
        : null;
      const simulated = simulateSameGameMulti(simLegs, {
        iterations: options.iterations || 5000,
        seed: 1,
        correlationMatrix: correlationModel ? correlationModel.correlationMatrix : (options.correlationMatrix || null),
        correlationModel,
      });
      return {
        ...group,
        simulation: {
          jointProbability: simulated.jointProbability,
          fairOdds: simulated.fairOdds,
          qualityGate: simulated.qualityGate,
          pairCorrelations: simulated.pairCorrelations,
          correlationSource: correlationModel ? correlationModel.source : 'conservative-fallback',
        },
      };
    });

  // Multi-game parlays must share one single (provider, product) pair. Choose
  // the best viable cohort (most distinct games, then best first leg).
  const distinctEligible = distinctPlayerLegs(eligible, limits.maxPerPlayer);
  const cohorts = new Map();
  for (const leg of distinctEligible) {
    if (!leg.provider) continue;
    const prod = leg.product || 'unspecified';
    const key = `${leg.provider}\0${prod}`;
    if (!cohorts.has(key)) cohorts.set(key, {key, legs: [], games: new Set()});
    const cohort = cohorts.get(key);
    if (!cohort.games.has(leg.gameId)) {
      cohort.games.add(leg.gameId);
      cohort.legs.push(leg);
    }
  }
  const bestCohort = [...cohorts.values()]
    .sort((a, b) => b.games.size - a.games.size
      || sortLegs(a.legs[0], b.legs[0])
      || a.key.localeCompare(b.key))[0];
  const shortLegs = bestCohort ? bestCohort.legs : [];
  const multiLegs = shortLegs.slice(0, Math.min(limits.maxLegs, limits.maxMultiLegs));
  const twoLegs = shortLegs.slice(0, 2);
  const threeLegs = shortLegs.slice(0, 3);
  return {
    limits,
    eligible,
    rejected,
    singles,
    sameGameMultis,
    multiGame: {legs: multiLegs, gameCount: new Set(multiLegs.map(leg => leg.gameId)).size},
    shortCombos: {
      twoLeg: {legs: twoLegs, gameCount: new Set(twoLegs.map(leg => leg.gameId)).size},
      threeLeg: {legs: threeLegs, gameCount: new Set(threeLegs.map(leg => leg.gameId)).size},
    },
    risk: {mode: 'flat-stake-research', singlesFirst: true, maxComboLegs: 3, recommendedSingles: singles.length},
  };
}

module.exports = {DEFAULT_TICKET_LIMITS, buildTicketPlan};

