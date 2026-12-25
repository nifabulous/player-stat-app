'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {applyFixtureDuplicateRepair, planFixtureDuplicateRepair} = require('../server/basketball/fixture-duplicate-repair');

const TIP = '2026-12-23T19:30:00.000Z';
const NOW = '2026-12-25T09:00:00.000Z';
const BCL = 'Basketball Champions League';

function team(db, league, name) {
  db.prepare("INSERT OR IGNORE INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', ?, ?, 1)").run(`${league}:${name}`, league, name);
  return `${league}:${name}`;
}

function game(db, {id, league = BCL, home, away, homeLeague = league, status = 'scheduled', source = 'flashscore-web', scheduledAt = TIP, score = [null, null]}) {
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', ?, '2026/27', ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, league, scheduledAt, status, team(db, homeLeague, home), team(db, league, away), ...score, source, NOW);
}

function source(db, {gameId, provider, tournamentName = 'FIBA Champions League'}) {
  db.prepare(`INSERT INTO game_sources (game_id, provider, provider_game_id, status, scheduled_at, payload_json, payload_hash, fetched_at)
    VALUES (?, ?, ?, 'scheduled', ?, ?, 'hash', ?)`).run(gameId, provider, `${provider}-${gameId}`, TIP, JSON.stringify({tournamentName}), NOW);
}

function line(db, {gameId, teamId}) {
  db.prepare(`INSERT INTO market_lines (id, provider, captured_at, game_id, team_id, scope, market, line, over_odds, under_odds, payload_json, imported_at)
    VALUES (?, 'sportybet', ?, ?, ?, 'team', 'team_points', 80.5, 1.8, 1.9, '{}', ?)`).run(`line-${gameId}`, NOW, gameId, teamId, NOW);
}

function alias(db, provider, providerTeamId, teamId) {
  db.prepare("INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES (?, ?, '2026/27', ?)").run(provider, providerTeamId, teamId);
}

const row = (db, id) => db.prepare('SELECT status, home_team_id AS home, away_team_id AS away, home_score AS homeScore FROM games WHERE id = ?').get(id);

function duplicatePair(db) {
  game(db, {id: 'final', home: 'Unicaja', away: 'Juventus', status: 'final', score: [89, 88]});
  game(db, {id: 'stub', home: 'CB Malaga', away: 'Juventus', source: 'sportybet'});
  source(db, {gameId: 'final', provider: 'flashscore-web'});
  source(db, {gameId: 'stub', provider: 'sportybet'});
  line(db, {gameId: 'stub', teamId: `${BCL}:CB Malaga`});
  alias(db, 'sportybet', 'sr:malaga', `${BCL}:CB Malaga`);
}

test('plans without writing, then moves prices and sources onto the results game', () => {
  const db = openDb(':memory:');
  duplicatePair(db);
  const plan = planFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(plan.summary.merged, 1);
  assert.equal(row(db, 'stub').status, 'scheduled');

  applyFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(row(db, 'stub').status, 'cancelled');
  assert.equal(row(db, 'final').status, 'final');
  assert.equal(db.prepare("SELECT game_id AS id FROM game_sources WHERE provider = 'sportybet'").get().id, 'final');
  assert.deepEqual({...db.prepare('SELECT game_id AS gameId, team_id AS teamId FROM market_lines').get()}, {gameId: 'final', teamId: `${BCL}:Unicaja`});
  assert.equal(db.prepare("SELECT canonical_team_id AS id FROM team_aliases WHERE provider_team_id = 'sr:malaga'").get().id, `${BCL}:Unicaja`);
  assert.equal(db.prepare('SELECT active FROM canonical_teams WHERE id = ?').get(`${BCL}:CB Malaga`).active, 0);

  const again = planFixtureDuplicateRepair(db, {now: NOW});
  assert.deepEqual([again.summary.merged, again.summary.cancelledMisfiled, again.summary.aliasesMoved], [0, 0, 0]);
  db.close();
});

