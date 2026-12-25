'use strict';
// Runs the real HTTP server on an in-memory database and checks every route the page uses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('../server/db');
const {seedSample} = require('../server/seed');
const {importHistoricalDataset} = require('../server/history');
const {createServer} = require('../server/index');
const {startImportRun} = require('../server/canonical-store');
const {promoteNbaBatch} = require('../server/promote-nba-batch');
const {importMarketLines} = require('../server/market-lines');

async function withServer(setup, fn) {
  const db = openDb(':memory:');
  setup(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
}

async function pageSource(base) {
  const page = await (await fetch(`${base}/`)).text();
  const sources = [...page.matchAll(/<script src="([^"]+)"[^>]*><\/script>/g)].map(match => match[1]);
  // Feature scripts are loaded on demand in the browser. Include them here so
  // source-level contract tests still inspect the complete application surface.
  const lazyModules = ['/app/history.js', '/app/prediction-core.js', '/app/prediction-panels.js', '/app/football-predictions.js', '/app/profile.js', '/app/basketball-lineup.js', '/app/match.js'];
  const allSources = [...new Set([...sources, ...lazyModules])];
  const modules = await Promise.all(allSources.map(async source => `${source}\n${await (await fetch(`${base}${source}`)).text()}`));
  return `${page}\n${modules.join('\n')}`;
}

const seeded = db => { seedSample(db, 'football'); seedSample(db, 'basketball'); };
const historyFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'historical-football.json'), 'utf8'));
const historySeeded = db => importHistoricalDataset(db, historyFixture, {now: () => '2026-11-20T13:00:00.000Z'});

