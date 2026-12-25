'use strict';

// Declarative configurations for NBA discrete count-stat specialist agents.
// All models are shadow-only, odds-free, and distinguish missing values from
// genuine zeros. Each stat uses tailored half-lives, shrinkage priors, and
// Negative Binomial overdispersion matching its empirical variance.
// `milestones` are the thresholds the Specialists page and the change list show;
// the model computes every rung in `thresholds`. `expectedChange` is the smallest
// move in the expected value that counts as a change between two runs.

function range(start, end) {
  return Object.freeze(Array.from({length: end - start + 1}, (_, i) => start + i));
}

const BASKETBALL_STAT_SPECS = Object.freeze({
  points: Object.freeze({
    key: 'points',
    agentName: 'pts-specialist',
    label: 'Points',
    shortLabel: 'PTS',
    countKeys: Object.freeze(['pts', 'points']),
    rowFallbackKey: 'points',
    rateHalfLife: 10,
    minutesHalfLife: 4,
    priorMinutes: 160,
    opponentPriorGames: 10,
    lowSampleThreshold: 8,
    overdispersionPhi: 0.1,
    fallbackLeagueRate: 11.5 / 24,
    fallbackLeagueMinutes: 24,
    thresholds: range(5, 40),
    milestones: Object.freeze([10, 15, 20, 25, 30, 35]),
    expectedChange: 1,
    shortlistThreshold: 20,
    shortlistMinProb: 0.5,
    highRateMultiplier: 1.25,
    lowRateMultiplier: 0.75,
    opponentLabel: 'opponent points allowed',
  }),
  rebounds: Object.freeze({
    key: 'rebounds',
    agentName: 'reb-specialist',
    label: 'Rebounds',
    shortLabel: 'REB',
    countKeys: Object.freeze(['reb', 'rebounds']),
    rateHalfLife: 12,
    minutesHalfLife: 4,
    priorMinutes: 180,
    opponentPriorGames: 10,
    lowSampleThreshold: 8,
    overdispersionPhi: 0.14,
    fallbackLeagueRate: 4.5 / 24,
    fallbackLeagueMinutes: 24,
    thresholds: range(1, 18),
    milestones: Object.freeze([4, 6, 8, 10, 12, 14]),
    expectedChange: 0.5,
    shortlistThreshold: 8,
    shortlistMinProb: 0.45,
    highRateMultiplier: 1.25,
    lowRateMultiplier: 0.75,
    opponentLabel: 'opponent rebounding allowed',
  }),
  assists: Object.freeze({
    key: 'assists',
    agentName: 'ast-specialist',
    label: 'Assists',
    shortLabel: 'AST',
    countKeys: Object.freeze(['ast', 'assists']),
    rateHalfLife: 12,
    minutesHalfLife: 4,
    priorMinutes: 180,
    opponentPriorGames: 10,
    lowSampleThreshold: 8,
    overdispersionPhi: 0.18,
    fallbackLeagueRate: 2.6 / 24,
    fallbackLeagueMinutes: 24,
    thresholds: range(1, 15),
    milestones: Object.freeze([2, 4, 6, 8, 10, 12]),
    expectedChange: 0.3,
    shortlistThreshold: 6,
    shortlistMinProb: 0.45,
    highRateMultiplier: 1.3,
    lowRateMultiplier: 0.7,
    opponentLabel: 'opponent assists allowed',
  }),
  steals: Object.freeze({
    key: 'steals',
    agentName: 'stl-specialist',
    label: 'Steals',
    shortLabel: 'STL',
    countKeys: Object.freeze(['stl', 'steals']),
    rateHalfLife: 18,
    minutesHalfLife: 4,
    priorMinutes: 300,
    opponentPriorGames: 10,
    lowSampleThreshold: 10,
    overdispersionPhi: 0.1,
    fallbackLeagueRate: 0.8 / 24,
    fallbackLeagueMinutes: 24,
    thresholds: range(1, 6),
    milestones: Object.freeze([1, 2, 3, 4]),
    expectedChange: 0.1,
    shortlistThreshold: 2,
    shortlistMinProb: 0.35,
    highRateMultiplier: 1.25,
    lowRateMultiplier: 0.75,
    opponentLabel: 'opponent turnovers forced',
  }),
  blocks: Object.freeze({
    key: 'blocks',
    agentName: 'blk-specialist',
    label: 'Blocks',
    shortLabel: 'BLK',
    countKeys: Object.freeze([ 'blk', 'blocks' ]),
    rateHalfLife: 18,
    minutesHalfLife: 4,
    priorMinutes: 300,
    opponentPriorGames: 10,
    lowSampleThreshold: 10,
    overdispersionPhi: 0.2,
    fallbackLeagueRate: 0.5 / 24,
    fallbackLeagueMinutes: 24,
    thresholds: range(1, 6),
    milestones: Object.freeze([1, 2, 3, 4]),
    expectedChange: 0.1,
    shortlistThreshold: 2,
    shortlistMinProb: 0.35,
    highRateMultiplier: 1.35,
    lowRateMultiplier: 0.7,
    opponentLabel: 'opponent blocks allowed',
  }),
  turnovers: Object.freeze({
    key: 'turnovers',
    agentName: 'tov-specialist',
    label: 'Turnovers',
    shortLabel: 'TOV',
    countKeys: Object.freeze(['tov', 'turnovers']),
    rateHalfLife: 15,
    minutesHalfLife: 4,
    priorMinutes: 240,
    opponentPriorGames: 10,
    lowSampleThreshold: 10,
    overdispersionPhi: 0.12,
    fallbackLeagueRate: 1.4 / 24,
    fallbackLeagueMinutes: 24,
    thresholds: range(1, 8),
    milestones: Object.freeze([1, 2, 3, 4, 5, 6]),
    expectedChange: 0.1,
    shortlistThreshold: 3,
    shortlistMinProb: 0.4,
    highRateMultiplier: 1.25,
    lowRateMultiplier: 0.75,
    opponentLabel: 'opponent pressure turnovers',
  }),
});

