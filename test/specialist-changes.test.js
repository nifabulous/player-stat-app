'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {AGENTS, diffProjections, getSpecialistChanges, THRESHOLDS} = require('../server/agents/specialist-changes');

const threePm = (playerId, overrides = {}) => ({
  gameId: 'g1', playerId, playerName: `Player ${playerId}`, matchup: 'Away @ Home', scheduledAt: '2026-12-21T01:00:00.000Z',
  expectedMinutes: 30, expectedTpm: 2.0, p1Plus: 0.8, p2Plus: 0.6, p3Plus: 0.3, p4Plus: 0.1, injuryStatus: 'available', ...overrides,
});

test('diffProjections reports rows that cross a threshold and ignores small movement', () => {
  const base = [threePm('a'), threePm('b'), threePm('c'), threePm('d')];
  const latest = [
    threePm('a', {expectedMinutes: 27.9}),
    threePm('b', {expectedTpm: 2.04}),
    threePm('c', {p3Plus: 0.34}),
    threePm('d', {injuryStatus: 'questionable'}),
  ];
  const diff = diffProjections(base, latest, 'three-pm');
  assert.deepEqual(diff.changed.map(row => row.playerId).sort(), ['a', 'c', 'd']);
  const a = diff.changed.find(row => row.playerId === 'a');
  assert.equal(a.minutes.from, 30);
  assert.equal(a.minutes.to, 27.9);
  assert.equal(diff.changed.find(row => row.playerId === 'd').availability.to, 'questionable');
  assert.equal(diff.changed.find(row => row.playerId === 'c').probabilities.p3Plus.to, 0.34);
});

test('diffProjections lists added and removed player games and sorts by size of movement', () => {
  const base = [threePm('a'), threePm('gone')];
  const latest = [threePm('a', {expectedTpm: 2.5, expectedMinutes: 36}), threePm('new')];
  const diff = diffProjections(base, latest, 'three-pm');
  assert.deepEqual(diff.added.map(row => row.playerId), ['new']);
  assert.deepEqual(diff.removed.map(row => row.playerId), ['gone']);
  assert.deepEqual(diff.changed.map(row => row.playerId), ['a']);
});

test('diffProjections reads the Personal Fouls shape', () => {
  const pf = (playerId, overrides = {}) => ({gameId: 'g1', playerId, playerName: playerId, expectedMinutes: 28, expectedPersonalFouls: 2.5, probabilities: {p2Plus: 0.7, p3Plus: 0.4, p4Plus: 0.2, p5Plus: 0.08, p6Plus: 0.02}, injuryStatus: 'available', ...overrides});
  const diff = diffProjections([pf('a')], [pf('a', {expectedPersonalFouls: 2.8, probabilities: {p2Plus: 0.74, p3Plus: 0.4, p4Plus: 0.2, p5Plus: 0.08, p6Plus: 0.02}})], 'pf');
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].expected.from, 2.5);
  assert.equal(diff.changed[0].expected.to, 2.8);
  assert.equal(diff.changed[0].probabilities.p2Plus.to, 0.74);
});

test('diffProjections reads the six stat specialists, with a limit that fits the size of each stat', () => {
  const {BASKETBALL_STAT_SPECS} = require('../server/agents/basketball-stat-specs');
  const row = (expectedValue, probabilities = {}, overrides = {}) => ({gameId: 'g1', playerId: 'a', playerName: 'A', matchup: 'Away @ Home', expectedMinutes: 30, expectedValue, probabilities, injuryStatus: null, ...overrides});
  assert.deepEqual(diffProjections([row(20)], [row(20.6)], 'points').changed, [], 'half a point is not news');
  assert.deepEqual(diffProjections([row(20)], [row(21.2)], 'points').changed[0].expected, {from: 20, to: 21.2});
  assert.deepEqual(diffProjections([row(0.8)], [row(0.92)], 'steals').changed[0].moved, ['expected'], 'a tenth of a steal is');
  const moved = diffProjections([row(20, {p19Plus: 0.5, p20Plus: 0.45})], [row(20, {p19Plus: 0.6, p20Plus: 0.55})], 'points').changed[0];
  assert.deepEqual(moved.probabilities, {p20Plus: {from: 0.45, to: 0.55}}, 'only the thresholds the page shows are listed');
  for (const spec of Object.values(BASKETBALL_STAT_SPECS)) assert.equal(AGENTS[spec.key].agentName, spec.agentName);
});

