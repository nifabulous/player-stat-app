'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseFlashscoreFeed,
  parseFlashscoreLineups,
  parseFlashscorePlayerStats,
  parseFlashscoreResultsPage,
  parseFlashscoreFixturesPage,
  TOP_DOMESTIC_COMPETITIONS,
  parseFlashscoreTournamentPage,
  buildFlashscoreSeasonPath,
  fetchFlashscoreFootballCompetition,
} = require('../server/providers/flashscore-football');
const {parseArgs} = require('../server/import-flashscore-football');
const {parseArgs: parseRefreshArgs} = require('../server/refresh-flashscore-football');
const {parseArgs: parseBackfillArgs, historicalSeasons, main: backfillMain} = require('../server/backfill-flashscore-football');

test('parseFlashscoreFeed removes the shootout goal from a match decided on penalties', () => {
  const row = (id, fields) => `~AA÷${id}¬AD÷1785592800¬AB÷3¬PX÷h${id}¬AE÷Home¬PY÷a${id}¬AF÷Away¬${fields}¬`;
  const scores = parseFlashscoreFeed([
    'SA÷1¬',
    // Home wins the shootout: the feed says 2-1, the match finished 1-1.
    row('homepens', 'AC÷11¬AG÷2¬AH÷1¬AT÷1¬AU÷1¬RPA÷4¬RPB÷3'),
    // Away wins the shootout.
    row('awaypens', 'AC÷11¬AG÷2¬AH÷3¬AT÷2¬AU÷2¬RPA÷1¬RPB÷2'),
    // Second leg that ended 1-0 and went to penalties on aggregate: the shootout winner's extra goal shows as 1-1.
    row('twolegs', 'AC÷11¬AG÷1¬AH÷1¬AT÷1¬AU÷0¬RPA÷4¬RPB÷5'),
    // Extra-time goals were scored and stay.
    row('extratime', 'AC÷10¬AG÷4¬AH÷5¬AT÷3¬AU÷3'),
    row('normal', 'AC÷3¬AG÷2¬AH÷1'),
  ].join('')).map(event => [event.id, event.score.home, event.score.away]);
  assert.deepEqual(scores, [
    ['homepens', 1, 1],
    ['awaypens', 2, 2],
    ['twolegs', 1, 0],
    ['extratime', 4, 5],
    ['normal', 2, 1],
  ]);
});

test('the import migrates by default and skips pending migrations only when asked', () => {
  assert.equal(parseArgs(['--competition', 'premier-league']).migrate, true);
  assert.equal(parseArgs(['--competition', 'premier-league', '--no-migrate']).migrate, false);
});

test('parses Flashscore tournament feed into normalized finished and scheduled matches', () => {
  const feed = [
    '¬~AA÷finished-1¬AD÷1764000000¬AB÷3¬ER÷1¬PX÷team-home¬AE÷Alpha FC¬PY÷team-away¬AF÷Beta FC¬AG÷2¬AH÷1',
    '¬~AA÷scheduled-1¬AD÷1764100000¬AB÷1¬ER÷2¬PX÷team-two¬AE÷Gamma FC¬PY÷team-three¬AF÷Delta FC',
  ].join('');

  assert.deepEqual(parseFlashscoreFeed(feed), [
    {
      id: 'finished-1', date: '2025-11-24', kickoffTime: '2025-11-24T16:00:00.000Z', status: 'finished', round: '1',
      teams: [{id: 'team-home', name: 'Alpha FC'}, {id: 'team-away', name: 'Beta FC'}],
      score: {home: 2, away: 1},
    },
    {
      id: 'scheduled-1', date: '2025-11-25', kickoffTime: '2025-11-25T19:46:40.000Z', status: 'scheduled', round: '2',
      teams: [{id: 'team-two', name: 'Gamma FC'}, {id: 'team-three', name: 'Delta FC'}],
    },
  ]);
});

