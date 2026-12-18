'use strict';

const {finite, round} = require('../prediction-core');
const {
  DEFAULT_MARKETS,
  buildCompetitionCalibration,
  loadEligibleHistoricalPredictions,
} = require('./calibration');

function parseJson(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function summarizeMinutesError(rows) {
  const residuals = [];
  const absErrors = [];
  const sqErrors = [];
  for (const row of rows) {
    const minutesJson = parseJson(row.minutesJson);
    const proj = finite(minutesJson.estimate);
    const actual = finite(row.minutes);
    if (proj === null || actual === null) continue;
    const residual = actual - proj;
    residuals.push(residual);
    absErrors.push(Math.abs(residual));
    sqErrors.push(residual ** 2);
  }
  const n = residuals.length;
  return {
    sampleCount: n,
    bias: n > 0 ? round(residuals.reduce((a, b) => a + b, 0) / n, 4) : null,
    mae: n > 0 ? round(absErrors.reduce((a, b) => a + b, 0) / n, 4) : null,
    rmse: n > 0 ? round(Math.sqrt(sqErrors.reduce((a, b) => a + b, 0) / n), 4) : null,
  };
}

function summarizeProfitability(db, {league, season, cutoffIso, afterIso}) {
  const clauses = [
    `g.sport = 'basketball'`,
    `g.league = ?`,
    `g.status = 'final'`,
    `julianday(g.scheduled_at) < julianday(?)`,
    `g.updated_at IS NOT NULL AND julianday(g.updated_at) <= julianday(?)`,
    `julianday(ps.quote_captured_at) < julianday(g.scheduled_at)`,
    `julianday(ps.created_at) < julianday(g.scheduled_at)`,
    `r.graded_at IS NOT NULL AND julianday(r.graded_at) <= julianday(?)`,
    `r.revision = (SELECT MAX(r2.revision) FROM prediction_selection_results r2 WHERE r2.selection_id = ps.id AND r2.graded_at IS NOT NULL AND julianday(r2.graded_at) <= julianday(?))`,
  ];
  const args = [league, cutoffIso, cutoffIso, cutoffIso, cutoffIso];
  if (season) {
    clauses.push(`g.season = ?`);
    args.push(season);
  }
  if (afterIso) {
    clauses.push(`julianday(g.scheduled_at) >= julianday(?)`);
    args.push(afterIso);
  }

  const rows = db.prepare(`
    SELECT
      r.status AS status,
      ps.odds AS odds,
      r.profit AS profit
    FROM prediction_selections ps
    JOIN games g ON g.id = ps.game_id
    JOIN prediction_selection_results r ON r.selection_id = ps.id
    WHERE ${clauses.join(' AND ')}
  `).all(...args);

  let wins = 0;
  let losses = 0;
  let pushes = 0;
  let totalStaked = 0;
  let totalProfit = 0;
  let unpricedSkipped = 0;

  for (const row of rows) {
    if (row.status === 'won') wins += 1;
    else if (row.status === 'lost') losses += 1;
    else if (row.status === 'push') pushes += 1;
    if (row.status === 'won' || row.status === 'lost') {
      const storedProfit = finite(row.profit);
      const odds = finite(row.odds);
      if (storedProfit !== null) {
        totalStaked += 1;
        totalProfit += storedProfit;
      } else if (row.status === 'lost') {
        totalStaked += 1;
        totalProfit -= 1;
      } else if (odds !== null && odds > 1) {
        totalStaked += 1;
        totalProfit += odds - 1;
      } else {
        unpricedSkipped += 1;
      }
    }
  }

  const decided = wins + losses;
  return {
    settledCount: rows.length,
    wins,
    losses,
    pushes,
    unpricedSkipped,
    hitRate: decided > 0 ? round(wins / decided, 4) : null,
    totalStaked: round(totalStaked, 2),
    totalProfit: round(totalProfit, 2),
    roiPct: totalStaked > 0 ? round((totalProfit / totalStaked) * 100, 2) : null,
  };
}

/**
 * Run a point-in-time historical replay for a single basketball competition.
 * Evaluates minutes accuracy, market forecast errors, probability calibration, and ROI.
 */
function runBasketballReplay(db, {
  league = 'NBA',
  season = null,
  before = null,
  after = null,
  markets = DEFAULT_MARKETS,
  minSamples = 5,
} = {}) {
  const {competition, cutoffIso, rows} = loadEligibleHistoricalPredictions(db, {league, season, before, after});
  const afterIso = after ? new Date(after).toISOString() : null;
  const calibration = buildCompetitionCalibration(db, {
    league: competition.league,
    season,
    before: cutoffIso,
    after: afterIso,
    markets,
    minSamples,
  });

  const gameIds = new Set(rows.map((r) => r.gameId));
  const minutesError = summarizeMinutesError(rows);
  const profitability = summarizeProfitability(db, {
    league: competition.league,
    season,
    cutoffIso,
    afterIso,
  });

  const quoteClauses = [
    `g.sport = 'basketball'`,
    `g.league = ?`,
    `g.status = 'final'`,
    `julianday(g.scheduled_at) < julianday(?)`,
    `g.updated_at IS NOT NULL AND julianday(g.updated_at) <= julianday(?)`,
    `julianday(q.captured_at) < julianday(g.scheduled_at)`,
  ];
  const quoteArgs = [competition.league, cutoffIso, cutoffIso];
  if (season) {
    quoteClauses.push(`g.season = ?`);
    quoteArgs.push(season);
  }
  if (afterIso) {
    quoteClauses.push(`julianday(g.scheduled_at) >= julianday(?)`);
    quoteArgs.push(afterIso);
  }
  const quoteCountRow = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM market_lines q
    JOIN games g ON g.id = q.game_id
    WHERE ${quoteClauses.join(' AND ')}
  `).get(...quoteArgs);

  return {
    competitionId: competition.id,
    league: competition.league,
    season,
    cutoffAt: cutoffIso,
    afterAt: afterIso,
    gamesEvaluated: gameIds.size,
    predictionsEvaluated: rows.length,
    minutesError,
    marketMetrics: calibration.markets,
    probabilityCalibration: calibration.probabilityCalibration,
    profitability,
    marketCoverage: {
      eligibleForecasts: rows.length,
      pricedMarketQuotes: quoteCountRow?.cnt ?? 0,
      settledSelections: profitability.settledCount,
    },
  };
}

module.exports = {
  runBasketballReplay,
  summarizeMinutesError,
  summarizeProfitability,
};