test('the changes answer states the limits it used', () => {
  const db = openDb(':memory:');
  const add = db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
    VALUES (?, 'pts-specialist', '1', 'basketball', '2026/27', '{}', ?, 'completed', 'deterministic', 'rules', ?, ?, ?)`);
  const points = expectedValue => JSON.stringify({projections: [{gameId: 'g1', playerId: 'a', playerName: 'A', expectedMinutes: 30, expectedValue, probabilities: {p20Plus: 0.5}}]});
  add.run('r1', 'h1', '2026-12-20T09:00:00.000Z', '2026-12-20T09:00:01.000Z', points(20));
  add.run('r2', 'h2', '2026-12-20T10:00:00.000Z', '2026-12-20T10:00:01.000Z', points(23));
  const report = getSpecialistChanges(db, {agent: 'points'});
  assert.deepEqual(report.thresholds, {minutes: 1, expected: 1, probability: 0.03});
  assert.deepEqual([report.status, report.counts.changed, report.latest.runId, report.baseline.runId], ['ok', 1, 'r2', 'r1']);
  assert.deepEqual(getSpecialistChanges(db, {agent: 'pf'}).thresholds, THRESHOLDS, 'the limits for 3PM and Personal Fouls stay as they were');
  db.close();
});

test('a missing probability is not treated as a measured zero', () => {
  const base = [threePm('a', {p4Plus: null}), threePm('b', {p4Plus: 0.0})];
  const latest = [threePm('a', {p4Plus: 0.0}), threePm('b', {p4Plus: null})];
  const diff = diffProjections(base, latest, 'three-pm');
  assert.deepEqual(diff.changed, [], 'null against 0 is not a change in either direction');
  const pf = (p2) => ({gameId: 'g', playerId: 'x', playerName: 'X', expectedMinutes: 20, expectedPersonalFouls: 2, probabilities: {p2Plus: p2, p3Plus: null}, injuryStatus: 'available'});
  assert.deepEqual(diffProjections([pf(0.5)], [pf(0.5)], 'pf').changed, []);
});

test('availability uses the injury report status when the normalised status is missing', () => {
  const base = [threePm('a', {injuryStatus: undefined, injuryReport: {reportedStatus: 'Day-To-Day'}}), threePm('b', {injuryStatus: undefined})];
  const latest = [threePm('a', {injuryStatus: undefined, injuryReport: {reportedStatus: 'out'}}), threePm('b', {injuryStatus: undefined, injuryReport: {reportedStatus: 'questionable'}})];
  const diff = diffProjections(base, latest, 'three-pm');
  assert.deepEqual(diff.changed.map(row => [row.playerId, row.availability.from, row.availability.to]).sort(), [['a', 'day-to-day', 'out'], ['b', null, 'questionable']]);
});

test('thresholds are exported so the screen can state them', () => {
  assert.deepEqual(THRESHOLDS, {minutes: 1, expected: 0.1, probability: 0.03});
});

function seed(db, runs) {
  const insert = db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at, completed_at, result_json)
    VALUES (?, 'three-pm-specialist', ?, 'basketball', '2026/27', '{}', ?, ?, ?, ?, ?)`);
  for (const run of runs) insert.run(run.id, run.version, `hash-${run.id}`, run.status || 'completed', run.at, run.at, JSON.stringify({projections: run.projections}));
}
const options = extra => ({agent: 'three-pm', sport: 'basketball', season: '2026/27', ...extra});

test('compares the latest run with the previous run of the same version', () => {
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '5', at: '2026-12-20T08:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
    {id: 'r3', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a', {expectedMinutes: 25})]},
  ]);
  const result = getSpecialistChanges(db, options());
  assert.equal(result.status, 'ok');
  assert.equal(result.latest.runId, 'r3');
  assert.equal(result.baseline.runId, 'r2');
  assert.equal(result.baseline.source, 'previous-run');
  assert.equal(result.counts.changed, 1);
  assert.equal(result.changes[0].kind, 'changed');
});

test('uses the requested baseline when it is an older run of the same version', () => {
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '6', at: '2026-12-20T08:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a', {expectedMinutes: 29})]},
    {id: 'r3', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a', {expectedMinutes: 25})]},
  ]);
  const result = getSpecialistChanges(db, options({baseRunId: 'r1'}));
  assert.equal(result.baseline.runId, 'r1');
  assert.equal(result.baseline.source, 'requested');
  assert.equal(result.changes[0].minutes.from, 30);
});

test('runs that cover different games share nothing', () => {
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '6', at: '2026-12-20T08:00:00.000Z', projections: [threePm('a', {gameId: 'g0'})]},
    {id: 'r2', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
    {id: 'r3', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a'), threePm('b')]},
  ]);
  assert.equal(getSpecialistChanges(db, options({baseRunId: 'r1'})).counts.shared, 0);
  assert.equal(getSpecialistChanges(db, options({baseRunId: 'r2'})).counts.shared, 1);
});

test('lists the stored runs that the latest run can be compared with', () => {
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '5', at: '2026-12-20T08:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
    {id: 'r3', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a')]},
    {id: 'r4', version: '6', at: '2026-12-20T11:00:00.000Z', projections: [threePm('a')]},
  ]);
  assert.deepEqual(getSpecialistChanges(db, options()).runs.map(run => run.runId), ['r3', 'r2']);
  assert.deepEqual(getSpecialistChanges(db, options({baseRunId: 'r4'})).runs.map(run => run.runId), ['r3', 'r2']);
});

