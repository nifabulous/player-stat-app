'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {createServer} = require('../server/index');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('api-streak-home', 'basketball', 'NBA', 'API Streak Home', 1),
      ('api-streak-away', 'basketball', 'NBA', 'API Streak Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('api-streak-player', 'basketball', 'API Streak Player', NULL, '2026-11-01T00:00:00.000Z');
  `);
  const game = db.prepare(`INSERT INTO games
    (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', '2026/27', ?, ?, 'api-streak-home', 'api-streak-away', ?, ?, 'fixture', ?)`);
  const line = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status, not_played_reason)
    VALUES (?, 'api-streak-player', 'api-streak-home', 'fixture', 1, 'PG', 30, 12, ?, NULL, NULL, ?, 1, 'played', NULL)`);
  for (let i = 1; i <= 5; i++) {
    const date = `2026-11-${String(i).padStart(2, '0')}T10:00:00.000Z`;
    const id = `api-streak-final-${i}`;
    game.run(id, date, 'final', 12, 90, date);
    line.run(id, JSON.stringify({gp: 1, min: 30, reb: 6, ast: 4, tpm: 2, stl: 1, blk: 1, tov: 2, pf: 2, q1pts: 4}), date);
  }
  game.run('api-streak-upcoming', '2026-11-07T10:00:00.000Z', 'scheduled', null, null, '2026-11-06T10:00:00.000Z');
}

async function withServer(setup, fn) {
  const db = openDb(':memory:');
  setup(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
}

test('GET /api/predictions/streaks returns a validated cached read model', () => withServer(fixture, async base => {
  const url = `${base}/api/predictions/streaks?sport=basketball&season=2026%2F27&date=2026-11-07&scope=player&metric=points&mode=perfect`;
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') || '', /max-age/);
  const body = await response.json();
  assert.equal(body.scope, 'player');
  assert.equal(body.metric, 'points');
  assert.equal(body.mode, 'perfect');
  assert.equal(body.rows[0].hits, 5);
  assert.ok(body.asOf && body.cutoffAt);
  const repeat = await fetch(url);
  assert.deepEqual(await repeat.json(), body);
}));

test('GET /api/predictions/streaks rejects invalid filters and exposes unsupported team metrics', () => withServer(fixture, async base => {
  for (const query of ['scope=bad', 'metric=bad', 'mode=bad', 'season=2026', 'date=not-a-date', 'date=2026-02-30', 'limit=0']) {
    const response = await fetch(`${base}/api/predictions/streaks?${query}`);
    assert.equal(response.status, 400, query);
  }
  const response = await fetch(`${base}/api/predictions/streaks?sport=basketball&season=2026%2F27&date=2026-11-07&scope=team&metric=firstQuarterPoints&mode=all`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.rows.length, 0);
  assert.equal(body.unsupported.supported, false);
}));