test('maps Flashscore player stats to the app football count keys', () => {
  const settings = {
    findEventPMSById: {
      teams: [
        {id: 'team-home', name: 'Alpha FC', side: 'HOME'},
        {id: 'team-away', name: 'Beta FC', side: 'AWAY'},
      ],
      players: [
        {participant: {id: 'player-1', name: 'Keeper One'}, teamId: 'team-home', position: {isGoalkeeper: true, name: 'Goalkeeper'}},
        {participant: {id: 'player-2', name: 'Forward Two'}, teamId: 'team-away', position: {isGoalkeeper: false, name: 'Forward'}},
      ],
    },
  };
  const stats = {
    findEventPMSById: {
      stats: {entries: [
        {playerId: 'player-1', typeId: 'MATCH_MINUTES_PLAYED', value: '90'},
        {playerId: 'player-1', typeId: 'SAVES_TOTAL', value: '4'},
        {playerId: 'player-1', typeId: 'EXPECTED_GOALS_ON_TARGET_FACED', value: '1.20'},
        {playerId: 'player-2', typeId: 'MATCH_MINUTES_PLAYED', value: '75'},
        {playerId: 'player-2', typeId: 'GOALS', value: '2'},
        {playerId: 'player-2', typeId: 'ASSISTS_GOAL', value: '1'},
        {playerId: 'player-2', typeId: 'SHOTS_TOTAL', value: '5'},
        {playerId: 'player-2', typeId: 'EXPECTED_GOALS', value: '0.83'},
        {playerId: 'player-2', typeId: 'EXPECTED_ASSISTS', value: '0.12'},
      ]},
      ratings: [
        {participantId: 'player-1', value: '7.1'},
        {participantId: 'player-2', value: '8.4'},
      ],
    },
  };

  const lines = parseFlashscorePlayerStats(settings, stats);
  assert.deepEqual(lines, [
    {
      playerId: 'flashscore-football-player-player-1', name: 'Keeper One',
      teamId: 'flashscore-football-team-team-home', pos: 'GK', rating: 7.1,
      counts: {
        apps: 1, min: 90, sh: 0, sot: null, sob: null, g: 0, a: 0, kp: null, pa: null, pcomp: null,
        tk: null, ic: null, awatt: null, awon: null, fo: null, off: null, yc: null, rc: null, xgT: null, xaT: null,
        sotf: 1.2, sv: 4,
      },
    },
    {
      playerId: 'flashscore-football-player-player-2', name: 'Forward Two',
      teamId: 'flashscore-football-team-team-away', pos: 'FW', rating: 8.4,
      counts: {
        apps: 1, min: 75, sh: 5, sot: null, sob: null, g: 2, a: 1, kp: null, pa: null, pcomp: null,
        tk: null, ic: null, awatt: null, awon: null, fo: null, off: null, yc: null, rc: null, xgT: 8.3, xaT: 1.2,
        sotf: null, sv: null,
      },
    },
  ]);
});

test('Flashscore marks a count unknown when the match feed has no entry for that stat type', () => {
  const settings = {findEventPMSById: {players: [
    {participant: {id: 'player-1', name: 'Player One'}, teamId: 'team-home', position: {name: 'Forward'}},
  ]}};
  const stats = {findEventPMSById: {stats: {entries: [
    {playerId: 'player-1', typeId: 'MATCH_MINUTES_PLAYED', value: '90'},
  ]}}};
  const [line] = parseFlashscorePlayerStats(settings, stats);
  assert.equal(line.counts.min, 90);
  assert.equal(line.counts.goals, undefined);
  assert.equal(line.counts.g, null);
  assert.equal(line.counts.sh, null);
  assert.equal(line.counts.pa, null);
});

test('parses explicit Flashscore starters and substitutes without guessing roles', () => {
  const settings = {findEventPMSById: {players: [
    {participant: {id: 'starter-1', name: 'Starter One'}, teamId: 'team-home', starter: true},
    {participant: {id: 'bench-1', name: 'Bench One'}, teamId: 'team-home', substitute: true},
    {participant: {id: 'used-1', name: 'Used One'}, teamId: 'team-away', role: 'sub_used'},
    {participant: {id: 'unknown-1', name: 'Unknown One'}, teamId: 'team-away'},
  ]}};
  assert.deepEqual(parseFlashscoreLineups(settings), [
    {sourcePlayerId: 'flashscore-football-player-starter-1', sourceTeamId: 'flashscore-football-team-team-home', name: 'Starter One', role: 'starter'},
    {sourcePlayerId: 'flashscore-football-player-bench-1', sourceTeamId: 'flashscore-football-team-team-home', name: 'Bench One', role: 'sub_unused'},
    {sourcePlayerId: 'flashscore-football-player-used-1', sourceTeamId: 'flashscore-football-team-team-away', name: 'Used One', role: 'sub_used'},
  ]);
});

