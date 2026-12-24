'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importBasketballBatch} = require('../server/basketball/history-import');
const {runBasketballResultsRefresh} = require('../server/refresh-basketball-results');
const {createMarketCaptureScheduler} = require('../server/market-capture-scheduler');

const LEAGUE = 'Chinese Basketball Association';

function finalGame(id, home, away, extra = {}) {
  return {
    providerGameId: id, scheduledAt: '2026-12-20T11:35:00.000Z', status: 'final',
    homeProviderTeamId: home, awayProviderTeamId: away, homeScore: 90, awayScore: 80, playerLines: [], ...extra,
  };
}

function batch(games) {
  const ids = ['alpha', 'bravo', 'delta', 'gamma', 'kappa', 'omega'];
  return {
    sport: 'basketball', league: LEAGUE, season: '2026/27', provider: 'flashscore-web', fetchedAt: '2026-12-21T00:00:00.000Z',
    teams: ids.map(id => ({providerTeamId: id, name: `${id[0].toUpperCase()}${id.slice(1)}`})),
    games,
  };
}

// The unknown player team fails only after the game and its source are already written.
const BROKEN_GAMES = [
  finalGame('good-first', 'alpha', 'bravo'),
  finalGame('broken', 'delta', 'gamma', {playerLines: [{providerPlayerId: 'p1', providerName: 'Player One', providerTeamId: 'nobody'}]}),
  finalGame('good-last', 'kappa', 'omega'),
];

test('one bad game does not stop the other games from being saved when isolation is on', () => {
  const db = openDb(':memory:');
  const result = importBasketballBatch(db, batch(BROKEN_GAMES), {isolateGameErrors: true});

  assert.deepEqual(db.prepare('SELECT provider_game_id AS id FROM game_sources ORDER BY 1').all().map(row => row.id), ['good-first', 'good-last']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 2, 'the bad game leaves no partial row');
  assert.equal(result.canonicalGamesChanged, 2);
  assert.equal(result.failedGames, 1);
  assert.deepEqual(result.gameErrors, [{providerGameId: 'broken', error: 'Player line p1 references unknown team nobody'}]);
  const run = db.prepare('SELECT status, warning_count AS warnings, summary_json AS summary FROM import_runs').get();
  assert.equal(run.status, 'succeeded');
  assert.equal(run.warnings, 1);
  assert.equal(JSON.parse(run.summary).gameErrors[0].providerGameId, 'broken');
  db.close();
});

test('without isolation a bad game still rejects the whole batch', () => {
  const db = openDb(':memory:');
  assert.throws(() => importBasketballBatch(db, batch(BROKEN_GAMES)), /unknown team nobody/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 0);
  db.close();
});

function flashscoreEvent(id, homeId, awayId) {
  const kickoff = Date.parse('2026-12-20T11:35:00.000Z') / 1000;
  return `¬~AA÷${id}¬PX÷${homeId}¬PY÷${awayId}¬AE÷${homeId}¬AF÷${awayId}¬AD÷${kickoff}¬AB÷3¬AG÷90¬AH÷80`;
}

test('results refresh saves the other games and reports the one it could not', async () => {
  const db = openDb(':memory:');
  const team = db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', ?, ?, 1)");
  const alias = db.prepare("INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES ('flashscore-web', ?, '2026/27', ?)");
  for (const id of ['Delta', 'Gamma']) {
    team.run(id, LEAGUE, id);
    alias.run(`flashscore-basketball-chinese-cba-team-${id}`, id);
  }
  const twin = db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    VALUES (?, 'basketball', ?, '2026/27', '2026-12-20T11:35:00.000Z', 'scheduled', 'Delta', 'Gamma', 'sportybet', '2026-12-19T00:00:00.000Z')`);
  twin.run('twin-one', LEAGUE);
  twin.run('twin-two', LEAGUE);

  const feed = flashscoreEvent('ok-event', 'Alpha', 'Bravo') + flashscoreEvent('twin-event', 'Delta', 'Gamma');
  const page = `country_id = "52" tournament_id = "test-tour"\ninitialFeeds['results'] = { data: \`${feed}\`, allEventsCount: 2, seasonId: 190 };`;
  const fetchImpl = async url => ({ok: true, status: 200, text: async () => (new URL(url).pathname.endsWith('/results/') ? page : '')});

  const outcome = await runBasketballResultsRefresh({
    db, args: {competitions: ['chinese-cba'], maxPages: 1, noFixtures: true}, now: '2026-12-21T00:00:00.000Z', fetchImpl,
  });

  assert.equal(outcome.status, 'completed-with-warnings');
  assert.equal(outcome.results[0].canonicalGamesChanged, 1);
  assert.deepEqual(outcome.results[0].gameErrors.map(item => item.providerGameId), ['flashscore-basketball-chinese-cba-game-twin-event']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM games WHERE status = 'final'").get().n, 1);
  db.close();
});

test('the scheduler logs which competition and provider event failed', async () => {
  const warnings = [];
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_BASKETBALL_RESULTS_DIRECT: 'true'},
    runCycle: async () => ({status: 'succeeded'}),
    runBasketballResultsCycle: async () => ({status: 'completed-with-warnings', results: [
      {status: 'failed', league: 'EuroCup', error: 'HTTP 500\r\nStake market capture: succeeded'},
      {league: LEAGUE, gameErrors: [{providerGameId: 'event-9', error: 'ambiguous game identity'}]},
    ]}),
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}, warn: line => warnings.push(line)},
  });
  await scheduler.start();
  assert.deepEqual(warnings, [
    'Basketball results refresh failed for EuroCup: HTTP 500 Stake market capture: succeeded',
    `Basketball results skipped event-9 (${LEAGUE}): ambiguous game identity`,
  ]);
  scheduler.stop();
});
