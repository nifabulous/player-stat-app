'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {listMarketLines} = require('../server/market-lines');
const {matchEventToGame, pairQuotes, runSportyBetBasketballCapture, runSportyBetBasketballCaptureCycle} = require('../server/sportybet-basketball-capture');

function response(body, status = 200) {
  return {ok: status >= 200 && status < 300, status, json: async () => body};
}

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('euro-home', 'basketball', 'EuroLeague', 'Anadolu Efes SK', 1),
      ('euro-away', 'basketball', 'EuroLeague', 'Olimpia Milano', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('euro-game', 'basketball', 'EuroLeague', '2026/27', '2026-12-05T11:00:00.000Z', 'scheduled',
        'euro-home', 'euro-away', 'fixture', '2026-12-05T09:00:00.000Z');
  `);
}

const detail = {
  eventId: 'sr:match:bb-1',
  estimateStartTime: 1796473800000,
  tournamentName: 'Euroleague',
  homeTeamName: 'Anadolu Efes SK',
  awayTeamName: 'Olimpia Milano',
  markets: [
    {id: '18', name: 'Over/Under (incl. overtime)', specifier: 'total=165.5', outcomes: [
      {id: '12', desc: 'Over 165.5', odds: '1.90'},
      {id: '13', desc: 'Under 165.5', odds: '1.90'},
    ]},
    {id: '18', name: 'Anadolu Efes SK Over/Under (incl. overtime)', specifier: 'total=84.5', outcomes: [
      {id: '12', desc: 'Over 84.5', odds: '1.88'},
      {id: '13', desc: 'Under 84.5', odds: '1.92'},
    ]},
    {id: '18', name: '1st quarter - Over/Under', specifier: 'total=40.5', outcomes: [
      {id: '12', desc: 'Over 40.5', odds: '1.80'},
      {id: '13', desc: 'Under 40.5', odds: '2.00'},
    ]},
  ],
};

test('captures direct SportyBet basketball quotes into canonical game market lines', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/pcUpcomingEvents')) {
      return response({bizCode: 10000, data: {totalNum: 1, tournaments: [{
        id: 'sr:tournament:138', name: 'Euroleague', events: [{...detail, markets: []}],
      }]}});
    }
    if (parsed.pathname.endsWith('/event')) return response({bizCode: 10000, data: detail});
    throw new Error(`unexpected URL ${url}`);
  };
  const result = await runSportyBetBasketballCapture({
    db,
    env: {PSL_SPORTYBET_BASE_URL: 'https://www.sportybet.com/api/ng'},
    options: {competition: 'EuroLeague', season: '2026/27', now: '2026-12-05T10:00:00.000Z', captureWindow: 't1'},
    fetchImpl,
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.matched, 1);
  assert.equal(result.written, 3);
  const rows = listMarketLines(db, {gameId: 'euro-game', provider: 'sportybet', limit: null});
  assert.equal(rows.length, 3);
  const total = rows.find(row => row.market === 'points');
  assert.equal(total.scope, 'game');
  assert.equal(total.selection, 'match');
  assert.equal(total.overOdds, 1.9);
  assert.equal(total.payload.period, 'ft');
  const team = rows.find(row => row.market === 'team_points');
  assert.equal(team.teamId, 'euro-home');
  const quarter = rows.find(row => row.market === 'points_q1');
  assert.equal(quarter.payload.period, 'q1');
  db.close();
});

test('reports no-matches when the feed has no canonical event or usable market', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const fetchImpl = async () => response({bizCode: 10000, data: {totalNum: 0, tournaments: []}});
  const result = await runSportyBetBasketballCapture({
    db,
    env: {PSL_SPORTYBET_BASE_URL: 'https://www.sportybet.com/api/ng'},
    options: {competition: 'EuroLeague', season: '2026/27', now: '2026-12-05T10:00:00.000Z'},
    fetchImpl,
  });
  assert.equal(result.status, 'no-matches');
  assert.equal(result.written, 0);
  db.close();
});

test('uses a SportyBet event id fallback when the feed exposes id instead of eventId', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const feedEvent = {...detail, eventId: undefined, id: 'sr:match:bb-id-fallback', markets: []};
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/pcUpcomingEvents')) {
      return response({bizCode: 10000, data: {totalNum: 1, tournaments: [{
        id: 'sr:tournament:138', name: 'Euroleague', events: [feedEvent],
      }]}});
    }
    if (parsed.pathname.endsWith('/event')) {
      assert.equal(parsed.searchParams.get('eventId'), 'sr:match:bb-id-fallback');
      return response({bizCode: 10000, data: detail});
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const result = await runSportyBetBasketballCapture({
    db,
    env: {PSL_SPORTYBET_BASE_URL: 'https://www.sportybet.com/api/ng'},
    options: {competition: 'EuroLeague', season: '2026/27', now: '2026-12-05T10:00:00.000Z', captureWindow: 't1'},
    fetchImpl,
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.matched, 1);
  assert.equal(result.captures[0].eventId, 'sr:match:bb-id-fallback');
  assert.equal(listMarketLines(db, {gameId: 'euro-game', provider: 'sportybet', limit: null})[0].payload.sourceEventId, 'sr:match:bb-id-fallback');
  db.close();
});

test('bootstraps SportyBet fixtures when the direct scheduler has no due canonical games', async () => {
  const db = openDb(':memory:');
  const event = {
    eventId: 'sr:match:bootstrap-1',
    estimateStartTime: Date.parse('2026-12-21T17:00:00.000Z'),
    tournamentName: 'Euroleague',
    homeTeamId: 'sr:competitor:bootstrap-home',
    awayTeamId: 'sr:competitor:bootstrap-away',
    homeTeamName: 'Bootstrap Home',
    awayTeamName: 'Bootstrap Away',
    markets: [],
  };
  const marketEvent = {...event, markets: detail.markets};
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/pcUpcomingEvents')) {
      return response({bizCode: 10000, data: {totalNum: 1, tournaments: [{id: 'sr:tournament:138', name: 'Euroleague', events: [event]}]}});
    }
    if (parsed.pathname.endsWith('/event')) return response({bizCode: 10000, data: marketEvent});
    throw new Error(`unexpected URL ${url}`);
  };
  const result = await runSportyBetBasketballCaptureCycle({
    db,
    env: {PSL_SPORTYBET_BASKETBALL_DIRECT: 'true', PSL_SPORTYBET_BASE_URL: 'https://www.sportybet.com/api/ng'},
    now: '2026-12-20T10:00:00.000Z',
    fetchImpl,
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.fixtures.gamesCreated, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM games WHERE league='EuroLeague' AND status='scheduled'").get().n, 1);
  db.close();
});

test('pairs over and under only within the same SportyBet source market', () => {
  const game = {gameId: 'euro-game', homeTeamId: 'euro-home', awayTeamId: 'euro-away'};
  const quote = (selection, sourceMarketId, specifier) => ({
    market: 'points', period: 'ft', includesOvertime: true, selection, line: 165.5, odds: 1.9,
    entityType: 'match', entityKey: '', sourceMarketId, specifier, sourceEventId: 'sr:match:bb-1',
  });
  const rows = pairQuotes(game, [
    quote('over', '18', 'total=165.5'),
    quote('under', '19', 'total=165.5'),
    quote('under', '18', 'total=165.5'),
  ], '2026-12-05T10:00:00.000Z');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].overOdds, 1.9);
  assert.equal(rows[0].underOdds, 1.9);
  assert.equal(rows[0].metadata.sourceMarketId, '18');
});

test('matches SportyBet sponsor and city variants to canonical EuroLeague teams', () => {
  const games = [{
    gameId: 'variant-game',
    scheduledAt: '2026-12-22T17:00:00.000Z',
    homeTeamName: 'Besiktas Fuzul Istanbul',
    awayTeamName: 'Fenerbahce Tarfin Istanbul',
  }, {
    gameId: 'variant-game-2',
    scheduledAt: '2026-12-22T18:45:00.000Z',
    homeTeamName: 'Hapoel IBI Tel Aviv',
    awayTeamName: 'Partizan Mozzart Bet Belgrade',
  }];
  const first = matchEventToGame({
    estimateStartTime: Date.parse('2026-12-22T17:00:00.000Z'),
    homeTeamName: 'Besiktas JK',
    awayTeamName: 'Fenerbahce Istanbul',
  }, games);
  const second = matchEventToGame({
    estimateStartTime: Date.parse('2026-12-22T18:45:00.000Z'),
    homeTeamName: 'Hapoel Tel-Aviv',
    awayTeamName: 'KK Partizan Belgrade',
  }, games);
  assert.equal(first?.gameId, 'variant-game');
  assert.equal(second?.gameId, 'variant-game-2');
});

test('rejects ambiguous single-token team matches', () => {
  const games = [
    {gameId: 'maccabi-tel-aviv', scheduledAt: '2026-12-22T19:00:00.000Z', homeTeamName: 'Maccabi Tel Aviv', awayTeamName: 'Paris Basketball'},
    {gameId: 'maccabi-ramat-gan', scheduledAt: '2026-12-22T19:00:00.000Z', homeTeamName: 'Maccabi Ramat Gan', awayTeamName: 'Paris Basketball'},
  ];
  assert.equal(matchEventToGame({
    estimateStartTime: Date.parse('2026-12-22T19:00:00.000Z'),
    homeTeamName: 'Maccabi', awayTeamName: 'Paris Basketball',
  }, games), null);
});

test('captures SportyBet player total props and milestone alternate ladders for resolved canonical players', async () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('nba-home', 'basketball', 'NBA', 'Orlando Magic', 1),
      ('nba-away', 'basketball', 'NBA', 'Sacramento Kings', 1);
    INSERT INTO canonical_players (id, sport, display_name, preferred_name, created_at) VALUES
      ('p-lavine', 'basketball', 'Zach LaVine', 'Zach LaVine', '2026-10-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('nba-g1', 'basketball', 'NBA', '2026/27', '2026-12-22T00:00:00.000Z', 'scheduled',
        'nba-home', 'nba-away', 'fixture', '2026-12-21T20:00:00.000Z');
  `);
  const nbaDetail = {
    eventId: 'sr:match:nba-73720006',
    estimateStartTime: Date.parse('2026-12-22T00:00:00.000Z'),
    tournamentName: 'NBA',
    homeTeamName: 'Orlando Magic',
    awayTeamName: 'Sacramento Kings',
    markets: [
      {id: '924', name: 'Player total 3-point field goals', desc: 'LaVine, Zach total 3-point field goals (incl. overtime)', specifier: 'total=2.5|player=sr:player:607400', outcomes: [
        {id: '12', desc: 'Over 2.5', odds: '2.10'},
        {id: '13', desc: 'Under 2.5', odds: '1.67'},
      ]},
      {id: '774', name: 'Player 3-point field goals', desc: 'Player 3-point field goals (incl. overtime)', specifier: 'variant=pre:playerprops:73720006:607400', outcomes: [
        {id: '1', desc: 'LaVine, Zach 2+', odds: '1.23'},
        {id: '2', desc: 'LaVine, Zach 3+', odds: '1.94'},
      ]},
      {id: '921', name: 'Player total points', desc: 'Unknown, Player total points (incl. overtime)', specifier: 'total=12.5|player=sr:player:999', outcomes: [
        {id: '12', desc: 'Over 12.5', odds: '1.85'},
        {id: '13', desc: 'Under 12.5', odds: '1.85'},
      ]},
    ],
  };
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/pcUpcomingEvents')) {
      return response({bizCode: 10000, data: {totalNum: 1, tournaments: [{
        id: 'sr:tournament:132', name: 'NBA', events: [{...nbaDetail, markets: []}],
      }]}});
    }
    if (parsed.pathname.endsWith('/event')) return response({bizCode: 10000, data: nbaDetail});
    throw new Error(`unexpected URL ${url}`);
  };
  const result = await runSportyBetBasketballCapture({
    db,
    env: {PSL_SPORTYBET_BASE_URL: 'https://www.sportybet.com/api/ng'},
    options: {competition: 'NBA', season: '2026/27', now: '2026-12-21T22:00:00.000Z', captureWindow: 't1'},
    fetchImpl,
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.written, 3, '1 two-way prop + 2 milestone ladder rows; unknown player skipped');
  const rows = listMarketLines(db, {gameId: 'nba-g1', provider: 'sportybet', limit: null});
  assert.equal(rows.length, 3);
  const twoWay = rows.find(r => r.payload.sourceMarketId === '924');
  assert.equal(twoWay.playerId, 'p-lavine');
  assert.equal(twoWay.market, 'threes');
  assert.equal(twoWay.overOdds, 2.1);
  assert.equal(twoWay.underOdds, 1.67);
  assert.equal(twoWay.payload.product, 'standalone');
  const ladder = rows.filter(r => r.payload.sourceMarketId === '774').sort((a, b) => a.line - b.line);
  assert.deepEqual(ladder.map(r => [r.line, r.selection, r.odds]), [
    [1.5, 'over', 1.23],
    [2.5, 'over', 1.94],
  ]);
  db.close();
});

test('prefers the canonical espn-schedule row when duplicate identical fixtures exist', () => {
  const games = [
    {
      gameId: 'sporty-dup',
      homeTeamId: 't-cha',
      awayTeamId: 't-phi',
      scheduledAt: '2026-12-22T00:00:00.000Z',
      homeTeamName: 'Charlotte Hornets',
      awayTeamName: 'Philadelphia 76ers',
      selectedSource: 'sportybet',
    },
    {
      gameId: 'espn-canonical',
      homeTeamId: 't-cha',
      awayTeamId: 't-phi',
      scheduledAt: '2026-12-22T00:00:00.000Z',
      homeTeamName: 'Charlotte Hornets',
      awayTeamName: 'Philadelphia 76ers',
      selectedSource: 'espn-schedule',
    },
  ];
  const matched = matchEventToGame({
    estimateStartTime: Date.parse('2026-12-22T00:00:00.000Z'),
    homeTeamName: 'Charlotte Hornets',
    awayTeamName: 'Philadelphia 76ers',
  }, games);
  assert.equal(matched?.gameId, 'espn-canonical');
});
