'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {ensureCompetition, ensureSeason, resolve, mapSourceId, mapTeamAlias, createTeam} = require('../server/football-entities');
const {stageSourceMatch, attachSourceMatch, seasonMatchCounts} = require('../server/football-match-linking');
const {linkSourceTeams} = require('../server/football-team-linking');
const {shiftDate} = require('../server/football-normalize');

const NOW = '2026-11-28T12:00:00.000Z';
const TEAMS = Array.from({length: 20}, (_, index) => index);

function doubleRoundRobin(teams) {
  const list = [...teams];
  const rounds = [];
  for (let round = 0; round < list.length - 1; round += 1) {
    const pairs = [];
    for (let i = 0; i < list.length / 2; i += 1) {
      const a = list[i];
      const b = list[list.length - 1 - i];
      pairs.push(round % 2 === 0 ? [a, b] : [b, a]);
    }
    rounds.push(pairs);
    list.splice(1, 0, list.pop());
  }
  return [...rounds, ...rounds.map(pairs => pairs.map(([home, away]) => [away, home]))];
}

const SCHEDULE = doubleRoundRobin(TEAMS).flatMap((pairs, round) => pairs.map(([home, away], slot) => ({
  round, slot, home, away,
  date: shiftDate('2023-08-12', round * 7 + (slot < 5 ? 0 : 1)),
})));

const fbrefName = team => `Team ${String(team).padStart(2, '0')}`;

function importSeason(db, {source, seasonId, fixtures, name, dateShift = () => 0}) {
  for (const fixture of fixtures) {
    stageSourceMatch(db, {
      source, sourceMatchId: `${source}-${fixture.round}-${fixture.slot}`, seasonId, seasonLabel: '2023/24',
      matchDate: shiftDate(fixture.date, dateShift(fixture)),
      homeSourceTeamId: `${source}-${fixture.home}`, awaySourceTeamId: `${source}-${fixture.away}`,
      homeName: name(fixture.home), awayName: name(fixture.away), status: 'finished',
    });
  }
  const result = linkSourceTeams(db, {source, seasonId, country: 'England', now: NOW});
  const held = [];
  for (const fixture of fixtures) {
    const attached = attachSourceMatch(db, {source, sourceMatchId: `${source}-${fixture.round}-${fixture.slot}`});
    if (attached.held) held.push(fixture);
  }
  return {...result, held};
}

function setup() {
  const db = openDb(':memory:');
  const competition = ensureCompetition(db, 'Premier League');
  const seasonId = ensureSeason(db, {competitionId: competition.id, label: '2023/24', format: 'split'});
  importSeason(db, {source: 'fbref', seasonId, fixtures: SCHEDULE, name: fbrefName});
  return {db, seasonId};
}

test('a full season links 20 of 20 teams correctly when names differ and fixtures share days', () => {
  const {db, seasonId} = setup();
  const flashName = team => (team % 2 === 0 ? fbrefName(team) : `Club ${String(team).padStart(2, '0')} Alt`);
  const result = importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: flashName,
    dateShift: fixture => (fixture.slot === 9 ? 1 : 0)});
  assert.equal(result.review.length, 0, JSON.stringify(result.review));
  for (const team of TEAMS) {
    assert.equal(resolve(db, 'flashscore', 'team', `flashscore-${team}`), resolve(db, 'fbref', 'team', `fbref-${team}`), `team ${team}`);
  }
  assert.equal(result.held.length, 0);
  const counts = seasonMatchCounts(db, seasonId);
  assert.equal(counts.entityMatches, 380);
  assert.deepEqual(counts.bySource.flashscore, {total: 380, attached: 380, held: 0});
  db.close();
});

test('a single-team source links its focal club by support and its opponents by name, with no duplicate matches', () => {
  const {db, seasonId} = setup();
  const focal = SCHEDULE.filter(fixture => fixture.home === 4 || fixture.away === 4);
  const result = importSeason(db, {source: 'statsbomb', seasonId, fixtures: focal,
    name: team => (team === 4 ? 'Focal Club' : fbrefName(team))});
  assert.equal(resolve(db, 'statsbomb', 'team', 'statsbomb-4'), resolve(db, 'fbref', 'team', 'fbref-4'));
  assert.equal(result.linked.find(entry => entry.sourceTeamId === 'statsbomb-4').confidence, 'anchored');
  assert.equal(result.held.length, 0);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});

