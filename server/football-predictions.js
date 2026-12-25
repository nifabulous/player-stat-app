'use strict';

const crypto = require('node:crypto');
const {competitionId: lookupCompetitionId, normalizeSeason} = require('./football-normalize');
const {getTeamMatchAvailability} = require('./football-availability');
const {normalizeTwoWayOdds, normalizeThreeWayOdds} = require('./market-math');
const {forecastGoalKicks} = require('./football-goal-kicks');
const {
  DEFAULT_WINDOW, DEFAULT_HALF_LIFE_DAYS, DIXON_COLES_RHO,
  number, round, dateValue, matchTime, decayWeight, poisson, negativeBinomialPmf,
  emptyTeamSummary, accumulateMatchRow, teamSummary, leagueSummary, expectedGoals, expectedRatePair,
  marketProbabilities, goalLineProbabilities, overUnderFromPmf,
} = require('./football-model');

const MODEL_NAME = 'football-poisson-form';
const MODEL_VERSION = '2.0';
const DEFAULT_ODDS_MAX_AGE_HOURS = 36;
// Count distributions for corner and card lines. Each forecast stores them, so the probability of any line can be
// recomputed later from the stored forecast alone, even after these defaults change.
const LINE_DISTRIBUTIONS = Object.freeze({
  version: 'football-lines-1',
  corners: Object.freeze({dispersion: 8, maxCount: 30}),
  cards: Object.freeze({dispersion: 3.5, maxCount: 20}),
});

function loadTeamStatsByMatch(db, matchIds) {
  const map = new Map();
  if (!matchIds.length) return map;
  const chunkSize = 400;
  for (let offset = 0; offset < matchIds.length; offset += chunkSize) {
    const chunk = matchIds.slice(offset, offset + chunkSize);
    const rows = db.prepare(`SELECT match_id AS matchId, team_id AS teamId, corners, yellow_cards AS yellowCards,
        red_cards AS redCards, xg
      FROM football_match_team_stats
      WHERE match_id IN (${chunk.map(() => '?').join(',')})
      ORDER BY CASE source WHEN 'flashscore' THEN 0 WHEN 'football-data.co.uk' THEN 1 WHEN 'fbref' THEN 2 ELSE 3 END, source`)
      .all(...chunk);
    for (const row of rows) {
      const key = `${row.matchId}|${row.teamId}`;
      const existing = map.get(key) || {corners: null, cards: null, xg: null};
      if (existing.corners === null && row.corners !== null && row.corners !== undefined) existing.corners = Number(row.corners);
      if (existing.cards === null && row.yellowCards !== null && row.yellowCards !== undefined) {
        existing.cards = Number(row.yellowCards) + Number(row.redCards ?? 0);
      }
      if (existing.xg === null && row.xg !== null && row.xg !== undefined) existing.xg = Number(row.xg);
      map.set(key, existing);
    }
  }
  return map;
}

function loadMatches(db, {competition, season}) {
  const competitionKey = lookupCompetitionId(competition);
  const normalized = normalizeSeason({source: 'flashscore', competitionId: competitionKey, label: season});
  const matches = db.prepare(`SELECT m.id, m.match_date AS matchDate, m.kickoff_time AS kickoffTime, m.status,
      m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId, m.home_score AS homeScore, m.away_score AS awayScore,
      home.name AS homeTeamName, away.name AS awayTeamName
    FROM football_matches m JOIN football_seasons s ON s.id = m.season_id
      JOIN football_teams home ON home.id = m.home_team_id JOIN football_teams away ON away.id = m.away_team_id
    WHERE s.competition_id = ? AND s.label = ? ORDER BY COALESCE(m.kickoff_time, m.match_date), m.id`).all(competitionKey, normalized.label);
  const stats = loadTeamStatsByMatch(db, matches.filter(m => m.status === 'finished').map(m => m.id));
  return matches.map(match => {
    const h = stats.get(`${match.id}|${match.homeTeamId}`);
    const a = stats.get(`${match.id}|${match.awayTeamId}`);
    return {
      ...match,
      homeXg: h?.xg ?? null, awayXg: a?.xg ?? null,
      homeCorners: h?.corners ?? null, awayCorners: a?.corners ?? null,
      homeCards: h?.cards ?? null, awayCards: a?.cards ?? null,
    };
  });
}

