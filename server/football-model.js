'use strict';

// Football quantitative forecasting math: exponential time-decay, rolling xG +
// goal blending, Dixon-Coles (1997) low-score correlation adjustment, and
// corners / cards rate projections.

const DEFAULT_WINDOW = 8;
const MAX_GOALS = 12;
const DEFAULT_HALF_LIFE_DAYS = 60;
const DIXON_COLES_RHO = -0.10;

function number(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 4) {
  if (value === null || value === undefined || value === '') return null;
  return Number.isFinite(Number(value)) ? Number(Number(value).toFixed(digits)) : null;
}

function dateValue(value, fallback = null) {
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function matchTime(row) {
  const time = dateValue(row.kickoffTime);
  if (time !== null) return time;
  const date = dateValue(row.matchDate || row.date);
  return date === null ? null : Date.parse(`${new Date(date).toISOString().slice(0, 10)}T12:00:00.000Z`);
}

function decayWeight(timeMs, cutoffMs, halfLifeDays = DEFAULT_HALF_LIFE_DAYS) {
  if (!Number.isFinite(timeMs) || !Number.isFinite(cutoffMs)) return 1;
  const ageDays = Math.max(0, (cutoffMs - timeMs) / 86_400_000);
  return Math.exp(-ageDays * Math.LN2 / Math.max(1, halfLifeDays));
}

function poisson(lambda, goals) {
  let factorial = 1;
  for (let index = 2; index <= goals; index += 1) factorial *= index;
  return Math.exp(-lambda) * (lambda ** goals) / factorial;
}

function normalizeDistribution(lambda, maxCount = MAX_GOALS) {
  const values = Array.from({length: maxCount + 1}, (_, count) => poisson(lambda, count));
  const total = values.reduce((sum, value) => sum + value, 0);
  return values.map(value => value / (total || 1));
}

function negativeBinomialPmf(mean, dispersion, maxCount = 30) {
  const mu = Math.max(0.01, Number(mean) || 0.01);
  const k = Math.max(1, Number(dispersion) || 10);
  const p = k / (k + mu);
  const probs = [p ** k];
  for (let x = 0; x < maxCount; x += 1) {
    probs.push(probs[x] * ((x + k) / (x + 1)) * (1 - p));
  }
  const total = probs.reduce((sum, value) => sum + value, 0);
  return probs.map(value => value / (total || 1));
}

function dixonColesTau(homeGoals, awayGoals, lambda, mu, rho = DIXON_COLES_RHO) {
  const safeRho = Math.max(rho, -1 / Math.max(lambda, mu, 1));
  if (homeGoals === 0 && awayGoals === 0) return Math.max(0, 1 - lambda * mu * safeRho);
  if (homeGoals === 1 && awayGoals === 0) return Math.max(0, 1 + mu * safeRho);
  if (homeGoals === 0 && awayGoals === 1) return Math.max(0, 1 + lambda * safeRho);
  if (homeGoals === 1 && awayGoals === 1) return Math.max(0, 1 - safeRho);
  return 1;
}

function emptyTeamSummary() {
  return {
    matches: 0,
    weightedMatches: 0,
    goalsFor: 0, goalsAgainst: 0,
    weightedGoalsFor: 0, weightedGoalsAgainst: 0,
    homeMatches: 0, weightedHomeMatches: 0, homeFor: 0, homeAgainst: 0, weightedHomeFor: 0, weightedHomeAgainst: 0,
    awayMatches: 0, weightedAwayMatches: 0, awayFor: 0, awayAgainst: 0, weightedAwayFor: 0, weightedAwayAgainst: 0,
    xgMatches: 0, weightedXgMatches: 0, xgFor: 0, xgAgainst: 0,
    homeXgMatches: 0, weightedHomeXgMatches: 0, homeXgFor: 0, homeXgAgainst: 0,
    awayXgMatches: 0, weightedAwayXgMatches: 0, awayXgFor: 0, awayXgAgainst: 0,
    cornersMatches: 0, weightedCornersMatches: 0, cornersFor: 0, cornersAgainst: 0,
    cardsMatches: 0, weightedCardsMatches: 0, cardsFor: 0, cardsAgainst: 0,
  };
}

function accumulateMatchRow(out, row, teamId, w, {goalScaleFor = 1, goalScaleAgainst = 1} = {}) {
  const isHome = row.homeTeamId === teamId;
  const scored = isHome ? row.homeScore : row.awayScore;
  const conceded = isHome ? row.awayScore : row.homeScore;
  if (!Number.isFinite(Number(scored)) || !Number.isFinite(Number(conceded))) return;
  const gf = Number(scored) * goalScaleFor;
  const ga = Number(conceded) * goalScaleAgainst;
  out.weightedMatches += w;
  out.goalsFor += gf;
  out.goalsAgainst += ga;
  out.weightedGoalsFor += w * gf;
  out.weightedGoalsAgainst += w * ga;
  if (isHome) {
    out.homeMatches += 1;
    out.weightedHomeMatches += w;
    out.homeFor += gf;
    out.homeAgainst += ga;
    out.weightedHomeFor += w * gf;
    out.weightedHomeAgainst += w * ga;
  } else {
    out.awayMatches += 1;
    out.weightedAwayMatches += w;
    out.awayFor += gf;
    out.awayAgainst += ga;
    out.weightedAwayFor += w * gf;
    out.weightedAwayAgainst += w * ga;
  }
  const rawXgFor = number(isHome ? row.homeXg : row.awayXg);
  const rawXgAgainst = number(isHome ? row.awayXg : row.homeXg);
  if (rawXgFor !== null && rawXgAgainst !== null) {
    const xgFor = rawXgFor * goalScaleFor;
    const xgAgainst = rawXgAgainst * goalScaleAgainst;
    out.xgMatches += 1;
    out.weightedXgMatches += w;
    out.xgFor += w * xgFor;
    out.xgAgainst += w * xgAgainst;
    if (isHome) {
      out.homeXgMatches += 1;
      out.weightedHomeXgMatches += w;
      out.homeXgFor += w * xgFor;
      out.homeXgAgainst += w * xgAgainst;
    } else {
      out.awayXgMatches += 1;
      out.weightedAwayXgMatches += w;
      out.awayXgFor += w * xgFor;
      out.awayXgAgainst += w * xgAgainst;
    }
  }
  const cornersFor = number(isHome ? row.homeCorners : row.awayCorners);
  const cornersAgainst = number(isHome ? row.awayCorners : row.homeCorners);
  if (cornersFor !== null && cornersAgainst !== null) {
    out.cornersMatches += 1;
    out.weightedCornersMatches += w;
    out.cornersFor += w * cornersFor;
    out.cornersAgainst += w * cornersAgainst;
  }
  const cardsFor = number(isHome ? row.homeCards : row.awayCards);
  const cardsAgainst = number(isHome ? row.awayCards : row.homeCards);
  if (cardsFor !== null && cardsAgainst !== null) {
    out.cardsMatches += 1;
    out.weightedCardsMatches += w;
    out.cardsFor += w * cardsFor;
    out.cardsAgainst += w * cardsAgainst;
  }
}

function teamSummary(matches, teamId, cutoff, windowSize, {halfLifeDays = DEFAULT_HALF_LIFE_DAYS} = {}) {
  const eligible = matches.filter(row => {
    const time = matchTime(row);
    return time !== null && time < cutoff && row.status === 'finished'
      && (row.homeTeamId === teamId || row.awayTeamId === teamId);
  }).sort((a, b) => matchTime(a) - matchTime(b)).slice(-windowSize);

  const out = emptyTeamSummary();
  out.matches = eligible.length;
  for (const row of eligible) {
    accumulateMatchRow(out, row, teamId, decayWeight(matchTime(row), cutoff, halfLifeDays));
  }
  return out;
}

function leagueSummary(matches, cutoff, windowSize, {halfLifeDays = DEFAULT_HALF_LIFE_DAYS} = {}) {
  const eligible = matches.filter(row => {
    const time = matchTime(row);
    return time !== null && time < cutoff && row.status === 'finished'
      && Number.isFinite(Number(row.homeScore)) && Number.isFinite(Number(row.awayScore));
  }).sort((a, b) => matchTime(a) - matchTime(b)).slice(-Math.max(20, windowSize * 20));
  if (!eligible.length) {
    return {matches: 0, homeGoals: 1.35, awayGoals: 1.1, homeCorners: 5.2, awayCorners: 4.3, homeCards: 1.9, awayCards: 2.1, cornersMatches: 0, cardsMatches: 0};
  }
  let wTotal = 0; let homeGoals = 0; let awayGoals = 0;
  let wCorners = 0; let cornersMatches = 0; let homeCorners = 0; let awayCorners = 0;
  let wCards = 0; let cardsMatches = 0; let homeCards = 0; let awayCards = 0;
  for (const row of eligible) {
    const w = decayWeight(matchTime(row), cutoff, halfLifeDays);
    wTotal += w;
    homeGoals += w * Number(row.homeScore);
    awayGoals += w * Number(row.awayScore);
    const hc = number(row.homeCorners); const ac = number(row.awayCorners);
    if (hc !== null && ac !== null) { cornersMatches += 1; wCorners += w; homeCorners += w * hc; awayCorners += w * ac; }
    const hCd = number(row.homeCards); const aCd = number(row.awayCards);
    if (hCd !== null && aCd !== null) { cardsMatches += 1; wCards += w; homeCards += w * hCd; awayCards += w * aCd; }
  }
  return {
    matches: eligible.length,
    homeGoals: wTotal ? homeGoals / wTotal : 1.35,
    awayGoals: wTotal ? awayGoals / wTotal : 1.1,
    cornersMatches,
    homeCorners: wCorners ? homeCorners / wCorners : 5.2,
    awayCorners: wCorners ? awayCorners / wCorners : 4.3,
    cardsMatches,
    homeCards: wCards ? homeCards / wCards : 1.9,
    awayCards: wCards ? awayCards / wCards : 2.1,
  };
}

function shrink(value, sample, prior, strength = 5) {
  const weight = sample / (sample + strength);
  return weight * value + (1 - weight) * prior;
}

function blendedAttackRate(goalRate, xgRate, xgMatches) {
  if (xgRate === null || !xgMatches) return goalRate;
  const xgWeight = Math.min(0.65, 0.65 * Math.min(1, xgMatches / 4));
  return xgWeight * xgRate + (1 - xgWeight) * goalRate;
}

function expectedGoals({home, away, longHome = home, longAway = away, league, availabilityFactor = {home: 1, away: 1}}) {
  const calculate = (homeSummary, awaySummary) => {
    const hN = homeSummary.weightedHomeMatches || homeSummary.weightedMatches || 0;
    const aN = awaySummary.weightedAwayMatches || awaySummary.weightedMatches || 0;
    const rawHomeFor = homeSummary.weightedHomeMatches ? homeSummary.weightedHomeFor / homeSummary.weightedHomeMatches
      : homeSummary.weightedMatches ? homeSummary.weightedGoalsFor / homeSummary.weightedMatches : league.homeGoals;
    const rawHomeAgainst = homeSummary.weightedHomeMatches ? homeSummary.weightedHomeAgainst / homeSummary.weightedHomeMatches
      : homeSummary.weightedMatches ? homeSummary.weightedGoalsAgainst / homeSummary.weightedMatches : league.awayGoals;
    const rawAwayFor = awaySummary.weightedAwayMatches ? awaySummary.weightedAwayFor / awaySummary.weightedAwayMatches
      : awaySummary.weightedMatches ? awaySummary.weightedGoalsFor / awaySummary.weightedMatches : league.awayGoals;
    const rawAwayAgainst = awaySummary.weightedAwayMatches ? awaySummary.weightedAwayAgainst / awaySummary.weightedAwayMatches
      : awaySummary.weightedMatches ? awaySummary.weightedGoalsAgainst / awaySummary.weightedMatches : league.homeGoals;

    const hXgFor = homeSummary.weightedHomeXgMatches ? homeSummary.homeXgFor / homeSummary.weightedHomeXgMatches
      : homeSummary.weightedXgMatches ? homeSummary.xgFor / homeSummary.weightedXgMatches : null;
    const hXgAgainst = homeSummary.weightedHomeXgMatches ? homeSummary.homeXgAgainst / homeSummary.weightedHomeXgMatches
      : homeSummary.weightedXgMatches ? homeSummary.xgAgainst / homeSummary.weightedXgMatches : null;
    const aXgFor = awaySummary.weightedAwayXgMatches ? awaySummary.awayXgFor / awaySummary.weightedAwayXgMatches
      : awaySummary.weightedXgMatches ? awaySummary.xgFor / awaySummary.weightedXgMatches : null;
    const aXgAgainst = awaySummary.weightedAwayXgMatches ? awaySummary.awayXgAgainst / awaySummary.weightedAwayXgMatches
      : awaySummary.weightedXgMatches ? awaySummary.xgAgainst / awaySummary.weightedXgMatches : null;

    const homeFor = blendedAttackRate(rawHomeFor, hXgFor, homeSummary.homeXgMatches || homeSummary.xgMatches);
    const homeAgainst = blendedAttackRate(rawHomeAgainst, hXgAgainst, homeSummary.homeXgMatches || homeSummary.xgMatches);
    const awayFor = blendedAttackRate(rawAwayFor, aXgFor, awaySummary.awayXgMatches || awaySummary.xgMatches);
    const awayAgainst = blendedAttackRate(rawAwayAgainst, aXgAgainst, awaySummary.awayXgMatches || awaySummary.xgMatches);

    const homeAttack = shrink(homeFor, hN, league.homeGoals);
    const homeDefence = shrink(homeAgainst, hN, league.awayGoals);
    const awayAttack = shrink(awayFor, aN, league.awayGoals);
    const awayDefence = shrink(awayAgainst, aN, league.homeGoals);
    return {
      home: league.homeGoals * (homeAttack / Math.max(0.05, league.homeGoals)) * (awayDefence / Math.max(0.05, league.homeGoals)),
      away: league.awayGoals * (awayAttack / Math.max(0.05, league.awayGoals)) * (homeDefence / Math.max(0.05, league.awayGoals)),
    };
  };
  const recent = calculate(home, away);
  const long = calculate(longHome, longAway);
  const blend = (recentValue, longValue, factor) => Math.min(4.5, Math.max(0.15, (0.6 * recentValue + 0.4 * longValue) * factor));
  const homeLambda = blend(recent.home, long.home, number(availabilityFactor?.home, 1));
  const awayLambda = blend(recent.away, long.away, number(availabilityFactor?.away, 1));
  return {
    home: round(homeLambda), away: round(awayLambda), total: round(homeLambda + awayLambda),
    xgUsed: Boolean((home.xgMatches || longHome.xgMatches) && (away.xgMatches || longAway.xgMatches)),
  };
}

function expectedRatePair({home, away, longHome = home, longAway = away, leagueHome, leagueAway, countKey, weightKey, forKey, againstKey, minValue = 0.2, maxValue = 12}) {
  const minSamples = (home[countKey] || 0) + (longHome[countKey] || 0);
  const awaySamples = (away[countKey] || 0) + (longAway[countKey] || 0);
  if (!minSamples || !awaySamples) return null;
  const calc = (hSum, aSum) => {
    const hN = hSum[weightKey] || 0;
    const aN = aSum[weightKey] || 0;
    const hFor = shrink(hN ? hSum[forKey] / hN : leagueHome, hN, leagueHome);
    const hAg = shrink(hN ? hSum[againstKey] / hN : leagueAway, hN, leagueAway);
    const aFor = shrink(aN ? aSum[forKey] / aN : leagueAway, aN, leagueAway);
    const aAg = shrink(aN ? aSum[againstKey] / aN : leagueHome, aN, leagueHome);
    return {
      home: leagueHome * (hFor / Math.max(0.1, leagueHome)) * (aAg / Math.max(0.1, leagueHome)),
      away: leagueAway * (aFor / Math.max(0.1, leagueAway)) * (hAg / Math.max(0.1, leagueAway)),
    };
  };
  const r = calc(home, away);
  const l = calc(longHome, longAway);
  const hVal = Math.min(maxValue, Math.max(minValue, 0.6 * r.home + 0.4 * l.home));
  const aVal = Math.min(maxValue, Math.max(minValue, 0.6 * r.away + 0.4 * l.away));
  return {home: round(hVal), away: round(aVal), total: round(hVal + aVal)};
}

function scoreMatrix(expected, rho = DIXON_COLES_RHO) {
  const home = normalizeDistribution(expected.home);
  const away = normalizeDistribution(expected.away);
  const matrix = Array.from({length: MAX_GOALS + 1}, (_, h) => Array.from({length: MAX_GOALS + 1}, (__, a) => (
    home[h] * away[a] * dixonColesTau(h, a, expected.home, expected.away, rho)
  )));
  let total = 0;
  for (let h = 0; h <= MAX_GOALS; h += 1) for (let a = 0; a <= MAX_GOALS; a += 1) total += matrix[h][a];
  if (total > 0) for (let h = 0; h <= MAX_GOALS; h += 1) for (let a = 0; a <= MAX_GOALS; a += 1) matrix[h][a] /= total;
  return matrix;
}

function marketProbabilities(expected, {rho = DIXON_COLES_RHO} = {}) {
  const matrix = scoreMatrix(expected, rho);
  let homeWin = 0; let draw = 0; let awayWin = 0; let over25 = 0; let bttsYes = 0;
  for (let h = 0; h <= MAX_GOALS; h += 1) {
    for (let a = 0; a <= MAX_GOALS; a += 1) {
      const p = matrix[h][a];
      if (h > a) homeWin += p;
      else if (h === a) draw += p;
      else awayWin += p;
      if (h + a >= 3) over25 += p;
      if (h > 0 && a > 0) bttsYes += p;
    }
  }
  return {
    homeWin: round(homeWin), draw: round(draw), awayWin: round(awayWin),
    over25: round(over25), under25: round(1 - over25),
    bttsYes: round(bttsYes), bttsNo: round(1 - bttsYes),
  };
}

function overUnderFromPmf(pmf, line) {
  const threshold = Number(line);
  if (!Number.isFinite(threshold) || !Array.isArray(pmf)) return null;
  let over = 0; let under = 0; let push = 0;
  for (let count = 0; count < pmf.length; count += 1) {
    if (count > threshold) over += pmf[count];
    else if (count < threshold) under += pmf[count];
    else push += pmf[count];
  }
  return {over: round(over), under: round(under), push: round(push)};
}

function goalLineProbabilities(expected, line, scope = 'total', rho = DIXON_COLES_RHO) {
  const matrix = scoreMatrix(expected, rho);
  const threshold = Number(line);
  if (!Number.isFinite(threshold)) return null;
  let over = 0; let under = 0; let push = 0;
  for (let h = 0; h <= MAX_GOALS; h += 1) {
    for (let a = 0; a <= MAX_GOALS; a += 1) {
      const value = scope === 'home' ? h : scope === 'away' ? a : h + a;
      if (value > threshold) over += matrix[h][a];
      else if (value < threshold) under += matrix[h][a];
      else push += matrix[h][a];
    }
  }
  return {over: round(over), under: round(under), push: round(push)};
}

module.exports = {
  DEFAULT_WINDOW, MAX_GOALS, DEFAULT_HALF_LIFE_DAYS, DIXON_COLES_RHO,
  number, round, dateValue, matchTime, decayWeight, poisson, negativeBinomialPmf,
  emptyTeamSummary, accumulateMatchRow, teamSummary, leagueSummary, expectedGoals, expectedRatePair,
  marketProbabilities, goalLineProbabilities, overUnderFromPmf,
};
