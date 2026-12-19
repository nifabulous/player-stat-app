'use strict';

const {normalizeTwoWayOdds, normalizeThreeWayOdds} = require('./market-math');
const {
  loadMatches, forecastFootballMatch, goalLineProbabilities, overUnderFromPmf, negativeBinomialPmf, LINE_DISTRIBUTIONS,
} = require('./football-predictions');
const {DIXON_COLES_RHO} = require('./football-model');

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function emptyModelSummary() {
  return {
    selected: 0, wins: 0, losses: 0, pushes: 0, hitRate: null, profit: 0, roi: null,
    averageEdge: null, clv: {count: 0, average: null}, _edgeSum: 0,
  };
}

function modelProbabilityForQuote({forecast, family, selection, line}) {
  if (!forecast) return null;
  const probs = forecast.probabilities || {};
  if (family === 'result') {
    const map = {home: probs.homeWin, draw: probs.draw, away: probs.awayWin};
    const p = finite(map[selection]);
    return p === null ? null : {probability: p, pushProbability: 0};
  }
  if (family === 'btts') {
    const map = {yes: probs.bttsYes, no: probs.bttsNo};
    const p = finite(map[selection]);
    return p === null ? null : {probability: p, pushProbability: 0};
  }
  const threshold = finite(line);
  if (threshold === null) return null;
  // A stored forecast carries the distributions it was made with; older ones predate that and use the defaults.
  const lines = forecast.lineDistributions || LINE_DISTRIBUTIONS;
  if (family === 'total_goals' || family === 'home_goals_total' || family === 'away_goals_total') {
    const scope = family === 'home_goals_total' ? 'home' : family === 'away_goals_total' ? 'away' : 'total';
    const rho = finite(forecast.model?.rho) ?? DIXON_COLES_RHO;
    const dist = goalLineProbabilities(forecast.expectedGoals, threshold, scope, rho);
    if (!dist) return null;
    const p = selection === 'over' ? dist.over : selection === 'under' ? dist.under : null;
    return p === null ? null : {probability: p, pushProbability: dist.push || 0};
  }
  if (family.includes('corners') && forecast.expectedCorners) {
    const lambda = family === 'home_corners_total' ? forecast.expectedCorners.home
      : family === 'away_corners_total' ? forecast.expectedCorners.away : forecast.expectedCorners.total;
    const dist = overUnderFromPmf(negativeBinomialPmf(lambda, lines.corners.dispersion, lines.corners.maxCount), threshold);
    if (!dist) return null;
    const p = selection === 'over' ? dist.over : selection === 'under' ? dist.under : null;
    return p === null ? null : {probability: p, pushProbability: dist.push || 0};
  }
  if (family.includes('cards') && forecast.expectedCards) {
    const lambda = family === 'home_cards_total' ? forecast.expectedCards.home
      : family === 'away_cards_total' ? forecast.expectedCards.away : forecast.expectedCards.total;
    const dist = overUnderFromPmf(negativeBinomialPmf(lambda, lines.cards.dispersion, lines.cards.maxCount), threshold);
    if (!dist) return null;
    const p = selection === 'over' ? dist.over : selection === 'under' ? dist.under : null;
    return p === null ? null : {probability: p, pushProbability: dist.push || 0};
  }
  if (family.includes('goal_kicks')) {
    // Goal kicks come from their own forecast, which is unavailable until enough matches exist.
    const expected = forecast.goalKicks || null;
    if (!expected?.available) return null;
    const team = family !== 'goal_kicks_total';
    const lambda = family === 'home_goal_kicks_total' ? expected.home : family === 'away_goal_kicks_total' ? expected.away : expected.total;
    const dist = overUnderFromPmf(negativeBinomialPmf(lambda, team ? expected.teamDispersion : expected.totalDispersion, 80), threshold);
    if (!dist) return null;
    const p = selection === 'over' ? dist.over : selection === 'under' ? dist.under : null;
    return p === null ? null : {probability: p, pushProbability: dist.push || 0};
  }
  return null;
}

function fairProbabilitiesForGroup(family, entries) {
  const bySelection = new Map(entries.map(entry => [entry.selection, finite(entry.quote.odds)]));
  if (family === 'result') {
    const fair = normalizeThreeWayOdds(bySelection.get('home'), bySelection.get('draw'), bySelection.get('away'));
    if (fair) return {home: fair.homeProbability, draw: fair.drawProbability, away: fair.awayProbability};
  } else if (family === 'btts') {
    const fair = normalizeTwoWayOdds(bySelection.get('yes'), bySelection.get('no'));
    if (fair) return {yes: fair.overProbability, no: fair.underProbability};
  } else {
    const fair = normalizeTwoWayOdds(bySelection.get('over'), bySelection.get('under'));
    if (fair) return {over: fair.overProbability, under: fair.underProbability};
  }
  return null;
}