test('an opponent that neither support nor name can link goes to review and its matches are held', () => {
  const {db, seasonId} = setup();
  const focal = SCHEDULE.filter(fixture => fixture.home === 4 || fixture.away === 4);
  const result = importSeason(db, {source: 'statsbomb', seasonId, fixtures: focal,
    name: team => (team === 7 ? 'Mystery Athletic' : fbrefName(team))});
  assert.deepEqual(result.review.map(entry => entry.sourceTeamId), ['statsbomb-7']);
  assert.equal(result.held.length, 2);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});

test('with no name seeds at all, nothing is linked wrongly: unlinked teams go to review', () => {
  const {db, seasonId} = setup();
  const result = importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: team => `Renamed ${team}`});
  for (const entry of result.linked) {
    const team = Number(entry.sourceTeamId.split('-')[1]);
    assert.equal(entry.entityId, resolve(db, 'fbref', 'team', `fbref-${team}`), `wrong link for ${entry.sourceTeamId}`);
  }
  assert.equal(result.linked.length + result.review.length, 20);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});

test('a season no other source covers links known clubs by name and creates the rest', () => {
  const {db} = setup();
  const competition = ensureCompetition(db, 'Premier League');
  const nextSeason = ensureSeason(db, {competitionId: competition.id, label: '2024/25', format: 'split'});
  const fixtures = [{round: 0, slot: 0, home: 2, away: 99, date: '2024-08-17'}];
  const result = importSeason(db, {source: 'flashscore', seasonId: nextSeason, fixtures,
    name: team => (team === 99 ? 'Brand New FC' : fbrefName(team))});
  assert.equal(resolve(db, 'flashscore', 'team', 'flashscore-2'), resolve(db, 'fbref', 'team', 'fbref-2'));
  assert.equal(result.linked.find(entry => entry.sourceTeamId === 'flashscore-2').confidence, 'name');
  assert.equal(result.linked.find(entry => entry.sourceTeamId === 'flashscore-99').confidence, 'exact');
  assert.equal(result.review.length, 0);
  db.close();
});

test('a countryless competition requires a scoped alias before cross-competition name linking', () => {
  const db = openDb(':memory:');
  const premier = ensureCompetition(db, 'Premier League');
  const champions = ensureCompetition(db, 'UEFA Champions League');
  const domesticSeason = ensureSeason(db, {competitionId: premier.id, label: '2023/24', format: 'split'});
  const europeanSeason = ensureSeason(db, {competitionId: champions.id, label: '2023/24', format: 'split'});
  const united = createTeam(db, {name: 'United'});
  const opponent = createTeam(db, {name: 'Opponent'});
  mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: 'fb-united', entityId: united, confidence: 'exact', now: NOW});
  mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: 'fb-opponent', entityId: opponent, confidence: 'exact', now: NOW});
  stageSourceMatch(db, {source: 'fbref', sourceMatchId: 'domestic-1', seasonId: domesticSeason, seasonLabel: '2023/24', matchDate: '2023-08-12',
    homeSourceTeamId: 'fb-united', awaySourceTeamId: 'fb-opponent', homeName: 'United', awayName: 'Opponent', status: 'finished'});
  attachSourceMatch(db, {source: 'fbref', sourceMatchId: 'domestic-1'});
  stageSourceMatch(db, {source: 'flashscore', sourceMatchId: 'euro-1', seasonId: europeanSeason, seasonLabel: '2023/24', matchDate: '2023-08-12',
    homeSourceTeamId: 'fs-united', awaySourceTeamId: 'fs-other', homeName: 'United', awayName: 'Other', status: 'finished'});
  const result = linkSourceTeams(db, {source: 'flashscore', seasonId: europeanSeason, country: null, now: NOW});
  assert.ok(result.review.some(entry => entry.sourceTeamId === 'fs-united'));
  mapTeamAlias(db, {competitionId: champions.id, source: 'flashscore', sourceTeamId: 'fs-united', entityTeamId: united, confidence: 'manual', now: NOW});
  const linked = linkSourceTeams(db, {source: 'flashscore', seasonId: europeanSeason, country: null, now: NOW});
  assert.equal(resolve(db, 'flashscore', 'team', 'fs-united'), united);
  assert.ok(linked.linked.some(entry => entry.sourceTeamId === 'fs-united'));
  db.close();
});