test('does not treat a player list without explicit lineup roles as a confirmed team sheet', () => {
  assert.deepEqual(parseFlashscoreLineups({findEventPMSById: {players: [
    {participant: {id: 'p1', name: 'Player One'}, teamId: 'team-home'},
  ]}}), []);
});

test('maps Flashscore EventPMS inBaseLineup flags to starters and unused substitutes', () => {
  assert.deepEqual(parseFlashscoreLineups({findEventPMSById: {players: [
    {participant: {id: 'p1', name: 'Starter'}, teamId: 'team-home', inBaseLineup: true},
    {participant: {id: 'p2', name: 'Bench'}, teamId: 'team-home', inBaseLineup: false},
  ]}}), [
    {sourcePlayerId: 'flashscore-football-player-p1', sourceTeamId: 'flashscore-football-team-team-home', name: 'Starter', role: 'starter'},
    {sourcePlayerId: 'flashscore-football-player-p2', sourceTeamId: 'flashscore-football-team-team-home', name: 'Bench', role: 'sub_unused'},
  ]);
});

test('extracts current-season results feed and season metadata from a Flashscore page', () => {
  const tick = '`';
  const html = `<script>cjs.initialFeeds['results'] = {data: ${tick}¬~AA÷match-1¬AD÷1764000000¬AB÷3¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away¬AG÷1¬AH÷0${tick}, allEventsCount: 1, seasonId: 190};</script>`;
  assert.deepEqual(parseFlashscoreResultsPage(html), {
    feed: '¬~AA÷match-1¬AD÷1764000000¬AB÷3¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away¬AG÷1¬AH÷0',
    allEventsCount: 1,
    seasonId: 190,
  });
});

test('extracts upcoming fixtures from the same Flashscore tournament page', () => {
  const tick = '`';
  const html = `<script>cjs.initialFeeds['fixtures'] = {data: ${tick}¬~AA÷fixture-1¬AD÷1765000000¬AB÷1¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away${tick}, allEventsCount: 1, seasonId: 190};</script>`;
  assert.deepEqual(parseFlashscoreFixturesPage(html), {
    feed: '¬~AA÷fixture-1¬AD÷1765000000¬AB÷1¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away',
    allEventsCount: 1,
    seasonId: 190,
  });
});

test('parses Flashscore football import options without changing the live dataset', () => {
  assert.deepEqual(parseArgs(['--competition', 'mls', '--max-matches', '5', '--no-player-stats']), {
    competitions: ['mls'], maxMatches: 5, includePlayerStats: false, migrate: true,
  });
  assert.deepEqual(parseArgs([]), {
    competitions: ['champions-league', 'europa-league', 'conference-league', 'nations-league', 'premier-league', 'la-liga', 'serie-a', 'bundesliga', 'ligue-1',
      'brasileirao', 'eredivisie', 'primeira-liga', 'argentina-liga-profesional', 'belgian-pro-league',
      'turkish-super-lig', 'saudi-pro-league', 'mls', 'liga-mx', 'j1-league', 'k-league-1', 'chinese-super-league',
      'scottish-premiership', 'austrian-bundesliga', 'swiss-super-league', 'efl-championship', '2-bundesliga', 'serie-b', 'la-liga-2', 'ligue-2', 'danish-superliga', 'greek-super-league', 'norwegian-eliteserien', 'allsvenskan', 'polish-ekstraklasa',
      'fa-cup', 'efl-cup', 'copa-del-rey', 'coppa-italia', 'dfb-pokal', 'coupe-de-france', 'copa-libertadores', 'copa-sudamericana',
      'afc-champions-league-elite', 'caf-champions-league', 'uefa-euro', 'africa-cup-of-nations'],
    maxMatches: undefined, includePlayerStats: true, migrate: true,
  });
});

test('exposes twenty verified domestic competitions plus the requested international cups', () => {
  assert.equal(TOP_DOMESTIC_COMPETITIONS.length, 20);
  assert.deepEqual(TOP_DOMESTIC_COMPETITIONS.slice(0, 5).map(item => item.key), [
    'premier-league', 'la-liga', 'serie-a', 'bundesliga', 'ligue-1',
  ]);
  assert.ok(TOP_DOMESTIC_COMPETITIONS.some(item => item.key === 'saudi-pro-league'));
  assert.ok(TOP_DOMESTIC_COMPETITIONS.some(item => item.key === 'mls'));
});

