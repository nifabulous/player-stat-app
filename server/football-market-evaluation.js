'use strict';

const {optionalColumns} = require('./football-team-stats');
const {goalKickCompetitionSupported} = require('./football-goal-kicks');

const FAMILY_ALIASES = Object.freeze({
  '1x2': 'result', result: 'result', btts: 'btts',
  total_goals: 'total_goals', total25: 'total_goals', ou25: 'total_goals',
  home_goals_total: 'home_goals_total', away_goals_total: 'away_goals_total',
  corners_total: 'corners_total', home_corners_total: 'home_corners_total', away_corners_total: 'away_corners_total',
  cards_total: 'cards_total', home_cards_total: 'home_cards_total', away_cards_total: 'away_cards_total',
  goal_kicks_total: 'goal_kicks_total', home_goal_kicks_total: 'home_goal_kicks_total', away_goal_kicks_total: 'away_goal_kicks_total',
});
const SUPPORTED_FAMILIES = Object.freeze([...new Set(Object.values(FAMILY_ALIASES))]);

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function familyFor(quote) {
  return FAMILY_ALIASES[String(quote?.market || '').toLowerCase()] || null;
}

function selectionFor(value) {
  const text = String(value || '').trim().toLowerCase();
  if (text === 'yes' || text === 'gg' || text.includes('btts yes')) return 'yes';
  if (text === 'no' || text === 'ng' || text.includes('btts no')) return 'no';
  if (/^\d+\+$/.test(text)) return 'over';
  if (text.includes('over') || /^o(?:\s|\d)/.test(text)) return 'over';
  if (text.includes('under') || /^u(?:\s|\d)/.test(text)) return 'under';
  if (text === 'home' || text === '1') return 'home';
  if (text === 'draw' || text === 'x') return 'draw';
  if (text === 'away' || text === '2') return 'away';
  return null;
}

function effectiveLineForQuote(quote) {
  const text = String(quote?.selection || '').trim();
  const plus = text.match(/^(\d+)\+$/);
  if (plus) return Number(plus[1]) - 0.5;
  return finite(quote?.line);
}

function emptyFamily() {
  return {quoted: 0, settled: 0, skipped: 0, wins: 0, losses: 0, pushes: 0, hitRate: null, profit: 0, roi: null,
    clv: {count: 0, average: null}};
}

function statsForMatch(db, matchId) {
  // goal_kicks exists only after the platform workstream applies the football migration draft.
  const goalKicks = optionalColumns(db).includes('goal_kicks') ? ', goal_kicks AS goalKicks' : '';
  const rows = db.prepare(`SELECT team_id AS teamId, source, shots, shots_on_target AS shotsOnTarget,
      corners, fouls, yellow_cards AS yellowCards, red_cards AS redCards, xg${goalKicks}
    FROM football_match_team_stats
    WHERE match_id = ?
    ORDER BY CASE source
      WHEN 'flashscore' THEN 0
      WHEN 'football-data.co.uk' THEN 1
      WHEN 'fbref' THEN 2
      ELSE 3
    END, source, team_id`).all(matchId);
  const byTeam = new Map();
  for (const row of rows) {
    const existing = byTeam.get(row.teamId) || {teamId: row.teamId, shots: null, shotsOnTarget: null, corners: null, fouls: null, yellowCards: null, redCards: null, xg: null, goalKicks: null};
    for (const key of ['shots', 'shotsOnTarget', 'corners', 'fouls', 'yellowCards', 'redCards', 'xg', 'goalKicks']) {
      if (existing[key] === null && row[key] !== null && row[key] !== undefined) existing[key] = row[key];
    }
    byTeam.set(row.teamId, existing);
  }
  return byTeam;
}

