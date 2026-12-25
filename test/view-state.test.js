'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {parseViewState, serializeViewState, buildViewUrl} = require('../public/view-state');

test('parses supported navigation state and prediction filters from a URL', () => {
  const parsed = parseViewState('?refresh=abc&sport=basketball&view=predictions&dataset=live&player=player-1&game=game-1&pq=Doncic&fixture=game-2&team=team-2&date=2026-11-26&status=pending&pmin=24&psort=pra&pdir=desc');
  assert.deepEqual(parsed, {
    sport: 'basketball', view: 'predictions', dataset: 'live', selected: 'player-1', gameId: 'game-1',
    predictionFilters: {q: 'Doncic', fixture: 'game-2', team: 'team-2', date: '2026-11-26', status: 'pending', minMinutes: 24},
    predictionSort: {key: 'pra', dir: -1},
  });
});

test('ignores invalid managed values while retaining safe values', () => {
  const parsed = parseViewState('?sport=cricket&view=unknown&dataset=history:nope&player=&game=bad%20game&pmin=999&psort=wat&pdir=sideways&pq=valid');
  assert.deepEqual(parsed, {
    predictionFilters: {q: 'valid'},
  });
});

test('preserves the multi-sport competition and season scope', () => {
  const parsed = parseViewState('?sport=basketball&competition=basketball%3Anba&season=2026%2F27');
  assert.equal(parsed.competition, 'basketball:nba');
  assert.equal(parsed.season, '2026/27');
  const query = serializeViewState({sport: 'basketball', view: 'players', competition: 'basketball:nba', season: '2026/27'});
  assert.match(query, /competition=basketball%3Anba/);
  assert.match(query, /season=2026%2F27/);
});

test('serializes navigation state without dropping unrelated query parameters', () => {
  const state = {
    sport: 'basketball', view: 'predictions', dataset: {football: 'live', basketball: 'live'}, selected: 'player-1',
    match: {gameId: null},
    predictionFilters: {q: 'Doncic', fixture: 'game-2', team: 'ALL', date: 'ALL', status: 'pending', minMinutes: 24},
    predictionSort: {key: 'pra', dir: -1},
  };
  const query = serializeViewState(state, '?refresh=abc&external=keep');
  assert.equal(query, 'refresh=abc&external=keep&sport=basketball&view=predictions&dataset=live&player=player-1&pq=Doncic&fixture=game-2&status=pending&pmin=24&psort=pra&pdir=desc');
});

test('builds a refresh-safe URL with its hash intact', () => {
  const url = buildViewUrl({pathname: '/', search: '?refresh=abc', hash: '#predictions'}, {
    sport: 'basketball', view: 'predictions', dataset: {basketball: 'live'}, predictionFilters: {}, predictionSort: {key: 'scheduledAt', dir: 1},
  });
  assert.equal(url, '/?refresh=abc&sport=basketball&view=predictions&dataset=live#predictions');
});

test('restores the open predictions section from the URL and ignores unknown sections', () => {
  assert.equal(parseViewState('?view=predictions&psec=accuracy').predictionSection, 'accuracy');
  assert.equal(parseViewState('?view=predictions&psec=nope').predictionSection, undefined);
  assert.equal(parseViewState('?view=predictions&psec=%3Cscript%3E').predictionSection, undefined);
});

test('writes the predictions section to the URL, leaving out the default Today section', () => {
  const base = {sport: 'basketball', view: 'predictions', dataset: {basketball: 'live'}, predictionFilters: {}, predictionSort: {key: 'scheduledAt', dir: 1}};
  assert.equal(serializeViewState({...base, predictionSection: 'health'}), 'sport=basketball&view=predictions&dataset=live&psec=health');
  assert.equal(serializeViewState({...base, predictionSection: 'today'}), 'sport=basketball&view=predictions&dataset=live');
  assert.equal(serializeViewState({...base, view: 'players', predictionSection: 'health'}), 'sport=basketball&view=players&dataset=live');
});

