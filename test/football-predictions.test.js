'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const linking = require('../server/football-linking');
const {
  generateFootballPredictions,
  settleFootballPredictions,
  evaluateFootballPredictions,
  forecastFootballMatch,
  selectExclusiveFootballRecommendations,
  LINE_DISTRIBUTIONS,
} = require('../server/football-predictions');

const NOW = '2026-08-15T12:00:00.000Z';

test('football recommendations keep one mutually exclusive side per market', () => {
  const selected = selectExclusiveFootballRecommendations([
    {market: 'result', selection: 'home', probability: 0.41, odds: 2.8, edge: 0.08, available: true, recommended: true},
    {market: 'result', selection: 'draw', probability: 0.22, odds: 4.8, edge: 0.14, available: true, recommended: true},
    {market: 'result', selection: 'away', probability: 0.37, odds: 3.2, edge: 0.08, available: true, recommended: true},
    {market: 'total25', selection: 'over', probability: 0.62, odds: 1.9, edge: 0.09, available: true, recommended: true},
    {market: 'total25', selection: 'under', probability: 0.38, odds: 2.1, edge: 0.10, available: true, recommended: true},
  ]);
  assert.deepEqual(selected.filter(row => row.market === 'result' && row.recommended).map(row => row.selection), ['draw']);
  assert.deepEqual(selected.filter(row => row.market === 'total25' && row.recommended).map(row => row.selection), ['under']);
  assert.equal(selected.find(row => row.selection === 'home').suppressedReason, 'mutually-exclusive');
});

function importFixture(db) {
  linking.importSourceSeason(db, {
    source: 'transfermarkt', competition: 'Premier League', seasonLabel: '2026/27', matches: [
      {sourceMatchId: 'm1', date: '2026-08-01', kickoffTime: '2026-08-01T12:00:00.000Z', status: 'finished',
        home: {sourceTeamId: 'home', name: 'Home FC', score: 2},
        away: {sourceTeamId: 'away', name: 'Away FC', score: 0}, lines: []},
      {sourceMatchId: 'm2', date: '2026-08-08', kickoffTime: '2026-08-08T12:00:00.000Z', status: 'finished',
        home: {sourceTeamId: 'away', name: 'Away FC', score: 1},
        away: {sourceTeamId: 'home', name: 'Home FC', score: 1}, lines: []},
      {sourceMatchId: 'm3', date: '2026-08-22', kickoffTime: '2026-08-22T12:00:00.000Z', status: 'scheduled',
        home: {sourceTeamId: 'home', name: 'Home FC'},
        away: {sourceTeamId: 'away', name: 'Away FC'}, lines: []},
    ],
  }, {now: () => NOW});
}

test('football match forecast uses only earlier form and exposes result, totals, BTTS, and odds context', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const match = db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId,
      m.away_team_id AS awayTeamId, h.name AS homeTeamName, a.name AS awayTeamName
    FROM football_matches m JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE m.status = 'scheduled' LIMIT 1`).get();
  db.prepare(`INSERT INTO football_match_odds
    (match_id, source, bookmaker, market, snapshot, line, price_home, price_draw, price_away, price_over, price_under)
    VALUES (?, 'fixture-book', 'testbook', '1x2', 'pre_close', NULL, 1.8, 3.7, 4.8, NULL, NULL)`).run(match.id);
  const forecast = forecastFootballMatch(db, match, {cutoffAt: NOW});
  assert.equal(forecast.fixture.homeTeamName, 'Home FC');
  assert.ok(forecast.expectedGoals.home > forecast.expectedGoals.away);
  assert.ok(forecast.probabilities.homeWin > forecast.probabilities.awayWin);
  assert.ok(forecast.probabilities.over25 >= 0 && forecast.probabilities.over25 <= 1);
  assert.ok(forecast.probabilities.bttsYes >= 0 && forecast.probabilities.bttsYes <= 1);
  assert.equal(forecast.marketOdds.result.home, 1.8);
  assert.ok(forecast.recommendations.some(item => item.market === 'result'));
  const unavailableTotal = forecast.recommendations.find(item => item.market === 'total25' && item.selection === 'over');
  assert.equal(unavailableTotal.odds, null);
  assert.equal(unavailableTotal.impliedProbability, null);
  assert.equal(unavailableTotal.available, false);
  db.close();
});

test('football predictions persist, settle finished scores, and evaluate market hits', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const generated = generateFootballPredictions(db, {
    competition: 'Premier League', season: '2026/27', now: NOW, cutoffAt: NOW, idFactory: () => 'football-run-1',
  });
  assert.equal(generated.predictions.length, 1);
  const repeated = generateFootballPredictions(db, {
    competition: 'Premier League', season: '2026/27', now: NOW, cutoffAt: NOW, idFactory: () => 'different-id',
  });
  assert.equal(repeated.skippedExisting, true);
  assert.equal(repeated.run.id, generated.run.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_prediction_runs').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_predictions').get().n, 1);
  const matchId = generated.predictions[0].matchId;
  db.prepare("UPDATE football_matches SET status = 'finished', home_score = 2, away_score = 0 WHERE id = ?").run(matchId);
  const settled = settleFootballPredictions(db, {now: '2026-08-23T12:00:00.000Z'});
  assert.equal(settled.settled, 1);
  const evaluation = evaluateFootballPredictions(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(evaluation.totals.predictions, 1);
  assert.equal(evaluation.totals.settled, 1);
  assert.equal(evaluation.markets.result.hits, 1);
  assert.equal(evaluation.markets.result.hitRate, 1);
  assert.equal(evaluation.calibration.resultHome.count, 1);
  assert.equal(evaluation.calibration.resultHome.ready, false);
  assert.equal(evaluation.calibration.thresholdReadiness.totalOver25.minSamples, 50);
  db.close();
});

test('football forecast exposes a longer-history blend and bounds extreme expected goals', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const match = db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId,
      m.away_team_id AS awayTeamId, h.name AS homeTeamName, a.name AS awayTeamName
    FROM football_matches m JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE m.status = 'scheduled' LIMIT 1`).get();
  const forecast = forecastFootballMatch(db, match, {cutoffAt: NOW, window: 8});
  assert.equal(forecast.model.version, '2.0');
  assert.equal(forecast.model.rho, -0.1);
  assert.equal(forecast.features.longWindow, 24);
  assert.ok(forecast.expectedGoals.home >= 0.15 && forecast.expectedGoals.home <= 4.5);
  assert.ok(forecast.expectedGoals.away >= 0.15 && forecast.expectedGoals.away <= 4.5);
  db.close();
});

