'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importBasketballBatch} = require('../server/basketball/history-import');
const {fetchFlashscoreBasketballCompetition, normalizeSeasonForCompetition, requestHeaders} = require('../server/providers/basketball/flashscore-results');

function response(body, status = 200) {
  return {ok: status >= 200 && status < 300, status, text: async () => body};
}

function eventFeed({id, timestamp, status = '3', homeScore = null, awayScore = null, home = 'Home', away = 'Away'}) {
  return `¬~AA÷${id}¬PX÷${id}-home¬PY÷${id}-away¬AE÷${home}¬AF÷${away}¬AD÷${timestamp}¬AB÷${status}`
    + (homeScore === null ? '' : `¬AG÷${homeScore}¬AH÷${awayScore}`) + '¬ER÷Round 1';
}

function pageHtml(results, fixtures) {
  return `country_id = "52" tournament_id = "test-tour"\n`
    + `initialFeeds['results'] = { data: \`${results}\`, allEventsCount: 1, seasonId: 190 };\n`
    + `initialFeeds['fixtures'] = { data: \`${fixtures}\`, allEventsCount: 1, seasonId: 190 };`;
}

function resultsPageHtml(results) {
  return `country_id = "52" tournament_id = "test-tour"\ninitialFeeds['results'] = { data: \`${results}\`, allEventsCount: 1, seasonId: 190 };`;
}

function fixturesPageHtml(fixtures) {
  return `country_id = "52" tournament_id = "test-tour"\ninitialFeeds['fixtures'] = { data: \`${fixtures}\`, allEventsCount: 1, seasonId: 190 };`;
}

test('uses an injected Flashscore feed signature when provided', () => {
  assert.equal(requestHeaders({PSL_FLASHSCORE_FEED_SIGN: 'custom-signature'})['x-fsign'], 'custom-signature');
  assert.equal(normalizeSeasonForCompetition('2026/27', '2026'), '2026');
  assert.equal(normalizeSeasonForCompetition('2026', '2026/27'), '2026/27');
});

test('fetches Flashscore basketball final scores and scheduled fixtures without player lines', async () => {
  const finalFeed = eventFeed({id: 'final-1', timestamp: Math.floor(Date.parse('2026-12-20T18:00:00.000Z') / 1000), homeScore: 91, awayScore: 84, home: 'Alpha', away: 'Beta'});
  const fixtureFeed = eventFeed({id: 'scheduled-1', timestamp: Math.floor(Date.parse('2026-12-22T18:00:00.000Z') / 1000), status: '1', home: 'Gamma', away: 'Delta'});
  const html = pageHtml(finalFeed, fixtureFeed);
  const pages = new Map();
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/results/')) return response(html);
    if (parsed.pathname.endsWith('/fixtures/')) return response(html);
    const type = parsed.pathname.includes('/tr_') ? 'tr' : 'tf';
    const count = pages.get(type) || 0;
    pages.set(type, count + 1);
    return response(count === 0 ? (type === 'tr' ? finalFeed : fixtureFeed) : '');
  };
  const batch = await fetchFlashscoreBasketballCompetition({
    competition: 'Chinese Basketball Association',
    season: '2026/27',
    maxPages: 3,
    now: '2026-12-21T00:00:00.000Z',
    fetchImpl,
  });
  assert.equal(batch.provider, 'flashscore-web');
  assert.equal(batch.league, 'Chinese Basketball Association');
  assert.equal(batch.finishedGames, 1);
  assert.equal(batch.scheduledGames, 1);
  assert.equal(batch.games.length, 2);
  assert.equal(batch.games[0].status, 'final');
  assert.equal(batch.games[0].homeScore, 91);
  assert.equal(batch.games[1].status, 'scheduled');
  assert.equal(batch.games[0].playerLines.length, 0);

  const db = openDb(':memory:');
  const imported = importBasketballBatch(db, batch, {now: '2026-12-21T00:00:00.000Z'});
  assert.equal(imported.finalGamesSeen, 1);
  assert.equal(imported.playerLinesChanged, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM games WHERE league='Chinese Basketball Association' AND status='final'").get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_game_lines').get().n, 0);
  db.close();
});

test('surfaces scheduled-feed network failures instead of dropping fixtures', async () => {
  const finalFeed = eventFeed({id: 'final-1', timestamp: Math.floor(Date.parse('2026-12-20T18:00:00.000Z') / 1000), homeScore: 91, awayScore: 84});
  const html = pageHtml(finalFeed, finalFeed);
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/results/')) return response(html);
    if (parsed.pathname.endsWith('/fixtures/')) throw new Error('fixture network outage');
    if (parsed.pathname.includes('/tf_')) throw new Error('fixture network outage');
    return response('');
  };
  await assert.rejects(fetchFlashscoreBasketballCompetition({competition: 'Chinese Basketball Association', fetchImpl}), /fixture network outage/);
});

test('fetches upcoming fixtures from the separate Flashscore fixtures page', async () => {
  const finalFeed = eventFeed({id: 'final-1', timestamp: Math.floor(Date.parse('2026-12-20T18:00:00.000Z') / 1000), homeScore: 91, awayScore: 84});
  const fixtureFeed = eventFeed({id: 'scheduled-1', timestamp: Math.floor(Date.parse('2026-12-22T18:00:00.000Z') / 1000), status: '1'});
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/results/')) return response(resultsPageHtml(finalFeed));
    if (parsed.pathname.endsWith('/fixtures/')) return response(fixturesPageHtml(fixtureFeed));
    if (parsed.pathname.includes('/tr_')) return response('');
    if (parsed.pathname.includes('/tf_')) return response('');
    throw new Error(`unexpected URL ${url}`);
  };
  const batch = await fetchFlashscoreBasketballCompetition({competition: 'Chinese Basketball Association', fetchImpl});
  assert.equal(batch.finishedGames, 1);
  assert.equal(batch.scheduledGames, 1);
});

test('skips malformed same-team events before canonical import', async () => {
  const malformed = eventFeed({id: 'same-team', timestamp: Math.floor(Date.parse('2026-12-20T18:00:00.000Z') / 1000), homeScore: 80, awayScore: 80})
    .replace('¬PY÷same-team-away', '¬PY÷same-team-home');
  const valid = eventFeed({id: 'valid-game', timestamp: Math.floor(Date.parse('2026-12-20T19:00:00.000Z') / 1000), homeScore: 90, awayScore: 80});
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/results/')) return response(resultsPageHtml(`${malformed}${valid}`));
    if (parsed.pathname.endsWith('/fixtures/')) return response(fixturesPageHtml(''));
    return response('');
  };
  const batch = await fetchFlashscoreBasketballCompetition({competition: 'Chinese Basketball Association', fetchImpl});
  assert.equal(batch.fetchedEvents, 2);
  assert.equal(batch.skippedGames, 1);
  assert.equal(batch.games.length, 1);
});

test('does not import a finished event when Flashscore omits its scores', async () => {
  const scoreless = eventFeed({id: 'scoreless', timestamp: Math.floor(Date.parse('2026-12-20T18:00:00.000Z') / 1000)});
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/results/')) return response(resultsPageHtml(scoreless));
    if (parsed.pathname.endsWith('/fixtures/')) return response(fixturesPageHtml(''));
    return response('');
  };
  const batch = await fetchFlashscoreBasketballCompetition({competition: 'Chinese Basketball Association', fetchImpl});
  assert.equal(batch.finishedGames, 0);
  assert.equal(batch.games.length, 0);
});
