'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  euroleague,
  flashscoreBasketball,
  getBasketballProviderCapabilities,
  listBasketballProviderCapabilities,
} = require('../server/providers/basketball');

function sampleSchedule() {
  return [
    {
      gameCode: 1,
      date: '2026-12-10T19:00:00.000Z',
      played: true,
      home: {code: 'RMB', name: 'Real Madrid', score: 86, partials: [22, 20, 21, 23]},
      away: {code: 'OLY', name: 'Olympiacos', score: 80, partials: [18, 21, 20, 21]},
      url: 'https://www.euroleaguebasketball.net/euroleague/game-center/1',
    },
    {
      gameCode: 2,
      date: '2026-12-20T19:00:00.000Z',
      played: false,
      home: {code: 'RMB', name: 'Real Madrid'},
      away: {code: 'OLY', name: 'Olympiacos'},
    },
  ];
}

function sampleBoxscore() {
  return {
    local: {
      players: [
        {
          player: {person: {code: 'P001', name: 'Mario Hezonja', birthDate: '1995-02-25', position: 'SF'}},
          timePlayed: '32:15',
          startFive: true,
          points: 24,
          fieldGoalsAttempted2: 8,
          fieldGoalsMade2: 5,
          fieldGoalsAttempted3: 6,
          fieldGoalsMade3: 4,
          freeThrowsAttempted: 2,
          freeThrowsMade: 2,
          totalRebounds: 7,
          assistances: 3,
          steals: 1,
          blocksFavour: 0,
          turnovers: 2,
          foulsCommited: 3,
          valuation: 28,
        },
        {
          player: {person: {code: 'P002', name: 'Facundo Campazzo'}},
          timePlayed: '42:10',
          startFive: true,
          points: 62,
          fieldGoalsAttemptedTotal: 30,
          fieldGoalsMadeTotal: 20,
          threePointersAttempted: 10,
          threePointersMade: 6,
          freeThrowsAttempted: 18,
          freeThrowsMade: 16,
          rebounds: 4,
          assists: 11,
          steals: 2,
          blocks: 0,
          turnovers: 3,
        },
        {
          player: {person: {code: 'P003', name: 'Bench DNP'}},
          timePlayed: 'DNP',
          played: false,
          startFive: false,
          points: 0,
        },
      ],
    },
    road: {
      players: [
        {
          player: {person: {code: 'P101', name: 'Sasha Vezenkov'}},
          timePlayed: '35:00',
          startFive: true,
          points: 80,
          fieldGoalsAttempted2: 20,
          fieldGoalsMade2: 15,
          fieldGoalsAttempted3: 15,
          fieldGoalsMade3: 10,
          freeThrowsAttempted: 20,
          freeThrowsMade: 20,
          totalRebounds: 10,
          assistances: 4,
          steals: 1,
          blocksFavour: 1,
          turnovers: 1,
          foulsCommited: 2,
        },
      ],
    },
  };
}

test('EuroLeague season helpers, capabilities, roster, and batch validation', () => {
  assert.equal(euroleague.seasonLabel('E2026'), '2026/27');
  assert.equal(euroleague.toEuroLeagueSeasonCode('2026/27'), 'E2026');

  const caps = euroleague.getEuroLeagueProviderCapabilities();
  assert.equal(caps.requiresPaidKey, false);
  assert.ok(caps.supported.includes('player-boxscores'));
  assert.ok(caps.unsupported.includes('injuries'));

  const batch = euroleague.buildEuroLeagueBatch({
    schedulePayload: sampleSchedule(),
    boxscoresByGameCode: {'1': sampleBoxscore()},
    season: '2026/27',
    fetchedAt: '2026-12-18T12:00:00.000Z',
  });
  assert.equal(batch.league, 'EuroLeague');
  assert.equal(batch.provider, 'euroleague-api');
  assert.equal(batch.teams.length, 2);
  assert.equal(batch.games.length, 2);
  assert.equal(batch.games[0].status, 'final');
  assert.deepEqual(batch.games[0].periodScores, {home: [22, 20, 21, 23], away: [18, 21, 20, 21]});
  assert.equal(batch.games[0].playerLines.length, 4);

  const hezonja = batch.games[0].playerLines[0];
  assert.equal(hezonja.counts.pf, 3);
  assert.equal(hezonja.started, true);
  assert.equal(hezonja.minutes, 32);

  const campazzo = batch.games[0].playerLines[1];
  assert.equal(campazzo.minutes, 42);
  assert.equal(Object.hasOwn(campazzo.counts, 'pf'), false);

  const dnp = batch.games[0].playerLines[2];
  assert.equal(dnp.played, false);
  assert.equal(dnp.availabilityStatus, 'did-not-play');

  const roster = euroleague.parseEuroLeagueRoster([
    {person: {code: 'P001', name: 'Mario Hezonja', birthDate: '1995-02-25T00:00:00Z', position: 'SF'}},
  ], {providerTeamId: 'euroleague-team-RMB'});
  assert.equal(roster[0].birthDate, '1995-02-25');
  assert.equal(roster[0].rawPosition, 'SF');

  const badSchedule = sampleSchedule();
  badSchedule[0].home.score = 99;
  assert.throws(() => euroleague.buildEuroLeagueBatch({
    schedulePayload: badSchedule,
    boxscoresByGameCode: {'1': sampleBoxscore()},
    season: '2026/27',
  }), /do not reconcile/);
});