function marketOdds(db, matchId, cutoffAt, {maxAgeHours = DEFAULT_ODDS_MAX_AGE_HOURS} = {}) {
  const cutoffMs = dateValue(cutoffAt, Date.now());
  const cutoffIso = new Date(cutoffMs).toISOString();
  const minCapturedIso = Number.isFinite(Number(maxAgeHours)) && Number(maxAgeHours) >= 0
    ? new Date(cutoffMs - Number(maxAgeHours) * 3_600_000).toISOString()
    : null;
  const rows = db.prepare(`SELECT source, bookmaker, market, snapshot, line, captured_at AS capturedAt,
      price_home AS priceHome, price_draw AS priceDraw,
      price_away AS priceAway, price_over AS priceOver, price_under AS priceUnder
    FROM football_match_odds WHERE match_id = ?
      AND (captured_at IS NULL OR (captured_at <= ?${minCapturedIso ? ' AND captured_at >= ?' : ''}))
      AND (market != 'ou25' OR line IS NULL OR ABS(line - 2.5) < 0.001)
    ORDER BY CASE
      WHEN LOWER(COALESCE(bookmaker, '')) LIKE '%sportybet%' OR LOWER(COALESCE(source, '')) LIKE '%sportybet%' THEN 0
      WHEN LOWER(COALESCE(bookmaker, '')) LIKE '%stake%' OR LOWER(COALESCE(source, '')) LIKE '%stake%' THEN 1
      ELSE 2
    END, COALESCE(captured_at, '') DESC, rowid DESC`).all(matchId, cutoffIso, ...(minCapturedIso ? [minCapturedIso] : []));
  const hasAnyPreCutoff = Boolean(db.prepare(`SELECT 1 AS found FROM football_match_odds
    WHERE match_id = ? AND captured_at IS NOT NULL AND captured_at <= ? LIMIT 1`).get(matchId, cutoffIso));
  const sourceEventRow = db.prepare(`SELECT source_event_id AS sourceEventId
    FROM football_market_quotes
    WHERE match_id = ? AND source_event_id IS NOT NULL AND captured_at <= ?
    ORDER BY captured_at DESC, id DESC LIMIT 1`).get(matchId, cutoffIso);
  const result = {
    result: {}, total25: {over: null, under: null}, source: null, bookmaker: null, capturedAt: null,
    sourceEventId: sourceEventRow?.sourceEventId || null,
    stale: !rows.length && hasAnyPreCutoff, markets: {result: null, total25: null},
  };
  for (const row of rows) {
    if (row.market === '1x2' && result.result.home === undefined) {
      result.result = {home: row.priceHome, draw: row.priceDraw, away: row.priceAway};
      result.markets.result = {source: row.source, bookmaker: row.bookmaker, capturedAt: row.capturedAt || null};
      result.source = row.source; result.bookmaker = row.bookmaker;
      result.capturedAt = result.capturedAt || row.capturedAt || null;
    }
    if (row.market === 'ou25' && result.total25.over === null) {
      result.total25 = {over: row.priceOver, under: row.priceUnder};
      result.markets.total25 = {source: row.source, bookmaker: row.bookmaker, capturedAt: row.capturedAt || null};
      result.source = result.source || row.source; result.bookmaker = result.bookmaker || row.bookmaker;
      result.capturedAt = result.capturedAt || row.capturedAt || null;
    }
  }
  return result;
}

function recommendation(market, selection, probability, odds, fairImplied = null) {
  const price = number(odds);
  const rawImplied = price && price > 1 ? 1 / price : null;
  const implied = price && price > 1 ? (number(fairImplied) ?? rawImplied) : null;
  const edge = implied === null ? null : round(probability - implied);
  const expectedValue = price && price > 1 ? round(probability * price - 1) : null;
  return {market, selection, probability: round(probability), odds: price, impliedProbability: round(implied),
    rawImpliedProbability: round(rawImplied), edge, expectedValue,
    available: price !== null && price > 1, recommended: edge !== null && edge >= 0.05 && expectedValue !== null && expectedValue > 0};
}

function selectExclusiveFootballRecommendations(recommendations, {minEdge = 0.05} = {}) {
  const rows = (Array.isArray(recommendations) ? recommendations : []).map(row => ({...row, recommended: false}));
  const minimumEdge = Number.isFinite(Number(minEdge)) ? Number(minEdge) : 0.05;
  for (const market of ['result', 'total25']) {
    const candidates = rows.filter(row => row.market === market && row.available && Number(row.edge) >= minimumEdge);
    candidates.sort((left, right) => Number(right.edge) - Number(left.edge)
      || Number(right.probability) - Number(left.probability)
      || String(left.selection).localeCompare(String(right.selection)));
    const winner = candidates[0];
    if (!winner) continue;
    winner.recommended = true;
    for (const row of candidates.slice(1)) row.suppressedReason = 'mutually-exclusive';
  }
  return rows;
}

function availabilitySummary(db, {matchId = null, teamId, season = '2026/27', cutoffAt} = {}) {
  return getTeamMatchAvailability(db, {matchId, teamId, seasonLabel: season, cutoffAt: cutoffAt || new Date().toISOString()});
}

function availabilityGoalFactor(summary) {
  if (!summary || summary.status === 'unknown') return 1;
  const penalty = Math.min(0.08, (summary.missingRegularStarters || 0) * 0.025
    + (summary.suspendedCount || 0) * 0.025
    + (summary.stale ? 0 : Math.min(4, summary.out || 0) * 0.005));
  return round(1 - penalty, 4);
}

function previousCupSeasons(seasonLabel, count = 3) {
  const match = String(seasonLabel || '').match(/^(\d{4})\/(\d{2})$/);
  if (!match) return [];
  const startYear = Number(match[1]);
  return Array.from({length: count}, (_, idx) => {
    const y = startYear - (idx + 1);
    return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
  });
}

