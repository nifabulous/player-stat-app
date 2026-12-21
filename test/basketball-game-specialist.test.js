'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  fitLeagueState,
  predictMatchup,
  evaluateChronologicalBacktest,
  normalCdf,
} = require('../server/agents/basketball-game-model');
const {
  runBasketballGameSpecialist,
  runBasketballGameBacktest,
  getBasketballGameReportByRunId,
} = require('../server/agents/basketball-game-specialist');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');

function seedMultiLeagueDb() {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('nba_lac1', 'basketball', 'NBA', 'LA Clippers', 1),
    ('nba_lac2', 'basketball', 'NBA', 'Los Angeles Clippers', 1),
    ('nba_den', 'basketball', 'NBA', 'Denver Nuggets', 1),
    ('eu_rma', 'basketball', 'EuroLeague', 'Real Madrid', 1),
    ('eu_oly', 'basketball', 'EuroLeague', 'Olympiacos', 1)`).run();

  for (let i = 1; i <= 12; i += 1) {
    const day = String(i).padStart(2, '0');
    const at = `2026-12-${day}T18:00:00.000Z`;
    const upd = `2026-12-${day}T21:00:00.000Z`;
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES (?, 'basketball', 'NBA', '2026/27', ?, 'final', ?, ?, ?, ?, 'test', ?)`).run(
      `nba_f_${i}`, at, i % 2 ? 'nba_den' : 'nba_lac1', i % 2 ? 'nba_lac1' : 'nba_den', i % 2 ? 120 : 108, i % 2 ? 105 : 114, upd,
    );
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES (?, 'basketball', 'EuroLeague', '2026/27', ?, 'final', ?, ?, ?, ?, 'test', ?)`).run(
      `eu_f_${i}`, at, i % 2 ? 'eu_rma' : 'eu_oly', i % 2 ? 'eu_oly' : 'eu_rma', i % 2 ? 86 : 78, i % 2 ? 75 : 81, upd,
    );
  }

  // Two duplicate NBA entries for LA Clippers vs Denver Nuggets on the same day.
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    VALUES
    ('nba_next_1', 'basketball', 'NBA', '2026/27', '2026-12-22T03:30:00.000Z', 'scheduled', 'nba_lac1', 'nba_den', 'sportybet', '2026-12-21T18:00:00.000Z'),
    ('nba_next_2', 'basketball', 'NBA', '2026/27', '2026-12-22T03:30:00.000Z', 'scheduled', 'nba_lac2', 'nba_den', 'espn-schedule', '2026-12-21T18:00:00.000Z'),
    ('eu_next_1', 'basketball', 'EuroLeague', '2026/27', '2026-12-22T18:00:00.000Z', 'scheduled', 'eu_rma', 'eu_oly', 'sportybet', '2026-12-21T18:00:00.000Z')`).run();

  // Add a complete moneyline snapshot plus a newer incomplete row under another alias
  // to verify quotes are never mixed across timestamps or market names.
  db.prepare(`INSERT INTO market_lines (provider, captured_at, game_id, scope, market, selection, odds, payload_json, imported_at)
    VALUES
    ('sportybet', '2026-12-21T18:00:00.000Z', 'nba_next_1', 'game', 'moneyline', 'home', 1.25, '{}', '2026-12-21T18:00:00.000Z'),
    ('sportybet', '2026-12-21T18:00:00.000Z', 'nba_next_1', 'game', 'moneyline', 'away', 4.10, '{}', '2026-12-21T18:00:00.000Z'),
    ('sportybet', '2026-12-21T18:05:00.000Z', 'nba_next_1', 'game', 'h2h', 'home', 9.99, '{}', '2026-12-21T18:05:00.000Z'),
    ('sportybet', '2026-12-21T18:10:00.000Z', 'nba_next_1', 'game', 'moneyline', 'home', 2.00, '{}', '2026-12-21T18:45:00.000Z'),
    ('sportybet', '2026-12-21T18:10:00.000Z', 'nba_next_1', 'game', 'moneyline', 'away', 1.90, '{}', '2026-12-21T18:45:00.000Z')`).run();

  return db;
}

test('normalCdf matches standard normal landmarks', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-3);
  assert.ok(Math.abs(normalCdf(-1.96) - 0.025) < 1e-3);
});

test('fitLeagueState and predictMatchup keep league scoring averages isolated', () => {
  const nbaGames = Array.from({length: 12}, (_, i) => ({
    gameId: `n${i}`, scheduledAt: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
    homeTeamId: i % 2 ? 'A' : 'B', awayTeamId: i % 2 ? 'B' : 'A', homeScore: 118, awayScore: 112,
  }));
  const euGames = Array.from({length: 12}, (_, i) => ({
    gameId: `e${i}`, scheduledAt: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
    homeTeamId: i % 2 ? 'X' : 'Y', awayTeamId: i % 2 ? 'Y' : 'X', homeScore: 82, awayScore: 76,
  }));

  const nbaPred = predictMatchup(fitLeagueState(nbaGames), {homeTeamId: 'A', awayTeamId: 'B', totalLine: 230, spreadLine: -4.5});
  const euPred = predictMatchup(fitLeagueState(euGames), {homeTeamId: 'X', awayTeamId: 'Y', totalLine: 158});

  assert.ok(nbaPred.expectedTotal > 220);
  assert.ok(euPred.expectedTotal < 170);
  assert.ok(nbaPred.homeWinProb > 0.5);
  assert.ok(nbaPred.overProb > 0 && nbaPred.overProb < 1);
  assert.ok(nbaPred.pushProb > 0, 'integer total line should expose positive push probability');
  assert.ok(Math.abs(nbaPred.overProb + nbaPred.underProb + nbaPred.pushProb - 1) < 0.002);
  const halfPred = predictMatchup(fitLeagueState(nbaGames), {homeTeamId: 'A', awayTeamId: 'B', totalLine: 230.5});
  assert.equal(halfPred.pushProb, 0);
  assert.ok(nbaPred.homeCoverProb > 0 && nbaPred.homeCoverProb < 1);
  assert.equal(nbaPred.spreadPushProb, 0);
  const intSpreadPred = predictMatchup(fitLeagueState(nbaGames), {homeTeamId: 'A', awayTeamId: 'B', spreadLine: -4});
  assert.ok(intSpreadPred.spreadPushProb > 0, 'integer spread should expose positive push probability');
  assert.ok(Math.abs(intSpreadPred.homeCoverProb + intSpreadPred.awayCoverProb + intSpreadPred.spreadPushProb - 1) < 0.002);
});