test('gives the results game the club that holds the EuroLeague history', () => {
  const db = openDb(':memory:');
  const league = 'EuroLeague';
  game(db, {id: 'results', league, home: 'Lyon-Villeurbanne', away: 'FC Barcelona', status: 'final', score: [85, 93]});
  game(db, {id: 'stub', league, home: 'LDLC ASVEL Villeurbanne', away: 'FC Barcelona', source: 'euroleague-api'});
  alias(db, 'flashscore-web', 'lyon', `${league}:Lyon-Villeurbanne`);
  applyFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(row(db, 'results').home, `${league}:LDLC ASVEL Villeurbanne`);
  assert.equal(row(db, 'results').homeScore, 85);
  assert.equal(row(db, 'stub').status, 'cancelled');
  assert.equal(db.prepare("SELECT canonical_team_id AS id FROM team_aliases WHERE provider_team_id = 'lyon'").get().id, `${league}:LDLC ASVEL Villeurbanne`);
  db.close();
});

test('matches a duplicate that borrowed a club from another competition', () => {
  const db = openDb(':memory:');
  const league = 'ABA League';
  game(db, {id: 'results', league, home: 'Dubai', away: 'KK Bosna'});
  game(db, {id: 'stub', league, home: 'Dubai Basketball', homeLeague: 'EuroLeague', away: 'KK Bosna Royal Sarajevo', source: 'sportybet'});
  source(db, {gameId: 'stub', provider: 'sportybet', tournamentName: 'Liga ABA'});
  alias(db, 'sportybet', 'sr:dubai', 'EuroLeague:Dubai Basketball');
  applyFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(row(db, 'stub').status, 'cancelled');
  assert.equal(db.prepare("SELECT canonical_team_id AS id FROM team_aliases WHERE provider_team_id = 'sr:dubai'").get().id, 'EuroLeague:Dubai Basketball');
  db.close();
});

test('cancels second division fixtures filed under French LNB Elite', () => {
  const db = openDb(':memory:');
  const league = 'French LNB Élite';
  game(db, {id: 'second', league, home: 'Antibes Sharks', away: 'Fos Provence Basket', source: 'sportybet'});
  source(db, {gameId: 'second', provider: 'sportybet', tournamentName: 'LNB Elite 2'});
  const plan = applyFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(plan.summary.cancelledMisfiled, 1);
  assert.equal(row(db, 'second').status, 'cancelled');
  assert.equal(db.prepare('SELECT active FROM canonical_teams WHERE id = ?').get(`${league}:Antibes Sharks`).active, 0);
  db.close();
});

test('reports a scheduled SportyBet game with no results game and leaves it', () => {
  const db = openDb(':memory:');
  game(db, {id: 'alone', home: 'Unicaja', away: 'Juventus', source: 'sportybet'});
  source(db, {gameId: 'alone', provider: 'sportybet'});
  const plan = applyFixtureDuplicateRepair(db, {now: NOW});
  assert.deepEqual(plan.unmatched.map(item => item.gameId), ['alone']);
  assert.equal(row(db, 'alone').status, 'scheduled');
  db.close();
});

test('leaves a game alone when its tournament label is not recognized', () => {
  const db = openDb(':memory:');
  game(db, {id: 'alone', home: 'Unicaja', away: 'Juventus', source: 'sportybet'});
  source(db, {gameId: 'alone', provider: 'sportybet', tournamentName: 'Basketball CL Play-Ins'});
  const plan = applyFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(plan.summary.cancelledMisfiled, 0);
  assert.equal(row(db, 'alone').status, 'scheduled');
  db.close();
});

const EL = 'EuroLeague';
const LYON = `${EL}:Lyon-Villeurbanne`;
const LDLC = `${EL}:LDLC ASVEL Villeurbanne`;

