'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb, replaceHistoricalDataset} = require('../server/db');
const {generatePredictions, listPredictions, listDailySlate, listPlayerPredictionHistory, settlePredictions, evaluatePredictions, putAvailabilityEvidence} = require('../server/predictions');
const {previewSlateForecasts} = require('../server/prediction-queries');
const {importMarketLines} = require('../server/market-lines');
const {metricForecast, zeroHeavyRecentLog} = require('../server/prediction-generation');

function predictionFixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('pred-home', 'basketball', 'NBA', 'Prediction Home', 1),
      ('pred-away', 'basketball', 'NBA', 'Prediction Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('pred-player-1', 'basketball', 'Forecast Player', NULL, '2026-11-24T08:00:00.000Z'),
      ('pred-player-2', 'basketball', 'Other Player', NULL, '2026-11-24T08:00:00.000Z');
  `);
  const insertGame = db.prepare(`INSERT INTO games
    (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', '2026/27', ?, ?, 'pred-home', 'pred-away', ?, ?, 'fixture-provider', ?)`);
  const insertLine = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES (?, ?, ?, 'fixture-provider', 1, 'PG', ?, ?, ?, 7.5, NULL, ?)`);
  for (let i = 1; i <= 3; i++) {
    const date = `2026-11-${String(20 + i).padStart(2, '0')}T10:00:00.000Z`;
    insertGame.run(`pred-final-${i}`, date, 'final', 110 + i, 100, date);
    insertLine.run(`pred-final-${i}`, 'pred-player-1', 'pred-home', 28 + i, 20 + i, JSON.stringify({gp: 1, min: 28 + i, fga: 12, fgm: 7, tpa: 5, tpm: 2, fta: 4, ftm: 4, reb: 5 + i, ast: 6, stl: 1, blk: 0, tov: 2}), date);
    insertLine.run(`pred-final-${i}`, 'pred-player-2', 'pred-away', 24, 12, JSON.stringify({gp: 1, min: 24, fga: 10, fgm: 4, tpa: 3, tpm: 1, fta: 2, ftm: 2, reb: 4, ast: 3, stl: 1, blk: 0, tov: 1}), date);
  }
  insertGame.run('pred-upcoming-1', '2026-11-25T10:00:00.000Z', 'scheduled', null, null, '2026-11-24T09:00:00.000Z');
  insertGame.run('pred-upcoming-2', '2026-11-27T10:00:00.000Z', 'scheduled', null, null, '2026-11-24T09:00:00.000Z');
}

test('classifies a recent zero or DNP-heavy participation log', () => {
  const blocked = zeroHeavyRecentLog([
    {played: 1, minutes: 30},
    {played: 0, minutes: 0},
    {played: 0, minutes: 0},
    {played: 1, minutes: 28},
    {played: 1, minutes: 26},
  ]);
  assert.equal(blocked.zeroHeavy, true);
  assert.equal(blocked.nonPlayed, 2);
  const clean = zeroHeavyRecentLog([
    {played: 1, minutes: 30},
    {played: 1, minutes: 29},
    {played: 1, minutes: 28},
    {played: 1, minutes: 26},
    {played: 1, minutes: 24},
  ]);
  assert.equal(clean.zeroHeavy, false);
});

test('blocks recommendations when no fresh market line is attached', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1,
    now: '2026-11-24T09:00:00.000Z', marketSelection: {minEdge: -1, minExpectedValue: -1, minProbability: 0},
  });
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.marketCoverage.status, 'unavailable');
  assert.equal(forecast.featureSnapshot.recommendationGuard.reason, 'market-unavailable');
  assert.deepEqual(forecast.recommendedMarkets, []);
  db.close();
});

test('generates versioned rolling-form forecasts with immutable features and ranges', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const result = generatePredictions(db, {
    sport: 'basketball',
    season: '2026/27',
    horizon: 2,
    model: 'rolling-form',
    now: '2026-11-24T09:00:00.000Z',
  });
  assert.equal(result.run.status, 'succeeded');
  assert.equal(result.run.modelName, 'rolling-form');
  assert.equal(result.run.modelVersion, '7');
  assert.equal(result.predictions.length, 4);
  const forecast = result.predictions.find(row => row.playerId === 'pred-player-1' && row.gameId === 'pred-upcoming-1');
  assert.ok(forecast);
  assert.equal(forecast.featureSnapshot.cutoffAt, '2026-11-24T09:00:00.000Z');
  assert.equal(forecast.featureSnapshot.recentGames, 3);
  assert.ok(forecast.minutes.lower <= forecast.minutes.estimate);
  assert.ok(forecast.minutes.estimate <= forecast.minutes.upper);
  assert.ok(forecast.production.points.estimate > 0);
  assert.ok(forecast.production.pra.estimate >= forecast.production.points.estimate);
  assert.ok(forecast.production.pointsAssists.estimate >= forecast.production.points.estimate);
  assert.ok(forecast.probabilities.pointsOver10 >= 0 && forecast.probabilities.pointsOver10 <= 1);
  assert.notEqual(forecast.probabilities.confidence, 0.55, 'unknown availability must not be the whole confidence score');
  assert.ok(forecast.featureSnapshot.teamContext.team.attackRank >= 1);
  assert.ok(forecast.featureSnapshot.teamContext.opponent.defenseRank >= 1);
  assert.match(forecast.featureSnapshot.teamContext.source, /possession/i);
  assert.ok(forecast.featureSnapshot.teamContext.team.possessionsPerGame > 0);
  assert.ok(forecast.featureSnapshot.teamContext.team.offensiveRating > 0);
  assert.ok(forecast.featureSnapshot.teamContext.team.trueShooting > 0);
  assert.equal(forecast.featureSnapshot.opponentHistory.games, 3);
  assert.ok(forecast.featureSnapshot.confidenceBreakdown.sampleScore > 0);
  assert.equal(forecast.featureSnapshot.opportunity.homeAway, 'home');
  assert.equal(forecast.featureSnapshot.opportunity.backToBack, false);
  assert.ok(forecast.featureSnapshot.opportunity.daysRest >= 1);
  assert.ok(forecast.featureSnapshot.opportunity.starterRate > 0);
  assert.equal(forecast.actual, null);
  db.close();
});

test('changes the forecast for different opponents and uses player history against the matchup', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('pred-third', 'basketball', 'NBA', 'Prediction Third', 1);
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('pred-third-final', 'basketball', 'NBA', '2026/27', '2026-11-20T11:00:00.000Z', 'final', 'pred-third', 'pred-away', 80, 130, 'fixture-provider', '2026-11-20T11:00:00.000Z');
    UPDATE games SET away_team_id = 'pred-third' WHERE id = 'pred-upcoming-2';
  `);
  const result = generatePredictions(db, {
    sport: 'basketball',
    season: '2026/27',
    horizon: 2,
    now: '2026-11-24T09:00:00.000Z',
  });
  const forecasts = result.predictions
    .filter(row => row.playerId === 'pred-player-1')
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  assert.equal(forecasts.length, 2);
  assert.notEqual(forecasts[0].production.points.estimate, forecasts[1].production.points.estimate);
  assert.equal(forecasts[0].featureSnapshot.opponentHistory.games, 3);
  assert.equal(forecasts[1].featureSnapshot.opponentHistory.games, 0);
  assert.notEqual(
    forecasts[0].featureSnapshot.teamContext.opponent.defenseRank,
    forecasts[1].featureSnapshot.teamContext.opponent.defenseRank,
  );
  db.close();
});