test('malformed request targets return 400 without terminating the server', async () => {
  const db = openDb(':memory:');
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const net = require('node:net');
  const response = await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let body = '';
    socket.on('data', chunk => { body += chunk; });
    socket.on('error', reject);
    socket.on('end', () => resolve(body));
    socket.end('GET //[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  });
  assert.match(response, /400 Bad Request/);
  await new Promise(resolve => server.close(resolve));
  db.close();
});

test('database route failures return 500 JSON without terminating the server', async () => {
  const db = {prepare() { throw new Error('simulated database failure'); }};
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/api/status`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {error: 'internal server error'});
  await new Promise(resolve => server.close(resolve));
});

test('GET /api/agents/insights reports agent health and decision totals', () => withServer(db => {
  db.prepare(`INSERT INTO agent_runs
    (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
    VALUES ('insight-run', 'head-analyst', '1', 'basketball', '2026/27', '{}', 'insight-hash', 'completed', '2026-12-18T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO agent_runs
    (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
    VALUES ('insight-run-2', 'head-analyst', '1', 'basketball', '2026/27', '{}', 'insight-hash-2', 'blocked', '2026-12-18T00:01:00.000Z')`).run();
  db.prepare(`INSERT INTO agent_runs
    (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
    VALUES ('insight-run-3', 'market-intelligence', '1', 'basketball', '2026/27', '{}', 'insight-hash-3', 'completed', '2026-12-18T00:02:00.000Z')`).run();
}, async base => {
  const response = await fetch(`${base}/api/agents/insights?season=2026/27&limit=1`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.totals.executions, 3);
  assert.equal(body.runs.length, 1);
  assert.equal(body.agents[0].agentName, 'head-analyst');
  assert.ok(body.agents.find(agent => agent.agentName === 'market-intelligence')?.lastRun);
  const invalid = await fetch(`${base}/api/agents/insights?limit=0`);
  assert.equal(invalid.status, 400);
}));

test('GET /api/agents/insights supports football as a shared sport scope', () => withServer(db => {
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
    VALUES ('football-insight-run', 'data-integrity', '1', 'football', '2026/27', '{}', 'football-insight-hash', 'completed', '2026-12-18T00:00:00.000Z')`).run();
}, async base => {
  const response = await fetch(`${base}/api/agents/insights?sport=football&season=2026/27`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.sport, 'football');
  assert.equal(body.totals.executions, 1);
}));

test('GET /api/agents/insights returns five-section dashboard data including skipped reasons and readiness', () => withServer(db => {
  db.prepare(`INSERT INTO agent_runs
    (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at, completed_at, result_json)
    VALUES ('r-int', 'data-integrity', '1', 'basketball', '2026/27', '{}', 'h-int', 'completed', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:01.000Z', ?)`)
    .run(JSON.stringify({publicationAllowed: true, report: {forecasts: 12, recommendations: 4, ledgerSelections: 2, staleQuotes: {count: 0}}}));
  db.prepare(`INSERT INTO agent_runs
    (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at, completed_at, result_json)
    VALUES ('r-ana', 'prediction-analyst', '1', 'basketball', '2026/27', '{}', 'h-ana', 'skipped', '2026-12-18T00:00:01.000Z', '2026-12-18T00:00:02.500Z', ?)`)
    .run(JSON.stringify({status: 'skipped', analyzed: 0, decisions: 0}));
  db.prepare(`INSERT INTO agent_evidence
    (id, agent_run_id, source_type, source_url, observed_at, content_hash, evidence_json, created_at)
    VALUES ('ev-1', 'r-int', 'espn-injuries', 'https://site.api.espn.com/injuries', '2026-12-18T00:00:00.000Z', 'eh-1', '{}', '2026-12-18T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO agent_findings
    (id, agent_run_id, finding_type, severity, summary, evidence_ids_json, recommendation, status, fingerprint, created_at, updated_at)
    VALUES ('f-1', 'r-int', 'STALE_QUOTES', 'medium', '2 quotes expired', '["ev-1"]', 'refresh_odds', 'open', 'fp-1', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z')`).run();
}, async base => {
  const response = await fetch(`${base}/api/agents/insights?season=2026/27&limit=10`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.totals.skipped, 1);
  assert.equal(body.totals.evidence, 1);
  assert.equal(body.overview.readiness.publicationAllowed, true);
  assert.equal(body.overview.readiness.forecasts, 12);
  assert.equal(body.overview.readiness.unresolvedPlayers, null);
  assert.equal(body.overview.outstandingIssues.length, 1);
  assert.equal(body.runs.find(r => r.id === 'r-ana')?.durationMs, 1500);
  assert.match(body.runs.find(r => r.id === 'r-ana')?.reason || '', /0 selections/i);
  assert.equal(body.research.sources[0].sourceType, 'espn-injuries');
  assert.equal(body.selections.counts.total, 0);
  assert.equal(body.performance.baseline.totalSelections, 0);
  const limited = await (await fetch(`${base}/api/agents/insights?season=2026/27&limit=1`)).json();
  assert.equal(limited.runs.length, 1);
  assert.equal(limited.activity.avgDurationMs, 1250);
}));

test('GET /api/agents/insights excludes post-tipoff decisions from performance cohorts', () => withServer(db => {
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p-1', 'basketball', 'Test Player', '2026-12-01T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    VALUES ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
           ('g-null', 'basketball', 'NBA', '2026/27', '', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', 'succeeded', '{}'),
           ('pr-late', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T02:00:00.000Z', '2026-12-18T02:00:00.000Z', 'succeeded', '{}')`).run();
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
    VALUES ('pp-1', 'pr-1', 'g-1', 'p-1', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '{}', '{}', '{}', '{}'),
           ('pp-late', 'pr-late', 'g-1', 'p-1', '2026-12-18T02:00:00.000Z', '2026-12-18T02:00:00.000Z', '{}', '{}', '{}', '{}'),
           ('pp-null', 'pr-1', 'g-null', 'p-1', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '{}', '{}', '{}', '{}')`).run();
  db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, snapshot_json, created_at)
    VALUES ('sel-1', 'sk-1', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'points', 'over', 19.5, 2.0, '{}', '2026-12-18T00:00:00.000Z'),
           ('sel-late', 'sk-late', 'pp-late', 'pr-late', 'g-1', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'points', 'over', 20.5, 2.0, '{}', '2026-12-18T00:00:00.000Z'),
           ('sel-post-cutoff', 'sk-pc', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-18T00:30:00.000Z', 'points', 'over', 22.5, 2.0, '{}', '2026-12-18T00:30:00.000Z'),
           ('sel-null', 'sk-null', 'pp-null', 'pr-1', 'g-null', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'points', 'over', 21.5, 2.0, '{}', '2026-12-18T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_selection_results (selection_id, revision, status, profit, graded_at, payload_json)
    VALUES ('sel-1', 1, 'won', NULL, '2026-12-18T04:00:00.000Z', '{}'),
           ('sel-late', 1, 'lost', -1, '2026-12-18T04:00:00.000Z', '{}'),
           ('sel-post-cutoff', 1, 'lost', -1, '2026-12-18T04:00:00.000Z', '{}'),
           ('sel-null', 1, 'lost', -1, '2026-12-18T04:00:00.000Z', '{}')`).run();
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
    VALUES ('ar-pre', 'prediction-analyst', '1', 'basketball', '2026/27', '{}', 'h-pre', 'completed', '2026-12-18T00:30:00.000Z'),
           ('ar-post', 'prediction-critic', '1', 'basketball', '2026/27', '{}', 'h-post', 'completed', '2026-12-18T05:00:00.000Z')`).run();
  db.prepare(`INSERT INTO agent_decisions (id, agent_run_id, selection_id, decision, reason_codes_json, supporting_evidence_json, opposing_evidence_json, decision_version, decided_at, fingerprint)
    VALUES ('d-pre', 'ar-pre', 'sel-1', 'supported', '[]', '[]', '[]', '1', '2026-12-18T00:30:00.000Z', 'fp-pre'),
           ('d-post', 'ar-post', 'sel-1', 'unsupported', '[]', '[]', '[]', '1', '2026-12-18T05:00:00.000Z', 'fp-post')`).run();
}, async base => {
  const body = await (await fetch(`${base}/api/agents/insights?season=2026/27`)).json();
  assert.equal(body.performance.baseline.totalSelections, 1);
  assert.equal(body.performance.agentAssisted.totalSelections, 1);
  assert.equal(body.performance.agentAssisted.wins, 1);
  assert.equal(body.performance.agentAssisted.profit, 1);
  assert.equal(body.performance.rejected.totalSelections, 0);
  assert.equal(body.selections.items.length, 1);
  assert.equal(body.selections.items[0].selectionId, 'sel-1');
  assert.equal(body.selections.items[0].decision, 'supported');
}));

function canonicalApiFixture(db) {
  const run = startImportRun(db, {id: 'api-run', season: '2026/27', requestedSource: 'fixture', selectedSource: 'fixture-provider', now: '2026-11-24T09:00:00.000Z'});
  const ids = ['api-home', 'api-away', 'api-game', 'player-home', 'player-away'];
  promoteNbaBatch(db, {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'fixture-provider',
    fetchedAt: '2026-11-24T09:00:00.000Z', requestedDate: '2026-11-24',
    teams: [
      {providerTeamId: 'api-home', name: 'API Home', sourceUrl: 'https://example.test/api-home'},
      {providerTeamId: 'api-away', name: 'API Away', sourceUrl: 'https://example.test/api-away'},
    ],
    games: [{
      providerGameId: 'api-game', scheduledAt: '2026-11-24T10:00:00.000Z', status: 'final',
      homeProviderTeamId: 'api-home', awayProviderTeamId: 'api-away', homeScore: 20, awayScore: 18,
      sourceUrl: 'https://example.test/api-game', payload: {id: 'api-game'},
      playerLines: [
        {providerPlayerId: 'api-player-home', providerName: 'API Home Player', providerTeamId: 'api-home', started: true, rawPosition: 'PG', minutes: 20, points: 20, counts: {gp: 1, min: 20, fga: 10, fgm: 6, tpa: 3, tpm: 2, fta: 3, ftm: 3, reb: 4, ast: 3, stl: 1, blk: 0, tov: 1}, rating: 8, sourceUrl: 'https://example.test/api-player-home'},
        {providerPlayerId: 'api-player-away', providerName: 'API Away Player', providerTeamId: 'api-away', started: false, rawPosition: 'C', minutes: 20, points: 18, counts: {gp: 1, min: 20, fga: 10, fgm: 6, tpa: 2, tpm: 1, fta: 5, ftm: 5, reb: 6, ast: 2, stl: 0, blk: 1, tov: 2}, rating: 7, sourceUrl: 'https://example.test/api-player-away'},
      ],
    }],
  }, {importRunId: run.id, now: '2026-11-24T09:00:00.000Z', idFactory: () => ids.shift()});
  db.prepare("INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES ('player-old', 'basketball', 'Old Season Player', NULL, '2026-11-24T09:00:00.000Z')").run();
}

test('GET /api/markets returns normalized market lines and validates filters', () => withServer(db => {
  canonicalApiFixture(db);
  importMarketLines(db, {
    provider: 'fixture-book', captureWindow: 't24', capturedAt: '2026-11-24T08:00:00.000Z', now: '2026-11-24T08:01:00.000Z',
    rows: [{gameId: 'api-game', playerId: 'player-home', market: 'points', line: 18.5, overOdds: 1.91, underOdds: 1.77}],
  });
}, async base => {
  const response = await fetch(`${base}/api/markets?gameId=api-game&playerId=player-home&market=points&before=2026-11-24T09:00:00.000Z`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.lines.length, 1);
  assert.equal(body.lines[0].line, 18.5);
  assert.equal(body.lines[0].stale, false);
  assert.equal(body.lines[0].captureWindow, 't24');
  const windowed = await fetch(`${base}/api/markets?gameId=api-game&playerId=player-home&market=points&captureWindow=t1`);
  assert.equal((await windowed.json()).lines.length, 0);
  const invalid = await fetch(`${base}/api/markets?gameId=bad%20id`);
  assert.equal(invalid.status, 400);
}));

test('GET /api/markets/history exposes opening, closing, and latest snapshots', () => withServer(db => {
  canonicalApiFixture(db);
  importMarketLines(db, {provider: 'fixture-book', capturedAt: '2026-11-24T07:00:00.000Z', now: '2026-11-24T07:01:00.000Z', rows: [
    {gameId: 'api-game', playerId: 'player-home', market: 'points', line: 18.5, overOdds: 1.91, underOdds: 1.91},
  ]});
  importMarketLines(db, {provider: 'fixture-book', capturedAt: '2026-11-24T08:30:00.000Z', now: '2026-11-24T08:31:00.000Z', rows: [
    {gameId: 'api-game', playerId: 'player-home', market: 'points', line: 19.5, overOdds: 1.84, underOdds: 2.01},
  ]});
}, async base => {
  const response = await fetch(`${base}/api/markets/history?gameId=api-game&playerId=player-home&market=points&side=over&line=20.5&odds=1.91`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.history.captures, 2);
  assert.equal(body.history.opening.line, 18.5);
  assert.equal(body.history.closing.line, 19.5);
  assert.equal(body.history.lineMovement, 1);
  // The line closed at 19.5, so an over at 20.5 needs one more point than the market asked for at the close.
  assert.deepEqual(body.closingLineValue, {available: true, lineValue: -1, priceValue: -0.07, favorable: false});
  for (const [side, line, lineValue, favorable] of [['over', 18.5, 1, true], ['under', 20.5, 1, true], ['under', 18.5, -1, false]]) {
    const {closingLineValue} = await (await fetch(`${base}/api/markets/history?gameId=api-game&playerId=player-home&market=points&side=${side}&line=${line}&odds=1.91`)).json();
    assert.equal(closingLineValue.lineValue, lineValue, `${side} ${line}`);
    assert.equal(closingLineValue.favorable, favorable, `${side} ${line}`);
  }
  assert.equal((await fetch(`${base}/api/markets/history?gameId=bad%20id`)).status, 400);
  assert.equal((await fetch(`${base}/api/markets/history?gameId=unknown-game`)).status, 404);
}));

test('GET /api/markets/history compares a pick with its own closing line, and reports no value without a price', () => withServer(db => {
  canonicalApiFixture(db);
  db.exec(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    SELECT 'upcoming-game', sport, league, season, '2099-01-01T00:00:00.000Z', 'scheduled', home_team_id, away_team_id, selected_source, updated_at
    FROM games WHERE id = 'api-game'`);
  const row = rest => ({gameId: 'api-game', playerId: 'player-home', ...rest});
  importMarketLines(db, {provider: 'fixture-book', capturedAt: '2026-11-24T08:30:00.000Z', now: '2026-11-24T08:31:00.000Z', rows: [
    row({market: 'points', line: 17.5, overOdds: 1.45, underOdds: 2.6}), row({market: 'points', line: 19.5, overOdds: 1.9, underOdds: 1.9}),
    row({market: 'points', selection: 'over', line: 24.5, odds: 3.4}), row({market: 'threes', selection: 'over', line: 2.5, odds: 1.8}),
    row({gameId: 'upcoming-game', market: 'points', line: 19.5, overOdds: 1.9, underOdds: 1.9}),
  ]});
}, async base => {
  const read = async query => (await fetch(`${base}/api/markets/history?gameId=api-game&playerId=player-home&${query}`)).json();
  const same = await read('market=points&side=over&line=17.5&odds=1.6');
  assert.equal(same.history.closing.line, 19.5);
  assert.equal(same.history.closingForLine.line, 17.5);
  assert.deepEqual(same.closingLineValue, {available: true, lineValue: 0, priceValue: -0.15, favorable: true});
  const moved = await read('market=points&side=over&line=24.5&odds=3.6');
  assert.deepEqual(moved.closingLineValue, {available: true, lineValue: -5, priceValue: -1.7, favorable: false});
  // The stored tip-off decides, whatever time the request names.
  const upcoming = await (await fetch(`${base}/api/markets/history?gameId=upcoming-game&playerId=player-home&market=points&side=over&line=19.5&odds=2&scheduledAt=2026-11-24T09:00:00.000Z`)).json();
  assert.equal(upcoming.history.closing.line, 19.5, 'the history still shows the latest price so far');
  assert.equal(upcoming.history.closingForLine, null);
  assert.equal(upcoming.closingLineValue.available, false, 'a game that has not started has no closing price');
  const unpriced = await read('market=threes&side=over&line=1.5&odds=1.4');
  assert.deepEqual(unpriced.closingLineValue, {available: false, lineValue: null, priceValue: null, favorable: null});
}));

test('GET /api/team-predictions returns both team sides and validates game ids', () => withServer(canonicalApiFixture, async base => {
  const response = await fetch(`${base}/api/team-predictions?gameId=api-game&season=2026%2F27&cutoff=2026-11-24T09:00:00.000Z`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.gameId, 'api-game');
  assert.ok(body.home && body.away && body.match);
  const invalid = await fetch(`${base}/api/team-predictions?gameId=no%20space`);
  assert.equal(invalid.status, 400);
}));

test('GET /api/same-game-multi returns research-only joint simulation output', () => withServer(() => {}, async base => {
  const legs = encodeURIComponent(JSON.stringify([
    {id: 'points-over', label: 'Player points over', probability: 0.6, correlation: 0.4},
    {id: 'team-total-over', label: 'Team total over', probability: 0.55, correlation: 0.4},
  ]));
  const response = await fetch(`${base}/api/same-game-multi?legs=${legs}&iterations=1000&seed=7`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.researchOnly, true);
  assert.equal(body.legs.length, 2);
  const invalid = await fetch(`${base}/api/same-game-multi?legs=bad`);
  assert.equal(invalid.status, 400);
}));

test('GET /api/same-game-multi can attach point-in-time learned correlations', () => withServer(canonicalApiFixture, async base => {
  const legs = encodeURIComponent(JSON.stringify([
    {id: 'home-points', playerId: 'player-home', metric: 'points', probability: 0.6},
    {id: 'away-points', playerId: 'player-away', metric: 'points', probability: 0.55},
  ]));
  const response = await fetch(`${base}/api/same-game-multi?gameId=api-game&season=2026%2F27&before=2026-11-25T00:00:00.000Z&legs=${legs}&iterations=1000&seed=7`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.learnedCorrelations.source, 'settled player-game box scores');
  assert.equal(body.learnedCorrelations.pairs[0].samples, 1);
  assert.equal(body.learnedCorrelations.pairs[0].correlation, null);
}));

test('GET /api/same-game-multi rejects weak recommendation legs', () => withServer(() => {}, async base => {
  const legs = encodeURIComponent(JSON.stringify([
    {id: 'winner', label: 'Marginal winner', probability: 0.51},
    {id: 'player', label: 'Marginal player prop', probability: 0.52},
  ]));
  const response = await fetch(`${base}/api/same-game-multi?legs=${legs}&iterations=1000&seed=7`);
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.match(body.error, /quality gate/);
}));

test('GET /api/ticket-plan returns bounded research-only ticket choices', () => withServer(() => {}, async base => {
  const legs = encodeURIComponent(JSON.stringify([
    {id: 'a', gameId: 'game-a', playerId: 'player-a', provider: 'stake', market: 'points', side: 'over', line: 20.5, odds: 2, modelProbability: 0.62, edge: 0.12, expectedValue: 0.24},
    {id: 'b', gameId: 'game-b', playerId: 'player-b', provider: 'stake', market: 'rebounds', side: 'under', line: 8.5, odds: 1.9, modelProbability: 0.6, edge: 0.07, expectedValue: 0.14},
    {id: 'stale', gameId: 'game-c', playerId: 'player-c', odds: 2, modelProbability: 0.7, edge: 0.2, expectedValue: 0.4, stale: true},
  ]));
  const response = await fetch(`${base}/api/ticket-plan?legs=${legs}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.researchOnly, true);
  assert.deepEqual(body.plan.eligible, []);
  assert.deepEqual(body.plan.rejected.map(item => [item.id, item.reasons]),
    [['a', ['market-not-proven']], ['b', ['market-not-proven']], ['stale', ['stale-market']]]);
  const invalid = await fetch(`${base}/api/ticket-plan?legs=bad`);
  assert.equal(invalid.status, 400);
}));

test('POST /api/ticket-plan accepts large ticket payloads without URL limits', () => withServer(() => {}, async base => {
  const legs = Array.from({length: 100}, (_, index) => ({id: `leg-${index}`, gameId: `game-${index}`, playerId: `player-${index}`, market: 'points', side: 'over', line: 20.5, odds: 2, modelProbability: 0.62, edge: 0.12, expectedValue: 0.24}));
  const response = await fetch(`${base}/api/ticket-plan`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({legs})});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.researchOnly, true);
  assert.equal(body.plan.rejected.length, 100);
}));

test('POST /api/ticket-export returns a read-only SportyBet checklist', () => withServer(() => {}, async base => {
  const response = await fetch(`${base}/api/ticket-export`, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({legs: [
      {id: 'az-psv', provider: 'sportybet', eventId: 'sr:match:123', homeTeam: 'AZ Alkmaar', awayTeam: 'PSV Eindhoven', market: 'btts', marketLabel: 'GG/NG', selection: 'yes', selectionLabel: 'Yes', odds: 1.38},
      {id: 'manu', provider: 'sportybet', eventId: 'sr:match:456', homeTeam: 'Manchester United', awayTeam: 'Everton', market: '1x2', marketLabel: '1X2', selection: 'home', selectionLabel: 'Home', odds: 1.4},
    ]}),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.researchOnly, true);
  assert.equal(body.export.researchOnly, true);
  assert.equal(body.export.eligible[0].eventUrl, 'https://www.sportybet.com/ng/sport/football/AZ_Alkmaar_vs_PSV_Eindhoven/sr%3Amatch%3A123');
  assert.deepEqual(body.export.rejected.map(row => [row.id, row.reasons]), [['manu', ['excluded-team:manchester-united']]]);
}));

test('POST /api/ticket-export rejects malformed JSON', () => withServer(() => {}, async base => {
  const response = await fetch(`${base}/api/ticket-export`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{bad'});
  assert.equal(response.status, 400);
}));

test('GET / returns the page as HTML, not as a JSON-encoded string', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  const text = await res.text();
  assert.ok(text.startsWith('<!DOCTYPE html>'), 'body should start with the doctype');
  assert.match(text, /<meta name="asset-version" content="[^"]+">/);
  assert.match(text, /<script src="\/app\/bootstrap\.js\?v=[^"]+" defer><\/script>/);
}));

test('serves the prediction table sort helper as JavaScript', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/prediction-sort.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  const text = await res.text();
  assert.match(text, /sortPredictionRows/);
}));

test('serves the refresh-safe view state helper as JavaScript', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/view-state.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  const text = await res.text();
  assert.match(text, /parseViewState/);
}));

test('serves the interaction scheduler helper as JavaScript', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/interaction-scheduler.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  const text = await res.text();
  assert.match(text, /requestAnimationFrame/);
  assert.match(text, /startViewTransition/);
}));

test('serves the app-owned select and date-range controls as JavaScript', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/controls.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  const text = await res.text();
  assert.match(text, /enhanceRangePicker/);
  assert.match(text, /filterOptions/);
}));

test('serves focused browser modules instead of one application script', () => withServer(seeded, async base => {
  const page = await (await fetch(`${base}/`)).text();
  const eagerModules = ['core', 'views', 'module-loader', 'runtime', 'bootstrap'];
  const {MODULES} = require('../public/app/module-loader');
  const lazyModulePaths = new Set(Object.values(MODULES).flat());
  for (const name of eagerModules) {
    assert.match(page, new RegExp(`<script src="/app/${name}\\.js\\?v=[^"]+" defer><\\/script>`));
    const response = await fetch(`${base}/app/${name}.js`);
    assert.equal(response.status, 200, name);
    assert.match(response.headers.get('content-type'), /^application\/javascript/);
    const source = await response.text();
    assert.ok(source.split(/\r?\n/).length <= 650, `${name} module is too large`);
  }
  for (const src of lazyModulePaths) {
    assert.doesNotMatch(page, new RegExp(`<script src="${src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\?v=[^"]+)?" defer><\\/script>`));
    const response = await fetch(`${base}${src}`);
    assert.equal(response.status, 200, src);
    assert.match(response.headers.get('content-type'), /^application\/javascript/);
    const source = await response.text();
    assert.ok(source.split(/\r?\n/).length <= 650, `${src} module is too large`);
  }
  const loader = await (await fetch(`${base}/app/module-loader.js`)).text();
  assert.match(loader, /MODULES/);
  assert.match(loader, /loadAppModule/);
  assert.match(loader, /loadForView/);
}));

test('serves the pinned Motion runtime and its adapter', () => withServer(seeded, async base => {
  const runtime = await fetch(`${base}/motion.js`);
  assert.equal(runtime.status, 200);
  assert.match(runtime.headers.get('content-type'), /^application\/javascript/);
  assert.match(runtime.headers.get('cache-control'), /immutable/);
  assert.match(await runtime.text(), /Motion/);
  const adapter = await fetch(`${base}/motion-adapter.js`);
  assert.equal(adapter.status, 200);
  assert.match(adapter.headers.get('content-type'), /^application\/javascript/);
  const adapterText = await adapter.text();
  assert.match(adapterText, /animateView/);
  assert.match(adapterText, /animateControl/);
  assert.match(adapterText, /animateCharts/);
}));

test('compresses large responses and revalidates them with ETags', () => withServer(seeded, async base => {
  const response = await fetch(`${base}/api/dataset?sport=basketball`, {headers: {'accept-encoding': 'br'}});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-encoding'), 'br');
  assert.equal(response.headers.get('vary'), 'Accept-Encoding');
  const etag = response.headers.get('etag');
  assert.ok(etag);
  const notModified = await fetch(`${base}/api/dataset?sport=basketball`, {headers: {'if-none-match': etag}});
  assert.equal(notModified.status, 304);
}));

test('caches static modules briefly while APIs remain revalidated separately', () => withServer(seeded, async base => {
  const module = await fetch(`${base}/app/core.js`);
  assert.match(module.headers.get('cache-control'), /max-age=60/);
  const api = await fetch(`${base}/api/status`);
  assert.equal(api.headers.get('cache-control'), 'no-store');
  const dataset = await fetch(`${base}/api/dataset?sport=basketball`);
  assert.match(dataset.headers.get('cache-control'), /private, max-age=30/);
  const history = await fetch(`${base}/api/history`);
  assert.match(history.headers.get('cache-control'), /private, max-age=300/);
}));

test('fingerprinted static assets receive long immutable caching', () => withServer(seeded, async base => {
  const page = await (await fetch(`${base}/`)).text();
  const match = page.match(/<script src="\/app\/core\.js\?v=([^"]+)"/);
  assert.ok(match, 'page should fingerprint app assets');
  const scripts = [...page.matchAll(/<script src="(\/[^"]+)"/g)].map(found => found[1]);
  assert.ok(scripts.some(src => src.startsWith('/shell.js')) && scripts.some(src => src.startsWith('/watchlist.js')));
  assert.deepEqual(scripts.filter(src => !src.includes('?v=')), [], 'every local script is fingerprinted, so a deploy never leaves a stale one');
  assert.match(page, /href="\/styles\/shell\.css\?v=[^"]+"/, 'the shell stylesheet is fingerprinted');
  const versioned = await fetch(`${base}/app/core.js?v=${encodeURIComponent(match[1])}`);
  assert.match(versioned.headers.get('cache-control'), /max-age=31536000/);
  assert.match(versioned.headers.get('cache-control'), /immutable/);
}));

test('serves the design stylesheets as CSS and rejects other names', () => withServer(seeded, async base => {
  for (const name of ['theme.css', 'app.css', 'components.css', 'shell.css']) {
    const res = await fetch(`${base}/styles/${name}`);
    assert.equal(res.status, 200, name);
    assert.match(res.headers.get('content-type'), /^text\/css/);
  }
  const theme = await (await fetch(`${base}/styles/theme.css`)).text();
  assert.match(theme, /--primary:#D97757/);
  assert.equal((await fetch(`${base}/styles/server.js`)).status, 404);
}));

test('player names have no decorative underline', () => withServer(seeded, async base => {
  const css = await (await fetch(`${base}/styles/app.css`)).text();
  const block = css.match(/\.pname\{([^}]*)\}/)?.[1] || '';
  assert.match(block, /text-decoration:none/);
  assert.doesNotMatch(block, /underline/);
}));

test('basketball full-court lineup has app-owned responsive styles', () => withServer(seeded, async base => {
  const css = await (await fetch(`${base}/styles/components.css`)).text();
  assert.match(css, /\.basketball-court\{/);
  assert.match(css, /\.court-marker:focus-visible/);
  assert.match(css, /\.court-marker\.is-selected/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\.court-center-circle/);
  assert.match(css, /\.court-key/);
  assert.match(css, /\.court-free-throw-line/);
  assert.match(css, /\.court-restricted/);
  assert.match(css, /\.court-arc/);
  assert.match(css, /\.court-hoop/);
  assert.match(css, /\.court-marker-portrait/);
  assert.match(css, /\.court-marker\{[^}]*background:transparent/);
  assert.match(css, /\.court-marker-portrait\{[^}]*background:transparent/);
  assert.match(css, /\.court-marker-role\{[^}]*background:transparent/);
  assert.match(css, /\.court-half\.away \[data-blineup-slot="C"\]\{left:50%;top:52%\}/);
  assert.match(css, /\.court-half\.home \[data-blineup-slot="C"\]\{left:50%;top:52%\}/);
  assert.match(css, /\.court-three-point-line/);
  assert.match(css, /\.court-corner-three/);
  assert.match(css, /\.lineup-player-portrait \.pic\{[^}]*margin-right:0/);
  assert.match(css, /\.lineup-team-columns/);
  assert.match(css, /\.court-half\.away\{left:0\}/);
  assert.match(css, /\.court-half\.home\{right:0\}/);
  assert.match(css, /\.court-unassigned\{[^}]*bottom:60px/);
  assert.match(css, /\.court-incomplete\{[^}]*bottom:36px/);
}));

test('the page exposes a dataset selector for live and historical sources', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.ok(text.includes('id="dataset"'), 'page should include the dataset selector');
  assert.ok(text.includes('loadHistory'), 'page should load historical dataset metadata');
  assert.match(text, /function teamLogo/);
  assert.match(text, /team-cell/);
  assert.match(text, /<script src="\/interaction-scheduler\.js\?v=[^"]+" defer><\/script>/);
  assert.match(text, /<script src="\/motion\.js\?v=[^"]+" defer><\/script>/);
  assert.match(text, /<script src="\/motion-adapter\.js\?v=[^"]+" defer><\/script>/);
}));

