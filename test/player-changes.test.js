'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {getPlayerChanges, readPlayerIds} = require('../server/agents/player-changes');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');

const SEASON = '2026/27';
const NOW = '2026-12-24T12:00:00.000Z';
const TIP = '2026-12-25T01:00:00.000Z';

const threePm = (playerId, overrides = {}) => ({
  gameId: 'g1', playerId, playerName: `Player ${playerId}`, matchup: 'Bucks @ Warriors', scheduledAt: TIP,
  expectedMinutes: 30, expectedTpm: 2.0, p1Plus: 0.8, p2Plus: 0.6, p3Plus: 0.3, p4Plus: 0.1, injuryStatus: null, ...overrides,
});
const pf = (playerId, overrides = {}) => ({
  gameId: 'g1', playerId, playerName: `Player ${playerId}`, matchup: 'Bucks @ Warriors', scheduledAt: TIP,
  expectedMinutes: 30, expectedPersonalFouls: 2.5, probabilities: {p3Plus: 0.4, p4Plus: 0.2}, injuryStatus: null, ...overrides,
});

function fixture() {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('gsw', 'basketball', 'NBA', 'Golden State Warriors', 1), ('mil', 'basketball', 'NBA', 'Milwaukee Bucks', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
    ('a', 'basketball', 'Player a', '2026-10-01'), ('b', 'basketball', 'Player b', '2026-10-01');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
    ('g0', 'basketball', 'NBA', '${SEASON}', '2026-12-20T01:00:00.000Z', 'final', 'gsw', 'mil', 'espn', '2026-12-20'),
    ('old', 'basketball', 'NBA', '${SEASON}', '2026-12-22T01:00:00Z', 'scheduled', 'gsw', 'mil', 'espn', '2026-12-20'),
    ('gx', 'basketball', 'NBA', '${SEASON}', '2026-12-24T20:00:00.000Z', 'postponed', 'gsw', 'mil', 'espn', '2026-12-20'),
    ('g1', 'basketball', 'NBA', '${SEASON}', '${TIP}', 'scheduled', 'gsw', 'mil', 'espn', '2026-12-20');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, points, counts_json, updated_at) VALUES
    ('g0', 'a', 'gsw', 'espn', 30, 20, '{}', '2026-12-20'), ('g0', 'b', 'mil', 'espn', 30, 20, '{}', '2026-12-20');`);
  return db;
}

function addRun(db, id, at, projections, {agent = 'three-pm-specialist', version = '6', status = 'completed', gameId = null, started = at} = {}) {
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at, completed_at, result_json)
    VALUES (?, ?, ?, 'basketball', ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, agent, version, SEASON, JSON.stringify({gameId, horizonHours: 24}), `hash-${id}`, status, started, at, JSON.stringify({projections}));
}

function addInjury(db, playerId, observedAt, status, {cleared = false, comment = null, team = null} = {}) {
  const availability = {out: 'out', available: 'available', unknown: 'unknown'}[status] || 'questionable';
  db.prepare(`INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, canonical_player_id, player_name,
      reported_status, availability_status, short_comment, observed_at, payload_json, canonical_team_id) VALUES ('basketball', 'NBA', ?, 'espn-injuries', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(SEASON, `${playerId}${cleared ? ':clear' : ''}`, playerId, playerId, `Player ${playerId}`, status, availability, comment, observedAt, JSON.stringify(cleared ? {cleared: true} : {}), team);
}

const read = (db, ids = ['a'], options = {}) => getPlayerChanges(db, {playerIds: ids, season: SEASON, now: NOW, ...options});
const only = (result, id = 'a') => result.players.find(player => player.playerId === id);