test('selects the next two fixtures per team instead of only two fixtures league-wide', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('pred-third', 'basketball', 'NBA', 'Prediction Third', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('pred-player-3', 'basketball', 'Third Team Player', NULL, '2026-11-24T08:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('pred-third-final', 'basketball', 'NBA', '2026/27', '2026-11-20T10:00:00.000Z', 'final', 'pred-third', 'pred-home', 100, 98, 'fixture-provider', '2026-11-20T10:00:00.000Z');
    INSERT INTO player_game_lines
      (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
      VALUES ('pred-third-final', 'pred-player-3', 'pred-third', 'fixture-provider', 1, 'PF', 30, 18,
        '{"gp":1,"min":30,"fga":12,"fgm":6,"tpa":4,"tpm":2,"fta":3,"ftm":3,"reb":7,"ast":4,"stl":1,"blk":0,"tov":2}',
        7.5, NULL, '2026-11-20T10:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('pred-upcoming-3', 'basketball', 'NBA', '2026/27', '2026-11-28T10:00:00.000Z', 'scheduled', 'pred-third', 'pred-away', NULL, NULL, 'fixture-provider', '2026-11-24T09:00:00.000Z');
  `);
  const result = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 2, now: '2026-11-24T09:00:00.000Z'});
  assert.ok(result.predictions.some(row => row.gameId === 'pred-upcoming-3' && row.playerId === 'pred-player-3'));
  db.close();
});

test('target-date prediction runs include every fixture on that date', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.exec(`
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('pred-target-same-day', 'basketball', 'NBA', '2026/27', '2026-11-27T11:00:00.000Z', 'scheduled', 'pred-home', 'pred-away', NULL, NULL, 'fixture-provider', '2026-11-24T09:00:00.000Z');
  `);
  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1,
    targetDate: '2026-11-27', now: '2026-11-24T09:00:00.000Z',
  });
  assert.deepEqual([...new Set(result.predictions.map(row => row.gameId))].sort(), ['pred-target-same-day', 'pred-upcoming-2']);
  db.close();
});

test('target-date prediction runs use the configured local-day boundary', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.exec(`
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES
        ('pred-local-day', 'basketball', 'NBA', '2026/27', '2026-11-28T23:00:00.000Z', 'scheduled', 'pred-home', 'pred-away', NULL, NULL, 'fixture-provider', '2026-11-24T09:00:00.000Z'),
        ('pred-next-local-day', 'basketball', 'NBA', '2026/27', '2026-11-29T23:00:00.000Z', 'scheduled', 'pred-home', 'pred-away', NULL, NULL, 'fixture-provider', '2026-11-24T09:00:00.000Z');
  `);
  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1,
    targetDate: '2026-11-29', timeZone: 'Africa/Lagos', now: '2026-11-24T09:00:00.000Z',
  });
  assert.deepEqual([...new Set(result.predictions.map(row => row.gameId))], ['pred-local-day']);
  db.close();
});

test('daily slate includes a Match Center fixture even when no player forecast exists', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.exec(`
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('pred-empty-slate', 'basketball', 'NBA', '2026/27', '2026-11-26T11:00:00.000Z', 'scheduled', 'pred-home', 'pred-away', NULL, NULL, 'fixture-provider', '2026-11-24T09:00:00.000Z');
  `);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const slate = listDailySlate(db, {sport: 'basketball', season: '2026/27', date: '2026-11-26'});
  assert.equal(slate.games.length, 1);
  assert.equal(slate.games[0].gameId, 'pred-empty-slate');
  assert.equal(slate.games[0].forecastCount, 0);
  assert.equal(slate.games[0].predictionAvailable, false);
  assert.equal(slate.games[0].coverageReason, 'no-eligible-player-history');
  assert.equal(slate.totals.fixtures, 1);
  assert.equal(slate.totals.gamesWithForecasts, 0);
  assert.equal(slate.totals.gamesWithoutForecasts, 1);
  assert.equal(slate.totals.coverage, 0);
  db.close();
});

test('daily slate keeps postponed fixtures with an excluded-status coverage reason', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.exec(`
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('pred-postponed-slate', 'basketball', 'NBA', '2026/27', '2026-11-26T12:00:00.000Z', 'postponed', 'pred-home', 'pred-away', NULL, NULL, 'fixture-provider', '2026-11-24T09:00:00.000Z');
  `);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const slate = listDailySlate(db, {sport: 'basketball', season: '2026/27', date: '2026-11-26'});
  assert.equal(slate.games.length, 1);
  const postponed = slate.games.find(game => game.gameId === 'pred-postponed-slate');
  assert.equal(postponed.predictionAvailable, false);
  assert.equal(postponed.coverageReason, 'excluded-status');
  assert.equal(slate.totals.fixtures, 1);
  assert.equal(slate.totals.gamesWithoutForecasts, 1);
  db.close();
});

test('lists the forecast team and opponent before the upcoming game has player lines', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const listed = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 10});
  const forecast = listed.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.playerName, 'Forecast Player');
  assert.deepEqual(forecast.team, {id: 'pred-home', name: 'Prediction Home'});
  assert.deepEqual(forecast.opponent, {id: 'pred-away', name: 'Prediction Away'});
  db.close();
});

test('joins only pre-cutoff player markets and calculates model edge', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  importMarketLines(db, {
    provider: 'fixture-book', capturedAt: '2026-11-24T08:30:00.000Z', now: '2026-11-24T08:31:00.000Z',
    rows: [{gameId: 'pred-upcoming-1', playerId: 'pred-player-1', market: 'points', line: 15.5, overOdds: 1.91, underOdds: 1.77}],
  });
  importMarketLines(db, {
    provider: 'fixture-book', capturedAt: '2026-11-24T10:00:00.000Z', now: '2026-11-24T10:01:00.000Z',
    rows: [{gameId: 'pred-upcoming-1', playerId: 'pred-player-1', market: 'points', line: 16.5, overOdds: 1.91, underOdds: 1.77}],
  });
  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z',
    marketSelection: {minEdge: -1, minExpectedValue: -1, minProbability: 0},
  });
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.markets.points.line, 15.5);
  assert.equal(forecast.featureSnapshot.markets.points.over.stale, false);
  assert.deepEqual(forecast.featureSnapshot.marketCoverage, {
    status: 'available', lines: 1, freshLines: 1, staleLines: 0, markets: 1, recommendations: 2,
  });
  assert.notEqual(forecast.featureSnapshot.markets.points.over.edge, null);
  assert.ok(Array.isArray(forecast.recommendedMarkets));
  assert.ok(forecast.recommendedMarkets.some(selection => selection.market === 'points'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prediction_selections WHERE prediction_id = ?').get(forecast.id).n, 2);
  db.close();
});

test('keeps an out-player forecast for analysis but blocks market recommendations', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  importMarketLines(db, {
    provider: 'fixture-book', capturedAt: '2026-11-24T08:30:00.000Z', now: '2026-11-24T08:31:00.000Z',
    rows: [{gameId: 'pred-upcoming-1', playerId: 'pred-player-1', market: 'points', line: 15.5, overOdds: 1.5, underOdds: 2.5}],
  });
  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1', playerId: 'pred-player-1', status: 'out', expectedRole: null,
    starterStatus: 'not_expected', source: 'fixture-injury', observedAt: '2026-11-24T08:00:00.000Z', confidence: 1,
  });
  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z',
    marketSelection: {minEdge: -1, minExpectedValue: -1, minProbability: 0},
  });
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.ok(forecast);
  assert.equal(forecast.featureSnapshot.recommendationGuard.allowed, false);
  assert.equal(forecast.featureSnapshot.recommendationGuard.reason, 'explicit-out');
  assert.deepEqual(forecast.recommendedMarkets, []);
  assert.equal(forecast.probabilities.playProbability, 0);
  db.close();
});

test('blocks questionable-player recommendations when play probability is below the betting threshold', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  importMarketLines(db, {
    provider: 'fixture-book', capturedAt: '2026-11-24T08:30:00.000Z', now: '2026-11-24T08:31:00.000Z',
    rows: [{gameId: 'pred-upcoming-1', playerId: 'pred-player-1', market: 'points', line: 15.5, overOdds: 1.5, underOdds: 2.5}],
  });
  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1', playerId: 'pred-player-1', status: 'questionable', expectedRole: null,
    starterStatus: 'projected', source: 'fixture-injury', observedAt: '2026-11-24T08:00:00.000Z', confidence: 0.9,
  });
  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z',
    marketSelection: {minEdge: -1, minExpectedValue: -1, minProbability: 0},
  });
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.recommendationGuard.allowed, false);
  assert.equal(forecast.featureSnapshot.recommendationGuard.reason, 'low-play-probability');
  assert.equal(forecast.probabilities.playProbability, 0.8);
  db.close();
});

test('widens sparse personal-foul forecasts instead of presenting false precision', () => {
  const forecast = metricForecast(2, [1], 2, 'poisson', null, {minimumDeviation: 1.5});
  assert.ok(forecast);
  assert.equal(forecast.deviation, 1.5);
  assert.equal(forecast.lower, 0.13);
  assert.equal(forecast.upper, 3.88);
});

test('uses a strict 16-plus cutoff for the integer points plus assists over-15 probability', () => {
  const forecast = metricForecast(15, [15], 15, 'normal', null, {probabilityThreshold: 16});
  assert.equal(forecast.probabilityThreshold, 16);
  assert.ok(forecast.probabilityPush > 0);
  assert.ok(forecast.probabilityAtLeastThreshold < 0.5);
});

test('joins only pre-cutoff game moneylines into every player feature snapshot', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  importMarketLines(db, {
    provider: 'stake-sportsbook', capturedAt: '2026-11-24T08:30:00.000Z', now: '2026-11-24T08:31:00.000Z',
    rows: [
      {gameId: 'pred-upcoming-1', teamId: 'pred-home', market: 'moneyline', selection: 'home', odds: 1.7},
      {gameId: 'pred-upcoming-1', teamId: 'pred-away', market: 'moneyline', selection: 'away', odds: 2.3},
    ],
  });
  importMarketLines(db, {
    provider: 'stake-sportsbook', capturedAt: '2026-11-24T10:00:00.000Z', now: '2026-11-24T10:01:00.000Z',
    rows: [
      {gameId: 'pred-upcoming-1', teamId: 'pred-home', market: 'moneyline', selection: 'home', odds: 1.5},
      {gameId: 'pred-upcoming-1', teamId: 'pred-away', market: 'moneyline', selection: 'away', odds: 2.8},
    ],
  });
  const result = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.gameMarkets.home.odds, 1.7);
  assert.equal(forecast.featureSnapshot.gameMarkets.away.odds, 2.3);
  db.close();
});

test('flags elevated blowout risk from balanced pregame spreads without distorting minutes', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const baseline = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const basePlayer = baseline.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');

  importMarketLines(db, {
    provider: 'stake-sportsbook', capturedAt: '2026-11-24T08:30:00.000Z', now: '2026-11-24T08:31:00.000Z',
    rows: [
      {gameId: 'pred-upcoming-1', teamId: 'pred-home', market: 'spread', selection: 'home', line: -12.5, odds: 1.86},
      {gameId: 'pred-upcoming-1', teamId: 'pred-away', market: 'spread', selection: 'away', line: 12.5, odds: 1.88},
    ],
  });
  const spreadRun = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const spreadPlayer = spreadRun.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(spreadPlayer.minutes.estimate, basePlayer.minutes.estimate);
  assert.equal(spreadPlayer.featureSnapshot.opportunity.blowoutRisk, 'elevated');
  assert.equal(spreadPlayer.featureSnapshot.opportunity.absSpread, 12.5);
  assert.equal(spreadPlayer.featureSnapshot.gameMarkets.spread.absSpread, 12.5);
  db.close();
});

test('paginates and filters prediction rows at the query boundary', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 2, now: '2026-11-24T09:00:00.000Z'});
  const page = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 1, offset: 1});
  assert.equal(page.predictions.length, 1);
  assert.deepEqual(page.pagination, {limit: 1, offset: 1, total: 4, hasMore: true});
  const dated = listPredictions(db, {sport: 'basketball', season: '2026/27', date: '2026-11-25', limit: 10});
  assert.equal(dated.predictions.length, 2);
  assert.ok(dated.predictions.every(row => row.scheduledAt.startsWith('2026-11-25')));
  db.close();
});

test('supports a compact prediction projection without shipping recent-game snapshots', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const page = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 1, compact: true});
  const prediction = page.predictions[0];
  assert.ok(prediction);
  assert.equal(prediction.featureSnapshot.recent, undefined);
  assert.ok(prediction.featureSnapshot.teamContext.team.attackRank >= 1);
  assert.ok(prediction.featureSnapshot.confidenceBreakdown.sampleScore > 0);
  assert.ok(prediction.featureSnapshot.recommendationGuard);
  assert.ok(Object.prototype.hasOwnProperty.call(prediction.featureSnapshot, 'gameMarkets'));
  assert.ok(Object.prototype.hasOwnProperty.call(prediction.featureSnapshot, 'teamMarkets'));
  assert.ok(prediction.production.points.bands.band80);
  db.close();
});

test('limits incremental prediction runs to affected upcoming games', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 2,
    affectedGameIds: ['pred-upcoming-2'], now: '2026-11-24T09:00:00.000Z',
  });
  assert.ok(result.predictions.length > 0);
  assert.ok(result.predictions.every(row => row.gameId === 'pred-upcoming-2'));
  db.close();
});

test('keeps one forecast when stale roster evidence places a player on both sides', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.prepare(`INSERT INTO games
    (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES ('pred-final-away', 'basketball', 'NBA', '2026/27', '2026-11-22T10:00:00.000Z', 'final', 'pred-away', 'pred-home', 90, 95, 'stale-provider', '2026-11-22T10:00:00.000Z')`).run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('pred-final-away', 'pred-player-1', 'pred-away', 'stale-provider', 0, 'C', 10, 4,
      '{"gp":1,"min":10,"fga":4,"fgm":2,"tpa":1,"tpm":0,"fta":0,"ftm":0,"reb":2,"ast":1,"stl":0,"blk":0,"tov":1}',
      NULL, NULL, '2026-11-22T10:00:00.000Z')`).run();

  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z',
  });
  const forecasts = result.predictions.filter(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecasts.length, 1);
  assert.equal(forecasts[0].team.id, 'pred-home');
  db.close();
});

test('blends a matched prior-season profile while the current sample is small', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  replaceHistoricalDataset(db, {
    sport: 'basketball', source: 'hoopR-nba-stats', competition: 'NBA', season: '2025/26',
    importedAt: '2026-11-26T09:00:00.000Z',
    data: {
      history: {source: 'hoopR-nba-stats', competition: 'NBA', season: '2025/26', players: 1, matches: 2},
      dataset: {
        source: 'hoopR-nba-stats', season: '2025/26',
        teams: [{id: 'prior-home', name: 'Prediction Home'}, {id: 'prior-away', name: 'Prediction Away'}],
        players: [{id: 'prior-player', name: 'Forecast Player', teamId: 'prior-home'}], splits: [],
      },
      matches: [
        {id: 'prior-game-1', date: '2026-01-01T00:00:00.000Z', teams: ['prior-home', 'prior-away'], lines: [
          {playerId: 'prior-player', name: 'Forecast Player', teamId: 'prior-home', points: 30, counts: {min: 30, reb: 10, ast: 6, tpm: 3}},
        ]},
        {id: 'prior-game-2', date: '2026-01-03T00:00:00.000Z', teams: ['prior-home', 'prior-away'], lines: [
          {playerId: 'prior-player', name: 'Forecast Player', teamId: 'prior-home', points: 24, counts: {min: 24, reb: 8, ast: 4, tpm: 2}},
        ]},
      ],
    },
  });

  const result = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z',
  });
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.historicalPrior.season, '2025/26');
  assert.equal(forecast.featureSnapshot.historicalPrior.teamMatched, true);
  assert.ok(forecast.featureSnapshot.historicalPrior.weight > 0);
  db.close();
});