function loadCupContext(db, {competition, season, cutoff, teamIds = null}) {
  const competitionKey = lookupCompetitionId(competition);
  const meta = db.prepare('SELECT kind, country FROM football_competitions WHERE id = ?').get(competitionKey);
  if (!meta || meta.kind !== 'cup' || meta.country !== null) return null;
  const normalized = normalizeSeason({source: 'flashscore', competitionId: competitionKey, label: season});
  const seasonsToCheck = [normalized.label, ...previousCupSeasons(normalized.label, 3)];
  const domSeasonLabels = [...new Set([normalized.label, normalized.label.slice(0, 4)])];
  const cutoffMs = dateValue(cutoff, Date.now());

  const allDomRows = db.prepare(`SELECT m.id, s.competition_id AS compId, m.match_date AS matchDate, m.kickoff_time AS kickoffTime,
      m.status, m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId, m.home_score AS homeScore, m.away_score AS awayScore
    FROM football_matches m JOIN football_seasons s ON s.id = m.season_id JOIN football_competitions c ON c.id = s.competition_id
    WHERE c.kind = 'league' AND s.label IN (${domSeasonLabels.map(() => '?').join(',')}) AND m.status = 'finished'
    ORDER BY m.match_date ASC, m.kickoff_time ASC, m.id ASC`)
    .all(...domSeasonLabels)
    .filter(row => {
      const t = matchTime(row);
      return t !== null && t < cutoffMs && Number.isFinite(Number(row.homeScore)) && Number.isFinite(Number(row.awayScore));
    });
  if (!allDomRows.length) return null;

  const cupHistRows = db.prepare(`SELECT m.id, s.competition_id AS compId, s.label AS season, m.match_date AS matchDate, m.kickoff_time AS kickoffTime,
      m.status, m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId, m.home_score AS homeScore, m.away_score AS awayScore
    FROM football_matches m JOIN football_seasons s ON s.id = m.season_id JOIN football_competitions c ON c.id = s.competition_id
    WHERE c.kind = 'cup' AND c.country IS NULL AND s.label IN (${seasonsToCheck.map(() => '?').join(',')}) AND m.status = 'finished'`)
    .all(...seasonsToCheck)
    .filter(row => {
      const t = matchTime(row);
      return t !== null && t < cutoffMs && Number.isFinite(Number(row.homeScore)) && Number.isFinite(Number(row.awayScore));
    });

  const teamLeague = new Map();
  const domAvgCounts = new Map();
  for (const row of allDomRows) {
    teamLeague.set(row.homeTeamId, row.compId);
    teamLeague.set(row.awayTeamId, row.compId);
    const cur = domAvgCounts.get(row.compId) || {n: 0, g: 0};
    cur.n += 2;
    cur.g += Number(row.homeScore) + Number(row.awayScore);
    domAvgCounts.set(row.compId, cur);
  }

  const wantedSet = teamIds ? new Set(teamIds) : null;
  const relevantDom = wantedSet
    ? allDomRows.filter(row => wantedSet.has(row.homeTeamId) || wantedSet.has(row.awayTeamId))
    : allDomRows;
  const domStats = loadTeamStatsByMatch(db, relevantDom.map(row => row.id));
  const domMatches = relevantDom.map(row => {
    const h = domStats.get(`${row.id}|${row.homeTeamId}`);
    const a = domStats.get(`${row.id}|${row.awayTeamId}`);
    return {
      ...row,
      homeXg: h?.xg ?? null, awayXg: a?.xg ?? null,
      homeCorners: h?.corners ?? null, awayCorners: a?.corners ?? null,
      homeCards: h?.cards ?? null, awayCards: a?.cards ?? null,
    };
  });

  const byLg = new Map();
  let totN = 0;
  let totG = 0;
  for (const row of cupHistRows) {
    const month = Number(String(row.matchDate || '').slice(5, 7));
    if (month >= 7 && month <= 8) continue;
    const hLg = teamLeague.get(row.homeTeamId) || '__other__';
    const aLg = teamLeague.get(row.awayTeamId) || '__other__';
    if (hLg === aLg) continue;
    const add = (lg, gf, ga) => {
      const cur = byLg.get(lg) || {n: 0, gf: 0, ga: 0};
      cur.n += 1; cur.gf += gf; cur.ga += ga;
      byLg.set(lg, cur);
    };
    add(hLg, Number(row.homeScore), Number(row.awayScore));
    add(aLg, Number(row.awayScore), Number(row.homeScore));
    totN += 2;
    totG += Number(row.homeScore) + Number(row.awayScore);
  }
  const uefaAvgG = totN ? totG / totN : 1.35;
  const leagueFactors = new Map();
  const priorK = 20;
  for (const [lg, stat] of byLg.entries()) {
    const priorAtk = lg === '__other__' ? 0.80 : 1.0;
    const priorDef = lg === '__other__' ? 1.22 : 1.0;
    leagueFactors.set(lg, {
      atk: Math.min(1.35, Math.max(0.65, (stat.n * (stat.gf / Math.max(1, stat.n) / uefaAvgG) + priorK * priorAtk) / (stat.n + priorK))),
      def: Math.min(1.45, Math.max(0.70, (stat.n * (stat.ga / Math.max(1, stat.n) / uefaAvgG) + priorK * priorDef) / (stat.n + priorK))),
    });
  }
  if (!leagueFactors.has('__other__')) leagueFactors.set('__other__', {atk: 0.80, def: 1.22});

  return {teamLeague, domAvgCounts, domMatches, leagueFactors};
}