test('reads Flashscore country and tournament feed ids from a tournament page', () => {
  assert.deepEqual(parseFlashscoreTournamentPage('country_id = 198;tournament_id = "dYlOSQOD";'), {
    countryId: 198,
    tournamentId: 'dYlOSQOD',
  });
});

test('builds Flashscore historical season URLs for cross-year and calendar leagues', () => {
  assert.equal(
    buildFlashscoreSeasonPath('/football/england/premier-league/results/', '2024/25'),
    '/football/england/premier-league-2024-2025/results/',
  );
  assert.equal(
    buildFlashscoreSeasonPath('/football/usa/mls/results/', '2024'),
    '/football/usa/mls-2024/results/',
  );
  assert.equal(
    buildFlashscoreSeasonPath('/football/england/premier-league/results/', '2026/27', '2026/27'),
    '/football/england/premier-league/results/',
  );
});

test('reuses existing player lines during a daily refresh and avoids old match-stat requests', async () => {
  const tick = '`';
  const page = `<div class="heading__info">2025/2026</div><script>cjs.initialFeeds['results'] = {data: ${tick}¬~AA÷m1¬AD÷1764000000¬AB÷3¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away¬AG÷1¬AH÷0${tick}, allEventsCount: 1, seasonId: 190}; cjs.initialFeeds['fixtures'] = {data: ${tick}${tick}, allEventsCount: 0, seasonId: 190};</script>`;
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    if (String(url).includes('www.flashscore.com')) return {ok: true, status: 200, text: async () => page};
    return {ok: true, status: 200, text: async () => ''};
  };
  const existing = [{
    id: 'flashscore-football-match-m1', date: '2025-11-24', status: 'finished',
    teams: ['flashscore-football-team-h', 'flashscore-football-team-a'], lines: [{playerId: 'p', name: 'Existing', teamId: 'flashscore-football-team-h', pos: 'FW', rating: 7, counts: {apps: 1}}],
    score: {home: 0, away: 0},
  }];
  const data = await fetchFlashscoreFootballCompetition({
    competition: 'premier-league', fetchImpl, existingMatches: existing, refreshAfter: '2025-11-25',
  });
  assert.deepEqual(data.matches[0].lines, existing[0].lines);
  assert.equal(calls.some(url => url.includes('pq_graphql')), false);
});

test('Flashscore match-stat rate limits propagate so a bulk run can stop safely', async () => {
  const tick = '`';
  const page = `<div class="heading__info">2025/2026</div><script>cjs.initialFeeds['results'] = {data: ${tick}¬~AA÷m429¬AD÷1764000000¬AB÷3¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away¬AG÷1¬AH÷0${tick}, allEventsCount: 1, seasonId: 190}; cjs.initialFeeds['fixtures'] = {data: ${tick}${tick}, allEventsCount: 0, seasonId: 190};</script>`;
  const fetchImpl = async url => {
    if (String(url).includes('pq_graphql')) return {ok: false, status: 429, text: async () => 'private rate limit body'};
    if (String(url).includes('www.flashscore.com')) return {ok: true, status: 200, text: async () => page};
    return {ok: true, status: 200, text: async () => ''};
  };
  await assert.rejects(() => fetchFlashscoreFootballCompetition({competition: 'premier-league', fetchImpl, matchConcurrency: 1}), error => error.status === 429 && error.message === 'Flashscore request returned HTTP 429');
});

