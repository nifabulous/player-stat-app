'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {fetchEspnScheduleBatch, normalizeSummaryPlayers} = require('../server/providers/espn-schedule');

function response(body) {
  return {ok: true, async json() { return body; }};
}

function event(id, date, home, away, state = 'pre') {
  return {
    id,
    date,
    name: `${away.name} at ${home.name}`,
    season: {year: 2027, type: 2, slug: 'regular-season'},
    competitions: [{
      id,
      date,
      competitors: [
        {id: home.id, homeAway: 'home', team: {id: home.id, displayName: home.name}},
        {id: away.id, homeAway: 'away', team: {id: away.id, displayName: away.name}},
      ],
      status: {type: {state, description: state === 'pre' ? 'Scheduled' : 'Final'}},
    }],
    links: [{rel: ['game'], href: `https://www.espn.com/nba/game/_/gameId/${id}`}],
  };
}

function finalEvent(id, date, home, away) {
  const value = event(id, date, home, away, 'post');
  value.competitions[0].competitors[0].score = '112';
  value.competitions[0].competitors[1].score = '108';
  value.status = {type: {state: 'post', completed: true, description: 'Final'}};
  value.competitions[0].status = {type: {state: 'post', completed: true, description: 'Final'}};
  return value;
}

test('ESPN schedule adapter imports future scheduled fixtures without player rows', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    const date = new URL(url).searchParams.get('dates');
    if (date === '20261124') return response({leagues: [{season: {year: 2027}}], events: [event('e-1', '2026-11-25T22:00:00Z', {id: '20', name: 'Philadelphia 76ers'}, {id: '14', name: 'Miami Heat'}), event('e-old', '2026-11-24T01:00:00Z', {id: '1', name: 'Old Home'}, {id: '2', name: 'Old Away'})]});
    return response({leagues: [{season: {year: 2027}}], events: [event('e-1', '2026-11-25T22:00:00Z', {id: '20', name: 'Philadelphia 76ers'}, {id: '14', name: 'Miami Heat'}), event('e-2', '2026-11-26T00:30:00Z', {id: '25', name: 'Oklahoma City Thunder'}, {id: '16', name: 'Minnesota Timberwolves'}, 'post'), event('e-tbd', '2026-11-27T00:30:00Z', {id: '-1', name: 'TBD'}, {id: '-2', name: 'TBD'})]});
  };

  const batch = await fetchEspnScheduleBatch({
    fetchImpl,
    season: '2026',
    startDate: '2026-11-24',
    days: 2,
    now: '2026-11-24T09:00:00.000Z',
  });

  assert.equal(batch.provider, 'espn-schedule');
  assert.equal(batch.season, '2026/27');
  assert.equal(batch.games.length, 1);
  assert.deepEqual(batch.games[0], {
    providerGameId: 'e-1',
    scheduledAt: '2026-11-25T22:00:00.000Z',
    status: 'scheduled',
    homeProviderTeamId: '20',
    awayProviderTeamId: '14',
    homeScore: null,
    awayScore: null,
    sourceUrl: 'https://www.espn.com/nba/game/_/gameId/e-1',
    payload: {id: 'e-1', date: '2026-11-25T22:00:00Z', name: 'Miami Heat at Philadelphia 76ers'},
    playerLines: [],
  });
  assert.deepEqual(batch.teams, [
    {providerTeamId: '20', name: 'Philadelphia 76ers', sourceUrl: null},
    {providerTeamId: '14', name: 'Miami Heat', sourceUrl: null},
  ]);
  assert.deepEqual(calls.filter(url => url.includes('/scoreboard')).map(url => new URL(url).searchParams.get('dates')), ['20261124', '20261125']);
});

test('ESPN adapter looks back for final games and imports player box scores', async () => {
  const calls = [];
  const fetchImpl = async url => {
    const parsed = new URL(url);
    calls.push(String(url));
    if (parsed.pathname.endsWith('/scoreboard')) {
      const date = parsed.searchParams.get('dates');
      if (date === '20261123') return response({events: []});
      if (date === '20261124') return response({events: [finalEvent('e-final', '2026-11-24T01:00:00Z', {id: '20', name: 'Philadelphia 76ers'}, {id: '14', name: 'Miami Heat'})]});
      return response({events: []});
    }
    assert.equal(parsed.pathname.endsWith('/summary'), true);
    assert.equal(parsed.searchParams.get('event'), 'e-final');
    return response({
      header: {competitions: [{competitors: [
        {id: '20', homeAway: 'home', team: {id: '20', displayName: 'Philadelphia 76ers'}, score: '112'},
        {id: '14', homeAway: 'away', team: {id: '14', displayName: 'Miami Heat'}, score: '108'},
      ]}]},
      boxscore: {players: [
        {team: {id: '20', displayName: 'Philadelphia 76ers'}, statistics: [{keys: ['minutes', 'points', 'fieldGoalsMade-fieldGoalsAttempted', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'freeThrowsMade-freeThrowsAttempted', 'rebounds', 'assists', 'turnovers', 'steals', 'blocks'], athletes: [{starter: true, didNotPlay: false, athlete: {id: 'p1', displayName: 'Home Player', position: {abbreviation: 'G'}, links: [{href: 'https://espn.test/p1'}]}, stats: ['30', '20', '7-10', '2-3', '4-4', '5', '4', '2', '1', '0']}]}]},
        {team: {id: '14', displayName: 'Miami Heat'}, statistics: [{keys: ['minutes', 'points', 'fieldGoalsMade-fieldGoalsAttempted', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'freeThrowsMade-freeThrowsAttempted', 'rebounds', 'assists', 'turnovers', 'steals', 'blocks'], athletes: [{starter: false, didNotPlay: false, athlete: {id: 'p2', displayName: 'Away Player', position: {abbreviation: 'F'}, links: [{href: 'https://espn.test/p2'}]}, stats: ['28', '18', '6-10', '1-3', '5-5', '6', '3', '2', '0', '1']}]}]},
      ]},
    });
  };

  const batch = await fetchEspnScheduleBatch({
    fetchImpl,
    season: '2026',
    startDate: '2026-11-25',
    days: 1,
    lookbackDays: 2,
    now: '2026-11-25T09:00:00.000Z',
  });

  assert.equal(batch.games.length, 1);
  assert.equal(batch.games[0].status, 'final');
  assert.deepEqual([batch.games[0].homeScore, batch.games[0].awayScore], [112, 108]);
  assert.equal(batch.games[0].playerLines.length, 2);
  assert.deepEqual(batch.games[0].playerLines[0], {
    providerPlayerId: 'p1', providerName: 'Home Player', providerTeamId: '20', birthDate: null,
    started: true, rawPosition: 'G', positionEvidence: null, minutes: 30, points: 20,
    played: true, availabilityStatus: 'played', notPlayedReason: null,
    counts: {gp: 1, min: 30, fga: 10, fgm: 7, tpa: 3, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 4, stl: 1, blk: 0, tov: 2},
    rating: null, sourceUrl: 'https://espn.test/p1',
  });
  assert.deepEqual(calls.filter(url => url.includes('/scoreboard')).map(url => new URL(url).searchParams.get('dates')), ['20261123', '20261124', '20261125']);
  assert.equal(calls.filter(url => url.includes('/summary')).length, 1);
});