test('restores and writes the AI Insights section, leaving out the default overview section', () => {
  assert.equal(parseViewState('?view=insights&isec=activity').view, 'insights');
  assert.equal(parseViewState('?view=insights&isec=performance').insightsSection, 'performance');
  assert.equal(parseViewState('?view=insights&isec=postgame').insightsSection, 'postgame');
  assert.equal(parseViewState('?view=insights&isec=strategy').insightsSection, 'strategy');
  assert.equal(parseViewState('?view=insights&isec=analyst').insightsSection, 'analyst');
  assert.equal(parseViewState('?view=insights&isec=unknown').insightsSection, undefined);
  const base = {sport: 'basketball', view: 'insights', dataset: {basketball: 'live'}};
  assert.equal(serializeViewState({...base, insightsSection: 'research'}), 'sport=basketball&view=insights&dataset=live&isec=research');
  assert.equal(serializeViewState({...base, insightsSection: 'overview'}), 'sport=basketball&view=insights&dataset=live');
});

test('restores and writes prediction streak filters without changing prediction table filters', () => {
  const parsed = parseViewState('?view=predictions&psec=streaks&sdate=2026-11-28&stscope=team&stmetric=pra&stmode=all&date=2026-11-27');
  assert.equal(parsed.predictionSection, 'streaks');
  assert.equal(parsed.predictionSlateDate, '2026-11-28');
  assert.deepEqual(parsed.predictionStreaks, {scope: 'team', metric: 'pra', mode: 'all'});
  assert.equal(parsed.predictionFilters.date, '2026-11-27');

  const query = serializeViewState({
    sport: 'basketball', view: 'predictions', predictionSection: 'streaks', predictionSlateDate: '2026-11-28',
    predictionStreaks: {scope: 'team', metric: 'pra', mode: 'all'}, predictionFilters: {date: '2026-11-27'},
    predictionSort: {key: 'scheduledAt', dir: 1},
  });
  assert.match(query, /psec=streaks/);
  assert.match(query, /sdate=2026-11-28/);
  assert.match(query, /stscope=team/);
  assert.match(query, /stmetric=pra/);
  assert.match(query, /stmode=all/);
  assert.match(query, /date=2026-11-27/);
});

test('restores and writes the range basis, leaving the default 50% range out of the URL', () => {
  assert.equal(parseViewState('?view=predictions&rng=middle').predictionRangeBasis, 'middle');
  assert.equal(parseViewState('?view=predictions&rng=wide').predictionRangeBasis, undefined);
  const base = {sport: 'basketball', view: 'predictions', dataset: {basketball: 'live'}, predictionFilters: {}, predictionSort: {key: 'scheduledAt', dir: 1}};
  assert.equal(serializeViewState({...base, predictionRangeBasis: 'band80'}), 'sport=basketball&view=predictions&dataset=live&rng=band80');
  assert.equal(serializeViewState({...base, predictionRangeBasis: 'band50'}), 'sport=basketball&view=predictions&dataset=live');
});

test('preserves the daily research slate date separately from prediction table date filters', () => {
  const parsed = parseViewState('?sport=basketball&view=predictions&date=2026-11-25&sdate=2026-11-28');
  assert.equal(parsed.predictionFilters.date, '2026-11-25');
  assert.equal(parsed.predictionSlateDate, '2026-11-28');
  const query = serializeViewState({
    sport: 'basketball', view: 'predictions', predictionFilters: {date: '2026-11-25'},
    predictionSlateDate: '2026-11-28', predictionSort: {key: 'scheduledAt', dir: 1},
  });
  assert.match(query, /date=2026-11-25/);
  assert.match(query, /sdate=2026-11-28/);
});

test('preserves football match datasets and player table filters in navigation state', () => {
  const parsed = parseViewState('?sport=football&view=match&fmd=42&game=match-1&q=Doncic&pos=PG&pt=Los%20Angeles%20Lakers&mm=500&vs=team-2&grp=scoring&sort=ppg&dir=desc');
  assert.equal(parsed.footballDatasetId, 42);
  assert.deepEqual(parsed.playerFilters, {
    q: 'Doncic', pos: 'PG', team: 'Los Angeles Lakers', minMinutes: 500,
    against: 'team-2', group: 'scoring', sort: {key: 'ppg', dir: -1},
  });

  const matchQuery = serializeViewState({sport: 'football', view: 'match', footballDatasetId: 42, match: {gameId: 'match-1'}});
  assert.match(matchQuery, /fmd=42/);
  assert.match(matchQuery, /game=match-1/);

  const playerQuery = serializeViewState({
    sport: 'football', view: 'players', q: 'Doncic', pos: 'PG', team: 'Los Angeles Lakers', minMin: 500, vs: 'team-2',
    grp: 'scoring', sort: {key: 'ppg', dir: -1},
  });
  assert.match(playerQuery, /q=Doncic/);
  assert.match(playerQuery, /pt=Los\+Angeles\+Lakers/);
  assert.match(playerQuery, /mm=500/);
  assert.match(playerQuery, /vs=team-2/);
  assert.match(playerQuery, /grp=scoring/);
  assert.match(playerQuery, /sort=ppg/);
  assert.match(playerQuery, /dir=desc/);
});

