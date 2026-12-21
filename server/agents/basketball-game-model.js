'use strict';

// Pure statistical game-level basketball forecasting model shared across NBA
// and international leagues (EuroLeague, EuroCup, ACB, NBL, CBA, etc.).
// Strictly uses completed team scores in chronological order with shrinkage
// toward each league's own scoring average and empirical dispersion.

const DEFAULTS = Object.freeze({
  initialElo: 1500,
  kFactor: 20,
  defaultHomeAdvantage: 3.0,
  defaultMarginStd: 11.5,
  defaultTotalStd: 18.0,
  defaultLeagueTeamScore: 84.0,
  priorGames: 8,
  rateHalfLife: 12,
  eloWeight: 0.45,
  pointsWeight: 0.55,
  eloToPointsScale: 28,
  disagreementThreshold: 0.15,
});

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function round(value, digits = 3) {
  const numeric = finite(value);
  if (numeric === null) return null;
  const factor = 10 ** digits;
  return Math.round(numeric * factor) / factor;
}

// Abramowitz & Stegun approximation for standard normal CDF (error < 7.5e-8).
function normalCdf(z) {
  const x = clamp(Number(z) || 0, -10, 10);
  const absX = Math.abs(x);
  const t = 1 / (1 + 0.2316419 * absX);
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const pdf = Math.exp(-0.5 * absX * absX) / Math.sqrt(2 * Math.PI);
  const tail = pdf * poly;
  return x >= 0 ? 1 - tail : tail;
}

function stdDev(values, fallback) {
  if (values.length < 10) return fallback;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.reduce((s, v) => s + ((v - mean) ** 2), 0) / (values.length - 1);
  return variance > 1 ? Math.sqrt(variance) : fallback;
}

function weightedMean(entries, halfLife, priorMean, priorWeight) {
  const decay = Math.log(2) / Math.max(1, Number(halfLife) || 1);
  let num = priorMean * priorWeight;
  let den = priorWeight;
  for (let i = 0; i < entries.length; i += 1) {
    const weight = Math.exp(-decay * i);
    num += entries[entries.length - 1 - i] * weight;
    den += weight;
  }
  return den > 0 ? num / den : priorMean;
}

function fitLeagueState(finalGames = [], options = {}) {
  const cfg = {...DEFAULTS, ...options};
  const valid = finalGames
    .filter(g => finite(g.homeScore) !== null && finite(g.awayScore) !== null && g.homeScore >= 0 && g.awayScore >= 0)
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || String(a.gameId).localeCompare(String(b.gameId)));

  const scores = [];
  const margins = [];
  const totals = [];
  for (const g of valid) {
    const h = Number(g.homeScore);
    const a = Number(g.awayScore);
    scores.push(h, a);
    margins.push(h - a);
    totals.push(h + a);
  }

  const leagueTeamMean = scores.length ? scores.reduce((s, v) => s + v, 0) / scores.length : cfg.defaultLeagueTeamScore;
  const rawHomeAdv = margins.length ? margins.reduce((s, v) => s + v, 0) / margins.length : cfg.defaultHomeAdvantage;
  const homeAdvantage = clamp((rawHomeAdv * margins.length + cfg.defaultHomeAdvantage * 15) / (margins.length + 15), 0.5, 6.5);
  const marginStd = clamp(stdDev(margins, cfg.defaultMarginStd), 7, 20);
  const totalStd = clamp(stdDev(totals, cfg.defaultTotalStd), 10, 30);

  const elo = new Map();
  const teamScored = new Map();
  const teamAllowed = new Map();
  const teamGames = new Map();

  for (const g of valid) {
    const h = Number(g.homeScore);
    const a = Number(g.awayScore);
    const hElo = elo.get(g.homeTeamId) ?? cfg.initialElo;
    const aElo = elo.get(g.awayTeamId) ?? cfg.initialElo;
    const hAdvElo = hElo + homeAdvantage * cfg.eloToPointsScale;
    const expectedHome = 1 / (1 + (10 ** ((aElo - hAdvElo) / 400)));
    const actualHome = h > a ? 1 : h < a ? 0 : 0.5;
    const margin = Math.abs(h - a);
    const mov = Math.log(margin + 1) * (2.2 / ((actualHome === 1 ? hAdvElo - aElo : aElo - hAdvElo) * 0.001 + 2.2));
    const delta = cfg.kFactor * clamp(mov, 0.5, 2.2) * (actualHome - expectedHome);

    elo.set(g.homeTeamId, hElo + delta);
    elo.set(g.awayTeamId, aElo - delta);

    for (const [tid, scored, allowed] of [[g.homeTeamId, h, a], [g.awayTeamId, a, h]]) {
      if (!teamScored.has(tid)) teamScored.set(tid, []);
      if (!teamAllowed.has(tid)) teamAllowed.set(tid, []);
      teamScored.get(tid).push(scored);
      teamAllowed.get(tid).push(allowed);
      teamGames.set(tid, (teamGames.get(tid) || 0) + 1);
    }
  }

  return {
    gamesCount: valid.length,
    leagueTeamMean,
    homeAdvantage,
    marginStd,
    totalStd,
    elo,
    teamScored,
    teamAllowed,
    teamGames,
    cfg,
  };
}