test('ESPN roster enrichment emits official position evidence for positions-only runs', async () => {
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/scoreboard')) {
      return response({events: [event('e-roster', '2026-11-25T22:00:00Z', {id: '20', name: 'Philadelphia 76ers'}, {id: '14', name: 'Miami Heat'})]});
    }
    assert.match(parsed.pathname, /\/teams\/(20|14)\/roster$/);
    if (parsed.pathname.endsWith('/20/roster')) {
      return response({athletes: [{id: 'p-roster', displayName: 'Roster Player', position: {abbreviation: 'PG'}, links: [{href: 'https://espn.test/p-roster'}]}]});
    }
    return response({athletes: []});
  };

  const batch = await fetchEspnScheduleBatch({
    fetchImpl,
    rosterBaseUrl: 'https://espn.test/teams',
    includePositionEvidence: true,
    season: '2026',
    startDate: '2026-11-24',
    days: 1,
    now: '2026-11-24T09:00:00.000Z',
  });

  assert.deepEqual(batch.positionRows, [{
    providerPlayerId: 'p-roster', providerName: 'Roster Player', providerTeamId: '20', rawPosition: 'PG',
    sourceUrl: 'https://espn.test/p-roster',
    positionEvidence: {source: 'official', rawPosition: 'PG', sourceUrl: 'https://espn.test/p-roster', retrievedAt: '2026-11-24T09:00:00.000Z'},
  }]);
});

test('ESPN adapter keeps did-not-play rows with an explicit availability state', () => {
  const lines = normalizeSummaryPlayers({
    boxscore: {players: [{
      team: {id: '20'},
      statistics: [{
        keys: ['minutes', 'points', 'fieldGoalsMade-fieldGoalsAttempted', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'freeThrowsMade-freeThrowsAttempted', 'rebounds', 'assists', 'turnovers', 'steals', 'blocks'],
        athletes: [
          {starter: true, didNotPlay: false, athlete: {id: 'played', displayName: 'Played Zero'}, stats: ['0', '0', '0-0', '0-0', '0-0', '0', '0', '0', '0', '0']},
          {starter: false, didNotPlay: true, reason: "COACH'S DECISION", athlete: {id: 'dnp', displayName: 'Did Not Play'}, stats: ['0', '0', '-', '-', '-', '0', '0', '0', '0', '0']},
        ],
      }],
    }]},
  }, {homeId: '20', awayId: '14'});
  assert.equal(lines.length, 2);
  assert.equal(lines[0].played, true);
  assert.equal(lines[0].availabilityStatus, 'played');
  assert.equal(lines[1].played, false);
  assert.equal(lines[1].availabilityStatus, 'did-not-play');
  assert.equal(lines[1].notPlayedReason, "COACH'S DECISION");
  assert.equal(lines[1].points, 0);
});

test('a did-not-play row is not a game played', () => {
  const lines = normalizeSummaryPlayers({
    boxscore: {players: [{
      team: {id: '20'},
      statistics: [{
        keys: ['minutes', 'points', 'fieldGoalsMade-fieldGoalsAttempted', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'freeThrowsMade-freeThrowsAttempted', 'rebounds', 'assists', 'turnovers', 'steals', 'blocks'],
        athletes: [
          {starter: true, didNotPlay: false, athlete: {id: 'played', displayName: 'Played Zero'}, stats: ['0', '0', '0-0', '0-0', '0-0', '0', '0', '0', '0', '0']},
          {starter: false, didNotPlay: true, reason: 'LOW BACK MUSCLE SPASMS', athlete: {id: 'dnp', displayName: 'Did Not Play'}, stats: []},
        ],
      }],
    }]},
  }, {homeId: '20', awayId: '14'});
  assert.equal(lines[0].counts.gp, 1, 'a played zero is still a game played');
  assert.equal(lines[1].counts.gp, 0, 'a DNP adds no game played');
});
