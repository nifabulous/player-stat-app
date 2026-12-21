'use strict';

// Decides whether a model candidate may be shown as a bet.
// Every decision starts from the bookmaker's probability with its margin removed.
// The model moves that probability only in markets whose settled picks have beaten
// the bookmaker, and only by the weight those picks support.

const {clamp, round} = require('./prediction-core');

// Keyed by `sport:market`, for example 'basketball:turnovers': {modelWeight: 0.3}.
// Add a market only when its settled picks beat the bookmaker on held-out data, and
// record that evidence in the pull request. An empty registry means "no bet" everywhere.
const PROVEN_MARKETS = Object.freeze({});

const logit = p => Math.log(p / (1 - p));
const isProbability = value => typeof value === 'number' && value > 0 && value < 1;

function blendWithMarket(marketProbability, modelProbability, modelWeight) {
  const market = logit(clamp(marketProbability, 0.001, 0.999));
  const model = logit(clamp(modelProbability, 0.001, 0.999));
  return round(1 / (1 + Math.exp(-(market + modelWeight * (model - market)))), 4);
}

function provenWeight(pick, provenMarkets) {
  const key = `${pick?.sport}:${pick?.market}`;
  const weight = Object.hasOwn(provenMarkets, key) ? provenMarkets[key]?.modelWeight : null;
  return typeof weight === 'number' && weight > 0 && weight <= 1 ? weight : 0;
}

function judgePick(pick, {provenMarkets = PROVEN_MARKETS} = {}) {
  const {odds, modelProbability, marketProbability} = pick || {};
  const priced = typeof odds === 'number' && Number.isFinite(odds) && odds > 1;
  const modelWeight = provenWeight(pick, provenMarkets);
  const betProbability = !isProbability(marketProbability) ? null
    : isProbability(modelProbability) ? blendWithMarket(marketProbability, modelProbability, modelWeight)
      : round(marketProbability, 4);
  const betExpectedValue = priced && betProbability !== null ? round(betProbability * odds - 1, 4) : null;
  let reason = null;
  if (pick?.stale) reason = 'stale-market';
  else if (!priced) reason = 'missing-price';
  else if (!isProbability(modelProbability)) reason = 'missing-model-probability';
  else if (!modelWeight) reason = 'market-not-proven';
  // Football evidence comes from league matches, so it cannot approve a cup or unlabelled match.
  else if (pick.sport === 'football' && pick.competitionKind !== 'league') reason = 'competition-not-covered';
  // A whole-number basketball line can push, which this win-or-lose calculation does not cover.
  else if (pick.sport === 'basketball' && Number.isInteger(pick.line)) reason = 'whole-number-line';
  else if (betProbability === null) reason = 'no-fair-price';
  else if (betExpectedValue <= 0) reason = 'no-value-after-market-check';
  return {approved: reason === null, decision: reason === null ? 'bet' : 'no-bet', reason, betProbability, betExpectedValue};
}

module.exports = {PROVEN_MARKETS, blendWithMarket, judgePick};