// The settled count for an over/under family, or why it is unknown. A missing count is never read as zero.
function actualValueFor({family, match, stats}) {
  const homeScore = finite(match.homeScore);
  const awayScore = finite(match.awayScore);
  if (homeScore === null || awayScore === null) return {skip: 'unsettled-match'};
  if (family === 'total_goals') return {value: homeScore + awayScore};
  if (family === 'home_goals_total') return {value: homeScore};
  if (family === 'away_goals_total') return {value: awayScore};
  const homeStats = stats.get(match.homeTeamId);
  const awayStats = stats.get(match.awayTeamId);
  if (!homeStats || !awayStats) return {skip: 'missing-team-stats'};
  const cards = row => finite(row.yellowCards) === null || finite(row.redCards) === null ? null : finite(row.yellowCards) + finite(row.redCards);
  const corners = row => finite(row.corners);
  let actualValue = null;
  if (family === 'corners_total') {
    const home = corners(homeStats); const away = corners(awayStats);
    actualValue = home === null || away === null ? null : home + away;
  } else if (family === 'home_corners_total') actualValue = corners(homeStats);
  else if (family === 'away_corners_total') actualValue = corners(awayStats);
  else if (family === 'cards_total') {
    const home = cards(homeStats); const away = cards(awayStats);
    actualValue = home === null || away === null ? null : home + away;
  } else if (family === 'home_cards_total') actualValue = cards(homeStats);
  else if (family === 'away_cards_total') actualValue = cards(awayStats);
  else if (family.endsWith('goal_kicks_total')) {
    // See goalKickCompetitionSupported for which competitions are settled.
    if (!goalKickCompetitionSupported(match.competitionKind)) return {skip: 'regulation-time-unverified'};
    const home = finite(homeStats.goalKicks); const away = finite(awayStats.goalKicks);
    if (family === 'goal_kicks_total') actualValue = home === null || away === null ? null : home + away;
    else actualValue = family === 'home_goal_kicks_total' ? home : away;
  }
  if (actualValue === null) return {skip: 'missing-team-stats'};
  return {value: actualValue};
}

function actualOutcome({family, selection, line, match, stats}) {
  const homeScore = finite(match.homeScore);
  const awayScore = finite(match.awayScore);
  if (homeScore === null || awayScore === null) return {skip: 'unsettled-match'};
  if (family === 'result') {
    const actual = homeScore > awayScore ? 'home' : homeScore < awayScore ? 'away' : 'draw';
    return {win: selection === actual};
  }
  if (family === 'btts') {
    return {win: selection === (homeScore > 0 && awayScore > 0 ? 'yes' : 'no')};
  }
  const threshold = finite(line);
  if (threshold === null) return {skip: 'missing-line'};
  const actual = actualValueFor({family, match, stats});
  if (actual.skip) return actual;
  if (selection !== 'over' && selection !== 'under') return {skip: 'unsupported-selection'};
  if (actual.value === threshold) return {push: true};
  return {win: selection === 'over' ? actual.value > threshold : actual.value < threshold};
}

function listEvaluationQuotes(db, {competition = null, season = null, from = null, to = null} = {}) {
  const where = ['q.captured_at IS NOT NULL', 'm.kickoff_time IS NOT NULL', 'q.captured_at <= m.kickoff_time'];
  const params = [];
  if (competition) { where.push('c.name = ?'); params.push(competition); }
  if (season) { where.push('s.label = ?'); params.push(season); }
  if (from) { where.push('m.kickoff_time >= ?'); params.push(from); }
  if (to) { where.push('m.kickoff_time < ?'); params.push(to); }
  return db.prepare(`SELECT q.id, q.match_id AS matchId, q.market, q.line, q.selection, q.odds, q.bookmaker,
      q.captured_at AS capturedAt, m.kickoff_time AS kickoffTime, m.home_score AS homeScore, m.away_score AS awayScore,
      m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId, m.status, s.label AS season, c.name AS competition, c.kind AS competitionKind
    FROM football_market_quotes q JOIN football_matches m ON m.id = q.match_id
      JOIN football_seasons s ON s.id = m.season_id JOIN football_competitions c ON c.id = s.competition_id
    WHERE ${where.join(' AND ')} ORDER BY q.match_id, q.market, q.line, q.selection, q.captured_at, q.id`).all(...params);
}