test('the page derives season labels from the loaded dataset', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.ok(text.includes('seasonFor'), 'page should have a dataset-season helper');
  assert.doesNotMatch(text, /2025\/26/, 'page should not hardcode the sample season');
}));

test('the page exposes a historical comparison view', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /view: 'history'/);
  assert.match(text, /id="view-history"/);
  assert.match(text, /loadHistoryComparison/);
}));

test('the page exposes the basketball game-log and Match Center hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /id="player-recent-form"/);
  assert.match(text, /id="player-game-log"/);
  assert.match(text, /id="player-team-schedule"/);
  assert.match(text, /view: 'match'/);
  assert.match(text, /id="view-match"/);
  assert.match(text, /loadPlayerGameLog/);
  assert.match(text, /loadGameCenter/);
  assert.match(text, /loadBasketballGames/);
  assert.match(text, /data-bmatch/);
  assert.match(text, /Lineups/);
  assert.match(text, /basketballCourtLineup/);
  assert.match(text, /basketball-lineup-inspector/);
  assert.match(text, /data-blineup-player/);
  assert.match(text, /lineupPlayerId/);
  assert.match(text, /data-blineup-close/);
  assert.match(text, /e\.key !== 'Escape'/);
  for (const role of ['PG', 'SG', 'SF', 'PF', 'C']) assert.match(text, new RegExp(`\\b${role}\\b`));
}));

