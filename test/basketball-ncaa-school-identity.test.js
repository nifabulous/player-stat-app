'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {resolveBasketballClubAndTeam} = require('../server/basketball/identity');
const {syncSportyBetBasketballFixtures} = require('../server/basketball/sportybet-fixtures');
const {matchEventToGame} = require('../server/sportybet-basketball-capture');

const NCAA = "NCAA Division I Men's Basketball";
const SEASON = '2026/27';

// Every pair below was bound to one canonical team in the live database. Each
// name is a separate Flashscore team ID, so each one is a separate school.
const DISTINCT_SCHOOLS = [
  ['East Texas A&M', 'Texas A&M'],
  ['Missouri State', 'Southeast Missouri State'],
  ['New Mexico', 'New Mexico State'],
  ['New Mexico', 'Northern New Mexico'],
  ['North Dakota', 'North Dakota St'],
  ['Notre Dame', 'Notre Dame MD'],
  ['Penn State', 'Penn State Berks'],
  ['Penn State', 'Penn State Brandywine'],
  ['Penn State', 'Penn State-Scranton'],
  ['Penn State', 'Penn State-Shenango'],
  ['Penn State', 'Penn State-York'],
  ['Rhode Island', 'Rhode Island Anchormen'],
  ['South Carolina', 'South Carolina St'],
  ['Utah State', 'Utah Valley State'],
  ['West Virginia', 'West Virginia University'],
];

function resolve(db, name, observedTeamNames = [], season = SEASON) {
  return resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: `flashscore-basketball-ncaa-d1-men-team-${name}`,
    season,
    league: NCAA,
    name,
    observedTeamNames,
  });
}

for (const [first, second] of DISTINCT_SCHOOLS) {
  for (const [earlier, later] of [[first, second], [second, first]]) {
    test(`keeps NCAA school "${later}" apart from "${earlier}" across batches`, () => {
      const db = openDb(':memory:');
      const one = resolve(db, earlier);
      const two = resolve(db, later);
      assert.notEqual(two.teamId, one.teamId);
      db.close();
    });

    test(`keeps NCAA school "${later}" apart from "${earlier}" in one batch`, () => {
      const db = openDb(':memory:');
      const observed = [earlier, later];
      const one = resolve(db, earlier, observed);
      const two = resolve(db, later, observed);
      assert.notEqual(two.teamId, one.teamId);
      db.close();
    });
  }
}

test('keeps NCAA schools apart at a season rollover, before either has an alias', () => {
  const db = openDb(':memory:');
  const previous = resolve(db, 'New Mexico', [], '2025/26');
  const state = resolve(db, 'New Mexico State');
  assert.notEqual(state.teamId, previous.teamId);
  assert.equal(resolve(db, 'New Mexico').teamId, previous.teamId);
  db.close();
});

test('still reuses the NCAA team when only punctuation differs', () => {
  const db = openDb(':memory:');
  const previous = resolve(db, 'Penn State-York', [], '2025/26');
  assert.equal(resolve(db, 'Penn State York').teamId, previous.teamId);
  db.close();
});

test('does not bind a SportyBet NCAA fixture to a different school', () => {
  const db = openDb(':memory:');
  const berks = resolve(db, 'Penn State Berks');
  const navy = resolve(db, 'Navy');
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    VALUES ('berks-navy', 'basketball', ?, ?, '2026-11-24T23:00:00.000Z', 'scheduled', ?, ?, 'flashscore-web', '2026-11-01T00:00:00.000Z')`)
    .run(NCAA, SEASON, navy.teamId, berks.teamId);
  const synced = syncSportyBetBasketballFixtures(db, {
    now: '2026-11-23T00:00:00.000Z',
    events: [{eventId: 'sr:match:1', tournamentName: 'NCAA, Men', estimateStartTime: Date.parse('2026-11-24T23:00:00.000Z'),
      homeTeamId: 'sr:competitor:1', homeTeamName: 'Navy', awayTeamId: 'sr:competitor:2', awayTeamName: 'Penn State'}],
  });
  assert.equal(synced.gameIds.includes('berks-navy'), false);
  const alias = db.prepare("SELECT canonical_team_id AS teamId FROM team_aliases WHERE provider = 'sportybet' AND provider_team_id = 'sr:competitor:2'").get();
  assert.notEqual(alias.teamId, berks.teamId);
  db.close();
});

test('does not price an NCAA game with another school\'s SportyBet event', () => {
  const games = [{gameId: 'berks-navy', league: NCAA, scheduledAt: '2026-11-24T23:00:00.000Z', homeTeamName: 'Navy', awayTeamName: 'Penn State Berks'}];
  const event = {estimateStartTime: Date.parse('2026-11-24T23:00:00.000Z'), homeTeamName: 'Navy', awayTeamName: 'Penn State'};
  assert.equal(matchEventToGame(event, games), null);
});