function summarizeCupTeam(cupMatches, cupContext, {teamId, cutoff, windowSize, league}) {
  const {teamLeague, domAvgCounts, domMatches, leagueFactors} = cupContext;
  const cupAvgG = Math.max(0.5, ((league.homeGoals || 1.35) + (league.awayGoals || 1.1)) / 2);
  const cutoffMonth = new Date(cutoff).getUTCMonth() + 1;
  const filterRecent = list => list.filter(row => {
    const time = matchTime(row);
    return time !== null && time < cutoff && row.status === 'finished'
      && (row.homeTeamId === teamId || row.awayTeamId === teamId);
  }).sort((a, b) => matchTime(a) - matchTime(b)).slice(-windowSize);

  const cupRecent = filterRecent(cupMatches);
  const domRecent = filterRecent(domMatches);
  const ownLg = teamLeague.get(teamId) || '__other__';
  const ownS = leagueFactors.get(ownLg) || {atk: 1.0, def: 1.0};
  const domCounts = domAvgCounts.get(ownLg);
  const domGoalRate = domCounts && domCounts.n >= 10 ? domCounts.g / domCounts.n : cupAvgG;

  const out = emptyTeamSummary();
  out.matches = cupRecent.length + domRecent.length;
  for (const [list, isDom] of [[cupRecent, false], [domRecent, true]]) {
    for (const row of list) {
      const isHome = row.homeTeamId === teamId;
      const oppLg = teamLeague.get(isHome ? row.awayTeamId : row.homeTeamId) || '__other__';
      const oppS = leagueFactors.get(oppLg) || {atk: 0.80, def: 1.22};
      let w = decayWeight(matchTime(row), cutoff, DEFAULT_HALF_LIFE_DAYS);
      const month = Number(String(row.matchDate || '').slice(5, 7));
      if (isDom) w *= 0.45;
      else if (!(cutoffMonth >= 7 && cutoffMonth <= 8) && month >= 7 && month <= 8) w *= 0.20;
      const goalScaleFor = isDom ? (ownS.atk * cupAvgG / Math.max(0.6, domGoalRate)) : (1 / oppS.def);
      const goalScaleAgainst = isDom ? (ownS.def * cupAvgG / Math.max(0.6, domGoalRate)) : (1 / oppS.atk);
      accumulateMatchRow(out, row, teamId, w, {goalScaleFor, goalScaleAgainst});
    }
  }
  return out;
}

