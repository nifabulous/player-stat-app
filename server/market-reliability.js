'use strict';

const RELIABILITY_STATUSES = Object.freeze({
  EXPERIMENTAL: 'experimental',
  EVALUATING: 'evaluating',
  VALIDATED: 'validated',
  DEGRADED: 'degraded',
  SUSPENDED: 'suspended',
});

const STATUS_LABELS = Object.freeze({
  [RELIABILITY_STATUSES.EXPERIMENTAL]: 'Experimental',
  [RELIABILITY_STATUSES.EVALUATING]: 'Evaluating',
  [RELIABILITY_STATUSES.VALIDATED]: 'Validated',
  [RELIABILITY_STATUSES.DEGRADED]: 'Degraded',
  [RELIABILITY_STATUSES.SUSPENDED]: 'Suspended',
});

const FOOTBALL_EVALUATING = new Set([
  'result',
  'total_goals',
  'total25',
  'btts',
  'corners_total',
  'cards_total',
]);

const FOOTBALL_EXPERIMENTAL = new Set([
  'goal_kicks',
  'goal_kicks_total',
  'home_goal_kicks_total',
  'away_goal_kicks_total',
  'player_goal_kicks',
]);

const BASKETBALL_EVALUATING = new Set([
  'points',
  'rebounds',
  'assists',
  'threes',
  'pra',
  'pointsRebounds',
  'pointsAssists',
  'reboundsAssists',
  'stealsBlocks',
  'steals',
  'blocks',
  'turnovers',
  'personalFouls',
]);

const VALIDATION_THRESHOLDS = Object.freeze({
  minDays: 30,
  minForwardDays: 20,
  minRawCoverage: 0.95,
  minClosingCoverage: 0.80,
  maxEstimatedContamination: 0,
});

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function meetsValidationGate(evidence = {}) {
  return evidence.clearedPrimaryGate === true
    && Number.isInteger(evidence.days) && evidence.days >= VALIDATION_THRESHOLDS.minDays
    && Number.isInteger(evidence.forwardDays) && evidence.forwardDays >= VALIDATION_THRESHOLDS.minForwardDays
    && evidence.forwardDays <= evidence.days
    && finiteNumber(evidence.rawCoverage) && evidence.rawCoverage >= VALIDATION_THRESHOLDS.minRawCoverage && evidence.rawCoverage <= 1
    && finiteNumber(evidence.closingCoverage) && evidence.closingCoverage >= VALIDATION_THRESHOLDS.minClosingCoverage && evidence.closingCoverage <= 1
    && finiteNumber(evidence.lowerBound95) && evidence.lowerBound95 > 0
    && finiteNumber(evidence.estimatedContamination) && evidence.estimatedContamination === VALIDATION_THRESHOLDS.maxEstimatedContamination;
}

function defaultStatusForMarket(sport, market) {
  const s = String(sport || '').trim().toLowerCase();
  const m = String(market || '').trim();
  if (s === 'football') {
    if (FOOTBALL_EXPERIMENTAL.has(m)) {
      return {status: RELIABILITY_STATUSES.EXPERIMENTAL, reason: 'Insufficient historical evidence for this market'};
    }
    if (FOOTBALL_EVALUATING.has(m)) {
      return {status: RELIABILITY_STATUSES.EVALUATING, reason: 'Collecting prospective pregame observations under the registered benchmark'};
    }
  }
  if (s === 'basketball' && BASKETBALL_EVALUATING.has(m)) {
    return {status: RELIABILITY_STATUSES.EVALUATING, reason: 'Collecting prospective raw-probability observations toward the 30-day gate'};
  }
  return {status: RELIABILITY_STATUSES.EXPERIMENTAL, reason: 'No registered prospective evaluation record yet'};
}

function getMarketReliability({sport, market, evidence = {}} = {}) {
  const normSport = String(sport || '').trim().toLowerCase();
  const normMarket = String(market || '').trim();
  let status;
  let reason;

  if (evidence.dataQualityFailure || evidence.modelFailure) {
    status = RELIABILITY_STATUSES.SUSPENDED;
    reason = evidence.reason || 'Data quality or model failure detected';
  } else if (evidence.recentDegraded) {
    status = RELIABILITY_STATUSES.DEGRADED;
    reason = evidence.reason || 'Recent prospective performance has deteriorated';
  } else if (meetsValidationGate(evidence)) {
    status = RELIABILITY_STATUSES.VALIDATED;
    reason = evidence.reason || 'Passed all pre-registered prospective release criteria';
  } else {
    ({status, reason} = defaultStatusForMarket(normSport, normMarket));
  }

  return {
    sport: normSport,
    market: normMarket,
    status,
    label: STATUS_LABELS[status],
    reason,
    thresholds: VALIDATION_THRESHOLDS,
  };
}

function listMarketReliabilitySummary(overrides = []) {
  const overrideMap = new Map(
    (Array.isArray(overrides) ? overrides : []).map(item => [`${String(item.sport).toLowerCase()}::${item.market}`, item.evidence || {}]),
  );
  const rows = [];
  for (const market of FOOTBALL_EXPERIMENTAL) {
    rows.push(getMarketReliability({sport: 'football', market, evidence: overrideMap.get(`football::${market}`)}));
  }
  for (const market of FOOTBALL_EVALUATING) {
    rows.push(getMarketReliability({sport: 'football', market, evidence: overrideMap.get(`football::${market}`)}));
  }
  for (const market of BASKETBALL_EVALUATING) {
    rows.push(getMarketReliability({sport: 'basketball', market, evidence: overrideMap.get(`basketball::${market}`)}));
  }
  return rows;
}

module.exports = {
  RELIABILITY_STATUSES,
  STATUS_LABELS,
  VALIDATION_THRESHOLDS,
  meetsValidationGate,
  getMarketReliability,
  listMarketReliabilitySummary,
};