test('the page exposes player prediction history hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /id="player-prediction-history"/);
  assert.match(text, /loadPredictionHistory/);
  assert.match(text, /renderPredictionHistorySummary/);
  assert.match(text, /predictionHistoryErrorChart/);
  assert.match(text, /predictionHistoryMetric/);
  assert.match(text, /id="predictionHistoryMetric"/);
  assert.match(text, /Minutes/);
  assert.match(text, /REB/);
  assert.match(text, /AST/);
  assert.match(text, /3PM/);
  assert.match(text, /Model health/);
  assert.match(text, /Model disagreement/);
  assert.match(text, /error trend/i);
  assert.match(text, /prediction-history-table/);
  assert.match(text, /Prediction history/);
  assert.match(text, /\/api\/predictions\/history/);
  assert.match(text, /row\.generatedAt/);
}));

test('prediction history keeps internal ids out of the UI and has an honest empty summary', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.doesNotMatch(text, /healthDate\(row\.scheduledAt\)<small class="dataset-meta">\$\{esc\(row\.gameId\)\}<\/small>/);
  assert.match(text, /prediction-history-empty/);
  assert.match(text, /No settled games yet/);
  assert.match(text, /recentRows\.length/);
  assert.match(text, /<h4>Model scorecard<\/h4>/);
  assert.match(text, /function predictionHistoryErrorValue[\s\S]*return 'n\/a'/);
}));

test('the page keeps pending errors empty, uses accessible percentile ordinals, and fits comparison tables on wide cards', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  const styles = await (await fetch(`${base}/styles/app.css`)).text();
  assert.match(text, /function ordinalSuffix/);
  assert.match(text, /ordinalSuffix\(Math\.round\(pc\)\)/);
  assert.match(text, /error !== null && Number\.isFinite\(Number\(error\)\)/);
  assert.match(styles, /@media\s*\(min-width:\s*1000px\)/);
  assert.match(styles, /\.ct\{min-width:0/);
}));

test('the page exposes safe source links and complete game-log pagination hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /function safeSourceUrl/);
  assert.match(text, /safeSourceUrl\(url\)/);
  assert.match(text, /protocol !== 'http:'/);
  assert.match(text, /data-detail-page/);
  assert.match(text, /data-detail-offset/);
  assert.match(text, /offset = 0/);
  assert.match(text, /matchAvailable/);
}));

test('the page exposes the Data Health view hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /view: 'health'/);
  assert.match(text, /id="view-health"/);
  assert.match(text, /loadDataHealth/);
  assert.match(text, /renderDataHealth/);
  assert.match(text, /\/api\/data-health/);
  assert.match(text, /Missing positions/);
  assert.match(text, /legacy data is stale/i);
}));

test('the page exposes the predictions view hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /view: 'predictions'/);
  assert.match(text, /id="view-predictions"/);
  assert.match(text, /loadPredictions/);
  assert.match(text, /renderPredictions/);
  assert.match(text, /\/api\/predictions/);
  assert.match(text, /section\('football-forecasts'[^\n]*\['football'\]/, 'predictions should be reachable from the Football view');
}));

test('the page exposes refresh-safe URL view state hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /\/view-state\.js/);
  assert.match(text, /const URL_STATE_API = window\.PlayerStatViewState;/);
  assert.doesNotMatch(text, /window\.PlayerStatViewState \|\| \(\(\) =>/);
  assert.match(text, /URL_STATE_API\.parseViewState/);
  assert.match(text, /URL_STATE_API\.buildViewUrl/);
  assert.match(text, /mode === 'push' \? 'pushState' : 'replaceState'/);
  assert.match(text, /applyUrlViewState/);
}));

test('app view navigation creates browser history entries and suppresses render-time replacement', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /function syncViewUrl\(\{mode = 'replace'\} = \{\}\)/);
  assert.match(text, /mode === 'push' \? 'pushState' : 'replaceState'/);
  assert.match(text, /function renderAll\(\{syncUrl = true\} = \{\}\)/);
  assert.match(text, /renderAll\(\{syncUrl:false\}\)/);
  assert.match(text, /syncViewUrl\(\{mode:'push'\}\)/);
  assert.match(text, /async function applyUrlViewState\(\{normalizeUrl = true\} = \{\}\)/);
  assert.match(text, /applyUrlViewState\(\{normalizeUrl:false\}\)/);
}));

test('prediction sub-navigation creates its own browser history entries', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /function withoutUrlSync\(update\)/);
  assert.match(text, /withoutUrlSync\(\(\) => renderPredictionSections\(\)\)/);
  assert.match(text, /withoutUrlSync\(\(\) => \{/);
}));

test('football Match Center details are browser-navigable and refresh-safe', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /if \(d\.fmatch\) \{[\s\S]*FOOTBALL\.matchId = d\.fmatch;[\s\S]*state\.match = \{gameId:d\.fmatch/);
  assert.match(text, /syncViewUrl\(\{mode:'push'\}\)/);
  assert.match(text, /FOOTBALL\.matchId = parsed\.gameId \|\| null/);
}));