test('preserves team and leader view controls in navigation state', () => {
  const parsed = parseViewState('?sport=basketball&view=teams&tgrp=defence&tteam=team-1&tsort=t_ppg&tdir=asc');
  assert.deepEqual(parsed.teamFilters, {group: 'defence', team: 'team-1', sort: {key: 't_ppg', dir: 1}});
  const leaders = parseViewState('?sport=football&view=leaders&lstat=pa&lbasis=total&lvs=team-2');
  assert.deepEqual(leaders.leaderFilters, {stat: 'pa', basis: 'total', against: 'team-2'});

  const teamQuery = serializeViewState({sport: 'basketball', view: 'teams', tgrp: 'defence', teamSel: 'team-1', tsort: {key: 't_rpg', dir: 1}});
  assert.match(teamQuery, /tgrp=defence/);
  assert.match(teamQuery, /tteam=team-1/);
  assert.match(teamQuery, /tsort=t_rpg/);
  assert.match(teamQuery, /tdir=asc/);

  const leaderQuery = serializeViewState({sport: 'football', view: 'leaders', lstat: 'pa', lbasis: 'total', vs: 'team-2'});
  assert.match(leaderQuery, /lstat=pa/);
  assert.match(leaderQuery, /lbasis=total/);
  assert.match(leaderQuery, /lvs=team-2/);
});

test('preserves the basketball rookie leader pool in navigation state', () => {
  const leaders = parseViewState('?sport=basketball&view=leaders&lstat=reb&lrookie=rookies');
  assert.deepEqual(leaders.leaderFilters, {stat: 'reb', rookie: 'rookies'});
  const query = serializeViewState({sport:'basketball', view:'leaders', lstat:'reb', lrookie:'rookies'});
  assert.match(query, /lstat=reb/);
  assert.match(query, /lrookie=rookies/);
});

test('preserves basketball Match Center list filters without requiring a game id', () => {
  const match = parseViewState('?sport=basketball&view=match&bmq=Denver&bmdate=2026-11-25');
  assert.deepEqual(match.basketballMatchFilters, {query: 'Denver', date: '2026-11-25'});
  const query = serializeViewState({sport:'basketball', view:'match', basketballQuery:'Denver', basketballDate:'2026-11-25'});
  assert.match(query, /bmq=Denver/);
  assert.match(query, /bmdate=2026-11-25/);
  assert.doesNotMatch(query, /game=/);
});

test('preserves History Compare and football match list filters in navigation state', () => {
  const history = parseViewState('?sport=basketball&view=history&hq=Doncic&hmetric=ppg&hids=12,14,18');
  assert.deepEqual(history.historyFilters, {q: 'Doncic', metric: 'ppg', ids: [12, 14, 18]});
  const football = parseViewState('?sport=football&view=match&fmq=United&fmdate=2026-11-26');
  assert.deepEqual(football.footballMatchFilters, {query: 'United', date: '2026-11-26'});

  const historyQuery = serializeViewState({
    sport: 'basketball', view: 'history', historyQ: 'Doncic', historyMetric: 'ppg', historySelected: {basketball: [12, 14, 18]},
  });
  assert.match(historyQuery, /hq=Doncic/);
  assert.match(historyQuery, /hmetric=ppg/);
  assert.match(historyQuery, /hids=12%2C14%2C18/);

  const footballQuery = serializeViewState({
    sport: 'football', view: 'match', footballDatasetId: 42, footballQuery: 'United', footballDate: '2026-11-26', match: {gameId: 'match-1'},
  });
  assert.match(footballQuery, /fmq=United/);
  assert.match(footballQuery, /fmdate=2026-11-26/);
});

const SPECIALISTS = ['three-pm', 'pf', 'points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers'];