test('football forecast carries point-in-time availability context without treating missing status as unavailable', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const match = db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId,
      m.away_team_id AS awayTeamId, h.name AS homeTeamName, a.name AS awayTeamName
    FROM football_matches m JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE m.status = 'scheduled' LIMIT 1`).get();
  const forecast = forecastFootballMatch(db, {...match, season: '2026/27'}, {cutoffAt: NOW});
  assert.equal(forecast.features.availability.home.source, null);
  assert.equal(forecast.features.availability.home.players, 0);
  assert.equal(forecast.features.availability.home.status, 'unknown');
  assert.equal(forecast.features.availability.away.status, 'unknown');
  db.close();
});

test('football forecast prefers fresh SportyBet odds over a newer Stake snapshot', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const match = db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId,
      m.away_team_id AS awayTeamId, h.name AS homeTeamName, a.name AS awayTeamName
    FROM football_matches m JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE m.status = 'scheduled' LIMIT 1`).get();
  db.prepare(`INSERT INTO football_match_odds
    (match_id, source, bookmaker, market, snapshot, line, price_home, price_draw, price_away, captured_at)
    VALUES (?, 'sportybet-import', 'sportybet', '1x2', 'pre_close', NULL, 1.65, 3.9, 5.2, '2026-08-15T10:00:00.000Z')`).run(match.id);
  db.prepare(`INSERT INTO football_match_odds
    (match_id, source, bookmaker, market, snapshot, line, price_home, price_draw, price_away, captured_at)
    VALUES (?, 'stake-sportsbook', 'stake', '1x2', 'pre_close', NULL, 1.8, 3.7, 4.8, '2026-08-15T11:00:00.000Z')`).run(match.id);
  const forecast = forecastFootballMatch(db, match, {cutoffAt: NOW});
  assert.equal(forecast.marketOdds.source, 'sportybet-import');
  assert.equal(forecast.marketOdds.bookmaker, 'sportybet');
  assert.equal(forecast.marketOdds.result.home, 1.65);
  db.close();
});