function player(db, {gameId, teamId}) {
  db.prepare("INSERT OR IGNORE INTO canonical_players (id, sport, display_name, created_at) VALUES ('p1', 'basketball', 'Player One', ?)").run(NOW);
  db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, points, counts_json, updated_at)
    VALUES (?, 'p1', ?, 'euroleague-api', 1, 12, '{}', ?)`).run(gameId, teamId, NOW);
}

function finalPair(db, {resultsHome = 'Lyon-Villeurbanne', resultsAway = 'FC Barcelona', resultsScore = [85, 93]} = {}) {
  game(db, {id: 'lines', league: EL, home: 'LDLC ASVEL Villeurbanne', away: 'FC Barcelona', status: 'final', source: 'euroleague-api', score: [85, 93]});
  game(db, {id: 'results', league: EL, home: resultsHome, away: resultsAway, status: 'final', score: resultsScore});
  source(db, {gameId: 'lines', provider: 'euroleague-api'});
  source(db, {gameId: 'results', provider: 'flashscore-web'});
  player(db, {gameId: 'lines', teamId: LDLC});
  alias(db, 'flashscore-web', 'lyon', `${EL}:Lyon-Villeurbanne`);
}

test('collapses two final rows onto the one that holds the player lines', () => {
  const db = openDb(':memory:');
  finalPair(db);
  line(db, {gameId: 'results', teamId: LYON});
  const plan = planFixtureDuplicateRepair(db, {now: NOW});
  assert.deepEqual([plan.summary.merged, plan.summary.mergedFinals, plan.summary.blockers], [1, 1, 0]);
  assert.equal(row(db, 'results').status, 'final');

  applyFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(row(db, 'results').status, 'cancelled');
  assert.deepEqual({...row(db, 'lines')}, {status: 'final', home: LDLC, away: `${EL}:FC Barcelona`, homeScore: 85});
  assert.deepEqual(db.prepare('SELECT DISTINCT game_id AS id FROM game_sources').all().map(item => item.id), ['lines']);
  assert.deepEqual({...db.prepare('SELECT game_id AS gameId, team_id AS teamId FROM market_lines').get()}, {gameId: 'lines', teamId: LDLC});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_game_lines WHERE game_id = ?').get('lines').n, 1);
  assert.equal(db.prepare('SELECT canonical_team_id AS id FROM team_aliases').get().id, LDLC);
  assert.equal(db.prepare('SELECT active FROM canonical_teams WHERE id = ?').get(LYON).active, 0);
  assert.equal(planFixtureDuplicateRepair(db, {now: NOW}).summary.merged, 0);
  db.close();
});

for (const [name, options, reason] of [
  ['scores differ', {resultsScore: [85, 92]}, 'final scores differ'],
  ['home and away are swapped', {resultsHome: 'FC Barcelona', resultsAway: 'Lyon-Villeurbanne', resultsScore: [93, 85]}, 'home and away are swapped'],
  ['a score is missing', {resultsScore: [null, null]}, 'final scores differ'],
]) {
  test(`reports a blocker and keeps both final rows when ${name}`, () => {
    const db = openDb(':memory:');
    finalPair(db, options);
    const plan = applyFixtureDuplicateRepair(db, {now: NOW});
    assert.equal(plan.summary.merged, 0);
    assert.deepEqual(plan.blockers.map(item => item.reason), [reason]);
    assert.equal(row(db, 'results').status, 'final');
    assert.equal(row(db, 'lines').status, 'final');
    db.close();
  });
}

test('reports a blocker when both final rows hold player lines', () => {
  const db = openDb(':memory:');
  finalPair(db);
  player(db, {gameId: 'results', teamId: LYON});
  const plan = applyFixtureDuplicateRepair(db, {now: NOW});
  assert.deepEqual(plan.blockers.map(item => item.reason), ['both final rows hold player lines']);
  assert.equal(row(db, 'results').status, 'final');
  db.close();
});

test('keeps the results row when neither final row holds player lines', () => {
  const db = openDb(':memory:');
  finalPair(db);
  db.prepare('DELETE FROM player_game_lines').run();
  applyFixtureDuplicateRepair(db, {now: NOW});
  assert.equal(row(db, 'lines').status, 'cancelled');
  assert.equal(row(db, 'results').status, 'final');
  assert.equal(row(db, 'results').home, LDLC);
  db.close();
});