test('specialist sections survive a round trip through the URL', () => {
  for (const id of SPECIALISTS) {
    assert.equal(parseViewState(`?view=insights&isec=${id}`).insightsSection, id);
    assert.match(serializeViewState({sport: 'basketball', view: 'insights', insightsSection: id}), new RegExp(`isec=${id}`));
  }
});

test('the Today view and its date window survive a round trip through the URL', () => {
  assert.equal(parseViewState('?sport=basketball&view=today').view, 'today');
  const parsed = parseViewState('?sport=basketball&view=today&twin=custom&tdate=2026-12-25');
  assert.equal(parsed.todayWindow, 'custom');
  assert.equal(parsed.todayDate, '2026-12-25');
  assert.equal(parseViewState('?view=today&twin=bogus').todayWindow, undefined);
  assert.equal(parseViewState('?view=today&tdate=25-12-2026').todayDate, undefined);
  assert.equal(serializeViewState({sport: 'basketball', view: 'today'}), 'sport=basketball&view=today');
  assert.equal(serializeViewState({sport: 'basketball', view: 'today', todayWindow: 'tonight'}), 'sport=basketball&view=today&twin=tonight');
  assert.equal(serializeViewState({sport: 'basketball', view: 'today', todayWindow: 'custom', todayDate: '2026-12-25'}), 'sport=basketball&view=today&twin=custom&tdate=2026-12-25');
  assert.equal(serializeViewState({sport: 'basketball', view: 'players', todayWindow: 'tonight'}), 'sport=basketball&view=players', 'the window is only written for the Today view');
});

test('impossible Today dates are dropped from the URL state in both directions', () => {
  for (const bad of ['2026-02-31', '2026-13-01', '2026-00-10', '2026-12-40']) {
    assert.equal(parseViewState(`?view=today&twin=custom&tdate=${bad}`).todayDate, undefined, bad);
    assert.equal(serializeViewState({sport: 'basketball', view: 'today', todayWindow: 'custom', todayDate: bad}), 'sport=basketball&view=today&twin=custom', bad);
  }
  assert.equal(parseViewState('?view=today&twin=custom&tdate=2028-02-29').todayDate, '2028-02-29');
});

test('the specialist workspace section survives a round trip and stays out of other views', () => {
  assert.equal(parseViewState('?view=insights&isec=three-pm&ssec=changes').specialistSection, 'changes');
  assert.equal(parseViewState('?view=insights&isec=pf&ssec=bogus').specialistSection, undefined);
  assert.equal(serializeViewState({sport: 'basketball', view: 'insights', insightsSection: 'three-pm', specialistSection: 'changes'}), 'sport=basketball&view=insights&ssec=changes&isec=three-pm');
  assert.equal(serializeViewState({sport: 'basketball', view: 'insights', insightsSection: 'pf', specialistSection: 'projections'}), 'sport=basketball&view=insights&isec=pf', 'the default section is left out');
  assert.equal(serializeViewState({sport: 'basketball', view: 'insights', insightsSection: 'research', specialistSection: 'changes'}), 'sport=basketball&view=insights&isec=research', 'only specialists write it');
});

test('every specialist keeps its open section and its table choices through a reload', () => {
  for (const id of SPECIALISTS) {
    const section = `?${serializeViewState({sport: 'basketball', view: 'insights', insightsSection: id, specialistSection: 'changes'})}`;
    assert.deepEqual([parseViewState(section).insightsSection, parseViewState(section).specialistSection], [id, 'changes'], id);
    const specFilters = {filter: 'top', query: 'celtics', sort: 'p20', dir: 'asc'};
    const table = `?${serializeViewState({sport: 'basketball', view: 'insights', insightsSection: id, specFilters})}`;
    assert.deepEqual(parseViewState(table).specFilters, specFilters, id);
    assert.equal(serializeViewState(parseViewState(table), table), table.slice(1), `${id} gives the same link after a reload`);
  }
});

test('the player drawer id survives a round trip on any view and rejects odd values', () => {
  assert.equal(parseViewState('?sport=basketball&view=players&drawer=abc-123').drawerPlayer, 'abc-123');
  assert.equal(parseViewState('?drawer=bad%20id').drawerPlayer, undefined);
  assert.equal(serializeViewState({sport: 'basketball', view: 'players', drawerPlayer: 'abc-123'}), 'sport=basketball&view=players&drawer=abc-123');
  assert.equal(serializeViewState({sport: 'basketball', view: 'today', drawerPlayer: null}), 'sport=basketball&view=today');
});
