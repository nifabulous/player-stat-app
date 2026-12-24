'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {MIGRATIONS, applyMigrations} = require('../server/migrations');
const {quarterKellyFraction, listUnifiedEdges, analyzeSlipXRay} = require('../server/edges-workbench');
const {handleEdgesRequest} = require('../server/edges-route');
const {judgePick} = require('../server/pick-gate');
const {buildTicketExport} = require('../server/ticket-export');
const {approveAll} = require('./fixtures/approve-all');

function unifiedEdgesFixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('nba-h', 'basketball', 'NBA', 'Boston Celtics', 1),
      ('nba-a', 'basketball', 'NBA', 'Miami Heat', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('nba-p1', 'basketball', 'Jayson Tatum', '2026-11-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('nba-g1', 'basketball', 'NBA', '2026/27', '2026-12-09T01:00:00.000Z', 'scheduled', 'nba-h', 'nba-a', 'fixture', '2026-12-08T10:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
      ('run-nba-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 2, '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
      ('pp-1', 'run-nba-1', 'nba-g1', 'nba-p1', '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', '{}', '{}', '{}', '{}');
    INSERT INTO market_lines (id, provider, captured_at, game_id, player_id, scope, market, line, over_odds, under_odds, payload_json, imported_at) VALUES
      ('ml-open', 'stake', '2026-12-08T08:00:00.000Z', 'nba-g1', 'nba-p1', 'player', 'points', 26.5, 2.05, 1.80, '{}', '2026-12-08T08:01:00.000Z'),
      ('ml-late', 'stake', '2026-12-08T11:30:00.000Z', 'nba-g1', 'nba-p1', 'player', 'points', 26.5, 1.95, 1.88, '{}', '2026-12-08T11:31:00.000Z');

    INSERT INTO football_competitions (id, name, country, kind) VALUES
      ('premier-league', 'Premier League', 'England', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format, start_date, end_date) VALUES
      (1000001, 'premier-league', '2026/27', 'split', '2026-08-01', '2027-05-31');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('flashscore', 'premier-league', '2026/27', '2026-11-29T00:00:00.000Z', '2026-11-29T00:05:00.000Z', 'succeeded');
    INSERT INTO football_teams (id, name, country) VALUES
      ('fb-h', 'Arsenal', 'England'),
      ('fb-a', 'Everton', 'England');
    INSERT INTO football_players (id, display_name, birth_date) VALUES
      ('fb-saka', 'Bukayo Saka', '2001-09-05');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, result_observed_at) VALUES
      ('fm-past-1', 1000001, '2026-11-01', '2026-11-01T15:00:00.000Z', 'fb-h', 'fb-a', 'finished', 2, 0, '2026-11-01T17:00:00.000Z'),
      ('fm-past-2', 1000001, '2026-11-08', '2026-11-08T15:00:00.000Z', 'fb-h', 'fb-a', 'finished', 3, 1, '2026-11-08T17:00:00.000Z'),
      ('fm-past-3', 1000001, '2026-11-15', '2026-11-15T15:00:00.000Z', 'fb-h', 'fb-a', 'finished', 2, 1, '2026-11-15T17:00:00.000Z'),
      ('fm-past-4', 1000001, '2026-11-22', '2026-11-22T15:00:00.000Z', 'fb-h', 'fb-a', 'finished', 1, 0, '2026-11-22T17:00:00.000Z'),
      ('fm-up', 1000001, '2026-12-09', '2026-12-09T19:45:00.000Z', 'fb-h', 'fb-a', 'scheduled', NULL, NULL, NULL);
    INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json) VALUES
      ('fr-1', 'premier-league', '2026/27', 'football-dixon-coles-xg', '2.0', '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', 7, 'succeeded', '{}');
    INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json) VALUES
      ('fp-m-1', 'fr-1', 'fm-up', '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', '{}', '{}', '{}');
  `);
  db.prepare('UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = ?').run(JSON.stringify({
    recommendedMarkets: [{
      market: 'points', side: 'over', line: 26.5, odds: 1.95, modelProbability: 0.62, edge: 0.1072, expectedValue: 0.209,
    }],
    markets: {points: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z'}},
  }), 'pp-1');
  db.prepare('UPDATE football_predictions SET forecast_json = ? WHERE id = ?').run(JSON.stringify({
    marketOdds: {bookmaker: 'sportybet', stale: false, sourceEventId: 'sb-evt-1', capturedAt: '2026-12-08T11:00:00.000Z'},
    recommendations: [{market: 'result', selection: 'home', odds: 1.72, probability: 0.66, edge: 0.0786, expectedValue: 0.1352, recommended: true}],
  }), 'fp-m-1');
  const insertLine = db.prepare(`INSERT INTO football_player_lines
    (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, goals, assists, shots, shots_on_target, xg, xa)
    VALUES (?, 'flashscore', 'saka', 'fb-saka', 'st-h', 'fb-h', 'FW', 90, 1, 1, 4, 2, 0.7, 0.4)`);
  for (const id of ['fm-past-1', 'fm-past-2', 'fm-past-3', 'fm-past-4']) insertLine.run(id);
  db.exec(`INSERT OR IGNORE INTO football_source_ids (source, kind, source_id, entity_id, confidence, linked_at)
    SELECT DISTINCT source, 'player', source_player_id, player_id, 'exact', '2026-10-01T00:00:00.000Z' FROM football_player_lines`);
  db.prepare(`INSERT INTO football_market_quotes
    (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name, captured_at)
    VALUES ('fm-up', 'sportybet', 'sportybet', 'player_goals', 'pre_close', 'k-goal', null, 'Saka, Bukayo (Arsenal) 1+', 2.8, 'player', '101', 'Saka, Bukayo (Arsenal)', '2026-12-08T11:00:00.000Z')`).run();
}

test('sizes quarter-Kelly stakes conservatively with a 5% bankroll cap', () => {
  const positive = quarterKellyFraction(0.62, 1.95);
  assert.ok(positive.fraction > 0 && positive.fraction <= 0.05);
  assert.equal(positive.units, Number((positive.fraction * 100).toFixed(2)));
  assert.equal(quarterKellyFraction(0.40, 1.95).fraction, 0);
});

test('merges NBA props and football match edges with CLV tracking, and lists no football player props', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  const report = listUnifiedEdges(db, {sport: 'all', season: '2026/27', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.equal(report.counts.basketball, 1);
  assert.equal(report.counts.footballMatch, 1);
  assert.equal(report.edges.some(e => e.category === 'football_player_prop'), false, 'prop projections failed their replay');
  assert.equal(report.counts.total, 2);
  const nba = report.edges.find(e => e.category === 'nba_player_prop');
  assert.equal(nba.openingOdds, 2.05);
  assert.equal(nba.clvPriceDelta, 0.1);
  assert.equal(nba.quarterKelly.fraction, 0, 'an unproven market gets no stake');
  assert.deepEqual(report.edges.map(e => [e.decision, e.decisionReason]), Array(2).fill(['no-bet', 'market-not-proven']));
  assert.equal(report.counts.approved, 0);
  assert.deepEqual(report.provenMarkets, []);

  const approveFootball = pick => pick.market === 'result' ? approveAll(pick) : judgePick(pick);
  const mixed = listUnifiedEdges(db, {sport: 'all', season: '2026/27', minEdge: 0.02, limit: 1, cutoffAt: '2026-12-08T13:00:00.000Z', evaluatePick: approveFootball});
  assert.equal(mixed.counts.approved, 1);
  assert.equal(mixed.edges[0].category, 'football_match', 'an approved pick outranks a larger unproven model gap');
  assert.ok(mixed.edges[0].quarterKelly.fraction > 0);
  db.close();
});

test('a pick on an alternate line uses that line for its fair price, not the main line', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  db.prepare('UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = ?').run(JSON.stringify({
    recommendedMarkets: [{market: 'points', side: 'over', line: 24.5, odds: 1.5, modelProbability: 0.75, edge: 0.1, expectedValue: 0.125}],
    markets: {points: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', line: 26.5, over: {odds: 1.9}, under: {odds: 1.9},
      alternatives: [{line: 24.5, provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', over: {odds: 1.5}, under: {odds: 2.5}}]}},
  }), 'pp-1');
  const [edge] = listUnifiedEdges(db, {sport: 'basketball', season: '2026/27', cutoffAt: '2026-12-08T13:00:00.000Z'}).edges;
  assert.equal(edge.marketProbability, 0.625);
  assert.equal(edge.betProbability, 0.625);
  db.close();
});

test('a price older than the freshness limit is marked stale and never approved', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  db.exec("UPDATE player_predictions SET feature_snapshot_json = replace(feature_snapshot_json, '2026-12-08T11:30', '2026-12-06T11:30')");
  db.exec("UPDATE football_predictions SET forecast_json = replace(forecast_json, '2026-12-08T11:00', '2026-12-06T11:00')");
  const {edges} = listUnifiedEdges(db, {sport: 'all', season: '2026/27', cutoffAt: '2026-12-08T13:00:00.000Z'});
  for (const category of ['nba_player_prop', 'football_match']) {
    const edge = edges.find(item => item.category === category);
    assert.deepEqual([edge.stale, edge.decisionReason], [true, 'stale-market']);
  }
  db.close();
});

test('listed football predictions carry the competition type that the market check needs', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  const {predictions} = require('../server/football-predictions').listFootballPredictions(db);
  assert.ok(predictions.length);
  assert.deepEqual([...new Set(predictions.map(item => item.competitionKind))], ['league']);
  db.close();
});

test('a submitted pick is approved only when it matches a saved candidate at the same price', () => {
  const {judgePick} = require('../server/pick-gate');
  const {submittedPickJudge} = require('../server/submitted-picks');
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  db.exec(`UPDATE player_predictions SET feature_snapshot_json = json_set(feature_snapshot_json, '$.markets.points.over', json('{"odds":1.95}'), '$.markets.points.under', json('{"odds":1.88}'))`);
  const now = '2026-12-08T13:00:00.000Z';
  const saved = listUnifiedEdges(db, {sport: 'basketball', cutoffAt: now}).edges[0];
  const evaluatePick = pick => judgePick(pick, {provenMarkets: {[`basketball:${saved.market}`]: {modelWeight: 1}}});
  const judge = submittedPickJudge(db, {evaluatePick, cutoffAt: now});
  assert.equal(judge(saved).approved, true);
  assert.equal(judge({...saved, marketProbability: 0.9}).betProbability, judge(saved).betProbability, 'the saved probability wins');
  for (const forged of [
    {odds: saved.odds + 1},
    {line: saved.line + 1},
    {gameId: 'other'},
    {playerId: 'other'},
    {provider: 'sportybet'},
    {product: 'sgm'},
  ]) {
    assert.equal(judge({...saved, ...forged}).reason, 'price-not-verified');
  }
  assert.equal(submittedPickJudge(null, {evaluatePick})(saved).reason, 'price-not-verified');
  const earlier = submittedPickJudge(db, {evaluatePick, cutoffAt: '2026-12-08T11:45:00.000Z'});
  assert.equal(earlier(saved).reason, 'price-not-verified', 'a forecast saved after the request cutoff cannot verify a pick');
  assert.throws(() => submittedPickJudge(db, {cutoffAt: 'soon'}), /ISO timestamp/);
  db.close();
});

test('NBA edge history ignores forecasts generated after the requested cutoff', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  db.exec(`
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('run-nba-future', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 2,
        '2026-12-08T14:00:00.000Z', '2026-12-08T14:00:00.000Z', 'succeeded', '{}');
  `);
  db.prepare(`INSERT INTO player_predictions
    (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
    VALUES ('pp-future', 'run-nba-future', 'nba-g1', 'nba-p1', '2026-12-08T14:00:00.000Z', '2026-12-08T14:00:00.000Z', ?, '{}', '{}', '{}')`)
    .run('{}');
  db.prepare('UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = ?').run(JSON.stringify({
    recommendedMarkets: [{market: 'points', side: 'over', line: 26.5, odds: 1.7, modelProbability: 0.8, edge: 0.21, expectedValue: 0.36}],
    markets: {points: {provider: 'stake', capturedAt: '2026-12-08T13:30:00.000Z'}},
  }), 'pp-future');
  const historical = listUnifiedEdges(db, {sport: 'basketball', season: '2026/27', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.equal(historical.edges.find(edge => edge.category === 'nba_player_prop').odds, 1.95);
  const later = listUnifiedEdges(db, {sport: 'basketball', season: '2026/27', minEdge: 0.02, cutoffAt: '2026-12-08T15:00:00.000Z'});
  assert.equal(later.edges.find(edge => edge.category === 'nba_player_prop').odds, 1.7);
  db.close();
});

test('football edge history ignores forecasts generated after the requested cutoff', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  db.exec(`
    INSERT INTO football_prediction_runs
      (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
      VALUES ('fr-future', 'premier-league', '2026/27', 'football-dixon-coles-xg', '2.0',
        '2026-12-08T14:00:00.000Z', '2026-12-08T14:00:00.000Z', 7, 'succeeded', '{}');
  `);
  db.prepare(`INSERT INTO football_predictions
    (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
    VALUES ('fp-future', 'fr-future', 'fm-up', '2026-12-08T14:00:00.000Z', '2026-12-08T14:00:00.000Z', '{}', ?, '{}')`).run(JSON.stringify({
    marketOdds: {bookmaker: 'sportybet', stale: false, capturedAt: '2026-12-08T13:30:00.000Z'},
    recommendations: [{market: 'result', selection: 'home', odds: 1.4, probability: 0.85, edge: 0.136, expectedValue: 0.19, recommended: true}],
  }));
  const historical = listUnifiedEdges(db, {sport: 'football', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.equal(historical.edges.find(edge => edge.category === 'football_match').odds, 1.72);
  const later = listUnifiedEdges(db, {sport: 'football', minEdge: 0.02, cutoffAt: '2026-12-08T15:00:00.000Z'});
  assert.equal(later.edges.find(edge => edge.category === 'football_match').odds, 1.4);
  db.close();
});

test('Slip X-Ray audits multi-leg warnings and builds a trimmed 2-3 leg +EV slip', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  const xray = analyzeSlipXRay(db, {
    evaluatePick: approveAll,
    quotedOdds: 9.25,
    bankroll: 200,
    maxKeep: 3,
    legs: [
      {id: 'good-1', gameId: 'g-1', market: 'points', side: 'over', odds: 2.0, modelProbability: 0.62},
      {id: 'good-2', gameId: 'g-2', market: 'total25', side: 'over', odds: 1.9, modelProbability: 0.60},
      {id: 'trap-3', gameId: 'g-3', market: 'result', side: 'home', odds: 2.0, modelProbability: 0.42},
      {id: 'stale-4', gameId: 'g-4', market: 'assists', side: 'over', odds: 1.85, modelProbability: 0.58, stale: true},
    ],
  });
  assert.equal(xray.legCount, 4);
  assert.ok(xray.warningsCount >= 3);
  assert.equal(xray.trimmedBestSlip.legs.length, 2);
  assert.equal(xray.trimmedBestSlip.strippedCount, 2);
  assert.ok(xray.trimmedBestSlip.jointProbability > xray.fullSlip.jointProbability);
  assert.equal(xray.fullSlip.combinedOdds, 9.25);
  assert.equal(xray.trimmedBestSlip.expectedValue, null);
  assert.equal(xray.trimmedBestSlip.recommendedStake, null);
  db.close();
});

test('routes GET /api/edges and POST /api/slip-xray and respects configurable excludedTeams', async () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);

  let edgeReply = null;
  const handled = await handleEdgesRequest({
    db,
    url: new URL('http://localhost/api/edges?sport=all&minEdge=0.02&cutoff=2026-12-08T13:00:00.000Z'),
    req: {method: 'GET'},
    memoByDbVersion: (_d, _k, fn) => fn(),
    readJsonBody: async () => ({}),
    send: (status, payload) => { edgeReply = {status, payload}; },
  });
  assert.equal(handled, true);
  assert.equal(edgeReply.status, 200);
  assert.equal(edgeReply.payload.counts.total, 2);

  let xrayReply = null;
  await handleEdgesRequest({
    db,
    url: new URL('http://localhost/api/slip-xray'),
    req: {method: 'POST'},
    memoByDbVersion: (_d, _k, fn) => fn(),
    readJsonBody: async () => ({
      bankroll: 100,
      quotedOdds: 2.71,
      legs: [
        {id: 'l1', gameId: 'g1', odds: 1.95, modelProbability: 0.62},
        {id: 'l2', gameId: 'g2', odds: 1.90, modelProbability: 0.58},
      ],
    }),
    send: (status, payload) => { xrayReply = {status, payload}; },
  });
  assert.equal(xrayReply.status, 200);
  assert.equal(xrayReply.payload.fullSlip.combinedOdds, 2.71);
  assert.equal(xrayReply.payload.approvedCount, 0);
  assert.equal(xrayReply.payload.trimmedBestSlip.legs.length, 0);
  assert.equal(xrayReply.payload.fullSlip.recommendedStake, null);

  const customAllowed = buildTicketExport([{
    id: 'mu-1', provider: 'sportybet', eventId: 'evt-mu', homeTeam: 'Manchester United', awayTeam: 'Arsenal',
    marketLabel: 'Over/Under', selectionLabel: 'Over', line: 2.5, odds: 1.9,
  }], {excludedTeams: []});
  assert.equal(customAllowed.eligible.length, 1);
  db.close();
});

test('suppresses cup match edges when either team lacks tracked domestic results in the Edge Screener by default', () => {
  const db = openDb(':memory:');
  unifiedEdgesFixture(db);
  db.exec(`
    INSERT INTO football_competitions (id, name, country, kind) VALUES ('uefa-champions-league', 'UEFA Champions League', NULL, 'cup');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000002, 'uefa-champions-league', '2026/27', 'split');
    INSERT INTO football_teams (id, name, country) VALUES ('fb-minnow', 'Minnow FC', NULL);
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status)
      VALUES ('fm-ucl-up', 1000002, '2026-12-09', '2026-12-09T20:00:00.000Z', 'fb-h', 'fb-minnow', 'scheduled');
    INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
      VALUES ('fr-ucl-1', 'uefa-champions-league', '2026/27', 'football-poisson-form', '2.0', '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', 1, 'succeeded', '{}');
  `);
  db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
    VALUES ('fp-ucl-1', 'fr-ucl-1', 'fm-ucl-up', '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', '{}', ?, '{}')`).run(JSON.stringify({
    marketOdds: {bookmaker: 'sportybet', stale: false, sourceEventId: 'sb-ucl-1', capturedAt: '2026-12-08T11:00:00.000Z'},
    recommendations: [
      {market: 'result', selection: 'away', odds: 4.5, probability: 0.35, edge: 0.128, expectedValue: 0.575, recommended: true},
      {market: 'result', selection: 'draw', odds: 4.2, probability: 0.28, edge: 0.042, expectedValue: 0.176, recommended: true},
      {market: 'total25', selection: 'over', odds: 1.5, probability: 0.72, edge: 0.08, expectedValue: 0.08, recommended: true},
    ],
  }));

  const defaultEdges = listUnifiedEdges(db, {sport: 'football', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.deepEqual(defaultEdges.edges.filter(e => e.gameId === 'fm-ucl-up'), []);

  const unfiltered = listUnifiedEdges(db, {sport: 'football', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z', suppressUntrackedCupLongshots: false});
  const unfilteredUcl = unfiltered.edges.filter(e => e.gameId === 'fm-ucl-up').map(e => `${e.market}:${e.side}`).sort();
  assert.deepEqual(unfilteredUcl, ['result:away', 'result:draw', 'total25:over']);

  // A domestic match finished after the forecast cutoff (or missing result_observed_at) must not leak back.
  db.exec(`
    INSERT INTO football_teams (id, name, country) VALUES ('fb-minnow-opp', 'League Rival', 'LeagueLand');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, result_observed_at) VALUES
      ('fm-minnow-post-cutoff', 1000001, '2026-12-08', '2026-12-08T19:00:00.000Z', 'fb-minnow', 'fb-minnow-opp', 'finished', 1, 0, '2026-12-08T21:00:00.000Z'),
      ('fm-minnow-late-result', 1000001, '2026-12-08', '2026-12-08T09:00:00.000Z', 'fb-minnow', 'fb-minnow-opp', 'finished', 1, 0, '2026-12-08T14:00:00.000Z'),
      ('fm-minnow-unverified-result', 1000001, '2026-12-08', '2026-12-08T09:00:00.000Z', 'fb-minnow', 'fb-minnow-opp', 'finished', 1, 0, NULL);
  `);
  const postCutoffCheck = listUnifiedEdges(db, {sport: 'football', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.deepEqual(postCutoffCheck.edges.filter(e => e.gameId === 'fm-ucl-up'), []);

  // Once a domestic result was observed on or before the forecast cutoff, the team counts as tracked.
  db.exec(`
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, result_observed_at)
      VALUES ('fm-minnow-pre-cutoff', 1000001, '2026-12-08', '2026-12-08T09:00:00.000Z', 'fb-minnow', 'fb-minnow-opp', 'finished', 2, 1, '2026-12-08T11:30:00.000Z');
  `);
  const preCutoffCheck = listUnifiedEdges(db, {sport: 'football', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.deepEqual(preCutoffCheck.edges.filter(e => e.gameId === 'fm-ucl-up').map(e => `${e.market}:${e.side}`).sort(), ['result:away', 'result:draw', 'total25:over']);
  db.close();
});

test('migration 024 leaves legacy finished matches without synthetic result_observed_at so cup guardrails stay safe', () => {
  const db = openDb(':memory:', {migrate: false});
  for (const migration of MIGRATIONS.filter(entry => entry.version < 24)) {
    db.exec(migration.sql);
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(migration.version, migration.name, '2026-12-08T00:00:00.000Z');
  }
  db.exec(`
    INSERT INTO football_competitions (id, name, country, kind) VALUES
      ('premier-league', 'Premier League', 'England', 'league'),
      ('uefa-champions-league', 'UEFA Champions League', NULL, 'cup');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES
      (1000001, 'premier-league', '2026/27', 'split'),
      (1000002, 'uefa-champions-league', '2026/27', 'split');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('flashscore', 'premier-league', '2026/27', '2026-11-29T00:00:00.000Z', '2026-11-29T00:05:00.000Z', 'succeeded');
    INSERT INTO football_teams (id, name, country) VALUES
      ('fb-minnow', 'Minnow FC', NULL),
      ('fb-opp', 'League Rival', 'England'),
      ('fb-giant', 'Giant FC', 'England');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score) VALUES
      ('fm-legacy-fin', 1000001, '2026-12-08', '2026-12-08T09:00:00.000Z', 'fb-minnow', 'fb-opp', 'finished', 1, 0),
      ('fm-ucl-up', 1000002, '2026-12-09', '2026-12-09T20:00:00.000Z', 'fb-giant', 'fb-minnow', 'scheduled', NULL, NULL);
    INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
      VALUES ('fr-ucl-mig', 'uefa-champions-league', '2026/27', 'football-poisson-form', '2.0', '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', 1, 'succeeded', '{}');
  `);
  db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
    VALUES ('fp-ucl-mig', 'fr-ucl-mig', 'fm-ucl-up', '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z', '{}', ?, '{}')`).run(JSON.stringify({
    marketOdds: {bookmaker: 'sportybet', stale: false, sourceEventId: 'sb-ucl-mig', capturedAt: '2026-12-08T11:00:00.000Z'},
    recommendations: [
      {market: 'result', selection: 'away', odds: 10.5, probability: 0.24, edge: 0.145, expectedValue: 1.52, recommended: true},
      {market: 'total25', selection: 'over', odds: 1.5, probability: 0.72, edge: 0.08, expectedValue: 0.08, recommended: true},
    ],
  }));

  applyMigrations(db);
  assert.equal(db.prepare('SELECT result_observed_at AS observed FROM football_matches WHERE id = ?').get('fm-legacy-fin').observed, null);
  const edges = listUnifiedEdges(db, {sport: 'football', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.deepEqual(edges.edges.filter(e => e.gameId === 'fm-ucl-up'), []);
  db.close();
});

test('Slip pricing uses only the exact quote, never the product of odds', () => {
  const legs = ['a','b'].map(gameId => ({gameId, odds: 2, modelProbability: 0.6}));
  const unpriced = analyzeSlipXRay(null, {evaluatePick: approveAll, legs});
  for (const slip of [unpriced.fullSlip, unpriced.trimmedBestSlip]) {
    assert.equal(slip.jointProbability, 0.36);
    for (const key of ['combinedOdds','expectedValue','quarterKelly','recommendedStake']) assert.equal(slip[key], null);
  }
  const quoted = analyzeSlipXRay(null, {evaluatePick: approveAll, legs, quotedOdds: 2.5});
  assert.equal(quoted.fullSlip.expectedValue, -0.1);
  assert.equal(quoted.trimmedBestSlip.combinedOdds, 2.5);
  assert.equal(quoted.fullSlip.recommendedStake, 0);
  assert.equal(analyzeSlipXRay(null, {evaluatePick: approveAll, legs, maxKeep: 1, quotedOdds: 2.5}).trimmedBestSlip.combinedOdds, 2);
  assert.equal(analyzeSlipXRay(null, {evaluatePick: approveAll, legs: [legs[0]], quotedOdds: 4}).fullSlip.combinedOdds, 2);
  for (const quotedOdds of [1, 0, Infinity, '2.5']) assert.throws(() => analyzeSlipXRay(null, {evaluatePick: approveAll, legs, quotedOdds}), /quotedOdds/);
});

test('a same-game slip gets no expected value or stake from an assumed correlation', () => {
  const legs = ['a', 'b'].map(id => ({id, gameId: 'g', sport: 'football', market: `m-${id}`, side: 'over', odds: 2, modelProbability: 0.6}));
  const slip = analyzeSlipXRay(null, {legs, quotedOdds: 4, evaluatePick: approveAll}).fullSlip;
  assert.equal(slip.correlationAssumed, true);
  assert.equal(slip.expectedValue, null);
  assert.equal(slip.recommendedStake, null);
});

test('a slip is priced from the bookmaker probability and gets no stake while any leg is unproven', () => {
  const legs = ['a', 'b'].map(gameId => ({gameId, sport: 'basketball', market: 'points', odds: 1.9, modelProbability: 0.7, marketProbability: 0.48}));
  const slip = analyzeSlipXRay(null, {legs, quotedOdds: 3.61});
  assert.equal(slip.fullSlip.jointProbability, 0.2304, 'two model probabilities of 70% would have claimed 49%');
  assert.ok(slip.fullSlip.expectedValue < 0);
  assert.equal(slip.fullSlip.recommendedStake, null);
  assert.deepEqual(slip.legs[0].warnings, ['market-not-proven', 'negative-ev']);
  const oneSided = analyzeSlipXRay(null, {legs: [{...legs[0], marketProbability: null}]});
  assert.equal(oneSided.fullSlip.expectedValue, null, 'no fair price means no return estimate');
  assert.equal(oneSided.legs[0].slipProbability, 1 / 1.9, 'without the other side, use the quoted price and never the raw model');
  const oneApproved = analyzeSlipXRay(null, {legs: [legs[0], {...legs[1], market: 'threes'}], quotedOdds: 3.61,
    evaluatePick: leg => leg.market === 'threes' ? approveAll(leg) : judgePick(leg)});
  assert.equal(oneApproved.fullSlip.recommendedStake, null);
  assert.deepEqual(oneApproved.trimmedBestSlip.legs.map(leg => leg.market), ['threes']);
});

test('main handler accepts quoted slip POST and serves aggregate paper results', async t => {
  const {Readable} = require('node:stream');
  const {createHandler} = require('../server/index');
  const db = openDb(':memory:');
  t.after(() => db.close());
  unifiedEdgesFixture(db);
  const handle = createHandler({db});
  async function request(url, payload) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload || {}))]),
      {url, headers: {host: 'localhost'}, method: payload ? 'POST' : 'GET'});
    const response = {};
    await handle(req, {writeHead(status) {response.status = status;}, end(body) {response.data = JSON.parse(body.toString());}});
    return response;
  }
  const slip = await request('/api/slip-xray', {quotedOdds: 2.9,
    legs: ['a','b'].map(gameId => ({gameId, odds: 2, modelProbability: 0.6}))});
  assert.equal(slip.status, 200);
  assert.equal(slip.data.fullSlip.combinedOdds, 2.9);
  assert.equal((await request('/api/edges/paper?season=invalid')).status, 400);
  const url = '/api/edges/paper?season=2026/27';
  assert.equal((await request(url)).data.games, 0);
  const snapshot = {recommendedMarkets: [{market: 'points', side: 'over', line: 26.5, odds: 2, modelProbability: 0.75}],
    markets: {points: {capturedAt: '2026-12-08T11:30:00Z', line: 26.5, over: {odds: 2}, under: {odds: 2}}}};
  db.prepare('UPDATE player_predictions SET feature_snapshot_json=?, actual_json=?').run(JSON.stringify(snapshot), '{"points":25}');
  const result = await request(url);
  assert.equal(result.status, 200);
  assert.equal(result.data.entries, undefined);
  assert.equal(result.data.analysis.byGame[0].label, '2026-12-09 Miami Heat at Boston Celtics');
  assert.equal(result.data.analysis.comparison.marketBrier, 0.25);
  assert.equal(result.data.analysis.comparison.modelBrier, 0.5625);
  assert.equal(result.data.analysis.strategies.at(-1).profit, -1);
  assert.equal(result.data.analysis.bands[0].hitRate, 0);
});

test('historical props require matching sides, game, player and pregame timestamp, and replay safely', t => {
  const {historicalProps} = require('../server/import-historical-props');
  const db = openDb(':memory:');
  t.after(() => db.close());
  unifiedEdgesFixture(db);
  const options = {season: '2026/27', book: 'example'};
  const outcomes = ['Over','Under'].map(name => ({name, description: 'Jayson Tatum', point: 25.5, price: 1.9}));
  const snapshot = {timestamp: '2026-12-08T11:30:00Z', data: {sport_key: 'basketball_nba', home_team: 'Boston Celtics',
    away_team: 'Miami Heat', commence_time: '2026-12-09T01:00:00Z',
    bookmakers: [{key: options.book, markets: [{key: 'player_points', outcomes}]}]}};
  outcomes.push({...outcomes[0], point: 26.5}, {...outcomes[1], description: 'Unknown'});
  const preview = historicalProps(db, snapshot, options);
  assert.equal(preview.inserted, 0);
  assert.equal(preview.matched, 1);
  assert.equal(preview.incompletePairs, 1);
  assert.equal(preview.skippedOutcomes, 1);
  assert.equal(historicalProps(db, snapshot, {...options, apply: true}).inserted, 1);
  assert.equal(historicalProps(db, snapshot, {...options, apply: true}).inserted, 0);
  assert.throws(() => historicalProps(db, {...snapshot, timestamp: snapshot.data.commence_time}, options), /precede/);
  outcomes.push({...outcomes[0], price: 3});
  assert.throws(() => historicalProps(db, snapshot, options), /Conflicting/);
  assert.throws(() => historicalProps(db, {...snapshot, data: {...snapshot.data, bookmakers: null}}, options), /historical NBA event/);
  assert.throws(() => historicalProps(db, {...snapshot, data: {...snapshot.data, bookmakers: [{key: options.book, markets: null}]}}, options), /markets must be an array/);
});

test('winningPath filter restricts NBA edges to 70-90%, non-bleeders, and blended EV > 5%, prioritizing soft markets', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  unifiedEdgesFixture(db);
  db.prepare('UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = ?').run(JSON.stringify({
    recommendedMarkets: [
      {market: 'points', side: 'over', line: 26.5, odds: 2.0, modelProbability: 0.78, edge: 0.28, expectedValue: 0.56},
      {market: 'assists', side: 'over', line: 5.5, odds: 2.0, modelProbability: 0.80, edge: 0.30, expectedValue: 0.60},
      {market: 'rebounds', side: 'over', line: 8.5, odds: 2.0, modelProbability: 0.92, edge: 0.42, expectedValue: 0.84},
      {market: 'threes', side: 'over', line: 2.5, odds: 1.50, modelProbability: 0.70, edge: 0.033, expectedValue: 0.05},
      {market: 'turnovers', side: 'over', line: 2.5, odds: 2.10, modelProbability: 0.78, edge: 0.304, expectedValue: 0.638},
      {market: 'personalFouls', side: 'under', line: 2.5, odds: 1.95, modelProbability: 0.75, edge: 0.237, expectedValue: 0.4625},
    ],
    markets: {
      points: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', over: {odds: 2.0}, under: {odds: 1.85}},
      assists: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', over: {odds: 2.0}, under: {odds: 1.85}},
      rebounds: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', over: {odds: 2.0}, under: {odds: 1.85}},
      threes: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', over: {odds: 1.50}, under: {odds: 2.50}},
      turnovers: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', over: {odds: 2.10}, under: {odds: 1.75}},
      personalFouls: {provider: 'stake', capturedAt: '2026-12-08T11:30:00.000Z', over: {odds: 1.85}, under: {odds: 1.95}},
    },
  }), 'pp-1');

  const unfiltered = listUnifiedEdges(db, {sport: 'basketball', season: '2026/27', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z'});
  assert.equal(unfiltered.counts.basketball, 6);

  const filtered = listUnifiedEdges(db, {sport: 'all', season: '2026/27', minEdge: 0.02, cutoffAt: '2026-12-08T13:00:00.000Z', winningPath: true});
  assert.equal(filtered.counts.basketball, 2);
  assert.equal(filtered.counts.footballMatch, 0);
  assert.deepEqual(filtered.edges.map(e => e.market), ['personalFouls', 'turnovers']);
  assert.equal(filtered.edges[0].softMarket, true);
  assert.equal(filtered.edges[0].winningPath, true);
  assert.ok(filtered.edges[0].blendedExpectedValue > 0.05);

  let response;
  await handleEdgesRequest({
    db,
    url: new URL('http://localhost/api/edges?sport=basketball&season=2026/27&winningPath=true&cutoff=2026-12-08T13:00:00.000Z'),
    req: {},
    readJsonBody: async () => ({}),
    memoByDbVersion: (_db, _key, fn) => fn(),
    send: (status, body) => { response = {status, body}; },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.counts.basketball, 2);
  assert.deepEqual(response.body.edges.map(e => e.market), ['personalFouls', 'turnovers']);
});

test('the edge workbench panel tolerates a slip price that was never typed', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'app', 'edges-panel.js'), 'utf8');
  // state.edgeWorkbench starts without a quote, so reading .trim() on it threw and aborted the whole Predictions render.
  assert.doesNotMatch(source, /wb\.quote\.trim\(\)\s*\?/);
  assert.match(source, /String\(wb\.quote \?\? ''\)\.trim\(\)/);
});

test('the edge list looks up upcoming games instead of reading every prediction and player quote', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const plans = new Map();
  const recorder = new Proxy(db, {
    get(target, name) {
      const value = target[name];
      if (typeof value !== 'function') return value;
      if (name !== 'prepare') return value.bind(target);
      return sql => {
        // node:sqlite binds missing parameters as NULL, and a query plan does not depend on their values.
        if (/^\s*(?:WITH|SELECT)/.test(sql)) plans.set(sql, target.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(row => row.detail).join('\n'));
        return target.prepare(sql);
      };
    },
  });
  listUnifiedEdges(recorder, {sport: 'all', season: '2026/27', cutoffAt: '2026-12-08T13:00:00.000Z'});
  // The edge list no longer reads player props; the research endpoint still does, so its lookup is checked directly.
  require('../server/football-player-props').listFootballPlayerProps(recorder, {cutoffAt: '2026-12-08T13:00:00.000Z'});
  const planFor = pattern => [...plans].find(([sql]) => pattern.test(sql))?.[1] || '';
  assert.match(planFor(/player_predictions pp/), /SEARCH pp USING INDEX player_predictions_game_idx \(game_id=\?\)/);
  assert.match(planFor(/entity_type = 'player' AND q\.match_id = m\.id/), /SEARCH q (?:EXISTS )?USING COVERING INDEX \S+ \(entity_type=\? AND match_id=\?/);
});