function predictMatchup(state, {homeTeamId, awayTeamId, spreadLine = null, totalLine = null, homeTotalLine = null, awayTotalLine = null}) {
  const {cfg, leagueTeamMean, homeAdvantage, marginStd, totalStd} = state;
  const homeGames = state.teamGames.get(homeTeamId) || 0;
  const awayGames = state.teamGames.get(awayTeamId) || 0;

  const hOff = weightedMean(state.teamScored.get(homeTeamId) || [], cfg.rateHalfLife, leagueTeamMean, cfg.priorGames);
  const hDef = weightedMean(state.teamAllowed.get(homeTeamId) || [], cfg.rateHalfLife, leagueTeamMean, cfg.priorGames);
  const aOff = weightedMean(state.teamScored.get(awayTeamId) || [], cfg.rateHalfLife, leagueTeamMean, cfg.priorGames);
  const aDef = weightedMean(state.teamAllowed.get(awayTeamId) || [], cfg.rateHalfLife, leagueTeamMean, cfg.priorGames);

  const ptsHome = Math.max(40, (hOff + aDef - leagueTeamMean) + homeAdvantage / 2);
  const ptsAway = Math.max(40, (aOff + hDef - leagueTeamMean) - homeAdvantage / 2);
  const ptsMargin = ptsHome - ptsAway;
  const expectedTotal = ptsHome + ptsAway;

  const hElo = state.elo.get(homeTeamId) ?? cfg.initialElo;
  const aElo = state.elo.get(awayTeamId) ?? cfg.initialElo;
  const eloMargin = ((hElo - aElo) / cfg.eloToPointsScale) + homeAdvantage;

  const expectedMargin = cfg.eloWeight * eloMargin + cfg.pointsWeight * ptsMargin;
  const expectedHomePoints = (expectedTotal + expectedMargin) / 2;
  const expectedAwayPoints = (expectedTotal - expectedMargin) / 2;

  const homeWinProb = clamp(normalCdf(expectedMargin / marginStd), 0.01, 0.99);
  const awayWinProb = 1 - homeWinProb;
  const teamTotalStd = totalStd / Math.sqrt(2);

  const reliability = Math.min(homeGames, awayGames) >= 12 ? 'High'
    : Math.min(homeGames, awayGames) >= 5 ? 'Medium' : 'Low';

  const result = {
    expectedHomePoints: round(expectedHomePoints, 2),
    expectedAwayPoints: round(expectedAwayPoints, 2),
    expectedTotal: round(expectedTotal, 2),
    expectedMargin: round(expectedMargin, 2),
    fairHomeSpread: round(-expectedMargin, 2),
    homeWinProb: round(homeWinProb, 4),
    awayWinProb: round(awayWinProb, 4),
    homeElo: round(hElo, 1),
    awayElo: round(aElo, 1),
    homeGames,
    awayGames,
    marginStd: round(marginStd, 2),
    totalStd: round(totalStd, 2),
    reliability,
  };

  if (finite(spreadLine) !== null) {
    const line = Number(spreadLine);
    const isInteger = Number.isInteger(line);
    const homeCoverProb = clamp(normalCdf((expectedMargin + (isInteger ? line - 0.5 : line)) / marginStd), 0.001, 0.999);
    const awayCoverProb = clamp(normalCdf((-(expectedMargin + (isInteger ? line + 0.5 : line))) / marginStd), 0.001, 0.999);
    const spreadPushProb = isInteger ? clamp(1 - homeCoverProb - awayCoverProb, 0, 1) : 0;
    result.spreadLine = line;
    result.homeCoverProb = round(homeCoverProb, 4);
    result.awayCoverProb = round(awayCoverProb, 4);
    result.spreadPushProb = round(spreadPushProb, 4);
  }
  if (finite(totalLine) !== null) {
    const line = Number(totalLine);
    const isInteger = Number.isInteger(line);
    const overProb = clamp(normalCdf((expectedTotal - (isInteger ? line + 0.5 : line)) / totalStd), 0.001, 0.999);
    const underProb = clamp(normalCdf(((isInteger ? line - 0.5 : line) - expectedTotal) / totalStd), 0.001, 0.999);
    const pushProb = isInteger ? clamp(1 - overProb - underProb, 0, 1) : 0;
    result.totalLine = line;
    result.overProb = round(overProb, 4);
    result.underProb = round(underProb, 4);
    result.pushProb = round(pushProb, 4);
  }
  if (finite(homeTotalLine) !== null) {
    result.homeTotalLine = Number(homeTotalLine);
    result.homeOverProb = round(clamp(normalCdf((expectedHomePoints - Number(homeTotalLine)) / teamTotalStd), 0.01, 0.99), 4);
  }
  if (finite(awayTotalLine) !== null) {
    result.awayTotalLine = Number(awayTotalLine);
    result.awayOverProb = round(clamp(normalCdf((expectedAwayPoints - Number(awayTotalLine)) / teamTotalStd), 0.01, 0.99), 4);
  }

  return result;
}