test('a projection change is reported between two runs of one version, with the time of the later run', () => {
  const db = fixture();
  addRun(db, 'r1', '2026-12-24T07:00:00.000Z', [threePm('a'), threePm('b')]);
  addRun(db, 'r2', '2026-12-24T10:00:00.000Z', [threePm('a', {expectedMinutes: 33, expectedTpm: 2.4, p3Plus: 0.41}), threePm('b', {expectedTpm: 2.05})]);
  const result = read(db, ['a', 'b']);
  const [change] = only(result).changes;
  assert.equal(only(result).changes.length, 1);
  assert.equal(change.kind, 'projection');
  assert.equal(change.agent, 'three-pm');
  assert.equal(change.at, '2026-12-24T10:00:00.000Z');
  assert.deepEqual(change.minutes, {from: 30, to: 33});
  assert.deepEqual(change.expected, {from: 2, to: 2.4});
  assert.deepEqual(change.probabilities, {p3Plus: {from: 0.3, to: 0.41}});
  assert.deepEqual(only(result, 'b').changes, [], 'movement under the limits is not a change');
  assert.deepEqual(only(result).games['three-pm'][0].points.map(point => [point.at, point.expected]), [['2026-12-24T07:00:00.000Z', 2], ['2026-12-24T10:00:00.000Z', 2.4]]);
});

test('a new version, a new game and a one-game run are not changes', () => {
  const db = fixture();
  addRun(db, 'r1', '2026-12-24T06:00:00.000Z', [threePm('a', {expectedTpm: 1})], {version: '5'});
  addRun(db, 'r2', '2026-12-24T07:00:00.000Z', [threePm('a')]);
  addRun(db, 'r3', '2026-12-24T08:00:00.000Z', [threePm('b', {gameId: 'g9'})], {gameId: 'g9'});
  addRun(db, 'r4', '2026-12-24T09:00:00.000Z', [threePm('a'), threePm('a', {gameId: 'g2', scheduledAt: '2026-12-26T01:00:00.000Z'})]);
  assert.deepEqual(only(read(db)).changes, []);
});

test('many one-game runs and later runs do not crowd out the slate runs', () => {
  const db = fixture();
  addRun(db, 'r1', '2026-12-24T06:00:00.000Z', [threePm('a')]);
  addRun(db, 'r2', '2026-12-24T07:00:00.000Z', [threePm('a', {expectedTpm: 2.4})]);
  for (let i = 0; i < 20; i++) addRun(db, `one${i}`, `2026-12-24T08:${10 + i}:00.000Z`, [], {gameId: 'g9'});
  for (let i = 0; i < 20; i++) addRun(db, `later${i}`, `2026-12-24T13:${10 + i}:00.000Z`, []);
  assert.deepEqual(only(read(db)).changes.map(change => change.expected.to), [2.4]);
});

test('a version that returns after another one is compared with its own last run', () => {
  const db = fixture();
  addRun(db, 'a1', '2026-12-24T07:00:00.000Z', [threePm('a')], {version: '6'});
  addRun(db, 'b1', '2026-12-24T08:00:00.000Z', [threePm('a', {expectedTpm: 5})], {version: '7'});
  addRun(db, 'a2', '2026-12-24T09:00:00.000Z', [threePm('a', {expectedTpm: 2.4})], {version: '6'});
  assert.deepEqual(only(read(db)).changes.map(change => [change.at, change.expected.from, change.expected.to]), [['2026-12-24T09:00:00.000Z', 2, 2.4]]);
});

test('overlapping runs are compared in the order they finished', () => {
  const db = fixture();
  addRun(db, 'quick', '2026-12-24T07:05:00.000Z', [threePm('a')], {started: '2026-12-24T07:04:00.000Z'});
  addRun(db, 'slow', '2026-12-24T07:30:00.000Z', [threePm('a', {expectedTpm: 2.4})], {started: '2026-12-24T07:00:00.000Z'});
  const result = read(db);
  assert.deepEqual(only(result).changes.map(change => [change.at, change.expected.from, change.expected.to]), [['2026-12-24T07:30:00.000Z', 2, 2.4]]);
  assert.equal(result.specialists['three-pm'].completedAt, '2026-12-24T07:30:00.000Z');
});