function evaluateFootballMarketQuotes(db, {competition = null, season = null, from = null, to = null, market = null, minEdge = 0.05, minProbability = 0.55} = {}) {
  const quotes = listEvaluationQuotes(db, {competition, season, from, to});
  const latest = new Map();
  const history = new Map();
  for (const quote of quotes) {
    const family = familyFor(quote); if (!family) continue;
    const effectiveLine = effectiveLineForQuote(quote);
    const key = [quote.matchId, family, effectiveLine ?? '', selectionFor(quote.selection), quote.bookmaker || ''].join('|');
    const current = history.get(key) || {opening: quote, closing: quote};
    if (quote.capturedAt < current.opening.capturedAt) current.opening = quote;
    if (quote.capturedAt > current.closing.capturedAt) current.closing = quote;
    history.set(key, current);
    latest.set(key, {...quote, effectiveLine});
  }
  const families = {};
  const settledEntries = [];
  let quoted = 0; let settled = 0; let skipped = 0; let wins = 0; let pushes = 0; let profit = 0;
  for (const [key, quote] of latest) {
    const family = familyFor(quote); const selection = selectionFor(quote.selection);
    if (!families[family]) families[family] = emptyFamily();
    const summary = families[family]; summary.quoted += 1; quoted += 1;
    const match = quote;
    const outcome = actualOutcome({family, selection, line: quote.effectiveLine, match, stats: statsForMatch(db, quote.matchId)});
    const prices = history.get(key); const openingOdds = finite(prices?.opening?.odds); const closingOdds = finite(prices?.closing?.odds);
    let clvValue = null;
    if (openingOdds !== null && closingOdds !== null && prices.opening !== prices.closing) {
      clvValue = Number((openingOdds - closingOdds).toFixed(4));
      summary.clv.count += 1; summary.clv.average = Number((((summary.clv.average || 0) * (summary.clv.count - 1) + clvValue) / summary.clv.count).toFixed(4));
    }
    if (outcome.skip) { summary.skipped += 1; skipped += 1; continue; }
    settled += 1; summary.settled += 1;
    settledEntries.push({quote, family, selection, line: quote.effectiveLine, outcome, clv: clvValue});
    if (outcome.push) { pushes += 1; summary.pushes += 1; continue; }
    if (outcome.win) { wins += 1; summary.wins += 1; const odds = finite(quote.odds); if (odds !== null) { profit += odds - 1; summary.profit += odds - 1; } }
    else { summary.losses += 1; profit -= 1; summary.profit -= 1; }
  }
  for (const summary of Object.values(families)) {
    const decisions = summary.wins + summary.losses;
    summary.hitRate = decisions ? Number((summary.wins / decisions).toFixed(4)) : null;
    summary.roi = summary.settled ? Number((summary.profit / summary.settled).toFixed(4)) : null;
    if (summary.clv.count) summary.clv.average = Number(summary.clv.average.toFixed(4));
  }
  const {evaluateModelSelectedQuotes} = require('./football-quote-model');
  const modelBacktest = evaluateModelSelectedQuotes(db, settledEntries, {minEdge, minProbability});
  for (const [family, modelSummary] of Object.entries(modelBacktest.families)) {
    if (families[family]) families[family].modelSelected = modelSummary;
  }
  const outputFamilies = market ? {[market]: families[market] || emptyFamily()} : families;
  const outputModelFamilies = market
    ? (modelBacktest.families[market] ? {[market]: modelBacktest.families[market]} : {})
    : modelBacktest.families;
  return {competition, season, from, to, market: market || null, families: outputFamilies,
    modelSelected: {families: outputModelFamilies, totals: modelBacktest.totals},
    totals: {quoted, settled, skipped, wins, pushes, profit: Number(profit.toFixed(4)), roi: settled ? Number((profit / settled).toFixed(4)) : null}};
}

module.exports = {evaluateFootballMarketQuotes, actualValueFor, statsForMatch, familyFor, selectionFor, SUPPORTED_FAMILIES};