test('fetchEuroLeagueBatch calls public EuroLeague endpoints without a paid key', async () => {
  const seenUrls = [];
  const fetchImpl = async url => {
    seenUrls.push(url);
    if (url.endsWith('/games')) {
      return {ok: true, status: 200, json: async () => sampleSchedule()};
    }
    if (url.endsWith('/games/1/stats')) {
      return {ok: true, status: 200, json: async () => sampleBoxscore()};
    }
    return {ok: false, status: 404, json: async () => ({})};
  };
  const batch = await euroleague.fetchEuroLeagueBatch({
    season: '2026/27',
    fetchImpl,
    now: () => new Date('2026-12-18T12:00:00.000Z'),
  });
  assert.deepEqual(seenUrls, [
    'https://api-live.euroleague.net/v2/competitions/E/seasons/E2026/games',
    'https://api-live.euroleague.net/v3/competitions/E/seasons/E2026/games/1/stats',
  ]);
  assert.equal(batch.games[0].playerLines.length, 4);
  assert.equal(batch.games[1].playerLines.length, 0);
  assert.deepEqual(batch.failedGames, []);
});

test('fetchEuroLeagueBatch supports date filtering, retries on 429, and partial failure reporting', async () => {
  const schedule = [
    ...sampleSchedule(),
    {
      gameCode: 3,
      date: '2026-12-11T19:00:00.000Z',
      played: true,
      home: {code: 'RMB', name: 'Real Madrid', score: 86},
      away: {code: 'OLY', name: 'Olympiacos', score: 80},
    },
  ];
  let game1Attempts = 0;
  const fetchImpl = async url => {
    if (url.endsWith('/games')) {
      return {ok: true, status: 200, json: async () => schedule};
    }
    if (url.endsWith('/games/1/stats')) {
      game1Attempts += 1;
      if (game1Attempts === 1) return {ok: false, status: 429, json: async () => ({})};
      return {ok: true, status: 200, json: async () => sampleBoxscore()};
    }
    return {ok: false, status: 503, json: async () => ({})};
  };

  const batch = await euroleague.fetchEuroLeagueBatch({
    season: '2026/27',
    fetchImpl,
    fromDate: '2026-12-10T00:00:00.000Z',
    toDate: '2026-12-12T00:00:00.000Z',
    concurrency: 2,
    maxRetries: 1,
    retryDelayMs: 1,
    sleep: async () => {},
  });
  assert.equal(game1Attempts, 2);
  assert.equal(batch.games.length, 1);
  assert.equal(batch.games[0].gameCode, '1');
  assert.equal(batch.failedGames.length, 1);
  assert.equal(batch.failedGames[0].gameCode, '3');
});