test('navigation restores filter state and ignores stale asynchronous history restores', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /footballDatasetId/);
  assert.match(text, /parsed\.playerFilters/);
  assert.match(text, /parsed\.teamFilters/);
  assert.match(text, /parsed\.leaderFilters/);
  assert.match(text, /parsed\.historyFilters/);
  assert.match(text, /parsed\.footballMatchFilters/);
  assert.match(text, /if \(FOOTBALL\.date !== 'ALL' && !matchDays\.includes\(FOOTBALL\.date\)\) \{[\s\S]*FOOTBALL\.date = 'ALL';[\s\S]*state\.footballDate = 'ALL';/);
  assert.match(text, /api\/football\/predictions/);
  assert.match(text, /Football predictions/);
  assert.match(text, /let urlRestoreToken = 0/);
  assert.match(text, /if \(!applied\) return/);
}));

test('renders only the active view on shared navigation updates', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /if \(state\.view === 'predictions'\) \{[\s\S]*renderPredictionSlate\(\);[\s\S]*renderPredictions\(\);/);
  assert.match(text, /if \(state\.view === 'health'\) renderDataHealth\(\);/);
}));

test('the page loads the stylesheets instead of inlining them', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /<link rel="stylesheet" href="\/styles\/theme\.css\?v=[^"]+">/);
  assert.match(text, /<link rel="stylesheet" href="\/styles\/app\.css\?v=[^"]+">/);
  assert.match(text, /<link rel="stylesheet" href="\/styles\/components\.css\?v=[^"]+">/);
  assert.doesNotMatch(text, /<style>/);
  assert.doesNotMatch(text, /--bg:#/);
  assert.doesNotMatch(text, /var\(--accent\)/);
}));

test('the page includes a colour theme toggle that remembers the choice', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /id="themeToggle"/);
  assert.match(text, /psl-theme/);
}));

test('the app bar has the search shortcut and keeps the sport, dataset and advanced controls', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /id="cmdk"/);
  for (const id of ['datasetMeta', 'competitionPicker', 'seasonPicker', 'settingsToggle']) assert.match(text, new RegExp(`id="${id}"`), id);
  assert.match(text, /data-sport="football"/);
  assert.match(text, /id="dataset"/);
  assert.match(text, /id="adv"/);
}));

test('the shell has a sidebar, a phone bar and a More sheet, and its destinations reach every view', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  for (const id of ['shellNav', 'sidebarToggle', 'phoneBar', 'moreSheet', 'pageTitle', 'sectionNav', 'settingsPanel', 'shellNotice']) assert.match(text, new RegExp(`id="${id}"`), id);
  assert.match(text, /class="skip-link" href="#main"/);
  for (const view of ['players', 'teams', 'leaders', 'compare', 'history', 'match', 'predictions', 'health', 'insights']) assert.match(text, new RegExp(`view: '${view}'`), view);
  assert.match(text, /selected to compare[\s\S]{0,260}nav-badge/, 'the compare count stays visible on the Players item from every destination');
  assert.doesNotMatch(text, /class="tabs"/);
  assert.doesNotMatch(text, /id="moreMenu"/);
}));

test('the opponent table shades cells with the heat helper', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /PlayerViews\.heatBands/);
  assert.match(text, /heat-legend/);
  assert.match(text, /data-vsgo=/);
}));

test('the player profile has a hero card, toned stat tiles and a pass ring', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /class="hero"/);
  assert.match(text, /tileTones = \['primary', 'secondary', 'tertiary', 'neutral'\]/);
  assert.match(text, /PlayerViews\.ringDash/);
  assert.match(text, /class="ring-progress"/);
  assert.match(text, /pathLength="1" stroke-dasharray="1"/);
  assert.match(text, /id="player-game-log"/);
}));

test('the players view renders a mobile row list next to the table', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /player-list mobile-list/);
  assert.match(text, /prow-m/);
  assert.match(text, /desktop-table/);
}));

test('the other views reuse the Compare chart and the shared components', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  // Teams: percentile radar from Compare, with solid stat tiles
  assert.match(text, /function teamProfile\(t, s\)/);
  assert.match(text, /class="team-profile"/);
  assert.match(text, /<div class="stat stat--\$\{TILE_TONES\[i\]\}">/);
  // Match Center: scoreboard hero and the Compare head-to-head table
  assert.match(text, /function matchHero\(data, game\)/);
  assert.match(text, /class="hero match-hero"/);
  assert.match(text, /function matchTotalsCard\(data\)/);
  assert.match(text, /<table class="ct">/);
  // History: trend chart across seasons, with a placeholder div
  assert.match(text, /function historyTrend\(datasets, entries, metric\)/);
  assert.match(text, /id="historyTrend"/);
  assert.match(text, /lineChart\(series, labels, dec, 'Trend across seasons for'\)/);
  // Leaders: mobile rows beside the desktop table, and an empty state
  assert.match(text, /<div class="player-list" aria-label="Leaders">/);
  assert.match(text, /No players have at least/);
  // Predictions: settled actuals carry a direction mark and sign as text
  assert.match(text, /actual-\$\{side\}/);
  assert.match(text, /predictionActualUnder\(row\.actual, metric, row\.forecast\?\.\[metric\]\)/);
}));

test('football match routes reject bad input and unknown datasets', () => withServer(seeded, async base => {
  const missing = await fetch(`${base}/api/football/matches`);
  assert.equal(missing.status, 400);
  const badId = await fetch(`${base}/api/football/matches?dataset=abc`);
  assert.equal(badId.status, 400);
  const unknown = await fetch(`${base}/api/football/matches?dataset=999999`);
  assert.equal(unknown.status, 404);
  const datasets = await (await fetch(`${base}/api/football/match-datasets`)).json();
  assert.ok(Array.isArray(datasets.datasets));
}));

test('the players table has a grouped header row', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /<tr class="grp"><th colspan="5">Player<\/th><th colspan="\$\{active\.length\}">/);
}));

test('serves the player view helpers as JavaScript and loads them on the page', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/player-views.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  assert.match(await res.text(), /pickHighlights/);
  assert.match(await (await fetch(`${base}/`)).text(), /<script src="\/player-views\.js\?v=[^"]+" defer><\/script>/);
}));

test('the predictions view exposes fixture filters and calculation notes', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /id="predictionQ"/);
  assert.match(text, /id="predictionFixture"/);
  assert.match(text, /id="predictionTeam"/);
  assert.match(text, /id="predictionDate"/);
  assert.match(text, /id="predictionMinMinutes"/);
  assert.match(text, /last 10 completed games/);
  assert.match(text, /1\.25/);
}));

test('the predictions view exposes sortable column controls', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /function predictionSortTh/);
  assert.match(text, /data-pred-sort/);
  assert.match(text, /sortPredictionRows\(filteredPredictions\(predictions\)/);
  assert.match(text, /Click any column heading to sort ascending or descending/);
  assert.match(text, /data-pred-page/);
  assert.match(text, /data-pred-load-more/);
  assert.match(text, /limit=100&offset=0/);
  assert.match(text, /async function loadMorePredictions/);
  assert.match(text, /const pageSize = 50/);
  assert.match(text, /data-prediction-density/);
}));

test('the predictions view exposes performance evaluation hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /predictionEvaluation/);
  assert.match(text, /Selection ledger/);
  assert.match(text, /\/api\/predictions\/ledger/);
  assert.match(text, /ROI/);
  assert.match(text, /CLV/);
  assert.match(text, /loadPredictionEvaluation/);
  assert.match(text, /Prediction performance/);
  assert.match(text, /confidence calibration/i);
  assert.match(text, /scope:'season'/);
  assert.match(text, /predictionEvalPlayer/);
  assert.match(text, /predictionEvalFrom/);
  assert.match(text, /confidenceBand/);
  assert.match(text, /training-readiness/);
  assert.match(text, /ML readiness/);
  assert.match(text, /Model scorecard/);
  assert.match(text, /Season cumulative/);
  assert.match(text, /latest forecast run/i);
  assert.match(text, /What worked/);
  assert.match(text, /predictionActual/);
  assert.match(text, /did-not-play/);
  assert.match(text, /predictionInjuries/);
  assert.match(text, /loadPredictionInjuries/);
  assert.match(text, /\/api\/injuries/);
  assert.match(text, /actual-under/);
  assert.match(text, /Where the model works best/);
  assert.match(text, /predictionEvalDateRange/);
  assert.match(text, /data-range-picker/);
  assert.doesNotMatch(text, /type="date"/);
  assert.match(text, /controls\.js/);
  assert.ok(text.indexOf('data-prediction-panel="today"') < text.indexOf('id="predictionInjuries"') && text.indexOf('id="predictionInjuries"') < text.indexOf('data-prediction-panel="forecasts"'), 'injury report sits in Today, before the Forecasts section');
}));

test('the predictions view is split into five sections, one panel each', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  const sections = ['today', 'forecasts', 'accuracy', 'health', 'streaks'];
  for (const section of sections) {
    assert.match(text, new RegExp(`data-prediction-section="${section}"`));
    assert.match(text, new RegExp(`data-prediction-panel="${section}"`));
  }
  assert.match(text, /renderPredictionSections/);
  assert.match(text, /data-prediction-section="today" aria-selected="true"/, 'Today is the default section');
  const panelAt = section => text.indexOf(`data-prediction-panel="${section}"`);
  const inPanel = (id, section, next) => {
    const at = text.indexOf(`id="${id}"`);
    assert.ok(at > panelAt(section) && at < (next ? panelAt(next) : Infinity), `${id} should sit in the ${section} section`);
  };
  inPanel('predictionSlate', 'today', 'forecasts');
  inPanel('predictionInjuries', 'today', 'forecasts');
  inPanel('predictionQ', 'forecasts', 'accuracy');
  inPanel('predictions', 'forecasts', 'accuracy');
  inPanel('predictionEvaluation', 'accuracy', 'health');
  inPanel('predictionHealth', 'health');
  inPanel('predictionReadiness', 'health');
}));