test('fetches a confirmed team sheet only for a scheduled fixture inside the lineup window', async () => {
  const tick = '`';
  const page = `<div class="heading__info">2025/2026</div><script>cjs.initialFeeds['results'] = {data: ${tick}${tick}, allEventsCount: 0, seasonId: 190}; cjs.initialFeeds['fixtures'] = {data: ${tick}¬~AA÷fixture-1¬AD÷1764100800¬AB÷1¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away${tick}, allEventsCount: 1, seasonId: 190};</script>`;
  const settings = {findEventPMSById: {players: [
    {participant: {id: 'starter-1', name: 'Starter One'}, teamId: 'h', starter: true},
    {participant: {id: 'bench-1', name: 'Bench One'}, teamId: 'a', substitute: true},
  ]}};
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    if (String(url).includes('www.flashscore.com')) return {ok: true, status: 200, text: async () => page};
    if (String(url).includes('_hash=epmsse')) return {ok: true, status: 200, text: async () => JSON.stringify(settings)};
    return {ok: true, status: 200, text: async () => ''};
  };
  const data = await fetchFlashscoreFootballCompetition({
    competition: 'premier-league', fetchImpl, includePlayerStats: false, includeConfirmedLineups: true,
    now: '2025-11-25T18:00:00.000Z', lineupLeadMinutes: 180,
  });
  assert.deepEqual(data.matches[0].lineups, [
    {sourcePlayerId: 'flashscore-football-player-starter-1', sourceTeamId: 'flashscore-football-team-h', name: 'Starter One', role: 'starter'},
    {sourcePlayerId: 'flashscore-football-player-bench-1', sourceTeamId: 'flashscore-football-team-a', name: 'Bench One', role: 'sub_unused'},
  ]);
  assert.equal(data.matches[0].lineupsObservedAt, '2025-11-25T18:00:00.000Z');
  assert.equal(calls.filter(url => url.includes('_hash=epmsse')).length, 1);

  const {openDb} = require('../server/db');
  const {importSourceSeason} = require('../server/football-import');
  const {canonicalFlashscoreInput} = require('../server/football-source-adapters');
  const db = openDb(':memory:');
  const imported = importSourceSeason(db, canonicalFlashscoreInput(data), {now: '2025-11-25T18:00:00.000Z'});
  assert.equal(imported.lineupsWritten, 2);
  db.close();
});

test('parses daily Flashscore refresh options with a bounded correction window', () => {
  assert.deepEqual(parseRefreshArgs(['--days', '4', '--competition', 'mls']), {
    competitions: ['mls'], refreshDays: 4, lineupLeadHours: 4,
  });
  assert.deepEqual(parseRefreshArgs([]), {
    competitions: ['champions-league', 'europa-league', 'conference-league', 'nations-league', 'premier-league', 'la-liga', 'serie-a', 'bundesliga', 'ligue-1',
      'brasileirao', 'eredivisie', 'primeira-liga', 'argentina-liga-profesional', 'belgian-pro-league',
      'turkish-super-lig', 'saudi-pro-league', 'mls', 'liga-mx', 'j1-league', 'k-league-1', 'chinese-super-league',
      'scottish-premiership', 'austrian-bundesliga', 'swiss-super-league', 'efl-championship', '2-bundesliga', 'serie-b', 'la-liga-2', 'ligue-2', 'danish-superliga', 'greek-super-league', 'norwegian-eliteserien', 'allsvenskan', 'polish-ekstraklasa',
      'fa-cup', 'efl-cup', 'copa-del-rey', 'coppa-italia', 'dfb-pokal', 'coupe-de-france', 'copa-libertadores', 'copa-sudamericana',
      'afc-champions-league-elite', 'caf-champions-league', 'uefa-euro', 'africa-cup-of-nations'], refreshDays: 3, lineupLeadHours: 4,
  });
});

test('builds five prior seasons for cross-year and calendar competitions', () => {
  assert.deepEqual(historicalSeasons({season: '2026/27'}, 5), ['2025/26', '2024/25', '2023/24', '2022/23', '2021/22']);
  assert.deepEqual(historicalSeasons({season: '2026'}, 5), ['2025', '2024', '2023', '2022', '2021']);
  assert.deepEqual(parseBackfillArgs(['--competition', 'mls', '--seasons', '2025,2024', '--no-player-stats']), {
    competitions: ['mls'], seasons: ['2025', '2024'], count: 5, includePlayerStats: false,
  });
});

test('Flashscore bulk backfill requests serialized match fetching', async () => {
  let seen;
  const database = {close() {}};
  await backfillMain(['--competition', 'mls', '--seasons', '2025'], {}, () => {}, {
    openDatabase: () => database,
    fetchCompetition: async options => { seen = options; return {sport: 'football', competition: 'Major League Soccer', season: '2025', matches: [], teams: []}; },
    importDataset: () => ({matchesWritten: 0}),
  });
  assert.equal(seen.matchConcurrency, 1);
});