function priorSeasonUnder(db, priorName) {
  replaceHistoricalDataset(db, {
    sport: 'basketball', source: 'hoopR-nba-stats', competition: 'NBA', season: '2025/26', importedAt: '2026-11-26T09:00:00.000Z',
    data: {
      history: {source: 'hoopR-nba-stats', competition: 'NBA', season: '2025/26', players: 1, matches: 1},
      dataset: {source: 'hoopR-nba-stats', season: '2025/26', teams: [{id: 'prior-home', name: 'Prediction Home'}, {id: 'prior-away', name: 'Prediction Away'}],
        players: [{id: 'prior-player', name: priorName, teamId: 'prior-home'}], splits: []},
      matches: [{id: 'prior-game-1', date: '2026-01-01T00:00:00.000Z', teams: ['prior-home', 'prior-away'], lines: [
        {playerId: 'prior-player', name: priorName, teamId: 'prior-home', points: 30, counts: {min: 30, reb: 10, ast: 6, tpm: 3}}]}],
    },
  });
}

test('the prior-season profile is found through a provider alias when last season used another name', () => {
  const {putPlayerAlias} = require('../server/canonical-store');
  const db = openDb(':memory:');
  predictionFixture(db);
  priorSeasonUnder(db, 'Ace Forecast');
  putPlayerAlias(db, {provider: 'espn-schedule', providerPlayerId: '9001', season: '2026/27', canonicalPlayerId: 'pred-player-1',
    providerName: 'Ace Forecast', canonicalTeamId: 'pred-home', resolution: 'reviewed', confidence: 1});
  const result = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.historicalPrior.matched, true);
  db.close();
});