function forecastFootballMatch(db, match, {cutoffAt, window = DEFAULT_WINDOW} = {}) {
  const cutoff = dateValue(cutoffAt, matchTime(match) ?? Date.now());
  const competition = match.competition || 'Premier League';
  const season = match.season || '2026/27';
  const matches = match._seasonMatches || loadMatches(db, {competition, season});
  const cupContext = match._cupContext !== undefined
    ? match._cupContext
    : loadCupContext(db, {competition, season, cutoff, teamIds: [match.homeTeamId, match.awayTeamId]});
  let leagueMatches = matches;
  if (cupContext) {
    const mainPhase = matches.filter(row => {
      const time = matchTime(row);
      const month = Number(String(row.matchDate || '').slice(5, 7));
      return time !== null && time < cutoff && row.status === 'finished' && !(month >= 7 && month <= 8);
    });
    if (mainPhase.length >= 12) leagueMatches = mainPhase;
  }
  const league = leagueSummary(leagueMatches, cutoff, window);
  const longWindow = Math.max(window * 3, window + 8);
  const home = cupContext
    ? summarizeCupTeam(matches, cupContext, {teamId: match.homeTeamId, cutoff, windowSize: window, league})
    : teamSummary(matches, match.homeTeamId, cutoff, window);
  const away = cupContext
    ? summarizeCupTeam(matches, cupContext, {teamId: match.awayTeamId, cutoff, windowSize: window, league})
    : teamSummary(matches, match.awayTeamId, cutoff, window);
  const longHome = cupContext
    ? summarizeCupTeam(matches, cupContext, {teamId: match.homeTeamId, cutoff, windowSize: longWindow, league})
    : teamSummary(matches, match.homeTeamId, cutoff, longWindow);
  const longAway = cupContext
    ? summarizeCupTeam(matches, cupContext, {teamId: match.awayTeamId, cutoff, windowSize: longWindow, league})
    : teamSummary(matches, match.awayTeamId, cutoff, longWindow);
  const availability = {
    home: availabilitySummary(db, {matchId: match.id, teamId: match.homeTeamId, season: match.season || '2026/27', cutoffAt}),
    away: availabilitySummary(db, {matchId: match.id, teamId: match.awayTeamId, season: match.season || '2026/27', cutoffAt}),
  };
  const availabilityFactor = {
    home: availabilityGoalFactor(availability.home),
    away: availabilityGoalFactor(availability.away),
  };
  const expected = expectedGoals({home, away, longHome, longAway, league, availabilityFactor});
  const expectedCorners = league.cornersMatches >= 2 ? expectedRatePair({
    home, away, longHome, longAway,
    leagueHome: league.homeCorners, leagueAway: league.awayCorners,
    countKey: 'cornersMatches', weightKey: 'weightedCornersMatches',
    forKey: 'cornersFor', againstKey: 'cornersAgainst', minValue: 1, maxValue: 12,
  }) : null;
  const expectedCards = league.cardsMatches >= 2 ? expectedRatePair({
    home, away, longHome, longAway,
    leagueHome: league.homeCards, leagueAway: league.awayCards,
    countKey: 'cardsMatches', weightKey: 'weightedCardsMatches',
    forKey: 'cardsFor', againstKey: 'cardsAgainst', minValue: 0.4, maxValue: 6,
  }) : null;
  const probabilities = marketProbabilities(expected, {rho: DIXON_COLES_RHO});
  const odds = marketOdds(db, match.id, cutoffAt);
  const fair1x2 = normalizeThreeWayOdds(odds.result.home, odds.result.draw, odds.result.away);
  const fairTotal25 = normalizeTwoWayOdds(odds.total25.over, odds.total25.under);
  const recommendations = selectExclusiveFootballRecommendations([
    recommendation('result', 'home', probabilities.homeWin, odds.result.home, fair1x2?.homeProbability),
    recommendation('result', 'draw', probabilities.draw, odds.result.draw, fair1x2?.drawProbability),
    recommendation('result', 'away', probabilities.awayWin, odds.result.away, fair1x2?.awayProbability),
    recommendation('total25', 'over', probabilities.over25, odds.total25.over, fairTotal25?.overProbability),
    recommendation('total25', 'under', probabilities.under25, odds.total25.under, fairTotal25?.underProbability),
  ]);
  return {
    model: {name: MODEL_NAME, version: MODEL_VERSION, rho: DIXON_COLES_RHO, xgUsed: expected.xgUsed},
    fixture: {id: match.id, scheduledAt: match.kickoffTime || match.matchDate, homeTeamId: match.homeTeamId,
      awayTeamId: match.awayTeamId, homeTeamName: match.homeTeamName, awayTeamName: match.awayTeamName},
    expectedGoals: expected,
    ...(expectedCorners ? {expectedCorners} : {}),
    ...(expectedCards ? {expectedCards} : {}),
    // Stored even when unavailable, so the reason is kept with the forecast.
    goalKicks: forecastGoalKicks(db, {...match, competition}, {cutoffAt: new Date(cutoff).toISOString()}),
    lineDistributions: LINE_DISTRIBUTIONS,
    probabilities,
    marketOdds: odds,
    recommendations,
    features: {cutoffAt: new Date(cutoff).toISOString(), window, longWindow, league, home, away, longHome, longAway, availability, availabilityFactor},
  };
}