test('the predictions view exposes model health hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /predictionHealth/);
  assert.match(text, /loadPredictionHealth/);
  assert.match(text, /renderPredictionHealth/);
  assert.match(text, /\/api\/predictions\/health/);
  assert.match(text, /Champion/);
  assert.match(text, /Challenger/);
}));

test('the predictions view exposes the daily research slate hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /id="predictionSlate"/);
  assert.match(text, /loadPredictionSlate/);
  assert.match(text, /renderPredictionSlate/);
  assert.match(text, /predictionSlateDate/);
  assert.match(text, /\/api\/slate/);
  assert.match(text, /defence #/);
  assert.match(text, /awaiting result/);
  assert.match(text, /slateTeamGroup/);
  assert.match(text, /prediction-slate-game/);
  assert.match(text, /data-slate-card/);
  assert.match(text, /addEventListener\('toggle'/);
  assert.match(text, /slate-game-body/);
  assert.match(text, /slate-conf/, 'the slate keeps the model confidence column');
  for (const basis of ['band50', 'middle', 'band80']) assert.match(text, new RegExp('data-range-basis="' + basis + '"'), 'range switch offers ' + basis);
  assert.match(text, /function dateStrip/);
  assert.match(text, /id="fmDate"/, 'football matches get the date strip too');
  assert.match(text, /function confidenceChip/);
  assert.match(text, /teamProjection/);
  assert.match(text, /expectedValue/);
  assert.match(text, /Market value/);
  assert.match(text, /Model side/);
  assert.match(text, /Fixture coverage/);
  assert.match(text, /coverageReason/);
  assert.match(text, /Market-family calibration/);
}));

test('slate rows keep the game title left and push only the forecast count to the end', () => withServer(seeded, async base => {
  const css = await (await fetch(`${base}/styles/components.css`)).text();
  const text = await pageSource(base);
  // The summary has one div (title block) and one count span. A div:last-of-type rule also matches the title.
  assert.doesNotMatch(css, /\.slate-game-summary>div:last-of-type\{[^}]*text-align:right/);
  assert.match(css, /\.slate-game-count\{[^}]*margin-left:auto/);
  assert.match(text, /class="dataset-meta slate-game-count"/);
}));

test('prediction panels expose smooth loading and explanation hooks', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /prediction-skeleton/);
  assert.match(text, /api\/predictions\/detail/);
  assert.match(text, /No player prop line was captured/);
}));

test('the page invalidates detail requests when the active context changes', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /function invalidateDetailRequests/);
  assert.match(text, /function resetDetailState/);
  const reset = text.slice(text.indexOf('function resetSportView'), text.indexOf('async function setDataset'));
  assert.match(reset, /resetDetailState\(\)/);
  const sport = text.slice(text.indexOf('function setSport'), text.indexOf('function sortBy'));
  assert.match(sport, /resetDetailState\(\)/);
}));

test('the live canonical profile labels aggregate and game-log form separately', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /Aggregate form/);
}));

test('GET player game log validates parameters and returns canonical detail', () => withServer(canonicalApiFixture, async base => {
  const res = await fetch(`${base}/api/players/player-home/games?season=2026/27&limit=1&offset=0`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.player.id, 'player-home');
  assert.equal(body.season, '2026/27');
  assert.equal(body.games.length, 1);
  assert.equal(body.pagination.limit, 1);
  assert.equal(body.games[0].points, 20);
  assert.equal((await (await fetch(`${base}/api/players/player-home/games`)).json()).season, '2026/27');
  assert.equal((await fetch(`${base}/api/players/no-such-player/games`)).status, 404);
  assert.equal((await fetch(`${base}/api/players/player-home/games?season=2026`)).status, 400);
  assert.equal((await fetch(`${base}/api/players/player-home/games?limit=0`)).status, 400);
  assert.equal((await fetch(`${base}/api/players/player-home/games?offset=1.5`)).status, 400);
  const unavailable = await (await fetch(`${base}/api/players/player-old/games?season=2025/26`)).json();
  assert.equal(unavailable.coverage.available, false);
}));

test('GET player prediction history returns a scoped audit ledger and validates parameters', () => withServer(canonicalApiFixture, async base => {
  const res = await fetch(`${base}/api/predictions/history?sport=basketball&season=2026/27&playerId=player-home&limit=10`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.deepEqual(body.player, {id: 'player-home', name: 'API Home Player'});
  assert.deepEqual(body.rows, []);
  assert.ok(body.summary.metrics.points);
  assert.deepEqual(body.summary.disagreement, {groups: 0, comparisons: []});
  assert.deepEqual(body.totals, {predictions: 0, settled: 0, played: 0, didNotPlay: 0, pending: 0});
  assert.equal((await fetch(`${base}/api/predictions/history?sport=football&playerId=player-home`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/history?season=2026&playerId=player-home`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/history?playerId=bad/id`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/history?playerId=player-home&limit=0`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/history?playerId=unknown-player`)).status, 404);
}));

test('GET Match Center returns grouped lines and 404s unknown games', () => withServer(canonicalApiFixture, async base => {
  const res = await fetch(`${base}/api/games/api-game`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.game.id, 'api-game');
  assert.equal(body.home.players[0].points, 20);
  assert.equal(body.away.players[0].points, 18);
  assert.deepEqual(body.sourceUrls, ['https://example.test/api-game']);
  assert.equal((await fetch(`${base}/api/games/no-such-game`)).status, 404);
  assert.equal((await fetch(`${base}/api/games/api-game`, {method: 'POST'})).status, 405);
}));

test('GET basketball Match Center lists the current season without a player context', () => withServer(canonicalApiFixture, async base => {
  assert.equal((await fetch(`${base}/api/games?sport=cricket&season=2026%2F27`)).status, 400);
  const res = await fetch(`${base}/api/games?season=2026%2F27`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.season, '2026/27');
  assert.equal(body.games.length, 1);
  assert.equal(body.games[0].homeTeam.name, 'API Home');
  assert.equal(body.games[0].lineupAvailable, true);
  assert.equal((await fetch(`${base}/api/games?season=bad`)).status, 400);
}));

test('the page prefers provider-reported basketball points for derived metrics', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  assert.match(text, /Number\.isFinite\(p\.points\)/);
}));

test('the page refreshes opponent filters when the selected dataset changes', () => withServer(seeded, async base => {
  const text = await pageSource(base);
  const renderVs = text.slice(text.indexOf('function renderVs()'), text.indexOf('function poolNote'));
  assert.match(renderVs, /state\.dataset\[s\]/, 'opponent options should be keyed by the active dataset');
}));

test('GET /api/status reports both sports with sample sources', () => withServer(seeded, async base => {
  const body = await (await fetch(`${base}/api/status`)).json();
  assert.equal(body.sports.football.players, 108);
  assert.equal(body.sports.basketball.players, 78);
  assert.equal(body.sports.football.source, 'sample');
  assert.deepEqual(body.providers, {football: 'sample', basketball: 'sample'});
}));

test('GET /api/competitions returns shared sport catalog and validates filters', () => withServer(seeded, async base => {
  const response = await fetch(`${base}/api/competitions?sport=basketball&activeOnly=true`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.sport, 'basketball');
  assert.ok(body.competitions.some(item => item.id === 'basketball:nba'));
  assert.ok(body.competitions.every(item => item.active === true));
  assert.equal((await fetch(`${base}/api/competitions?sport=cricket`)).status, 400);
  assert.equal((await fetch(`${base}/api/competitions?activeOnly=maybe`)).status, 400);
  assert.equal((await fetch(`${base}/api/competitions?season=2026-27`)).status, 400);
}));

test('scoped dataset requests return 404 when the selected competition has no data', () => withServer(() => {}, async base => {
  const response = await fetch(`${base}/api/dataset?sport=football&competition=football%3Apremier-league`);
  assert.equal(response.status, 404);
}));

test('GET /api/data-health reports canonical and import health', () => withServer(db => {
  canonicalApiFixture(db);
}, async base => {
  const res = await fetch(`${base}/api/data-health?limit=5`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.sports.basketball.canonical.games.total, 1);
  assert.equal(body.sports.basketball.canonical.games.final, 1);
  assert.equal(body.runs.length, 1);
  assert.equal(body.runs[0].id, 'api-run');
  assert.equal((await fetch(`${base}/api/data-health?limit=0`)).status, 400);
  assert.equal((await fetch(`${base}/api/data-health?limit=101`)).status, 400);
}));

test('GET /api/identity-review lists unresolved provider player IDs and safe candidates', () => withServer(db => {
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('review-team', 'basketball', 'NBA', 'Review Team', 1);
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('review-player', 'basketball', 'Review Player', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'espn-123', '2026/27', 'review-player', 'Review Player', 'review-team', 'unresolved', 0, 'https://espn.test/review-player');
}, async base => {
  const res = await fetch(`${base}/api/identity-review?provider=espn-schedule&season=2026/27`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 1);
  assert.equal(body.identities[0].providerPlayerId, 'espn-123');
  assert.equal(body.identities[0].safeToReconcile, true);
  assert.equal(body.identities[0].candidates[0].id, 'review-player');
  assert.equal((await fetch(`${base}/api/identity-review?resolution=bad`)).status, 400);
  assert.equal((await fetch(`${base}/api/identity-review?createdAfter=not-a-date`)).status, 400);
  assert.equal((await fetch(`${base}/api/identity-review?provider=bad/provider`)).status, 400);
}));