test('the prior-season profile ignores Jr. suffix differences', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  priorSeasonUnder(db, 'Forecast Player Jr.');
  const result = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const forecast = result.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.historicalPrior.matched, true);
  db.close();
});

test('two different prior players matching one current player give no prior rather than a guess', () => {
  const {lookupHistoricalPrior} = require('../server/prediction-history');
  const prior = name => ({name, teamNames: ['other team'], games: 10});
  const priors = {players: new Map([['jalen williams', prior('Jalen Williams')], ['jaylin williams', prior('Jaylin Williams')]])};
  assert.equal(lookupHistoricalPrior(priors, {playerName: 'Jaylin Williams', nameKeys: ['jaylin williams', 'jalen williams'], teamName: 'Thunder'}), null);
  assert.equal(lookupHistoricalPrior(priors, {playerName: 'Jaylin Williams', nameKeys: ['jaylin williams']}).name, 'Jaylin Williams');
});

test('lists a dated daily research slate with matchup context, availability, and settlement counts', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1', playerId: 'pred-player-1', status: 'questionable',
    expectedRole: 'starter', starterStatus: 'projected', source: 'fixture-injury',
    observedAt: '2026-11-24T08:30:00.000Z', confidence: 0.8,
  });
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 2, now: '2026-11-24T09:00:00.000Z'});
  const slate = listDailySlate(db, {sport: 'basketball', season: '2026/27', date: '2026-11-25', limit: 10});
  assert.equal(slate.date, '2026-11-25');
  assert.deepEqual(slate.availableDates, ['2026-11-25', '2026-11-27']);
  assert.equal(slate.games.length, 1);
  const game = slate.games[0];
  assert.deepEqual(game.home, {id: 'pred-home', name: 'Prediction Home', score: null});
  assert.deepEqual(game.away, {id: 'pred-away', name: 'Prediction Away', score: null});
  assert.equal(game.forecastCount, 2);
  assert.equal(game.pendingCount, 2);
  assert.equal(game.settledCount, 0);
  assert.equal(game.injuries, 1);
  assert.ok(game.teamContext.home.attackRank >= 1);
  assert.ok(game.teamContext.away.defenseRank >= 1);
  assert.ok(game.teamProjection);
  assert.equal(game.teamProjection.gameId, game.gameId);
  const forecast = game.forecasts.find(row => row.playerId === 'pred-player-1');
  assert.equal(forecast.playerName, 'Forecast Player');
  assert.equal(forecast.availability.status, 'questionable');
  assert.ok(forecast.production.points.estimate > 0);
  assert.equal(slate.totals.games, 1);
  assert.equal(slate.totals.forecastRows, 2);
  assert.equal(slate.totals.pendingRows, 2);
  const firstDate = listDailySlate(db, {sport: 'basketball', season: '2026/27'});
  assert.equal(firstDate.date, '2026-11-25');
  db.close();
});

test('daily slate uses compact forecasts while preserving display ranges and context', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const slate = listDailySlate(db, {sport: 'basketball', season: '2026/27', date: '2026-11-25'});
  const forecast = slate.games[0].forecasts[0];
  assert.equal(forecast.featureSnapshot, undefined);
  assert.ok(forecast.production.points.bands.band80);
  assert.ok(slate.games[0].teamContext.home.attackRank >= 1 || slate.games[0].teamContext.away.attackRank >= 1);
  assert.ok(forecast.availability);
  db.close();
});

test('slate preview keeps the highest-minute players per team while retaining both sides', () => {
  const forecasts = Array.from({length: 20}, (_, index) => ({
    playerId: `preview-${index}`,
    playerName: `Preview ${index}`,
    team: {id: index < 10 ? 'home' : 'away'},
    minutes: {estimate: index + 1},
    production: {points: {estimate: index + 1}},
  }));
  const preview = previewSlateForecasts(forecasts, 3);
  assert.equal(preview.length, 6);
  assert.deepEqual(preview.filter(row => row.team.id === 'home').map(row => row.playerId), ['preview-9', 'preview-8', 'preview-7']);
  assert.deepEqual(preview.filter(row => row.team.id === 'away').map(row => row.playerId), ['preview-19', 'preview-18', 'preview-17']);
});