test('Flashscore basketball capture parser supports EuroLeague and provider registry lists 15 P1 competitions', () => {
  const row = (team, name, pts, min = '25:00') => ({
    team,
    name,
    href: `/player/${name.toLowerCase().replace(/\s+/g, '-')}/id1`,
    values: [String(pts), '5', '3', min, '4', '8', '50', '2', '1', '3', '33', '2', '2', '100', '0', '5', '1', '1', '0'],
  });
  const capture = {
    sport: 'basketball',
    league: 'EuroLeague',
    season: '2026/27',
    capturedAt: '2026-12-18T10:00:00.000Z',
    teams: [
      {providerTeamId: 'fs-rmb', name: 'Real Madrid', code: 'RMB'},
      {providerTeamId: 'fs-oly', name: 'Olympiacos', code: 'OLY'},
    ],
    games: [
      {
        providerGameId: 'fs-el-1',
        scheduledAt: '2026-12-17T19:00:00.000Z',
        status: 'final',
        homeProviderTeamId: 'fs-rmb',
        awayProviderTeamId: 'fs-oly',
        homeScore: 84,
        awayScore: 79,
        playerRows: [row('RMB', 'Mario Hezonja', 84), row('OLY', 'Sasha Vezenkov', 79)],
      },
    ],
  };
  const parsed = flashscoreBasketball.parseFlashscoreBasketballCapture(capture, {
    expectedLeague: 'EuroLeague',
    requestedDate: '2026-12-18',
  });
  assert.equal(parsed.league, 'EuroLeague');
  assert.equal(parsed.competitionId, 'euroleague');
  assert.equal(parsed.games[0].playerLines.length, 2);

  const missingFinalScore = structuredClone(capture);
  missingFinalScore.games[0].homeScore = '';
  assert.throws(
    () => flashscoreBasketball.parseFlashscoreBasketballCapture(missingFinalScore),
    /final scores are incomplete/,
  );

  const mismatchedFinalScore = structuredClone(capture);
  mismatchedFinalScore.games[0].homeScore = 90;
  assert.throws(
    () => flashscoreBasketball.parseFlashscoreBasketballCapture(mismatchedFinalScore),
    /do not reconcile/,
  );

  assert.throws(
    () => flashscoreBasketball.parseFlashscoreBasketballCapture(capture, {expectedLeague: 'NBA'}),
    /does not match expected/,
  );

  assert.equal(listBasketballProviderCapabilities().length, 15);
  assert.equal(getBasketballProviderCapabilities('EuroLeague').primaryProvider, 'euroleague-api');
});

test('EuroLeague seasonLabel validates YYYY/NN suffix matches year + 1', () => {
  assert.equal(euroleague.seasonLabel('2026/27'), '2026/27');
  assert.equal(euroleague.seasonLabel('2099/00'), '2099/00');
  assert.equal(euroleague.seasonLabel('E2026'), '2026/27');
  assert.equal(euroleague.seasonLabel('2026'), '2026/27');
  assert.throws(() => euroleague.seasonLabel('2026/28'), /Invalid EuroLeague season/);
  assert.throws(() => euroleague.seasonLabel('2026/26'), /Invalid EuroLeague season/);
});