function evaluateChronologicalBacktest(finalGames = [], {minHistoryGames = 30, maxEvalGames = 300, ...options} = {}) {
  const valid = finalGames
    .filter(g => finite(g.homeScore) !== null && finite(g.awayScore) !== null)
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || String(a.gameId).localeCompare(String(b.gameId)));

  const evalStartIndex = maxEvalGames > 0 && valid.length > maxEvalGames
    ? valid.length - maxEvalGames
    : 0;

  const readyByDone = valid
    .map(g => {
      const startMs = Date.parse(g.scheduledAt);
      const doneMs = Date.parse(g.completedAt || g.updatedAt || '');
      return {game: g, startMs, doneMs};
    })
    .filter(e => Number.isFinite(e.startMs) && Number.isFinite(e.doneMs) && e.doneMs >= e.startMs)
    .sort((a, b) => a.doneMs - b.doneMs || String(a.game.gameId).localeCompare(String(b.game.gameId)));

  let evaluated = 0;
  let winnerHits = 0;
  let marginAbsError = 0;
  let totalAbsError = 0;
  let brierSum = 0;
  let logLossSum = 0;
  let doneIdx = 0;
  const available = [];
  let cachedState = null;

  for (let i = 0; i < valid.length; i += 1) {
    const game = valid[i];
    const targetMs = Date.parse(game.scheduledAt);
    if (!Number.isFinite(targetMs)) continue;
    // Advance pointer strictly for games finished before this game's tipoff.
    // Games without a trustworthy completion/update timestamp are never used.
    const prevLen = available.length;
    while (doneIdx < readyByDone.length && readyByDone[doneIdx].doneMs < targetMs) {
      if (readyByDone[doneIdx].startMs < targetMs) {
        available.push(readyByDone[doneIdx].game);
      }
      doneIdx += 1;
    }
    if (available.length !== prevLen) cachedState = null;
    if (i < evalStartIndex) continue;
    if (available.length >= minHistoryGames) {
      if (!cachedState) cachedState = fitLeagueState(available, options);
      const pred = predictMatchup(cachedState, game);
      if (pred.homeGames >= 3 && pred.awayGames >= 3 && game.homeScore !== game.awayScore) {
        const actualHomeWin = game.homeScore > game.awayScore ? 1 : 0;
        const actualMargin = game.homeScore - game.awayScore;
        const actualTotal = game.homeScore + game.awayScore;
        const pickedHome = pred.homeWinProb >= 0.5 ? 1 : 0;
        evaluated += 1;
        if (pickedHome === actualHomeWin) winnerHits += 1;
        marginAbsError += Math.abs(pred.expectedMargin - actualMargin);
        totalAbsError += Math.abs(pred.expectedTotal - actualTotal);
        brierSum += (pred.homeWinProb - actualHomeWin) ** 2;
        const p = clamp(pred.homeWinProb, 0.001, 0.999);
        logLossSum += -(actualHomeWin * Math.log(p) + (1 - actualHomeWin) * Math.log(1 - p));
      }
    }
  }

  return {
    totalFinalGames: valid.length,
    evaluatedGames: evaluated,
    winnerAccuracy: evaluated ? round(winnerHits / evaluated, 4) : null,
    marginMae: evaluated ? round(marginAbsError / evaluated, 2) : null,
    totalMae: evaluated ? round(totalAbsError / evaluated, 2) : null,
    brierScore: evaluated ? round(brierSum / evaluated, 4) : null,
    logLoss: evaluated ? round(logLossSum / evaluated, 4) : null,
  };
}

module.exports = {
  DEFAULTS,
  fitLeagueState,
  predictMatchup,
  evaluateChronologicalBacktest,
  normalCdf,
};