test('lists a player prediction history with pending, played, and DNP outcomes plus errors', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const generated = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 2, now: '2026-11-24T09:00:00.000Z'});
  assert.equal(generated.predictions.filter(row => row.playerId === 'pred-player-1').length, 2);
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  const insertLine = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status, not_played_reason)
    VALUES (?, ?, ?, 'fixture-provider', ?, 'PG', ?, ?, ?, NULL, NULL, '2026-11-25T12:00:00.000Z', ?, ?, ?)`);
  insertLine.run('pred-upcoming-1', 'pred-player-1', 'pred-home', 1, 30, 26,
    JSON.stringify({gp: 1, min: 30, fga: 14, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 7, ast: 8, stl: 1, blk: 0, tov: 2}), 1, 'played', null);
  insertLine.run('pred-upcoming-1', 'pred-player-2', 'pred-away', 0, 0, 0,
    JSON.stringify({gp: 0, min: 0, fga: 0, fgm: 0, tpa: 0, tpm: 0, fta: 0, ftm: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0}), 0, 'did-not-play', 'COACH\'S DECISION');
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 2);

  const history = listPlayerPredictionHistory(db, {sport: 'basketball', season: '2026/27', playerId: 'pred-player-1', limit: 10});
  assert.deepEqual(history.player, {id: 'pred-player-1', name: 'Forecast Player'});
  assert.equal(history.rows.length, 2);
  assert.deepEqual(history.totals, {predictions: 2, settled: 1, played: 1, didNotPlay: 0, pending: 1});
  assert.equal(history.summary.metrics.points.count, 1);
  assert.equal(history.rows[0].gameId, 'pred-upcoming-2');
  assert.equal(history.rows[0].actual, null);
  assert.equal(history.rows[0].errors.points, null);
  const played = history.rows[1];
  assert.equal(played.generatedAt, '2026-11-24T09:00:00.000Z');
  assert.equal(played.cutoffAt, '2026-11-24T09:00:00.000Z');
  assert.equal(played.model.name, 'rolling-form');
  assert.equal(played.model.version, '7');
  assert.deepEqual(played.team, {id: 'pred-home', name: 'Prediction Home'});
  assert.deepEqual(played.opponent, {id: 'pred-away', name: 'Prediction Away'});
  assert.deepEqual(played.actual, {played: true, status: 'played', reason: null, minutes: 30, points: 26, rebounds: 7, assists: 8, threes: 3, turnovers: 2, blocks: 0, steals: 1, pointsRebounds: 33, pointsAssists: 34, pra: 41, assistsRebounds: 15, stealsBlocks: 1, firstQuarterPoints: null, personalFouls: null});
  assert.equal(played.errors.points, Math.round((26 - played.forecast.points.estimate) * 100) / 100);
  assert.equal(played.errors.pra, Math.round((41 - played.forecast.pra.estimate) * 100) / 100);

  const dnp = listPlayerPredictionHistory(db, {sport: 'basketball', season: '2026/27', playerId: 'pred-player-2', limit: 10});
  assert.deepEqual(dnp.totals, {predictions: 2, settled: 1, played: 0, didNotPlay: 1, pending: 1});
  assert.equal(dnp.summary.metrics.points.count, 0, 'DNP rows should not contribute to player history errors');
  assert.equal(dnp.rows.find(row => row.gameId === 'pred-upcoming-1').actual.status, 'did-not-play');
  assert.equal(dnp.rows.find(row => row.gameId === 'pred-upcoming-1').errors.points, null);
  db.close();
});

test('summarizes player prediction errors by metric and compares distinct model versions', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const generated = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 2, now: '2026-11-24T09:00:00.000Z'});
  const baseline = generated.predictions.find(row => row.playerId === 'pred-player-1' && row.gameId === 'pred-upcoming-1');
  db.prepare('UPDATE player_predictions SET production_json = ?, minutes_json = ? WHERE id = ?').run(
    JSON.stringify({
      points: {estimate: 20, lower: 15, upper: 25},
      rebounds: {estimate: 6, lower: 4, upper: 8},
      assists: {estimate: 9, lower: 7, upper: 11},
      threes: {estimate: 2, lower: 1, upper: 3},
      pra: {estimate: 35, lower: 30, upper: 42},
    }),
    JSON.stringify({estimate: 30, lower: 24, upper: 36}),
    baseline.id,
  );
  db.prepare(`INSERT INTO prediction_runs
    (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES ('ridge-run', 'basketball', 'NBA', '2026/27', 'ridge', '0.1', 1, '2026-11-24T09:05:00.000Z', '2026-11-24T09:05:00.000Z', 'succeeded', '{}')`).run();
  db.prepare(`INSERT INTO player_predictions
    (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
    VALUES ('ridge-prediction', 'ridge-run', 'pred-upcoming-1', 'pred-player-1', '2026-11-24T09:05:00.000Z', '2026-11-24T09:05:00.000Z', ?, ?, ?, ?)`)
    .run(
      JSON.stringify({teamId: 'pred-home', opponentId: 'pred-away', cutoffAt: '2026-11-24T09:05:00.000Z'}),
      JSON.stringify({estimate: 31, lower: 25, upper: 37}),
      JSON.stringify({
        points: {estimate: 24, lower: 18, upper: 30},
        rebounds: {estimate: 6, lower: 3, upper: 9},
        assists: {estimate: 7, lower: 4, upper: 10},
        threes: {estimate: 2, lower: 1, upper: 3},
        pra: {estimate: 37, lower: 30, upper: 44},
      }),
      JSON.stringify({confidence: 0.7}),
    );
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status, not_played_reason)
    VALUES ('pred-upcoming-1', 'pred-player-1', 'pred-home', 'fixture-provider', 1, 'PG', 30, 26, ?, NULL, NULL, '2026-11-25T12:00:00.000Z', 1, 'played', NULL)`)
    .run(JSON.stringify({gp: 1, min: 30, fga: 14, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 7, ast: 8, stl: 1, blk: 0, tov: 2}));
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 2);

  const history = listPlayerPredictionHistory(db, {sport: 'basketball', season: '2026/27', playerId: 'pred-player-1', limit: 10});
  assert.equal(history.summary.metrics.points.count, 2);
  assert.equal(history.summary.metrics.pra.count, 2);
  assert.equal(history.summary.models.length, 2);
  assert.deepEqual(history.summary.models.map(model => `${model.name} v${model.version}`).sort(), ['ridge v0.1', 'rolling-form v7']);
  assert.equal(history.summary.disagreement.groups, 1);
  assert.equal(history.summary.disagreement.comparisons[0].gameId, baseline.gameId);
  assert.equal(history.summary.disagreement.comparisons[0].differences.points, 4);
  assert.equal(history.summary.recent.length, 2);
  assert.ok(Object.hasOwn(history.summary.recent[0].errors, 'minutes'));
  assert.ok(Object.hasOwn(history.summary.recent[0].errors, 'rebounds'));
  assert.ok(Object.hasOwn(history.summary.recent[0].errors, 'assists'));
  assert.ok(Object.hasOwn(history.summary.recent[0].errors, 'threes'));
  db.close();
});

test('settles completed forecasts with actual player-game results without changing predictions', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const generated = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('pred-upcoming-1', 'pred-player-1', 'pred-home', 'fixture-provider', 1, 'PG', 30, 26, ?, 8, NULL, '2026-11-25T12:00:00.000Z')`)
    .run(JSON.stringify({gp: 1, min: 30, fga: 14, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 7, ast: 8, stl: 1, blk: 0, tov: 2}));
  const settled = settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
  assert.equal(settled, 1);
  const latest = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 10});
  const actual = latest.predictions.find(row => row.gameId === 'pred-upcoming-1' && row.playerId === 'pred-player-1').actual;
  assert.deepEqual(actual, {played: true, status: 'played', reason: null, minutes: 30, points: 26, rebounds: 7, assists: 8, threes: 3, turnovers: 2, blocks: 0, steals: 1, pointsRebounds: 33, pointsAssists: 34, pra: 41, assistsRebounds: 15, stealsBlocks: 1, firstQuarterPoints: null, personalFouls: null});
  assert.equal(latest.run.id, generated.run.id);
  db.close();
});

test('settles a DNP as a completed actual and distinguishes it from a played zero', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 110, away_score = 100, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status, not_played_reason)
    VALUES ('pred-upcoming-1', 'pred-player-1', 'pred-home', 'fixture-provider', 0, 'PG', 0, 0, ?, NULL, NULL, '2026-11-25T12:00:00.000Z', 0, 'did-not-play', ?),
      ('pred-upcoming-1', 'pred-player-2', 'pred-away', 'fixture-provider', 0, 'SG', 0, 0, ?, NULL, NULL, '2026-11-25T12:00:00.000Z', 1, 'played', NULL)`)
    .run(
      JSON.stringify({gp: 0, min: 0, fga: 0, fgm: 0, tpa: 0, tpm: 0, fta: 0, ftm: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0}),
      "COACH'S DECISION",
      JSON.stringify({gp: 1, min: 0, fga: 0, fgm: 0, tpa: 0, tpm: 0, fta: 0, ftm: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0}),
    );
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 2);
  const listed = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 10});
  const dnp = listed.predictions.find(row => row.playerId === 'pred-player-1').actual;
  const zero = listed.predictions.find(row => row.playerId === 'pred-player-2').actual;
  assert.deepEqual(dnp, {played: false, status: 'did-not-play', reason: "COACH'S DECISION", minutes: 0, points: 0, rebounds: 0, assists: 0, threes: 0, turnovers: 0, blocks: 0, steals: 0, pointsRebounds: 0, pointsAssists: 0, pra: 0, assistsRebounds: 0, stealsBlocks: 0, firstQuarterPoints: null, personalFouls: null});
  assert.deepEqual(zero, {played: true, status: 'played', reason: null, minutes: 0, points: 0, rebounds: 0, assists: 0, threes: 0, turnovers: 0, blocks: 0, steals: 0, pointsRebounds: 0, pointsAssists: 0, pra: 0, assistsRebounds: 0, stealsBlocks: 0, firstQuarterPoints: null, personalFouls: null});
  const evaluation = evaluatePredictions(db, {sport: 'basketball', season: '2026/27'});
  assert.equal(evaluation.totals.didNotPlay, 1);
  assert.equal(evaluation.totals.played, 1);
  assert.equal(evaluation.metrics.points.count, 1, 'DNP rows should not count as player performance errors');
  db.close();
});