function evaluateModelSelectedQuotes(db, entries, {minEdge = 0.05, minProbability = 0.55, modelWeight = 0.60} = {}) {
  const seasonCache = new Map();
  const forecastCache = new Map();
  const groups = new Map();

  for (const entry of entries) {
    const groupKey = [entry.quote.matchId, entry.family, entry.line ?? '', entry.quote.bookmaker || ''].join('|');
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(entry);
  }

  const getForecast = quote => {
    const cacheKey = `${quote.matchId}|${quote.capturedAt}`;
    if (forecastCache.has(cacheKey)) return forecastCache.get(cacheKey);
    const seasonKey = `${quote.competition}|${quote.season}`;
    if (!seasonCache.has(seasonKey)) {
      try { seasonCache.set(seasonKey, loadMatches(db, {competition: quote.competition, season: quote.season})); }
      catch { seasonCache.set(seasonKey, []); }
    }
    const seasonMatches = seasonCache.get(seasonKey);
    const match = {
      id: quote.matchId,
      competition: quote.competition,
      season: quote.season,
      matchDate: quote.kickoffTime.slice(0, 10),
      kickoffTime: quote.kickoffTime,
      homeTeamId: quote.homeTeamId,
      awayTeamId: quote.awayTeamId,
      homeTeamName: quote.homeTeamName || 'Home',
      awayTeamName: quote.awayTeamName || 'Away',
      _seasonMatches: seasonMatches,
    };
    // The forecast includes the goal kick forecast at the same cutoff.
    const forecast = forecastFootballMatch(db, match, {cutoffAt: quote.capturedAt});
    forecastCache.set(cacheKey, forecast);
    return forecast;
  };

  const families = {};
  const totals = emptyModelSummary();

  for (const group of groups.values()) {
    const family = group[0].family;
    if (!families[family]) families[family] = emptyModelSummary();
    const fair = fairProbabilitiesForGroup(family, group);
    const candidates = [];
    for (const item of group) {
      const odds = finite(item.quote.odds);
      if (odds === null || odds <= 1) continue;
      const forecast = getForecast(item.quote);
      const modeled = modelProbabilityForQuote({forecast, family, selection: item.selection, line: item.line});
      if (!modeled) continue;
      const push = modeled.pushProbability || 0;
      const rawDecisionProb = push > 0 && push < 1 ? modeled.probability / (1 - push) : modeled.probability;
      const implied = fair?.[item.selection] ?? (1 / odds);
      const decisionProb = fair?.[item.selection] != null
        ? modelWeight * rawDecisionProb + (1 - modelWeight) * implied
        : rawDecisionProb;
      const edge = decisionProb - implied;
      const ev = (decisionProb * (1 - push)) * odds + push - 1;
      // Cards, BTTS and goal kicks carry more model risk (goal kicks have under four months of history), so they need a bigger edge.
      const familyMinEdge = (family === 'btts' || family.includes('cards') || family.includes('goal_kicks')) ? Math.max(minEdge, 0.08) : minEdge;
      if (edge >= familyMinEdge && ev > 0 && decisionProb >= minProbability) {
        candidates.push({...item, odds, edge, expectedValue: ev, modelProbability: decisionProb});
      }
    }
    if (!candidates.length) continue;
    candidates.sort((a, b) => b.edge - a.edge || b.expectedValue - a.expectedValue || b.modelProbability - a.modelProbability);
    const pick = candidates[0];
    for (const bucket of [families[family], totals]) {
      bucket.selected += 1;
      bucket._edgeSum += pick.edge;
      if (pick.clv !== null) {
        bucket.clv.count += 1;
        bucket.clv.average = Number((((bucket.clv.average || 0) * (bucket.clv.count - 1) + pick.clv) / bucket.clv.count).toFixed(4));
      }
      if (pick.outcome.push) {
        bucket.pushes += 1;
      } else if (pick.outcome.win) {
        bucket.wins += 1;
        bucket.profit += pick.odds - 1;
      } else {
        bucket.losses += 1;
        bucket.profit -= 1;
      }
    }
  }

  const finalize = bucket => {
    const decisions = bucket.wins + bucket.losses;
    return {
      selected: bucket.selected,
      wins: bucket.wins,
      losses: bucket.losses,
      pushes: bucket.pushes,
      hitRate: decisions ? Number((bucket.wins / decisions).toFixed(4)) : null,
      profit: Number(bucket.profit.toFixed(4)),
      roi: bucket.selected ? Number((bucket.profit / bucket.selected).toFixed(4)) : null,
      averageEdge: bucket.selected ? Number((bucket._edgeSum / bucket.selected).toFixed(4)) : null,
      clv: bucket.clv,
    };
  };

  return {
    families: Object.fromEntries(Object.entries(families).map(([k, v]) => [k, finalize(v)])),
    totals: finalize(totals),
  };
}

module.exports = {evaluateModelSelectedQuotes, modelProbabilityForQuote};
