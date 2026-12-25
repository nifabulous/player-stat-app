'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {resolveGame} = require('../server/identity');
const {resolveBasketballClubAndTeam} = require('../server/basketball/identity');
const {resolveSportyBetCompetition, syncSportyBetBasketballFixtures} = require('../server/basketball/sportybet-fixtures');
const {runSportyBetBasketballCapture} = require('../server/sportybet-basketball-capture');

const TIP = '2026-12-23T19:30:00.000Z';
const NOW = '2026-12-22T09:00:00.000Z';

function seed(db, {league, home, away, id = 'results-game', scheduledAt = TIP, status = 'scheduled', source = 'flashscore-web'}) {
  const team = db.prepare("INSERT OR IGNORE INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', ?, ?, 1)");
  team.run(`${league}:${home}`, league, home);
  team.run(`${league}:${away}`, league, away);
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    VALUES (?, 'basketball', ?, '2026/27', ?, ?, ?, ?, ?, ?)`).run(id, league, scheduledAt, status, `${league}:${home}`, `${league}:${away}`, source, NOW);
}

function event(tournamentName, homeTeamName, awayTeamName, overrides = {}) {
  return {
    eventId: `sr:match:${homeTeamName}`,
    estimateStartTime: Date.parse(TIP),
    homeTeamId: `sr:competitor:${homeTeamName}`,
    awayTeamId: `sr:competitor:${awayTeamName}`,
    homeTeamName,
    awayTeamName,
    tournamentName,
    ...overrides,
  };
}

const sync = (db, ...events) => syncSportyBetBasketballFixtures(db, {season: '2026/27', now: NOW, events});
const gameCount = db => db.prepare('SELECT COUNT(*) AS n FROM games').get().n;

for (const [league, tournament, sportyBet, results] of [
  ['NBA', 'NBA', ['LA Clippers', 'Indiana Pacers'], ['Los Angeles Clippers', 'Indiana Pacers']],
  ['Basketball Champions League', 'FIBA Champions League', ['CB Malaga', 'Juventus'], ['Unicaja', 'Juventus']],
  ['Chinese Basketball Association', 'CBA', ['Zhejiang Golden Bulls', 'Shanxi Loongs'], ['Zhejiang Chouzhou', 'Shanxi Zhongyu']],
  ['EuroCup', 'Eurocup', ['CB 1939 Canarias', 'BC Aris Thessaloniki'], ['Tenerife', 'Aris']],
]) {
  test(`attaches a SportyBet ${league} fixture that uses other club names to the results game`, () => {
    const db = openDb(':memory:');
    seed(db, {league, home: results[0], away: results[1]});
    const result = sync(db, event(tournament, ...sportyBet));
    assert.deepEqual(result.gameIds, ['results-game']);
    assert.equal(gameCount(db), 1);
    db.close();
  });
}

test('uses the results team for a reviewed name before the results source lists the fixture', () => {
  const db = openDb(':memory:');
  seed(db, {league: 'Basketball Champions League', home: 'Unicaja', away: 'Juventus', id: 'earlier-round', scheduledAt: '2026-12-09T19:30:00.000Z', status: 'final'});
  const result = sync(db, event('FIBA Champions League', 'CB Malaga', 'Juventus'));
  const game = db.prepare('SELECT home_team_id AS home FROM games WHERE id = ?').get(result.gameIds[0]);
  assert.equal(game.home, 'Basketball Champions League:Unicaja');
  db.close();
});

test('moves a SportyBet team alias off a duplicate club once the name is reviewed', () => {
  const db = openDb(':memory:');
  const league = 'Basketball Champions League';
  seed(db, {league, home: 'Unicaja', away: 'Juventus'});
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('duplicate', 'basketball', ?, 'CB Malaga', 1)").run(league);
  db.prepare("INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES ('sportybet', 'sr:competitor:CB Malaga', '2026/27', 'duplicate')").run();
  const result = sync(db, event('FIBA Champions League', 'CB Malaga', 'Juventus'));
  assert.deepEqual(result.gameIds, ['results-game']);
  assert.equal(db.prepare("SELECT canonical_team_id AS id FROM team_aliases WHERE provider_team_id = 'sr:competitor:CB Malaga'").get().id, `${league}:Unicaja`);
  db.close();
});

test('attaches an unreviewed name when the same opponent plays at the same tip time', () => {
  const db = openDb(':memory:');
  seed(db, {league: 'German Basketball Bundesliga', home: 'Syntainics MBC', away: 'Bayern'});
  const result = sync(db, event('German Basketball Bundesliga', 'Weissenfels', 'Bayern'));
  assert.deepEqual(result.gameIds, ['results-game']);
  assert.equal(gameCount(db), 1);
  db.close();
});

test('does not attach on one shared side when the other name is a different known club', () => {
  const db = openDb(':memory:');
  const league = 'German Basketball Bundesliga';
  seed(db, {league, home: 'Ulm', away: 'Bayern'});
  seed(db, {league, home: 'Bonn', away: 'Trier', id: 'other-game', scheduledAt: '2026-12-09T19:30:00.000Z', status: 'final'});
  const result = sync(db, event('German Basketball Bundesliga', 'Bonn', 'Bayern'));
  assert.notEqual(result.gameIds[0], 'results-game');
  db.close();
});

test('does not attach on one shared side when tip times differ', () => {
  const db = openDb(':memory:');
  seed(db, {league: 'German Basketball Bundesliga', home: 'Syntainics MBC', away: 'Bayern'});
  const later = Date.parse(TIP) + 2 * 60 * 60 * 1000;
  const result = sync(db, event('German Basketball Bundesliga', 'Weissenfels', 'Bayern', {estimateStartTime: later}));
  assert.notEqual(result.gameIds[0], 'results-game');
  db.close();
});

test('leaves the teams of a results game alone when an already bound event is synced again', () => {
  const db = openDb(':memory:');
  const league = 'German Basketball Bundesliga';
  seed(db, {league, home: 'Syntainics MBC', away: 'Bayern'});
  sync(db, event('German Basketball Bundesliga', 'Weissenfels', 'Bayern'));
  sync(db, event('German Basketball Bundesliga', 'Weissenfels', 'Bayern'));
  assert.equal(db.prepare("SELECT home_team_id AS id FROM games WHERE id = 'results-game'").get().id, `${league}:Syntainics MBC`);
  assert.equal(gameCount(db), 1);
  db.close();
});

test('does not file French second division fixtures as LNB Elite', () => {
  assert.equal(resolveSportyBetCompetition('LNB Elite').league, 'French LNB Élite');
  assert.equal(resolveSportyBetCompetition('LNB Elite 2'), null);
  const db = openDb(':memory:');
  const result = sync(db, event('LNB Elite 2', 'Aix Maurienne Savoie Basket', 'Antibes Sharks'));
  assert.equal(result.fixturesSeen, 0);
  assert.equal(gameCount(db), 0);
  db.close();
});

test('ignores a cancelled duplicate when two games share teams and tip time', () => {
  const db = openDb(':memory:');
  seed(db, {league: 'NBA', home: 'Charlotte Hornets', away: 'Philadelphia 76ers'});
  seed(db, {league: 'NBA', home: 'Charlotte Hornets', away: 'Philadelphia 76ers', id: 'stub', status: 'cancelled', source: 'sportybet'});
  const resolved = resolveGame(db, {provider: 'stake', providerGameId: '1', league: 'NBA', season: '2026/27', scheduledAt: TIP, homeTeamId: 'NBA:Charlotte Hornets', awayTeamId: 'NBA:Philadelphia 76ers'});
  assert.equal(resolved.id, 'results-game');
  db.close();
});

test('does not attach an NCAA fixture on one shared side', () => {
  const db = openDb(':memory:');
  const league = "NCAA Division I Men's Basketball";
  seed(db, {league, home: 'Penn State', away: 'Bucknell'});
  const result = sync(db, event(league, 'Penn State Berks', 'Bucknell'));
  assert.notEqual(result.gameIds[0], 'results-game');
  db.close();
});

test('captures prices for a fixture that was attached under another club name', async () => {
  const db = openDb(':memory:');
  const league = 'German Basketball Bundesliga';
  seed(db, {league, home: 'Syntainics MBC', away: 'Bayern'});
  const feedEvent = event(league, 'Weissenfels', 'Bayern');
  const markets = [{id: '18', name: 'Over/Under', specifier: 'total=170.5', outcomes: [
    {id: '12', desc: 'Over 170.5', odds: '1.87', isActive: 1},
    {id: '13', desc: 'Under 170.5', odds: '1.86', isActive: 1},
  ]}];
  const fetchImpl = async url => ({ok: true, status: 200, json: async () => ({bizCode: 10000, data: String(url).includes('pageNum')
    ? {totalNum: 1, tournaments: [{name: league, events: [feedEvent]}]}
    : {...feedEvent, markets}})});
  const result = await runSportyBetBasketballCapture({db, env: {}, fetchImpl, options: {now: NOW, competition: league}});
  assert.equal(result.written, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM market_lines WHERE game_id = 'results-game'").get().n, 1);
  db.close();
});

test('does not reuse a SportyBet club id from another competition', () => {
  const db = openDb(':memory:');
  seed(db, {league: 'EuroCup', home: 'Bahcesehir Kol.', away: 'Aris', id: 'eurocup-game', status: 'final'});
  seed(db, {league: 'Turkish Basketball Super League', home: 'Bahcesehir Kol.', away: 'Trabzonspor'});
  db.prepare("INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES ('sportybet', 'sr:competitor:Bahcesehir Koleji', '2026/27', 'EuroCup:Bahcesehir Kol.')").run();
  const result = sync(db, event('Turkiye Super Lig', 'Bahcesehir Koleji', 'Trabzonspor'));
  assert.deepEqual(result.gameIds, ['results-game']);
  assert.equal(db.prepare("SELECT canonical_team_id AS id FROM team_aliases WHERE provider_team_id = 'sr:competitor:Bahcesehir Koleji'").get().id, 'EuroCup:Bahcesehir Kol.');
  db.close();
});

test('resolves the results name of a EuroLeague club to the team that holds its history', () => {
  const db = openDb(':memory:');
  seed(db, {league: 'EuroLeague', home: 'LDLC ASVEL Villeurbanne', away: 'FC Barcelona'});
  const resolved = resolveBasketballClubAndTeam(db, {provider: 'flashscore-web', providerTeamId: 'asvel', season: '2027/28', league: 'EuroLeague', name: 'Lyon-Villeurbanne'});
  assert.equal(resolved.teamId, 'EuroLeague:LDLC ASVEL Villeurbanne');
  db.close();
});

test('never matches a cancelled duplicate by teams and tip time', () => {
  const db = openDb(':memory:');
  seed(db, {league: 'NBA', home: 'Charlotte Hornets', away: 'Philadelphia 76ers', id: 'stub', status: 'cancelled', source: 'sportybet'});
  const resolved = resolveGame(db, {provider: 'stake', providerGameId: '2', league: 'NBA', season: '2026/27', scheduledAt: TIP, homeTeamId: 'NBA:Charlotte Hornets', awayTeamId: 'NBA:Philadelphia 76ers'});
  assert.notEqual(resolved.id, 'stub');
  db.close();
});

test('captures prices for the bound results game even when another game matches the names', async () => {
  const db = openDb(':memory:');
  const league = 'German Basketball Bundesliga';
  seed(db, {league, home: 'Syntainics MBC', away: 'Bayern'});
  const feedEvent = event(league, 'Weissenfels', 'Bayern');
  sync(db, feedEvent);
  seed(db, {league, home: 'Weissenfels', away: 'Bayern', id: 'name-match', source: 'sportybet'});
  const markets = [{id: '18', name: 'Over/Under', specifier: 'total=170.5', outcomes: [
    {id: '12', desc: 'Over 170.5', odds: '1.87', isActive: 1},
    {id: '13', desc: 'Under 170.5', odds: '1.86', isActive: 1},
  ]}];
  const fetchImpl = async url => ({ok: true, status: 200, json: async () => ({bizCode: 10000, data: String(url).includes('pageNum')
    ? {totalNum: 1, tournaments: [{name: league, events: [feedEvent]}]}
    : {...feedEvent, markets}})});
  await runSportyBetBasketballCapture({db, env: {}, fetchImpl, options: {now: NOW, competition: league}});
  assert.deepEqual(db.prepare('SELECT DISTINCT game_id AS id FROM market_lines').all().map(row => row.id), ['results-game']);
  db.close();
});

test('prefers the results game over a SportyBet-only game that has the same names', () => {
  const db = openDb(':memory:');
  const league = 'German Basketball Bundesliga';
  seed(db, {league, home: 'Weissenfels', away: 'Bayern', id: 'stub', source: 'sportybet'});
  seed(db, {league, home: 'Syntainics MBC', away: 'Bayern'});
  const result = sync(db, event(league, 'Weissenfels', 'Bayern'));
  assert.deepEqual(result.gameIds, ['results-game']);
  db.close();
});