test('GET /api/injuries returns the latest daily ESPN injury snapshots', () => withServer(db => {
  db.prepare(`INSERT INTO player_injury_reports
    (sport, league, season, provider, provider_injury_id, provider_player_id, player_name, reported_status, availability_status, observed_at, payload_json)
    VALUES ('basketball', 'NBA', '2026/27', 'espn-injuries', 'inj-1', 'p-1', 'Injured Player', 'out', 'out', '2026-11-25T08:00:00.000Z', '{}')`).run();
}, async base => {
  const res = await fetch(`${base}/api/injuries?season=2026/27`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 1);
  assert.equal(body.injuries[0].playerName, 'Injured Player');
  assert.equal(body.injuries[0].availabilityStatus, 'out');
  assert.equal((await fetch(`${base}/api/injuries?season=2026`)).status, 400);
  assert.equal((await fetch(`${base}/api/injuries?limit=0`)).status, 400);
}));

test('GET /api/injuries hides historical duplicate snapshots unless requested', () => withServer(db => {
  const insert = db.prepare(`INSERT INTO player_injury_reports
    (sport, league, season, provider, provider_injury_id, provider_player_id, player_name, reported_status, availability_status, observed_at, payload_json)
    VALUES ('basketball', 'NBA', '2026/27', 'espn-injuries', ?, ?, ?, 'out', 'out', ?, '{}')`);
  insert.run('old-injury', 'old-player', 'Old Snapshot Player', '2026-11-25T08:00:00.000Z');
  insert.run('new-injury', 'new-player', 'Newest Snapshot Player', '2026-11-25T09:00:00.000Z');
}, async base => {
  const latest = await (await fetch(`${base}/api/injuries?season=2026/27`)).json();
  assert.equal(latest.total, 1);
  assert.equal(latest.observedAt, '2026-11-25T09:00:00.000Z');
  assert.equal(latest.injuries[0].playerName, 'Newest Snapshot Player');

  const historyResponse = await fetch(`${base}/api/injuries?season=2026/27&snapshot=all`);
  assert.equal(historyResponse.status, 200);
  const history = await historyResponse.json();
  assert.equal(history.total, 2);
  assert.equal(history.snapshot, 'all');
}));

test('GET /api/football/availability exposes latest point-in-time FPL status', () => withServer(db => {
  db.prepare('INSERT INTO football_competitions (id, name, country, kind) VALUES (?, ?, ?, ?)')
    .run('premier-league', 'Premier League', 'England', 'league');
  db.prepare('INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (?, ?, ?, ?)')
    .run(1000001, 'premier-league', '2026/27', 'split');
  db.prepare('INSERT INTO football_teams (id, name, country) VALUES (?, ?, ?)').run('team-home', 'Home FC', 'England');
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)').run('player-home', 'Home Player', null);
  db.prepare(`INSERT INTO football_source_ids
    (source, kind, source_id, entity_id, confidence, source_name, linked_at)
    VALUES ('fpl', 'team', '2026/27:1', 'team-home', 'name', 'Home FC', '2026-11-28T10:00:00.000Z')`).run();
  db.prepare(`INSERT INTO football_source_ids
    (source, kind, source_id, entity_id, confidence, source_name, linked_at)
    VALUES ('fpl', 'player', '2026/27:101', 'player-home', 'name', 'Home Player', '2026-11-28T10:00:00.000Z')`).run();
  db.prepare(`INSERT INTO football_player_status_snapshots
    (captured_at, source, season_label, source_player_id, player_id, team_source_id, status, news,
     chance_of_playing_next_round, chance_of_playing_this_round)
    VALUES ('2026-11-28T10:00:00.000Z', 'fpl', '2026/27', '101', 'player-home', '1', 'doubtful', 'Ankle', 25, 50)`).run();
}, async base => {
  const response = await fetch(`${base}/api/football/availability?season=2026%2F27&teamId=team-home&cutoff=2026-11-28T20:00:00.000Z`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.source, 'fpl');
  assert.equal(body.players[0].status, 'questionable');
  assert.equal(body.players[0].chanceOfPlaying, 0.25);
  assert.equal((await fetch(`${base}/api/football/availability?season=2026&cutoff=2026-11-28T20:00:00.000Z`)).status, 400);
  assert.equal((await fetch(`${base}/api/football/availability?season=2026%2F27&cutoff=bad`)).status, 400);
}));

test('GET /api/football/lineups exposes a confirmed point-in-time team sheet', () => withServer(db => {
  db.prepare('INSERT INTO football_competitions (id, name, country, kind) VALUES (?, ?, ?, ?)')
    .run('premier-league', 'Premier League', 'England', 'league');
  db.prepare('INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (?, ?, ?, ?)')
    .run(1000001, 'premier-league', '2026/27', 'split');
  db.prepare('INSERT INTO football_teams (id, name, country) VALUES (?, ?, ?), (?, ?, ?)')
    .run('lineup-home', 'Home FC', 'England', 'lineup-away', 'Away FC', 'England');
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)')
    .run('lineup-player', 'Home Player', null);
  db.prepare(`INSERT INTO football_matches
    (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, neutral_venue, status, lineups_source, lineups_observed_at)
    VALUES ('lineup-game', 1000001, '2026-11-29', '2026-11-29T15:00:00.000Z', 'lineup-home', 'lineup-away', 0, 'scheduled', 'flashscore', '2026-11-29T13:00:00.000Z')`).run();
  db.prepare(`INSERT INTO football_lineups
    (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
    VALUES ('lineup-game', 'flashscore', 'fs-1', 'lineup-player', 'home-source', 'lineup-home', 'starter')`).run();
}, async base => {
  const response = await fetch(`${base}/api/football/lineups?matchId=lineup-game&cutoff=2026-11-29T14:00:00.000Z`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.confirmed, true);
  assert.equal(body.source, 'flashscore');
  assert.equal(body.teams.home.starters[0].playerName, 'Home Player');
  assert.equal((await fetch(`${base}/api/football/lineups?matchId=lineup-game&cutoff=bad`)).status, 400);
}));

test('GET /api/predictions returns the latest forecast ledger and validates filters', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/api/predictions?sport=basketball&season=2026/27&limit=10`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.deepEqual(body, {run: null, predictions: [], pagination: {limit: 10, offset: 0, total: 0, hasMore: false}});
  assert.equal((await fetch(`${base}/api/predictions?sport=cricket`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions?limit=0`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions?season=2026`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions?offset=-1`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions?date=2026-99-99`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions?detail=invalid`)).status, 400);
}));

test('GET /api/predictions/detail validates and returns a full explanation projection', () => withServer(canonicalApiFixture, async base => {
  const missing = await fetch(`${base}/api/predictions/detail?sport=basketball&season=2026/27&predictionId=missing`);
  assert.equal(missing.status, 404);
  assert.equal((await fetch(`${base}/api/predictions/detail?predictionId=bad/id`)).status, 400);
}));

test('GET /api/slate returns the daily research shape and validates filters', () => withServer(canonicalApiFixture, async base => {
  const res = await fetch(`${base}/api/slate?sport=basketball&season=2026/27&date=2026-11-24&limit=10`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.season, '2026/27');
  assert.equal(body.date, null);
  assert.deepEqual(body.games, []);
  assert.deepEqual(body.totals, {games: 0, forecastRows: 0, predictedGames: 0, settledRows: 0, pendingRows: 0});
  assert.equal((await fetch(`${base}/api/slate?sport=football`)).status, 400);
  assert.equal((await fetch(`${base}/api/slate?season=2026`)).status, 400);
  assert.equal((await fetch(`${base}/api/slate?date=2026-99-99`)).status, 400);
  assert.equal((await fetch(`${base}/api/slate?limit=0`)).status, 400);
}));

test('GET /api/predictions/evaluation returns metric and calibration scaffolding', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/api/predictions/evaluation?sport=basketball&season=2026/27`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.scope, 'run');
  assert.deepEqual(body.totals, {predictions: 0, settled: 0, played: 0, didNotPlay: 0, unsettled: 0, coverage: 0});
  assert.ok(body.metrics.points);
  assert.deepEqual(body.modelComparison, []);
  assert.ok(Array.isArray(body.calibration));
  assert.deepEqual(body.byPlayer, []);
  const cumulative = await (await fetch(`${base}/api/predictions/evaluation?sport=basketball&season=2026/27&scope=season`)).json();
  assert.equal(cumulative.scope, 'season');
  assert.equal(cumulative.runs, 0);
  const filtered = await (await fetch(`${base}/api/predictions/evaluation?sport=basketball&season=2026/27&scope=season&status=unsettled&from=2026-11-25&to=2026-11-25&modelVersion=2&confidenceBand=70%20to%2079%25&playerId=player-1`)).json();
  assert.deepEqual(filtered.filters, {playerId: 'player-1', from: '2026-11-25', to: '2026-11-25', modelVersion: '2', confidenceBand: '70 to 79%', status: 'unsettled'});
  assert.equal((await fetch(`${base}/api/predictions/evaluation?sport=football`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/evaluation?season=2026`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/evaluation?runId=bad/id`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/evaluation?scope=bad`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/evaluation?status=bad`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/evaluation?from=2026-99-99`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/evaluation?confidenceBand=bad`)).status, 400);
  const ledger = await (await fetch(`${base}/api/predictions/ledger?sport=basketball&season=2026/27`)).json();
  assert.deepEqual(ledger.totals, {selections: 0, graded: 0, pending: 0, wins: 0, losses: 0, pushes: 0, voids: 0, stake: 0, profit: 0, roi: null});
  assert.deepEqual(ledger.clv, {scope: 'full-filtered-ledger', available: 0, favorableRate: null, averageLineValue: null, averagePriceValue: null});
  assert.deepEqual(ledger.selections, []);
}));

test('GET /api/predictions/health returns an honest model-health contract', () => withServer(canonicalApiFixture, async base => {
  const res = await fetch(`${base}/api/predictions/health?sport=basketball&season=2026/27`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.status, 'waiting');
  assert.equal(body.champion, null);
  if (body.challenger) {
    assert.equal(body.challenger.model.name, 'ridge-residual-challenger');
    assert.equal(body.challenger.promotion.eligible, false);
  }
  assert.equal(body.readiness.settledRows, 0);
  assert.equal((await fetch(`${base}/api/predictions/health?sport=football`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/health?season=2026`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/health?runId=bad/id`)).status, 400);
}));

test('GET /api/predictions/integrity exposes the publication gate and validates filters', () => withServer(seeded, async base => {
  const response = await fetch(`${base}/api/predictions/integrity?sport=basketball&season=2026/27`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.publicationAllowed, false);
  assert.equal(body.findings[0].code, 'NO_PREDICTION_RUN');
  assert.equal((await fetch(`${base}/api/predictions/integrity?sport=football`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/integrity?runId=bad/id`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/integrity?limit=0`)).status, 400);
}));

test('GET /api/predictions/training-readiness reports the ML gate', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/api/predictions/training-readiness?sport=basketball&season=2026/27`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.readyForTraining, false);
  assert.equal(body.settledRows, 0);
  assert.equal(body.threshold.minimumRows, 50);
  assert.equal((await fetch(`${base}/api/predictions/training-readiness?sport=football`)).status, 400);
  assert.equal((await fetch(`${base}/api/predictions/training-readiness?season=2026`)).status, 400);
}));