function generateFootballPredictions(db, {
  competition = 'Premier League', season = '2026/27', now = new Date().toISOString(), cutoffAt = now,
  from = null, to = null, matchIds = null, horizon = 50, window = DEFAULT_WINDOW, model = MODEL_NAME,
  idFactory = () => crypto.randomUUID(),
} = {}) {
  const matches = loadMatches(db, {competition, season});
  const cutoff = dateValue(cutoffAt, Date.now());
  const fromTime = from ? dateValue(from) : cutoff;
  const toTime = to ? dateValue(to) : Number.POSITIVE_INFINITY;
  const wantedMatchIds = Array.isArray(matchIds) && matchIds.length ? new Set(matchIds.map(String)) : null;
  const targets = matches.filter(match => match.status === 'scheduled' && matchTime(match) !== null
    && matchTime(match) >= fromTime && matchTime(match) < toTime
    && (!wantedMatchIds || wantedMatchIds.has(String(match.id)))).slice(0, Math.max(1, Number(horizon) || 50));
  const targetTeamIds = [...new Set(targets.flatMap(match => [match.homeTeamId, match.awayTeamId]))];
  const cupContext = loadCupContext(db, {competition, season, cutoff, teamIds: targetTeamIds});
  const competitionKey = lookupCompetitionId(competition);
  const normalized = normalizeSeason({source: 'flashscore', competitionId: competitionKey, label: season});
  const cutoffIso = new Date(cutoff).toISOString();
  const configJson = JSON.stringify({window, from, to, matchIds: wantedMatchIds ? [...wantedMatchIds].sort() : null, cupContext: Boolean(cupContext)});
  const existing = db.prepare(`SELECT id, model_name AS model, model_version AS modelVersion, generated_at AS generatedAt,
      cutoff_at AS cutoffAt, horizon FROM football_prediction_runs
    WHERE competition_id = ? AND season_label = ? AND model_name = ? AND model_version = ? AND cutoff_at = ? AND config_json = ?
    ORDER BY generated_at DESC LIMIT 1`).get(competitionKey, normalized.label, model, MODEL_VERSION, cutoffIso, configJson);
  if (existing) {
    const rows = db.prepare(`SELECT id, match_id AS matchId, forecast_json AS forecastJson
      FROM football_predictions WHERE run_id = ? ORDER BY id`).all(existing.id);
    return {skippedExisting: true, run: {id: existing.id, competition, season: normalized.label, model: existing.model,
      modelVersion: existing.modelVersion, generatedAt: existing.generatedAt, cutoffAt: existing.cutoffAt},
    predictions: rows.map(row => ({id: row.id, runId: existing.id, matchId: row.matchId, forecast: JSON.parse(row.forecastJson)}))};
  }
  const runId = idFactory();
  db.prepare(`INSERT INTO football_prediction_runs
    (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'succeeded', ?)`).run(runId, competitionKey, normalized.label, model, MODEL_VERSION,
      new Date(now).toISOString(), cutoffIso, targets.length || 1, configJson);
  const insert = db.prepare(`INSERT INTO football_predictions
    (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const predictions = targets.map(match => {
    const forecast = forecastFootballMatch(db, {...match, competition, season, _seasonMatches: matches, _cupContext: cupContext}, {cutoffAt, window});
    const id = idFactory();
    insert.run(id, runId, match.id, new Date(now).toISOString(), new Date(cutoff).toISOString(), JSON.stringify(forecast.features), JSON.stringify(forecast), JSON.stringify(forecast.marketOdds));
    return {id, runId, matchId: match.id, forecast};
  });
  return {skippedExisting: false, run: {id: runId, competition, season: normalized.label, model, modelVersion: MODEL_VERSION, generatedAt: new Date(now).toISOString(), cutoffAt: cutoffIso}, predictions};
}

// Grades finished matches, and grades a stored prediction again when its match score was corrected. Rows that already
// match the score are not written, because every write clears the cached reports.
function settleFootballPredictions(db, {now = new Date().toISOString(), runId = null} = {}) {
  const rows = db.prepare(`SELECT fp.id, fp.actual_json IS NOT NULL AS graded, m.home_score AS homeScore, m.away_score AS awayScore
    FROM football_predictions fp JOIN football_matches m ON m.id = fp.match_id
    WHERE m.status = 'finished' AND m.home_score IS NOT NULL AND m.away_score IS NOT NULL
      AND CASE WHEN json_valid(fp.actual_json) THEN json_extract(fp.actual_json, '$.homeScore') IS NOT m.home_score
        OR json_extract(fp.actual_json, '$.awayScore') IS NOT m.away_score ELSE 1 END
      ${runId ? 'AND fp.run_id = ?' : ''}`).all(...(runId ? [runId] : []));
  const update = db.prepare('UPDATE football_predictions SET actual_json = ?, settled_at = ? WHERE id = ?');
  for (const row of rows) {
    const homeScore = Number(row.homeScore); const awayScore = Number(row.awayScore);
    const result = homeScore > awayScore ? 'home' : homeScore < awayScore ? 'away' : 'draw';
    update.run(JSON.stringify({homeScore, awayScore, result, totalGoals: homeScore + awayScore,
      over25: homeScore + awayScore >= 3, bttsYes: homeScore > 0 && awayScore > 0}), new Date(now).toISOString(), row.id);
  }
  const corrected = rows.filter(row => row.graded).length;
  return {settled: rows.length - corrected, corrected};
}

function parseJson(value, fallback = null) { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } }

function seasonFilterCandidates(season, competition) {
  if (!season) return [];
  if (competition) {
    const normalized = normalizeSeason({source: 'flashscore', competitionId: lookupCompetitionId(competition), label: season});
    return [normalized.label];
  }
  const text = String(season).trim();
  if (/^\d{4}$/.test(text)) return [text, `${text}/${String((Number(text) + 1) % 100).padStart(2, '0')}`];
  if (/^\d{4}\/\d{2}$/.test(text)) return [text, text.slice(0, 4)];
  return [text];
}

function evaluateFootballPredictions(db, {competition = null, season = null, runId = null, status = 'all'} = {}) {
  const where = []; const params = [];
  if (competition) { where.push('c.id = ?'); params.push(lookupCompetitionId(competition)); }
  if (season) {
    const labels = seasonFilterCandidates(season, competition);
    where.push(`fpr.season_label IN (${labels.map(() => '?').join(', ')})`);
    params.push(...labels);
  }
  if (runId) { where.push('fpr.id = ?'); params.push(runId); }
  if (status === 'settled') where.push('fp.actual_json IS NOT NULL');
  if (status === 'unsettled') where.push('fp.actual_json IS NULL');
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db.prepare(runId ? `SELECT fpr.id AS runId, fpr.season_label AS season, c.name AS competition,
      fp.forecast_json AS forecastJson, fp.actual_json AS actualJson
    FROM football_predictions fp JOIN football_prediction_runs fpr ON fpr.id = fp.run_id
      JOIN football_competitions c ON c.id = fpr.competition_id
    ${whereSql} ORDER BY fp.id` : `WITH ranked AS (
    SELECT fpr.id AS runId, fpr.season_label AS season, c.name AS competition,
      fp.id, fp.forecast_json AS forecastJson, fp.actual_json AS actualJson,
      ROW_NUMBER() OVER (
        PARTITION BY fp.match_id, fpr.model_name, fpr.model_version
        ORDER BY datetime(fp.cutoff_at) DESC, datetime(fp.generated_at) DESC, fp.id DESC
      ) AS rowNumber
    FROM football_predictions fp JOIN football_prediction_runs fpr ON fpr.id = fp.run_id
      JOIN football_competitions c ON c.id = fpr.competition_id
    ${whereSql}
  ) SELECT runId, season, competition, forecastJson, actualJson FROM ranked WHERE rowNumber = 1 ORDER BY id`).all(...params);
  const markets = {
    result: {settled: 0, hits: 0, hitRate: null},
    total25: {settled: 0, hits: 0, hitRate: null},
    btts: {settled: 0, hits: 0, hitRate: null},
  };
  let brier = [];
  const calibrationRows = [];
  for (const row of rows) {
    const forecast = parseJson(row.forecastJson, {}); const actual = parseJson(row.actualJson, null);
    if (!actual) continue;
    const predictedResult = Object.entries({home: forecast.probabilities?.homeWin, draw: forecast.probabilities?.draw, away: forecast.probabilities?.awayWin})
      .sort((a, b) => b[1] - a[1])[0]?.[0];
    markets.result.settled += 1; if (predictedResult === actual.result) markets.result.hits += 1;
    const predictedTotal = forecast.probabilities?.over25 >= forecast.probabilities?.under25 ? 'over' : 'under';
    markets.total25.settled += 1; if ((predictedTotal === 'over') === Boolean(actual.over25)) markets.total25.hits += 1;
    const predictedBtts = forecast.probabilities?.bttsYes >= forecast.probabilities?.bttsNo;
    markets.btts.settled += 1; if (predictedBtts === Boolean(actual.bttsYes)) markets.btts.hits += 1;
    brier.push((forecast.probabilities?.homeWin - (actual.result === 'home' ? 1 : 0)) ** 2,
      (forecast.probabilities?.draw - (actual.result === 'draw' ? 1 : 0)) ** 2,
      (forecast.probabilities?.awayWin - (actual.result === 'away' ? 1 : 0)) ** 2);
    calibrationRows.push({forecast, actual});
  }
  for (const value of Object.values(markets)) value.hitRate = value.settled ? round(value.hits / value.settled) : null;
  const calibration = footballProbabilityCalibration(calibrationRows);
  return {scope: runId ? 'run' : 'season', runs: new Set(rows.map(row => row.runId)).size,
    totals: {predictions: rows.length, settled: rows.filter(row => row.actualJson).length, unsettled: rows.filter(row => !row.actualJson).length,
      coverage: rows.length ? round(rows.filter(row => row.actualJson).length / rows.length) : 0},
    markets, calibration, brierScore: brier.length ? round(brier.reduce((sum, value) => sum + value, 0) / brier.length) : null,
    model: rows[0] ? {name: MODEL_NAME, version: MODEL_VERSION} : null};
}

function footballProbabilityCalibration(rows, {bucketCount = 10, minSamples = 50} = {}) {
  const definitions = {
    resultHome: ['homeWin', actual => actual.result === 'home'],
    resultDraw: ['draw', actual => actual.result === 'draw'],
    resultAway: ['awayWin', actual => actual.result === 'away'],
    totalOver25: ['over25', actual => Boolean(actual.over25)],
    bttsYes: ['bttsYes', actual => Boolean(actual.bttsYes)],
  };
  const calibrate = observations => {
    const usable = observations.filter(row => Number.isFinite(row.probability) && (row.outcome === 0 || row.outcome === 1));
    const buckets = Array.from({length: bucketCount}, (_, index) => {
      const group = usable.filter(row => Math.min(bucketCount - 1, Math.floor(row.probability * bucketCount)) === index);
      const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
      return {bucket: index, lower: round(index / bucketCount, 4), upper: round((index + 1) / bucketCount, 4), count: group.length,
        meanProbability: mean(group.map(row => row.probability)) === null ? null : round(mean(group.map(row => row.probability)), 4),
        observedRate: mean(group.map(row => row.outcome)) === null ? null : round(mean(group.map(row => row.outcome)), 4)};
    }).filter(bucket => bucket.count > 0);
    return {count: usable.length, brier: usable.length ? round(usable.reduce((sum, row) => sum + (row.probability - row.outcome) ** 2, 0) / usable.length, 4) : null,
      buckets, ready: usable.length >= minSamples, minSamples};
  };
  const result = {};
  for (const [name, [probabilityKey, outcome]] of Object.entries(definitions)) {
    result[name] = calibrate(rows.map(row => ({probability: Number(row.forecast?.probabilities?.[probabilityKey]), outcome: outcome(row.actual) ? 1 : 0})));
  }
  result.thresholdReadiness = Object.fromEntries(['resultHome', 'resultDraw', 'resultAway', 'totalOver25', 'bttsYes']
    .map(name => [name, {ready: result[name].ready, minSamples} ]));
  return result;
}

function listFootballPredictions(db, {competition = null, season = null, runId = null, status = 'all', limit = 100} = {}) {
  const where = []; const params = [];
  if (competition) { where.push('c.id = ?'); params.push(lookupCompetitionId(competition)); }
  if (season) {
    const labels = seasonFilterCandidates(season, competition);
    where.push(`fpr.season_label IN (${labels.map(() => '?').join(', ')})`);
    params.push(...labels);
  }
  if (runId) { where.push('fpr.id = ?'); params.push(runId); }
  if (status === 'settled') where.push('fp.actual_json IS NOT NULL');
  if (status === 'unsettled') where.push('fp.actual_json IS NULL');
  const limitValue = Math.max(1, Math.min(2000, Number(limit) || 100));
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db.prepare(runId ? `SELECT fp.id, fp.run_id AS runId, fp.match_id AS matchId, fp.generated_at AS generatedAt,
      fp.cutoff_at AS cutoffAt, fp.forecast_json AS forecastJson, fp.actual_json AS actualJson,
      fpr.model_name AS modelName, fpr.model_version AS modelVersion, fpr.season_label AS season,
      c.name AS competition, c.kind AS competitionKind, m.match_date AS matchDate, m.kickoff_time AS kickoffTime,
      home.name AS homeTeamName, away.name AS awayTeamName
    FROM football_predictions fp JOIN football_prediction_runs fpr ON fpr.id = fp.run_id
      JOIN football_competitions c ON c.id = fpr.competition_id
      JOIN football_matches m ON m.id = fp.match_id
      JOIN football_teams home ON home.id = m.home_team_id JOIN football_teams away ON away.id = m.away_team_id
    ${whereSql} ORDER BY COALESCE(m.kickoff_time, m.match_date), fp.id LIMIT ?` : `WITH ranked AS (
    SELECT fp.id, fp.run_id AS runId, fp.match_id AS matchId, fp.generated_at AS generatedAt,
      fp.cutoff_at AS cutoffAt, fp.forecast_json AS forecastJson, fp.actual_json AS actualJson,
      fpr.model_name AS modelName, fpr.model_version AS modelVersion, fpr.season_label AS season,
      c.name AS competition, c.kind AS competitionKind, m.match_date AS matchDate, m.kickoff_time AS kickoffTime,
      home.name AS homeTeamName, away.name AS awayTeamName,
      ROW_NUMBER() OVER (PARTITION BY fp.match_id ORDER BY datetime(fp.cutoff_at) DESC, datetime(fp.generated_at) DESC, fp.id DESC) AS rowNumber
    FROM football_predictions fp JOIN football_prediction_runs fpr ON fpr.id = fp.run_id
      JOIN football_competitions c ON c.id = fpr.competition_id
      JOIN football_matches m ON m.id = fp.match_id
      JOIN football_teams home ON home.id = m.home_team_id JOIN football_teams away ON away.id = m.away_team_id
    ${whereSql}
  ) SELECT id, runId, matchId, generatedAt, cutoffAt, forecastJson, actualJson, modelName, modelVersion,
      season, competition, competitionKind, matchDate, kickoffTime, homeTeamName, awayTeamName
    FROM ranked WHERE rowNumber = 1 ORDER BY COALESCE(kickoffTime, matchDate), id LIMIT ?`).all(...params, limitValue);
  return {
    competition: competition || rows[0]?.competition || null,
    season: season || rows[0]?.season || null,
    predictions: rows.map(row => ({id: row.id, runId: row.runId, matchId: row.matchId, generatedAt: row.generatedAt,
      cutoffAt: row.cutoffAt, competitionKind: row.competitionKind, model: {name: row.modelName, version: row.modelVersion},
      fixture: {scheduledAt: row.kickoffTime || row.matchDate, homeTeamName: row.homeTeamName, awayTeamName: row.awayTeamName},
      forecast: parseJson(row.forecastJson, {}), actual: parseJson(row.actualJson, null)})),
  };
}

module.exports = {MODEL_NAME, MODEL_VERSION, LINE_DISTRIBUTIONS, poisson, marketProbabilities, goalLineProbabilities,
  overUnderFromPmf, negativeBinomialPmf, loadMatches, availabilitySummary, forecastFootballMatch,
  selectExclusiveFootballRecommendations, footballProbabilityCalibration,
  generateFootballPredictions, settleFootballPredictions, evaluateFootballPredictions, listFootballPredictions};