test('settles a same-day ESPN out report as DNP when the box score has no player row', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 110, away_score = 100, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_injury_reports
    (sport, league, season, provider, provider_injury_id, provider_player_id, provider_team_id, canonical_player_id, canonical_team_id,
     player_name, team_name, reported_status, availability_status, injury_date, short_comment, long_comment, detail, return_date, source_url, observed_at, payload_json)
    VALUES ('basketball', 'NBA', '2026/27', 'espn-injuries', 'inj-pred-1', 'espn-pred-1', 'pred-home', 'pred-player-1', 'pred-home',
      'Forecast Player', 'Prediction Home', 'out', 'out', '2026-11-25T08:00:00.000Z', 'Out', NULL, 'Knee · Strain', NULL, 'https://injuries.test', '2026-11-25T09:00:00.000Z', '{}')`).run();
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 1);
  const actual = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 10}).predictions.find(row => row.playerId === 'pred-player-1').actual;
  assert.deepEqual(actual, {played: false, status: 'did-not-play', reason: 'ESPN injury report: Knee, Strain', minutes: 0, points: 0, rebounds: 0, assists: 0, threes: 0, turnovers: 0, blocks: 0, steals: 0, pointsRebounds: 0, pointsAssists: 0, assistsRebounds: 0, stealsBlocks: 0, pra: 0, firstQuarterPoints: 0, personalFouls: 0});
  db.close();
});

test('settles a final missing player line after the provider grace window', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 110, away_score = 100, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  assert.equal(settlePredictions(db, {now: '2026-11-25T15:00:00.000Z'}), 0, 'allow a late provider correction before settling an absent line');
  assert.equal(settlePredictions(db, {now: '2026-11-25T17:00:00.000Z'}), 2);
  const actual = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 10}).predictions
    .find(row => row.playerId === 'pred-player-1' && row.gameId === 'pred-upcoming-1').actual;
  assert.equal(actual.played, false);
  assert.equal(actual.status, 'did-not-play');
  assert.match(actual.reason, /no player line/i);
  db.close();
});

test('settles absent players immediately once the team final box score is loaded', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 110, away_score = 100, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  const insertPlayer = db.prepare("INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, 'basketball', ?, NULL, '2026-11-01T00:00:00.000Z')");
  const insertLine = db.prepare("INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES ('pred-upcoming-1', ?, 'pred-home', 'fixture-provider', 0, 'PG', 20, 10, '{}', NULL, NULL, '2026-11-25T12:00:00.000Z')");
  for (let i = 1; i <= 5; i++) {
    insertPlayer.run(`box-home-${i}`, `Box Home ${i}`);
    insertLine.run(`box-home-${i}`);
  }
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 1);
  const actual = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 10}).predictions
    .find(row => row.playerId === 'pred-player-1' && row.gameId === 'pred-upcoming-1').actual;
  assert.equal(actual.played, false);
  assert.equal(actual.status, 'did-not-play');
  assert.match(actual.reason, /no player line/i);
  db.close();
});

test('backfills played status into older actual JSON rows', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101 WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('pred-upcoming-1', 'pred-player-1', 'pred-home', 'fixture-provider', 1, 'PG', 30, 26, ?, 8, NULL, '2026-11-25T12:00:00.000Z')`)
    .run(JSON.stringify({gp: 1, min: 30, fga: 14, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 7, ast: 8, stl: 1, blk: 0, tov: 2}));
  db.prepare("UPDATE player_predictions SET actual_json = ? WHERE game_id = 'pred-upcoming-1' AND player_id = 'pred-player-1'").run(JSON.stringify({minutes: 30, points: 26, rebounds: 7, assists: 8, threes: 3, pra: 41}));
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 1);
  const actual = listPredictions(db, {sport: 'basketball', season: '2026/27', limit: 10}).predictions.find(row => row.playerId === 'pred-player-1').actual;
  assert.equal(actual.played, true);
  assert.equal(actual.status, 'played');
  db.close();
});

test('evaluates settled forecasts with error, interval coverage, and confidence calibration metrics', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const generated = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z', runId: 'evaluation-run'});
  db.prepare(`UPDATE player_predictions
    SET production_json = ?, probabilities_json = ?
    WHERE run_id = ? AND player_id = 'pred-player-1'`).run(
    JSON.stringify({
      points: {estimate: 20, lower: 15, upper: 25},
      rebounds: {estimate: 6, lower: 4, upper: 8},
      assists: {estimate: 9, lower: 7, upper: 11},
      threes: {estimate: 2, lower: 1, upper: 3},
      pra: {estimate: 35, lower: 30, upper: 42},
    }),
    JSON.stringify({confidence: 0.75}),
    generated.run.id,
  );
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('pred-upcoming-1', 'pred-player-1', 'pred-home', 'fixture-provider', 1, 'PG', 30, 26, ?, 8, NULL, '2026-11-25T12:00:00.000Z')`)
    .run(JSON.stringify({gp: 1, min: 30, fga: 14, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 7, ast: 8, stl: 1, blk: 0, tov: 2}));
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 1);
  const evaluation = evaluatePredictions(db, {sport: 'basketball', season: '2026/27', runId: generated.run.id});
  assert.equal(evaluation.totals.predictions, 2);
  assert.equal(evaluation.totals.settled, 1);
  assert.equal(evaluation.totals.unsettled, 1);
  assert.equal(evaluation.totals.coverage, 0.5);
  // Fewer than four recent games in this fixture, so there is no middle-half range to score.
  assert.deepEqual(evaluation.metrics.points, {played: 1, didNotPlay: 0, settled: 1, count: 1, mae: 6, rmse: 6, bias: 6, intervalCoverage: 0, coverage: {band50: 0, middle: null, band80: 0}});
  assert.equal(evaluation.metrics.pra.mae, 6);
  assert.equal(evaluation.metrics.pra.intervalCoverage, 1);
  assert.equal(evaluation.segments.all.played, 1);
  assert.equal(evaluation.segments.starter.played, 1);
  assert.equal(evaluation.segments.questionable.played, 0);
  const band = evaluation.calibration.find(row => row.band === '70 to 79%');
  assert.ok(band);
  assert.equal(band.predictions, 1);
  assert.equal(band.settled, 1);
  assert.equal(band.pointsMae, 6);
  assert.equal(evaluation.byPlayer[0].pointsMae, 6);
  db.close();
});

test('rest days come from the team schedule, so the second game of a horizon is a back-to-back when it should be', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  // Last final game 23 Nov; upcoming games on 25 Nov and 26 Nov (consecutive days).
  db.prepare("UPDATE games SET scheduled_at = '2026-11-26T10:00:00.000Z' WHERE id = 'pred-upcoming-2'").run();
  const result = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 2, now: '2026-11-24T09:00:00.000Z'});
  const first = result.predictions.find(row => row.playerId === 'pred-player-1' && row.gameId === 'pred-upcoming-1');
  const second = result.predictions.find(row => row.playerId === 'pred-player-1' && row.gameId === 'pred-upcoming-2');
  assert.equal(first.featureSnapshot.opportunity.daysRest, 2);
  assert.equal(first.featureSnapshot.opportunity.backToBack, false);
  assert.equal(second.featureSnapshot.opportunity.daysRest, 1, 'the team plays on 25 Nov, the day before');
  assert.equal(second.featureSnapshot.opportunity.backToBack, true);
  db.close();
});

function settleFixtureGame(db, {points, updatedAt}) {
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = ? WHERE id = 'pred-upcoming-1'").run(updatedAt);
  db.prepare("DELETE FROM player_game_lines WHERE game_id = 'pred-upcoming-1' AND player_id = 'pred-player-1'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('pred-upcoming-1', 'pred-player-1', 'pred-home', 'fixture-provider', 1, 'PG', 30, ?, ?, 8, NULL, ?)`)
    .run(points, JSON.stringify({gp: 1, min: 30, fga: 14, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 7, ast: 8, stl: 1, blk: 0, tov: 2}), updatedAt);
}

const settledActual = db => db.prepare("SELECT actual_json AS json, actual_recorded_at AS recordedAt FROM player_predictions WHERE player_id = 'pred-player-1' AND game_id = 'pred-upcoming-1'").get();

test('a corrected box score re-settles the forecast with the corrected actual', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  settleFixtureGame(db, {points: 26, updatedAt: '2026-11-25T12:00:00.000Z'});
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
  assert.equal(JSON.parse(settledActual(db).json).points, 26);
  // The provider corrects the line the next morning.
  settleFixtureGame(db, {points: 28, updatedAt: '2026-11-26T08:00:00.000Z'});
  settlePredictions(db, {now: '2026-11-26T08:05:00.000Z'});
  const after = settledActual(db);
  assert.equal(JSON.parse(after.json).points, 28);
  assert.equal(after.recordedAt, '2026-11-26T08:05:00.000Z', 'the corrected value is known from the re-settlement time');
  db.close();
});