test('every run in the window is read with the one before it, and anything left out is counted', () => {
  const minutesAgo = count => new Date(Date.parse(NOW) - count * 60_000).toISOString();
  const db = fixture();
  addRun(db, 'first', '2026-12-10T07:00:00.000Z', [threePm('a', {expectedTpm: 9})]);
  addRun(db, 'baseline', '2026-12-16T07:00:00.000Z', [threePm('a', {expectedTpm: 1})]);
  for (let i = 0; i < 45; i++) addRun(db, `r${i}`, minutesAgo(1000 - i), [threePm('a', {expectedTpm: i < 44 ? 2 : 3})]);
  const result = read(db);
  assert.deepEqual(only(result).changes.map(change => [change.expected.from, change.expected.to]), [[2, 3], [1, 2]]);
  assert.deepEqual([result.specialists['three-pm'].complete, result.specialists['three-pm'].comparedFrom, only(result).changesOmitted], [true, '2026-12-16T07:00:00.000Z', 0]);

  for (let i = 0; i < 10; i++) addRun(db, `more${i}`, minutesAgo(900 - i), [threePm('a', {expectedTpm: 3})]);
  for (let i = 0; i < 46; i++) addRun(db, `flip${i}`, minutesAgo(800 - i), [threePm('a', {expectedTpm: i % 2 ? 1 : 2})]);
  const crowded = read(db);
  assert.equal(crowded.specialists['three-pm'].complete, false);
  assert.equal(only(crowded).changes.length, 40);
  assert.equal(only(crowded).changesOmitted, 6);
});

test('a player dropped before tip-off is reported, and a game that has started is not', () => {
  const db = fixture();
  const played = {gameId: 'g0', scheduledAt: '2026-12-24T09:00:00.000Z'};
  addRun(db, 'r1', '2026-12-24T07:00:00.000Z', [threePm('a'), threePm('b', played)]);
  addRun(db, 'r2', '2026-12-24T10:00:00.000Z', []);
  const result = read(db, ['a', 'b']);
  assert.deepEqual(only(result).changes.map(change => [change.kind, change.gameId]), [['removed', 'g1']]);
  assert.deepEqual(only(result, 'b').changes, []);
});

test('a run that finished after tip-off is not a forecast of that game', () => {
  const db = fixture();
  const early = {scheduledAt: '2026-12-24T08:00:00.000Z'};
  addRun(db, 'r1', '2026-12-24T07:00:00.000Z', [threePm('a', early)]);
  addRun(db, 'r2', '2026-12-24T10:00:00.000Z', [threePm('a', {...early, expectedTpm: 3})]);
  const player = only(read(db));
  assert.deepEqual(player.changes, []);
  assert.equal(player.games['three-pm'][0].points.length, 1);
});

test('a fixture stored twice counts as one game', () => {
  const db = fixture();
  const twin = {gameId: 'g1-copy', matchup: 'Milwaukee Bucks @ Warriors'};
  addRun(db, 'r1', '2026-12-24T07:00:00.000Z', [threePm('a'), threePm('a', twin)]);
  addRun(db, 'r2', '2026-12-24T09:00:00.000Z', [threePm('a', {...twin, expectedTpm: 2.4}), threePm('a', {expectedTpm: 2.4})]);
  addRun(db, 'r3', '2026-12-24T10:00:00.000Z', [threePm('a', {...twin, expectedTpm: 2.4})]);
  const player = only(read(db));
  assert.deepEqual(player.changes.map(change => [change.kind, change.gameId]), [['projection', 'g1']]);
  assert.deepEqual(player.games['three-pm'].map(game => [game.gameId, game.points.length]), [['g1', 3]]);
});

test('failed and skipped runs are ignored, and both specialists are read', () => {
  const db = fixture();
  addRun(db, 'r1', '2026-12-24T07:00:00.000Z', [pf('a')], {agent: 'pf-specialist', version: '1'});
  addRun(db, 'r2', '2026-12-24T09:00:00.000Z', [], {agent: 'pf-specialist', version: '1', status: 'skipped'});
  addRun(db, 'r3', '2026-12-24T10:00:00.000Z', [pf('a', {expectedPersonalFouls: 3, probabilities: {p3Plus: 0.5, p4Plus: 0.2}})], {agent: 'pf-specialist', version: '1'});
  const result = read(db);
  assert.deepEqual(only(result).changes.map(change => [change.agent, change.expected.from, change.expected.to]), [['pf', 2.5, 3]]);
  assert.deepEqual(result.specialists, {'three-pm': null, pf: {completedAt: '2026-12-24T10:00:00.000Z', agentVersion: '1', comparedFrom: '2026-12-24T07:00:00.000Z', complete: true}});
});