test('an explicitly enabled exact countryless link records a scoped alias', () => {
  const db = openDb(':memory:');
  const premier = ensureCompetition(db, 'Premier League');
  const champions = ensureCompetition(db, 'UEFA Champions League');
  const domesticSeason = ensureSeason(db, {competitionId: premier.id, label: '2023/24', format: 'split'});
  const europeanSeason = ensureSeason(db, {competitionId: champions.id, label: '2023/24', format: 'split'});
  const united = createTeam(db, {name: 'United'});
  const opponent = createTeam(db, {name: 'Opponent'});
  mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: 'fb-united', entityId: united, confidence: 'exact', now: NOW});
  mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: 'fb-opponent', entityId: opponent, confidence: 'exact', now: NOW});
  stageSourceMatch(db, {source: 'fbref', sourceMatchId: 'domestic-2', seasonId: domesticSeason, seasonLabel: '2023/24', matchDate: '2023-08-12',
    homeSourceTeamId: 'fb-united', awaySourceTeamId: 'fb-opponent', homeName: 'United', awayName: 'Opponent', status: 'finished'});
  attachSourceMatch(db, {source: 'fbref', sourceMatchId: 'domestic-2'});
  stageSourceMatch(db, {source: 'fbref', sourceMatchId: 'euro-2', seasonId: europeanSeason, seasonLabel: '2023/24', matchDate: '2023-09-19',
    homeSourceTeamId: 'fb-euro-united', awaySourceTeamId: 'fb-euro-new', homeName: 'United', awayName: 'New Club', status: 'finished'});
  const result = linkSourceTeams(db, {source: 'fbref', seasonId: europeanSeason, country: null, now: NOW,
    allowExactCountrylessAliases: true});
  assert.equal(resolve(db, 'fbref', 'team', 'fb-euro-united'), united);
  assert.ok(result.linked.some(entry => entry.sourceTeamId === 'fb-euro-united' && entry.confidence === 'name'));
  assert.equal(db.prepare("SELECT entity_team_id FROM football_team_aliases WHERE competition_id = ? AND source = 'fbref' AND source_team_id = 'fb-euro-united'").get(champions.id).entity_team_id, united);
  db.close();
});

test('trusted source imports can reconcile guarded legal-name prefixes', () => {
  const db = openDb(':memory:');
  const competition = ensureCompetition(db, 'La Liga');
  const seasonId = ensureSeason(db, {competitionId: competition.id, label: '2020/21', format: 'split'});
  const alaves = createTeam(db, {name: 'Alaves', country: 'Spain'});
  stageSourceMatch(db, {source: 'statsbomb', sourceMatchId: 'prefix-1', seasonId, seasonLabel: '2020/21', matchDate: '2020-10-31',
    homeSourceTeamId: 'sb-alaves', awaySourceTeamId: 'sb-new', homeName: 'Deportivo Alavés', awayName: 'New Club', status: 'finished'});
  const result = linkSourceTeams(db, {source: 'statsbomb', seasonId, country: 'Spain', now: NOW, allowExactCountrylessAliases: true});
  assert.equal(resolve(db, 'statsbomb', 'team', 'sb-alaves'), alaves);
  assert.equal(result.review.length, 0);
  db.close();
});

test('re-running a season is idempotent', () => {
  const {db, seasonId} = setup();
  const flashName = team => (team % 2 === 0 ? fbrefName(team) : `Club ${team}`);
  importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: flashName});
  const before = db.prepare('SELECT COUNT(*) AS n FROM football_teams').get().n;
  const again = importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: flashName});
  assert.equal(again.linked.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_teams').get().n, before);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});