test('GET /api/dataset returns players with season counts and opponent splits', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/api/dataset?sport=football`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sport, 'football');
  assert.equal(body.players.length, 108);
  assert.equal(body.teams.length, 6);
  assert.equal(body.coverage, null, 'sample data has no coverage record');
  const p = body.players[0];
  assert.equal(typeof p.counts.apps, 'number');
  assert.ok(Object.keys(p.vs).length >= 5);
}));

test('GET /api/dataset rejects an unknown or missing sport', () => withServer(seeded, async base => {
  assert.equal((await fetch(`${base}/api/dataset?sport=cricket`)).status, 400);
  assert.equal((await fetch(`${base}/api/dataset`)).status, 400);
}));

test('GET /api/dataset says what to do when a sport has no data yet', () => withServer(db => {
  seedSample(db, 'football');
}, async base => {
  const res = await fetch(`${base}/api/dataset?sport=basketball`);
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /npm run seed/);
}));

test('GET /api/team-logos returns imported basketball logos and validates the sport', () => withServer(db => {
  canonicalApiFixture(db);
  db.prepare(`INSERT INTO team_logos (team_id, provider, logo_url, source_url, captured_at, payload_json)
    VALUES (?, 'espn', ?, ?, ?, ?)`)
    .run('api-home', 'https://a.espncdn.com/home.png', 'https://www.espn.com/nba/team/home', '2026-11-24T09:00:00.000Z', '{}');
}, async base => {
  const response = await fetch(`${base}/api/team-logos?sport=basketball`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.sport, 'basketball');
  assert.deepEqual(body.logos, [{
    teamId: 'api-home', teamName: 'API Home', provider: 'espn', logoUrl: 'https://a.espncdn.com/home.png',
    sourceUrl: 'https://www.espn.com/nba/team/home', capturedAt: '2026-11-24T09:00:00.000Z',
  }]);
  assert.equal((await fetch(`${base}/api/team-logos?sport=football`)).status, 400);
}));

test('unknown paths are 404 and writes are 405', () => withServer(seeded, async base => {
  assert.equal((await fetch(`${base}/nope`)).status, 404);
  assert.equal((await fetch(`${base}/api/status`, {method: 'POST'})).status, 405);
}));

test('the browser favicon probe is handled without a console 404', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/favicon.ico`);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(await res.text(), '');
}));

test('GET /api/history lists empty history, filters by sport, and returns a snapshot by id', () => withServer(db => {}, async base => {
  let body = await (await fetch(`${base}/api/history`)).json();
  assert.deepEqual(body, {datasets: []});
  assert.equal((await fetch(`${base}/api/history?sport=cricket`)).status, 400);
  assert.equal((await fetch(`${base}/api/history?id=abc`)).status, 400);
}));

test('GET /api/history exposes imported metadata and aggregated detail without changing live data', () => withServer(historySeeded, async base => {
  const all = await (await fetch(`${base}/api/history`)).json();
  assert.deepEqual(all.datasets, [{
    id: 1,
    sport: 'football',
    source: 'statsbomb-open-data',
    competition: 'Demo Competition',
    season: '2019',
    importedAt: '2026-11-20T13:00:00.000Z',
    players: 2,
    matches: 1,
  }]);
  const filtered = await (await fetch(`${base}/api/history?sport=football`)).json();
  assert.equal(filtered.datasets.length, 1);
  const detailRes = await fetch(`${base}/api/history?id=1`);
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.data.history.competition, 'Demo Competition');
  assert.equal(detail.data.dataset.players.length, 2);
  assert.equal(detail.data.dataset.players[0].counts.apps, 1);
  assert.ok(detail.data.dataset.players[0].vs);
  assert.equal((await fetch(`${base}/api/history?id=999`)).status, 404);
}));

test('GET /api/history/compare returns compact players for selected snapshots', () => withServer(db => {
  historySeeded(db);
  importHistoricalDataset(db, {...historyFixture, season: '2020'}, {now: () => '2026-11-20T14:00:00.000Z'});
}, async base => {
  const res = await fetch(`${base}/api/history/compare?ids=1,2`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sport, 'football');
  assert.equal(body.datasets.length, 2);
  assert.equal(body.datasets[0].players.length, 2);
  assert.equal(body.datasets[0].players[0].name, 'Demo Player');
  assert.deepEqual(body.datasets[0].players[0].vs, {});
  assert.ok(body.datasets[0].players[0].counts.g !== undefined);
}));

test('GET /api/history/compare validates ids and keeps sports consistent', () => withServer(db => {
  historySeeded(db);
}, async base => {
  assert.equal((await fetch(`${base}/api/history/compare`)).status, 400);
  assert.equal((await fetch(`${base}/api/history/compare?ids=1,abc`)).status, 400);
  assert.equal((await fetch(`${base}/api/history/compare?ids=1,999`)).status, 404);
}));

test('cached read models refresh as soon as the database changes', async () => {
  const db = openDb(':memory:');
  seeded(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const first = await (await fetch(`${base}/api/dataset?sport=football`)).json();
    const player = first.players[0];
    db.prepare('UPDATE players SET name = ? WHERE id = ?').run('Renamed After Import', player.id);
    const second = await (await fetch(`${base}/api/dataset?sport=football`)).json();
    assert.equal(second.players.find(p => p.id === player.id).name, 'Renamed After Import');
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('expensive read routes are memoized by database version', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
  assert.match(source, /memoByDbVersion\(db, `dataset\|/);
  assert.match(source, /memoByDbVersion\(db, `evaluation\|/);
  assert.match(source, /memoByDbVersion\(db, `health\|/);
});

test('the page ships a script-locking Content-Security-Policy that still allows its own inline boot scripts', () => withServer(seeded, async base => {
  const crypto = require('node:crypto');
  const response = await fetch(`${base}/`);
  const csp = response.headers.get('content-security-policy') || '';
  const html = await response.text();
  const scriptSrc = csp.split(';').map(part => part.trim()).find(part => part.startsWith('script-src')) || '';
  assert.match(scriptSrc, /'self'/);
  assert.doesNotMatch(scriptSrc, /unsafe-inline|unsafe-eval/);
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.ok(inline.length >= 2);
  for (const body of inline) {
    const hash = `'sha256-${crypto.createHash('sha256').update(body).digest('base64')}'`;
    assert.ok(scriptSrc.includes(hash), `inline script is allowed by hash ${hash}`);
  }
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /img-src 'self' data: https:\/\/a\.espncdn\.com/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
}));

test('API responses are not sniffed as another content type', () => withServer(seeded, async base => {
  const response = await fetch(`${base}/api/status`);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
}));

test('static assets are served from the same snapshot the asset version was hashed from', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
  const handler = source.slice(source.indexOf('function createHandler'), source.indexOf('function ensureSeeded'));
  // Reading files per request lets an edit go out under the old ?v= URL with an immutable cache header.
  assert.doesNotMatch(handler, /readFileSync/);
});

test('slate rows keep title, count and toggle on fixed columns at every width', () => withServer(seeded, async base => {
  const css = await (await fetch(`${base}/styles/components.css`)).text();
  // The summary also carries .cardhead, whose flex-wrap let the count and + jump lines on phones.
  assert.match(css, /\.prediction-slate \.slate-game-summary\{[^}]*display:grid;[^}]*grid-template-columns:minmax\(0,1fr\) auto 28px/);
}));

test('History compare gives each player a cross-season identity key, and the page groups by it', () => withServer(db => {
  historySeeded(db);
  importHistoricalDataset(db, {...historyFixture, season: '2020'}, {now: () => '2026-11-20T14:00:00.000Z'});
}, async base => {
  const body = await (await fetch(`${base}/api/history/compare?ids=1,2`)).json();
  const first = body.datasets[0].players[0];
  assert.equal(first.identityKey, 'name:demo player');
  assert.equal(body.datasets[1].players.find(player => player.name === first.name).identityKey, first.identityKey);
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'app', 'history.js'), 'utf8');
  assert.match(source, /const key = player\.identityKey \|\| normalizedPlayerName\(player\.name\);/);
}));