test('runs of the six stat specialists do not reach the watchlist, which shows 3PM and Personal Fouls', () => {
  const db = fixture();
  const points = expectedValue => ({...pf('a'), expectedValue});
  addRun(db, 's1', '2026-12-24T07:00:00.000Z', [points(20)], {agent: 'pts-specialist', version: '1'});
  addRun(db, 's2', '2026-12-24T10:00:00.000Z', [points(30)], {agent: 'pts-specialist', version: '1'});
  const result = read(db);
  assert.deepEqual(Object.keys(result.specialists), ['three-pm', 'pf']);
  assert.deepEqual(only(result).changes, []);
});

test('availability changes come from injury snapshots, not from specialist runs', () => {
  const db = fixture();
  addInjury(db, 'b', '2026-12-18T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-23T07:00:00.000Z', 'day-to-day', {comment: 'Sore knee.'});
  addInjury(db, 'a', '2026-12-23T08:00:00.000Z', 'day-to-day', {comment: 'Written later.'});
  addInjury(db, 'a', '2026-12-24T09:00:00.000Z', 'out', {comment: 'Ruled out.'});
  addRun(db, 'r1', '2026-12-24T07:00:00.000Z', [threePm('a')]);
  addRun(db, 'r2', '2026-12-24T10:00:00.000Z', [threePm('a', {injuryStatus: 'out'})]);
  const result = read(db, ['a', 'b']);
  assert.deepEqual(only(result).changes.map(change => [change.kind, change.at, change.from, change.to]), [
    ['availability', '2026-12-24T09:00:00.000Z', 'day-to-day', 'out'],
    ['availability', '2026-12-23T07:00:00.000Z', null, 'day-to-day'],
  ]);
  assert.deepEqual(only(result).changes.map(change => change.comment), ['Ruled out.', 'Sore knee.'], 'a change keeps the comment it came with');
  assert.deepEqual(only(result).availability, {status: 'out', comment: 'Ruled out.', source: 'espn-injuries', observedAt: '2026-12-24T09:00:00.000Z'});
  assert.equal(only(result, 'b').availability, null, 'a player missing from the latest snapshot has no current report');
  assert.deepEqual(only(result, 'b').changes.map(change => [change.at, change.from, change.to]), [['2026-12-23T07:00:00.000Z', 'out', null]], 'being listed in the first snapshot is not a change, dropping out of the next one is');
  assert.equal(result.injuriesCheckedAt, '2026-12-24T09:00:00.000Z');
});

test('a player who drops out of a report and returns has both changes', () => {
  const db = fixture();
  for (const [at, listed] of [['2026-12-19', false], ['2026-12-20', true], ['2026-12-21', false], ['2026-12-22', false], ['2026-12-23', true], ['2026-12-24', true]]) {
    addInjury(db, 'b', `${at}T07:00:00.000Z`, 'out');
    if (listed) addInjury(db, 'a', `${at}T07:00:00.000Z`, 'out');
  }
  const player = only(read(db));
  assert.deepEqual(player.changes.map(change => [change.at.slice(0, 10), change.from, change.to]), [['2026-12-23', null, 'out'], ['2026-12-21', 'out', null], ['2026-12-20', null, 'out']]);
  assert.equal(player.availability.status, 'out');
});

test('leaving the report after being listed as available is not a change', () => {
  const db = fixture();
  addInjury(db, 'b', '2026-12-20T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-21T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-22T07:00:00.000Z', 'available');
  addInjury(db, 'b', '2026-12-23T07:00:00.000Z', 'out');
  assert.deepEqual(only(read(db)).changes.map(change => [change.from, change.to]), [['out', 'available'], [null, 'out']]);
});

test('a cleared injury reads as no longer listed', () => {
  const db = fixture();
  addInjury(db, 'b', '2026-12-20T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-23T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-24T07:00:00.000Z', 'unknown', {cleared: true});
  const player = only(read(db));
  assert.deepEqual([player.changes[0].from, player.changes[0].to], ['out', null]);
  assert.equal(player.availability, null);
});

test('changes older than the window are left out and a snapshot after the cutoff is not read', () => {
  const db = fixture();
  addInjury(db, 'b', '2026-12-01T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-10T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-23T07:00:00.000Z', 'questionable');
  addInjury(db, 'a', '2026-12-24T13:00:00.000Z', 'available');
  assert.deepEqual(only(read(db)).changes.map(change => change.to), ['questionable']);
  assert.deepEqual(only(read(db, ['a'], {days: 30})).changes.map(change => change.to), ['questionable', 'out']);
});