test('an unchanged box-score rewrite does not move the settlement time', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  settleFixtureGame(db, {points: 26, updatedAt: '2026-11-25T12:00:00.000Z'});
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
  settleFixtureGame(db, {points: 26, updatedAt: '2026-11-26T08:00:00.000Z'});
  settlePredictions(db, {now: '2026-11-26T08:05:00.000Z'});
  assert.equal(settledActual(db).recordedAt, '2026-11-25T13:00:00.000Z');
  db.close();
});

test('a DNP settled from an injury report is revisited when a box-score line arrives later', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_injury_reports
    (sport, league, season, provider, provider_injury_id, provider_player_id, provider_team_id, canonical_player_id, canonical_team_id,
     player_name, team_name, reported_status, availability_status, injury_date, short_comment, long_comment, detail, return_date, source_url, observed_at, payload_json)
    VALUES ('basketball', 'NBA', '2026/27', 'espn-injuries', 'late-line', 'p1', 't1', 'pred-player-1', 'pred-home',
      'Forecast Player', 'Prediction Home', 'out', 'out', NULL, 'Out', NULL, 'Knee', NULL, 'https://injuries.test', '2026-11-25T09:00:00.000Z', '{}')`).run();
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
  assert.equal(JSON.parse(settledActual(db).json).played, false);
  settleFixtureGame(db, {points: 26, updatedAt: '2026-11-26T08:00:00.000Z'});
  settlePredictions(db, {now: '2026-11-26T08:05:00.000Z'});
  const actual = JSON.parse(settledActual(db).json);
  assert.equal(actual.played, true, 'the player did play; the box score wins over the injury report');
  assert.equal(actual.points, 26);
  db.close();
});

test('evaluates all prediction runs cumulatively for a season', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z', runId: 'season-run-1'});
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:01:00.000Z', runId: 'season-run-2'});
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'pred-upcoming-1'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('pred-upcoming-1', 'pred-player-1', 'pred-home', 'fixture-provider', 1, 'PG', 30, 26, ?, 8, NULL, '2026-11-25T12:00:00.000Z'),
      ('pred-upcoming-1', 'pred-player-2', 'pred-away', 'fixture-provider', 1, 'SG', 24, 12, ?, 7, NULL, '2026-11-25T12:00:00.000Z')`)
    .run(
      JSON.stringify({gp: 1, min: 30, fga: 14, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 7, ast: 8, stl: 1, blk: 0, tov: 2}),
      JSON.stringify({gp: 1, min: 24, fga: 10, fgm: 4, tpa: 3, tpm: 1, fta: 2, ftm: 2, reb: 4, ast: 3, stl: 1, blk: 0, tov: 1}),
    );
  assert.equal(settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'}), 4);
  const evaluation = evaluatePredictions(db, {sport: 'basketball', season: '2026/27', scope: 'season'});
  assert.equal(evaluation.scope, 'season');
  assert.equal(evaluation.runs, 2);
  assert.equal(evaluation.totals.predictions, 2);
  assert.equal(evaluation.totals.settled, 2);
  db.close();
});

test('the season scorecard counts each game a player was forecast for, not one row per player', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  // Horizon 2 forecasts both upcoming games for every player in one run.
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 2, now: '2026-11-24T09:00:00.000Z', runId: 'two-games'});
  const forecasts = db.prepare("SELECT COUNT(*) AS n FROM player_predictions WHERE run_id = 'two-games'").get().n;
  const players = db.prepare("SELECT COUNT(DISTINCT player_id) AS n FROM player_predictions WHERE run_id = 'two-games'").get().n;
  assert.ok(forecasts > players, 'fixture must give some player two games');
  const evaluation = evaluatePredictions(db, {sport: 'basketball', season: '2026/27', scope: 'season'});
  assert.equal(evaluation.totals.predictions, forecasts);
  db.close();
});

test('filters cumulative evaluation by player, date, model, confidence, and settlement status', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z', runId: 'filter-run-1'});
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:01:00.000Z', runId: 'filter-run-2'});
  db.prepare("UPDATE player_predictions SET probabilities_json = '{\"confidence\":0.75}' WHERE player_id = 'pred-player-1'").run();
  const evaluation = evaluatePredictions(db, {
    sport: 'basketball',
    season: '2026/27',
    scope: 'season',
    playerId: 'pred-player-1',
    from: '2026-11-25',
    to: '2026-11-25',
    modelVersion: '7',
    confidenceBand: '70 to 79%',
    status: 'unsettled',
  });
  assert.deepEqual(evaluation.filters, {
    playerId: 'pred-player-1',
    from: '2026-11-25',
    to: '2026-11-25',
    modelVersion: '7',
    confidenceBand: '70 to 79%',
    status: 'unsettled',
  });
  assert.equal(evaluation.totals.predictions, 1);
  assert.equal(evaluation.totals.settled, 0);
  assert.deepEqual(evaluation.byPlayer.map(player => player.playerId), ['pred-player-1']);
  db.close();
});

test('uses timestamped availability evidence to lower uncertain player confidence', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1',
    playerId: 'pred-player-1',
    status: 'questionable',
    expectedRole: 'lead guard',
    starterStatus: 'projected',
    source: 'fixture-status',
    observedAt: '2026-11-24T08:30:00.000Z',
    confidence: 0.7,
    payload: {note: 'game-time decision'},
  });
  const result = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const forecast = result.predictions.find(row => row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.availability.status, 'questionable');
  assert.equal(forecast.featureSnapshot.availability.expectedRole, 'lead guard');
  assert.equal(forecast.probabilities.confidence, 0.35);
  db.close();
});

test('does not let stale availability evidence suppress a player forecast', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1',
    playerId: 'pred-player-1',
    status: 'out',
    expectedRole: 'starter',
    starterStatus: 'confirmed',
    source: 'fixture-status',
    observedAt: '2026-11-22T08:30:00.000Z',
    confidence: 0.99,
    payload: {note: 'old injury report'},
  });
  const result = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  const forecast = result.predictions.find(row => row.playerId === 'pred-player-1');
  assert.equal(forecast.featureSnapshot.availability.status, 'out');
  assert.equal(forecast.featureSnapshot.availability.effectiveStatus, 'unknown');
  assert.equal(forecast.featureSnapshot.availability.freshnessScore, 0);
  assert.equal(forecast.probabilities.playProbability, 1);
  assert.equal(forecast.featureSnapshot.recommendationGuard.allowed, false);
  assert.equal(forecast.featureSnapshot.recommendationGuard.reason, 'stale-out-evidence');
  db.close();
});

test('keeps questionable-player minutes conditional on playing and blocks 10h-old questionable recommendations', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const healthyRun = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T18:00:00.000Z'});
  const healthyMinutes = healthyRun.predictions.find(row => row.playerId === 'pred-player-1').minutes.estimate;

  importMarketLines(db, {
    provider: 'fixture-book', capturedAt: '2026-11-24T17:30:00.000Z', now: '2026-11-24T17:31:00.000Z',
    rows: [{gameId: 'pred-upcoming-1', playerId: 'pred-player-1', market: 'points', line: 20.5, overOdds: 1.9, underOdds: 1.9}],
  });
  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1', playerId: 'pred-player-1', status: 'questionable',
    expectedRole: 'starter', starterStatus: 'projected', source: 'fixture-injury',
    observedAt: '2026-11-24T08:00:00.000Z', confidence: 0.9,
  });
  const questionableRun = generatePredictions(db, {
    sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T18:00:00.000Z',
    marketSelection: {minEdge: -1, minExpectedValue: -1, minProbability: 0},
  });
  const forecast = questionableRun.predictions.find(row => row.playerId === 'pred-player-1');
  assert.ok(forecast.probabilities.playProbability > 0.85);
  assert.equal(forecast.minutes.estimate, healthyMinutes);
  assert.equal(forecast.featureSnapshot.recommendationGuard.allowed, false);
  assert.equal(forecast.featureSnapshot.recommendationGuard.reason, 'low-play-probability');
  assert.deepEqual(forecast.recommendedMarkets, []);
  db.close();
});