const STAT_ALIASES = Object.freeze({
  pts: 'points',
  point: 'points',
  points: 'points',
  reb: 'rebounds',
  rebound: 'rebounds',
  rebounds: 'rebounds',
  ast: 'assists',
  assist: 'assists',
  assists: 'assists',
  stl: 'steals',
  stls: 'steals',
  steal: 'steals',
  steals: 'steals',
  blk: 'blocks',
  blks: 'blocks',
  block: 'blocks',
  blocks: 'blocks',
  tov: 'turnovers',
  to: 'turnovers',
  turnover: 'turnovers',
  turnovers: 'turnovers',
});

function resolveStatSpec(stat) {
  const normalized = STAT_ALIASES[String(stat || '').trim().toLowerCase()];
  if (!normalized || !BASKETBALL_STAT_SPECS[normalized]) {
    const allowed = Object.keys(BASKETBALL_STAT_SPECS).join(', ');
    throw new Error(`Unsupported basketball specialist stat "${stat}". Expected one of: ${allowed}`);
  }
  return BASKETBALL_STAT_SPECS[normalized];
}

function listSupportedStats() {
  return Object.keys(BASKETBALL_STAT_SPECS);
}

function extractStatValue(counts, spec, row = null) {
  if (counts && typeof counts === 'object') {
    for (const key of spec.countKeys) {
      const raw = counts[key];
      if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) continue;
      const numeric = Number(raw);
      if (Number.isInteger(numeric) && numeric >= 0) return numeric;
    }
  }
  if (spec.rowFallbackKey && row && typeof row === 'object') {
    const raw = row[spec.rowFallbackKey];
    if (raw !== null && raw !== undefined && !(typeof raw === 'string' && raw.trim() === '')) {
      const numeric = Number(raw);
      if (Number.isInteger(numeric) && numeric >= 0) return numeric;
    }
  }
  return null;
}

module.exports = {
  BASKETBALL_STAT_SPECS,
  resolveStatSpec,
  listSupportedStats,
  extractStatValue,
};