test('evaluateChronologicalBacktest prevents simultaneous-game leakage', () => {
  const games = Array.from({length: 12}, (_, i) => ({
    gameId: `prior_${i}`,
    scheduledAt: new Date(Date.parse('2026-11-01T00:00:00Z') + i * 86400000).toISOString(),
    updatedAt: new Date(Date.parse('2026-11-01T03:00:00Z') + i * 86400000).toISOString(),
    homeTeamId: i % 2 === 0 ? 'A' : 'B',
    awayTeamId: i % 2 === 0 ? 'B' : 'A',
    homeScore: 110,
    awayScore: 100,
  }));
  // Two games at the exact same tipoff time: neither should train on the other.
  games.push(
    {gameId: 'sim_1', scheduledAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T03:00:00Z', homeTeamId: 'A', awayTeamId: 'B', homeScore: 140, awayScore: 80},
    {gameId: 'sim_2', scheduledAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T03:00:00Z', homeTeamId: 'B', awayTeamId: 'A', homeScore: 110, awayScore: 100},
  );
  const res = evaluateChronologicalBacktest(games, {minHistoryGames: 12});
  assert.equal(res.evaluatedGames, 2);
});

test('evaluateChronologicalBacktest computes accuracy, MAE, Brier, and log loss', () => {
  const games = Array.from({length: 45}, (_, i) => ({
    gameId: `g${i}`,
    scheduledAt: new Date(Date.parse('2026-11-01T00:00:00Z') + i * 86400000).toISOString(),
    updatedAt: new Date(Date.parse('2026-11-01T03:00:00Z') + i * 86400000).toISOString(),
    homeTeamId: i % 2 === 0 ? 'strong' : 'weak',
    awayTeamId: i % 2 === 0 ? 'weak' : 'strong',
    homeScore: i % 2 === 0 ? 115 : 98,
    awayScore: i % 2 === 0 ? 96 : 112,
  }));
  const res = evaluateChronologicalBacktest(games, {minHistoryGames: 10});
  assert.ok(res.evaluatedGames > 20);
  assert.ok(res.winnerAccuracy > 0.8);
  assert.ok(res.logLoss < 0.6);
});

test('runs across NBA and EuroLeague, deduplicates LA/Los Angeles Clippers, and flags RECHECK', () => {
  const db = seedMultiLeagueDb();
  const now = '2026-12-21T18:30:00.000Z';
  const run = runBasketballGameSpecialist(db, {league: 'all', now, horizonHours: 48});
  assert.equal(run.status, 'completed');
  const report = getBasketballGameReportByRunId(db, {runId: run.id});
  assert.equal(report.analyzed, 2, 'duplicate LA Clippers / Los Angeles Clippers game should be deduplicated');

  const nba = report.predictions.find(p => p.league === 'NBA');
  const eu = report.predictions.find(p => p.league === 'EuroLeague');
  assert.ok(nba.expectedTotal > 200);
  assert.ok(eu.expectedTotal < 180);
  assert.equal(nba.market.available, true);
  assert.equal(nba.market.homeOdds, 1.25);
  assert.equal(nba.market.awayOdds, 4.10);
  assert.equal(nba.market.flag, 'RECHECK');

  const bt = runBasketballGameBacktest(db, {league: 'all', asOf: now});
  assert.equal(bt.leagues.length, 2);
  db.close();
});

test('HTTP route supports GET/POST /api/agents/basketball-games and backtest', async () => {
  const db = seedMultiLeagueDb();
  const send = (status, body) => ({status, body});

  const postRes = await handleAgentInsightsRequest({
    db,
    url: new URL('http://localhost/api/agents/basketball-games'),
    req: {method: 'POST'},
    readJsonBody: async () => ({league: 'EuroLeague', now: '2026-12-21T18:30:00.000Z'}),
    send,
  });
  assert.equal(postRes.status, 200);
  assert.equal(postRes.body.analyzed, 1);

  const btRes = await handleAgentInsightsRequest({
    db,
    url: new URL('http://localhost/api/agents/basketball-games/backtest?league=NBA'),
    req: {method: 'GET'},
    readJsonBody: async () => ({}),
    send,
  });
  assert.equal(btRes.status, 200);
  assert.equal(btRes.body.leagues.length, 1);
  assert.equal(btRes.body.leagues[0].league, 'NBA');
  db.close();
});