test('applies bounded teammate-absence usage and minutes boost only on fresh pre-cutoff out evidence', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
    VALUES ('pred-teammate', 'basketball', 'Star Teammate', NULL, '2026-11-24T08:00:00.000Z')`).run();
  const insertLine = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES (?, 'pred-teammate', 'pred-home', 'fixture-provider', 1, 'SG', 34, 24, ?, 8.0, NULL, ?)`);
  for (let i = 1; i <= 3; i++) {
    const date = `2026-11-${String(20 + i).padStart(2, '0')}T10:00:00.000Z`;
    insertLine.run(`pred-final-${i}`, JSON.stringify({gp: 1, min: 34, fga: 16, fgm: 8, tpa: 6, tpm: 3, fta: 5, ftm: 5, reb: 4, ast: 5, stl: 1, blk: 0, tov: 2}), date);
  }

  const healthyRun = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T18:00:00.000Z'});
  const healthyForecast = healthyRun.predictions.find(row => row.playerId === 'pred-player-1');

  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1', playerId: 'pred-teammate', status: 'out',
    expectedRole: 'starter', starterStatus: 'not_expected', source: 'fixture-injury',
    observedAt: '2026-11-24T16:00:00.000Z', confidence: 0.95,
  });
  const boostedRun = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T18:00:00.000Z'});
  const boostedForecast = boostedRun.predictions.find(row => row.playerId === 'pred-player-1');
  assert.equal(boostedForecast.featureSnapshot.teammateAbsence.outCount, 1);
  assert.ok(boostedForecast.featureSnapshot.teammateAbsence.minutesFactor > 1);
  assert.ok(boostedForecast.featureSnapshot.teammateAbsence.usageFactor > 1);
  assert.ok(boostedForecast.minutes.estimate > healthyForecast.minutes.estimate);
  assert.ok(boostedForecast.production.points.estimate > healthyForecast.production.points.estimate);

  putAvailabilityEvidence(db, {
    gameId: 'pred-upcoming-1', playerId: 'pred-teammate', status: 'out',
    expectedRole: 'starter', starterStatus: 'not_expected', source: 'fixture-injury-stale',
    observedAt: '2026-11-20T00:00:00.000Z', confidence: 0.95,
  });
  db.prepare(`DELETE FROM player_availability_evidence WHERE player_id = 'pred-teammate' AND source = 'fixture-injury'`).run();
  const staleRun = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T18:00:00.000Z'});
  const staleForecast = staleRun.predictions.find(row => row.playerId === 'pred-player-1');
  assert.equal(staleForecast.featureSnapshot.teammateAbsence.outCount, 0);
  assert.equal(staleForecast.production.points.estimate, healthyForecast.production.points.estimate);
  db.close();
});

test('rate trial records pre-tip pairs once, keeps current forecasts intact and scores matched results', t => {
  const {forwardReport} = require('../server/nba-rate-trial');
  const db = openDb(':memory:');
  t.after(() => db.close());
  predictionFixture(db);
  const season = '2026/27';
  const now = '2026-11-24T09:00:00.000Z';
  t.mock.timers.enable({apis: ['Date'], now: Date.parse(now)});
  const options = {season, now, affectedGameIds: ['pred-upcoming-1']};
  const first = generatePredictions(db, options).predictions;
  assert.equal(first.length, 2);
  const player = first.find(p => p.playerId === 'pred-player-1');
  const pair = player.featureSnapshot.rateTrial.pairs.points;
  assert.equal(pair.base, player.production.points.estimate);
  assert.equal(pair.trial, (pair.base + 66 / 90 * player.minutes.estimate) / 2);
  assert.equal(forwardReport(db, season).pending, 2);
  t.mock.timers.tick(60000);
  generatePredictions(db, {...options, now: new Date().toISOString()});
  assert.equal(forwardReport(db, season).locked, 2);
  db.exec("UPDATE games SET status='final' WHERE id='pred-upcoming-1'");
  const settle = db.prepare("UPDATE player_predictions SET actual_json=?,actual_recorded_at='2026-11-25T15:00:00Z' WHERE id=?");
  settle.run(JSON.stringify({points: 20, assists: null, minutes: 30}), player.id);
  settle.run(JSON.stringify({played: false}), first.find(p => p !== player).id);
  const result = forwardReport(db, season);
  assert.equal(result.scored, 1);
  assert.equal(result.excluded, 1);
  assert.equal(result.metrics[0].trial, Math.abs(pair.trial - 20));
  assert.equal(result.metrics[2].trial, null);
  settle.run(JSON.stringify({points: 24, minutes: 30}), player.id);
  assert.equal(forwardReport(db, season).metrics[0].baseline, Math.abs(pair.base - 24));
});

test('rate trial uses the supplied forecast time during historical regeneration', () => {
  const db = openDb(':memory:');
  predictionFixture(db);
  const result = generatePredictions(db, {
    season: '2026/27',
    now: '2026-11-24T09:00:00.000Z',
    affectedGameIds: ['pred-upcoming-1'],
  });
  const forecast = result.predictions.find(row => row.playerId === 'pred-player-1');
  assert.ok(forecast.featureSnapshot.rateTrial);
  assert.equal(forecast.featureSnapshot.rateTrial.lockedAt, '2026-11-24T09:00:00.000Z');
  db.close();
});

test('registration locks existing upcoming forecasts without rewriting past snapshots', t => {
  const {freezeScheduled, forwardReport} = require('../server/nba-rate-trial');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nba-rate-'));
  const db = openDb(path.join(dir, 'test.db'));
  t.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  predictionFixture(db);
  const season = '2026/27';
  const now = '2026-11-24T09:00:00.000Z';
  generatePredictions(db, {season, now, affectedGameIds: ['pred-upcoming-1']});
  db.exec("UPDATE player_predictions SET feature_snapshot_json=json_remove(feature_snapshot_json,'$.rateTrial')");
  assert.equal(freezeScheduled(db, season, '2026-11-25T11:00:00Z').created, false);
  assert.equal(freezeScheduled(db, season, now).count, 2);
  assert.equal(freezeScheduled(db, season, now).created, false);
  assert.equal(forwardReport(db, season).pending, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_predictions WHERE json_extract(feature_snapshot_json,'$.rateTrial') IS NOT NULL").get().n, 0);
});

test('original forward group stays separate when new games arrive and flags missing registrations', t => {
  const {freezeScheduled, forwardReport} = require('../server/nba-rate-trial');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nba-cohort-'));
  const db = openDb(path.join(dir, 'test.db'));
  t.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  predictionFixture(db);
  const season = '2026/27';
  const now = '2026-11-24T09:00:00.000Z';
  t.mock.timers.enable({apis: ['Date'], now: Date.parse(now)});
  generatePredictions(db, {season, now, affectedGameIds: ['pred-upcoming-1']});
  assert.equal(freezeScheduled(db, season, now).count, 2);
  generatePredictions(db, {season, now, affectedGameIds: ['pred-upcoming-2']});
  db.exec(`UPDATE games SET status='final' WHERE id='pred-upcoming-1';
    UPDATE player_predictions SET actual_json='{"points":18,"minutes":31}', actual_recorded_at='2026-11-25T15:00:00Z'
    WHERE game_id='pred-upcoming-1' AND player_id='pred-player-1'`);
  const report = forwardReport(db, season);
  assert.equal(report.games, 2);
  assert.equal(report.original.games, 1);
  assert.equal(report.original.locked, 2);
  assert.equal(report.original.unmatched, 0);
  const [game] = report.original.fixtures;
  assert.equal(game.gameId, 'pred-upcoming-1');
  assert.equal(game.pending, 1);
  assert.equal(game.scored, 1);
  assert.equal(game.metrics[0].count, 1);
  assert.deepEqual(game.metrics, report.original.metrics);
  db.exec("UPDATE player_predictions SET generated_at='2026-11-26T12:00:00Z' WHERE game_id='pred-upcoming-1'");
  assert.equal(forwardReport(db, season).original.unmatched, 2);
});