test('parses the current EuroLeague API team and stats shapes', () => {
  const schedule = [{
    gameCode: 178,
    utcDate: '2026-12-18T19:45:00Z',
    played: true,
    local: {
      club: {code: 'BAR', name: 'FC Barcelona'},
      score: 97,
      partials: {partials1: 23, partials2: 22, partials3: 25, partials4: 27, extraPeriods: {}},
    },
    road: {
      club: {code: 'VIR', name: 'Virtus Bologna'},
      score: 106,
      partials: {partials1: 25, partials2: 28, partials3: 24, partials4: 29, extraPeriods: {}},
    },
  }];
  const parsed = euroleague.parseEuroLeagueSchedule(schedule, {season: '2026/27'});
  assert.equal(parsed.games[0].status, 'final');
  assert.equal(parsed.games[0].scheduledAt, '2026-12-18T19:45:00.000Z');
  assert.deepEqual(parsed.games[0].periodScores, {home: [23, 22, 25, 27], away: [25, 28, 24, 29]});
  assert.deepEqual(parsed.teams.map(team => team.name), ['FC Barcelona', 'Virtus Bologna']);

  const lines = euroleague.parseEuroLeagueBoxscore({
    local: {players: [{
      player: {person: {code: '007553', name: 'BALCEROWSKI, OLEK'}},
      positionName: 'Center',
      stats: {timePlayed: 951, points: 20, fieldGoalsMade2: 9, fieldGoalsAttempted2: 9,
        fieldGoalsMade3: 0, fieldGoalsAttempted3: 0, freeThrowsMade: 2, freeThrowsAttempted: 2,
        totalRebounds: 3, assistances: 0, steals: 0, turnovers: 1, blocksFavour: 1, foulsCommited: 3,
        startFive: true, valuation: 22},
    }]},
    road: {players: []},
  }, {homeProviderTeamId: 'home', awayProviderTeamId: 'away'});
  assert.equal(lines[0].providerPlayerId, 'euroleague-player-007553');
  assert.equal(lines[0].minutes, 16);
  assert.equal(lines[0].points, 20);
  assert.equal(lines[0].started, true);
  assert.equal(lines[0].counts.pf, 3);
  assert.equal(lines[0].rawPosition, 'C');

  const sixtySecondLines = euroleague.parseEuroLeagueBoxscore({
    local: {players: [{player: {person: {code: '007554', name: 'ONE SECOND'}}, stats: {timePlayed: 60, points: 0}}]},
    road: {players: []},
  }, {homeProviderTeamId: 'home', awayProviderTeamId: 'away'});
  assert.equal(sixtySecondLines[0].minutes, 1);

  const minuteFieldLines = euroleague.parseEuroLeagueBoxscore({
    local: {players: [{player: {person: {code: '007555', name: 'MINUTE FIELD'}}, stats: {minutes: 16, points: 2}}]},
    road: {players: []},
  }, {homeProviderTeamId: 'home', awayProviderTeamId: 'away'});
  assert.equal(minuteFieldLines[0].minutes, 16);

  const stringSecondsLines = euroleague.parseEuroLeagueBoxscore({
    local: {players: [{player: {person: {code: '007556', name: 'STRING SECONDS'}}, stats: {timePlayed: '60', points: 0}}]},
    road: {players: []},
  }, {homeProviderTeamId: 'home', awayProviderTeamId: 'away'});
  assert.equal(stringSecondsLines[0].minutes, 1);
  assert.equal(stringSecondsLines[0].played, true);

  const fallbackMinuteLines = euroleague.parseEuroLeagueBoxscore({
    local: {players: [{player: {person: {code: '007557', name: 'FALLBACK MINUTES'}}, stats: {timePlayed: null, minutes: 16, points: 2}}]},
    road: {players: []},
  }, {homeProviderTeamId: 'home', awayProviderTeamId: 'away'});
  assert.equal(fallbackMinuteLines[0].minutes, 16);
});

test('buildEuroLeagueBatch can drop a bad game and keep the rest', () => {
  const schedulePayload = [
    ...sampleSchedule(),
    {
      gameCode: 3,
      date: '2026-12-11T19:00:00.000Z',
      played: true,
      home: {code: 'RMB', name: 'Real Madrid', score: 86},
      away: {code: 'OLY', name: 'Olympiacos', score: 80},
    },
  ];
  const input = {schedulePayload, boxscoresByGameCode: {'1': sampleBoxscore()}, season: '2026/27'};
  assert.throws(() => euroleague.buildEuroLeagueBatch(input), /has no player boxscore/);

  const batch = euroleague.buildEuroLeagueBatch({...input, isolateBoxscoreErrors: true});
  assert.deepEqual(batch.games.map(game => game.gameCode), ['1', '2']);
  assert.deepEqual(batch.failedGames.map(game => game.providerGameId), ['euroleague-E2026-3']);
});

test('a game filter limits games and box scores but keeps every scheduled team', async () => {
  const schedule = [
    ...sampleSchedule(),
    {
      gameCode: 3,
      date: '2026-12-11T19:00:00.000Z',
      played: false,
      home: {code: 'BAR', name: 'FC Barcelona'},
      away: {code: 'MCO', name: 'AS Monaco'},
    },
  ];
  const batch = await euroleague.fetchEuroLeagueBatch({
    season: '2026/27',
    gameFilter: game => game.gameCode === '1',
    fetchImpl: async url => ({ok: true, status: 200, json: async () => (url.endsWith('/games') ? schedule : sampleBoxscore())}),
  });
  assert.deepEqual(batch.games.map(game => game.gameCode), ['1']);
  // Team matching reads the other names in the batch, so a filtered run must match like a full one.
  assert.deepEqual(batch.teams.map(team => team.name), ['Real Madrid', 'Olympiacos', 'FC Barcelona', 'AS Monaco']);
});