test('falls back to the previous run when the requested baseline is unknown or a different version', () => {
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '5', at: '2026-12-20T08:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
    {id: 'r3', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a', {expectedMinutes: 25})]},
  ]);
  for (const baseRunId of ['nope', 'r1']) {
    const result = getSpecialistChanges(db, options({baseRunId}));
    assert.equal(result.baseline.runId, 'r2', baseRunId);
    assert.equal(result.baseline.source, 'previous-run');
    assert.equal(result.requestedBaselineUsed, false);
  }
});

test('reports why there is nothing to compare', () => {
  const empty = openDb(':memory:');
  assert.equal(getSpecialistChanges(empty, options()).status, 'no-runs');

  const single = openDb(':memory:');
  seed(single, [{id: 'r1', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]}]);
  assert.deepEqual([getSpecialistChanges(single, options()).status, getSpecialistChanges(single, options()).reason], ['no-baseline', 'no-previous-run']);

  const versions = openDb(':memory:');
  seed(versions, [
    {id: 'r1', version: '5', at: '2026-12-20T08:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
  ]);
  const changed = getSpecialistChanges(versions, options());
  assert.deepEqual([changed.status, changed.reason, changed.previousVersion, changed.latest.agentVersion], ['no-baseline', 'version-changed', '5', '6']);
});

test('asking for changes since the latest run itself reports up to date', () => {
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a')]},
  ]);
  const result = getSpecialistChanges(db, options({baseRunId: 'r2'}));
  assert.equal(result.status, 'up-to-date');
  assert.equal(result.counts.changed, 0);
});

test('a long list of changed rows never hides the added and removed players', () => {
  const db = openDb(':memory:');
  const many = prefix => Array.from({length: 320}, (_, index) => threePm(`${prefix}${index}`));
  const moved = rows => rows.map(row => ({...row, expectedMinutes: 20}));
  seed(db, [
    {id: 'r1', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [...many('p'), threePm('gone')]},
    {id: 'r2', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [...moved(many('p')), threePm('new')]},
  ]);
  const result = getSpecialistChanges(db, options());
  assert.equal(result.counts.changed, 320);
  assert.equal(result.changes.filter(change => change.kind === 'changed').length, 300);
  assert.deepEqual(result.changes.filter(change => change.kind !== 'changed').map(change => [change.kind, change.playerId]), [['added', 'new'], ['removed', 'gone']]);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.omitted, {changed: 20, added: 0, removed: 0});
});

test('failed runs are never used as a baseline and unknown agents are rejected', () => {
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '6', at: '2026-12-20T08:00:00.000Z', projections: [threePm('a')]},
    {id: 'bad', version: '6', status: 'failed', at: '2026-12-20T09:00:00.000Z', projections: []},
    {id: 'r2', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a', {expectedMinutes: 20})]},
  ]);
  assert.equal(getSpecialistChanges(db, options()).baseline.runId, 'r1');
  assert.throws(() => getSpecialistChanges(db, options({agent: 'nope'})), /unknown specialist/);
});

test('the changes route validates its inputs and returns the comparison', async () => {
  const {handleAgentInsightsRequest} = require('../server/agent-insights-route');
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a', {expectedMinutes: 25})]},
  ]);
  const call = async query => {
    let result;
    await handleAgentInsightsRequest({db, url: new URL(`http://localhost/api/agents/specialist-changes?${query}`), req: {method: 'GET'}, readJsonBody: async () => ({}), send: (status, body) => { result = {status, body}; }});
    return result;
  };
  assert.equal((await call('agent=three-pm')).status, 200);
  assert.equal((await call('agent=three-pm')).body.counts.changed, 1);
  assert.equal((await call('agent=nope')).status, 400);
  assert.match((await call('agent=nope')).body.error, /three-pm, pf, points, rebounds, assists, steals, blocks, turnovers/);
  assert.equal((await call('agent=turnovers')).body.status, 'no-runs');
  assert.equal((await call('')).status, 400);
  assert.equal((await call('agent=pf&sport=football')).status, 400);
  assert.equal((await call('agent=pf&season=2026')).status, 400);
  assert.equal((await call('agent=three-pm&baseRunId=bad%20id')).status, 400);
  const post = await (async () => { let result; await handleAgentInsightsRequest({db, url: new URL('http://localhost/api/agents/specialist-changes?agent=pf'), req: {method: 'POST'}, readJsonBody: async () => ({}), send: (status, body) => { result = {status, body}; }}); return result; })();
  assert.equal(post.status, 405);
});

test('the changes route is reachable through the HTTP server', async () => {
  const {createServer} = require('../server/index');
  const db = openDb(':memory:');
  seed(db, [
    {id: 'r1', version: '6', at: '2026-12-20T09:00:00.000Z', projections: [threePm('a')]},
    {id: 'r2', version: '6', at: '2026-12-20T10:00:00.000Z', projections: [threePm('a', {expectedMinutes: 25})]},
  ]);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/api/agents/specialist-changes?agent=three-pm`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.counts.changed, 1);
    assert.equal((await fetch(`${base}/api/agents/specialist-changes?agent=bogus`)).status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