test('football evaluation deduplicates repeated runs per match and filters season without competition', () => {
  const db = openDb(':memory:');
  importFixture(db);
  let counter = 0;
  generateFootballPredictions(db, {
    competition: 'Premier League', season: '2026/27', now: '2026-08-15T11:00:00.000Z',
    cutoffAt: '2026-08-15T11:00:00.000Z', idFactory: () => `fp-a-${++counter}`,
  });
  const latest = generateFootballPredictions(db, {
    competition: 'Premier League', season: '2026/27', now: '2026-08-15T11:45:00.000Z',
    cutoffAt: '2026-08-15T11:45:00.000Z', idFactory: () => `fp-b-${++counter}`,
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_predictions').get().n, 2);
  const matchId = latest.predictions[0].matchId;
  db.prepare("UPDATE football_matches SET status = 'finished', home_score = 2, away_score = 0 WHERE id = ?").run(matchId);
  settleFootballPredictions(db, {now: '2026-08-23T12:00:00.000Z'});
  const seasonEval = evaluateFootballPredictions(db, {season: '2026/27'});
  assert.equal(seasonEval.totals.predictions, 1);
  assert.equal(seasonEval.totals.settled, 1);
  assert.equal(seasonEval.calibration.resultHome.count, 1);
  const otherSeason = evaluateFootballPredictions(db, {season: '2024/25'});
  assert.equal(otherSeason.totals.predictions, 0);
  db.close();
});

test('football forecast rejects stale match odds older than 36 hours from triggering recommendations', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const match = db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId,
      m.away_team_id AS awayTeamId, h.name AS homeTeamName, a.name AS awayTeamName
    FROM football_matches m JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE m.status = 'scheduled' LIMIT 1`).get();
  db.prepare(`INSERT INTO football_match_odds
    (match_id, source, bookmaker, market, snapshot, line, price_home, price_draw, price_away, captured_at)
    VALUES (?, 'sportybet-import', 'sportybet', '1x2', 'pre_close', NULL, 4.5, 4.0, 4.5, '2026-08-10T10:00:00.000Z')`).run(match.id);
  const forecast = forecastFootballMatch(db, match, {cutoffAt: NOW});
  assert.equal(forecast.marketOdds.stale, true);
  assert.equal(forecast.recommendations.some(item => item.recommended), false);
  db.close();
});

test('football v2.0 uses Dixon-Coles draw correlation, xG from team stats, and projects corners/cards', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const finished = db.prepare(`SELECT id, home_team_id AS homeTeamId, away_team_id AS awayTeamId
    FROM football_matches WHERE status = 'finished' ORDER BY match_date`).all();
  const insertStats = db.prepare(`INSERT INTO football_match_team_stats
    (match_id, team_id, source, shots, shots_on_target, corners, fouls, yellow_cards, red_cards, xg)
    VALUES (?, ?, 'flashscore', 12, 5, ?, 10, ?, 0, ?)`);
  for (const row of finished) {
    insertStats.run(row.id, row.homeTeamId, 7, 2, 1.9);
    insertStats.run(row.id, row.awayTeamId, 4, 3, 0.8);
  }
  const match = db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId,
      m.away_team_id AS awayTeamId, h.name AS homeTeamName, a.name AS awayTeamName
    FROM football_matches m JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE m.status = 'scheduled' LIMIT 1`).get();
  const forecast = forecastFootballMatch(db, match, {cutoffAt: NOW});
  assert.equal(forecast.model.xgUsed, true);
  assert.ok(forecast.expectedCorners.total > 5);
  assert.ok(forecast.expectedCards.total > 2);
  // The forecast keeps what it needs to price any line later: the count distributions and the goal kick forecast.
  assert.deepEqual(forecast.lineDistributions, LINE_DISTRIBUTIONS);
  assert.deepEqual({available: forecast.goalKicks.available, reason: forecast.goalKicks.reason},
    // The fixture has no goal kick counts, so the competition sample is too small.
    {available: false, reason: 'competition-sample'});
  db.close();
});

test('UEFA cup forecast blends domestic league form and discounts July-August qualifiers', () => {
  const db = openDb(':memory:');
  importFixture(db);
  // Seed a UEFA Champions League season where the domestic home powerhouse ('Home FC') faces a qualifier minnow ('ft-minnow').
  db.prepare("INSERT INTO football_competitions (id, name, country, kind) VALUES ('uefa-champions-league', 'UEFA Champions League', NULL, 'cup')").run();
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000020, 'uefa-champions-league', '2026/27', 'split')").run();
  db.prepare("INSERT INTO football_teams (id, name, country) VALUES ('ft-minnow', 'Qualifier Minnow', NULL), ('ft-minnow-opp', 'Early Round Club', NULL)").run();
  const north = db.prepare("SELECT id FROM football_teams WHERE name = 'Home FC'").get().id;
  const south = db.prepare("SELECT id FROM football_teams WHERE name = 'Away FC'").get().id;
  const insMatch = db.prepare(`INSERT INTO football_matches
    (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, neutral_venue, status, home_score, away_score, score_source, lines_source)
    VALUES (?, 1000020, ?, ?, ?, ?, 0, ?, ?, ?, 'flashscore', 'flashscore')`);
  // Summer qualifying blowouts for ft-minnow (Jul/Aug), followed by modest Sep+ cup game against North/South
  insMatch.run('ucl-q1', '2026-07-15', '2026-07-15T18:00:00.000Z', 'ft-minnow', 'ft-minnow-opp', 'finished', 5, 0);
  insMatch.run('ucl-q2', '2026-08-05', '2026-08-05T18:00:00.000Z', 'ft-minnow-opp', 'ft-minnow', 'finished', 0, 4);
  insMatch.run('ucl-lp1', '2026-09-16', '2026-09-16T19:00:00.000Z', south, 'ft-minnow', 'finished', 2, 0);
  insMatch.run('ucl-sched', '2026-10-01', '2026-10-01T19:00:00.000Z', north, 'ft-minnow', 'scheduled', null, null);

  const generated = generateFootballPredictions(db, {
    competition: 'UEFA Champions League', season: '2026/27',
    now: '2026-09-25T12:00:00.000Z', cutoffAt: '2026-09-25T12:00:00.000Z',
    from: '2026-09-25T12:00:00.000Z', to: '2026-10-05T00:00:00.000Z', horizon: 10,
  });
  assert.equal(generated.predictions.length, 1);
  const forecast = generated.predictions[0].forecast;
  // North FC should pull domestic league form (features.home.matches > 0 despite zero prior UCL matches) and clearly lead ft-minnow
  assert.ok(forecast.features.home.matches > 0);
  assert.ok(forecast.probabilities.homeWin > forecast.probabilities.awayWin);
  db.close();
});
