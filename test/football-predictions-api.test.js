'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {createServer} = require('../server/index');
const linking = require('../server/football-linking');
const {generateFootballPredictions} = require('../server/football-predictions');

function seedFootball(db) {
  linking.importSourceSeason(db, {
    source: 'transfermarkt', competition: 'Premier League', seasonLabel: '2026/27', matches: [
      {sourceMatchId: 'm1', date: '2026-08-01', kickoffTime: '2026-08-01T12:00:00.000Z', status: 'finished',
        home: {sourceTeamId: 'home', name: 'Home FC', score: 2}, away: {sourceTeamId: 'away', name: 'Away FC', score: 0},
        lines: [{sourcePlayerId: 'home-player', sourceTeamId: 'home', name: 'Home Player', minutes: 90, stats: {goals: 1}}]},
      {sourceMatchId: 'm2', date: '2026-08-22', kickoffTime: '2026-08-22T12:00:00.000Z', status: 'scheduled',
        home: {sourceTeamId: 'home', name: 'Home FC'}, away: {sourceTeamId: 'away', name: 'Away FC'}, lines: []},
    ],
  }, {now: () => '2026-08-15T12:00:00.000Z'});
  generateFootballPredictions(db, {competition: 'Premier League', season: '2026/27', now: '2026-08-15T12:00:00.000Z', cutoffAt: '2026-08-15T12:00:00.000Z'});
}

test('football prediction routes expose persisted forecasts and evaluation', async () => {
  const db = openDb(':memory:');
  seedFootball(db);
  generateFootballPredictions(db, {competition: 'Premier League', season: '2026/27', now: '2026-08-16T12:00:00.000Z', cutoffAt: '2026-08-16T12:00:00.000Z'});
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const predictions = await fetch(`${base}/api/football/predictions?competition=Premier%20League&season=2026%2F27`);
    assert.equal(predictions.status, 200);
    const body = await predictions.json();
    assert.equal(body.predictions.length, 1);
    assert.equal(body.predictions[0].cutoffAt, '2026-08-16T12:00:00.000Z');
    assert.equal(body.predictions[0].forecast.probabilities.homeWin > 0, true);
    const evaluation = await fetch(`${base}/api/football/predictions/evaluation?competition=Premier%20League&season=2026%2F27`);
    assert.equal(evaluation.status, 200);
    assert.equal((await evaluation.json()).totals.predictions, 1);
    assert.equal((await fetch(`${base}/api/football/predictions?competition=Unknown`)).status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('football market evaluation route is read-only and validates filters', async () => {
  const db = openDb(':memory:');
  seedFootball(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/football/market-evaluation?competition=Premier%20League&season=2026%2F27`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.families, {});
    assert.equal((await fetch(`${base}/api/football/market-evaluation?season=bad`)).status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('football canary route reports capture and recommendation gates', async () => {
  const db = openDb(':memory:');
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/football/canary?competition=Premier%20League&season=2026%2F27&now=2026-12-06T00:00:00.000Z`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.gates.readyForRecommendations, false);
    assert.equal(body.status, 'waiting');
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('status prefers the canonical football season over stale legacy metadata', async () => {
  const db = openDb(':memory:');
  seedFootball(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/status`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.sports.football.season, '2026/27');
    assert.equal(body.sports.football.source, 'transfermarkt');
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});