test('nothing after the cutoff shows, before or after the stored spans were built', () => {
  const db = fixture();
  db.exec(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('later', 'basketball', 'NBA', '${SEASON}', '2026-12-24T14:00:00Z', 'final', 'mil', 'gsw', 'espn', '2026-12-24');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, points, counts_json, updated_at) VALUES ('later', 'a', 'mil', 'espn', 30, 20, '{}', '2026-12-24')`);
  addInjury(db, 'b', '2026-12-20T07:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-23T07:00:00.000Z', 'out', {comment: 'Early comment.'});
  addInjury(db, 'b', '2026-12-24T09:00:00.000Z', 'out');
  addInjury(db, 'a', '2026-12-24T13:00:00.000Z', 'out', {comment: 'Later comment.'});
  const atCutoff = () => { const player = only(read(db)); return [player.availability, player.changes.map(change => change.comment), player.team]; };
  const expected = [null, [null, 'Early comment.'], 'Golden State Warriors']; // Missing from the last snapshot before the cutoff, so no longer listed.
  assert.deepEqual(atCutoff(), expected);
  const later = only(read(db, ['a'], {now: '2026-12-24T15:00:00.000Z'}));
  assert.deepEqual([later.availability.comment, later.team], ['Later comment.', 'Milwaukee Bucks']);
  assert.deepEqual(atCutoff(), expected);
});

test('the next game skips stale and postponed fixtures, and an id with no player is listed', () => {
  const db = fixture();
  const result = read(db, ['a', 'b', 'ghost']);
  assert.deepEqual(only(result).nextGame, {gameId: 'g1', scheduledAt: TIP, status: 'scheduled', opponent: 'Milwaukee Bucks', home: true});
  assert.equal(only(result, 'b').nextGame.home, false);
  assert.equal(only(result).team, 'Golden State Warriors');
  assert.deepEqual(result.missing, ['ghost']);
});

test('a newer injury report names the team of a traded player, and an older one does not', () => {
  const db = fixture();
  addInjury(db, 'a', '2026-12-23T07:00:00.000Z', 'out', {team: 'mil'});
  addInjury(db, 'b', '2026-12-15T07:00:00.000Z', 'out', {team: 'gsw'});
  const result = read(db, ['a', 'b']);
  assert.deepEqual([only(result).team, only(result).nextGame.opponent], ['Milwaukee Bucks', 'Golden State Warriors']);
  assert.equal(only(result, 'b').team, 'Milwaukee Bucks');
});

test('new injury snapshots and runs are picked up on the next read', () => {
  const db = fixture();
  addInjury(db, 'b', '2026-12-20T07:00:00.000Z', 'out');
  assert.equal(only(read(db)).changes.length, 0);
  addInjury(db, 'a', '2026-12-24T09:00:00.000Z', 'out');
  addRun(db, 'r1', '2026-12-24T07:00:00.000Z', [threePm('a')]);
  assert.equal(only(read(db)).changes.length, 1);
  assert.equal(only(read(db)).games['three-pm'].length, 1);
});

test('player ids are validated', () => {
  assert.deepEqual(readPlayerIds('a,b,a'), {ids: ['a', 'b']});
  assert.match(readPlayerIds('').error, /players/);
  assert.match(readPlayerIds("a,b'c").error, /players/);
  assert.match(readPlayerIds(Array.from({length: 61}, (_, i) => `p${i}`).join(',')).error, /60/);
});

test('the endpoint answers, and refuses bad input', async () => {
  const db = fixture();
  const call = async query => {
    let reply = null;
    await handleAgentInsightsRequest({db, url: new URL(`http://localhost/api/agents/player-changes?${query}`), req: {method: 'GET'}, send: (status, body) => { reply = {status, body}; }});
    return reply;
  };
  const good = await call(`players=a&season=${encodeURIComponent(SEASON)}`);
  assert.equal(good.status, 200);
  assert.equal(good.body.players[0].name, 'Player a');
  for (const query of ['', 'players=a&sport=football', 'players=a&season=2026', 'players=a&days=0', 'players=a&days=31', 'players=a&days=x']) assert.equal((await call(query)).status, 400, query);
});
