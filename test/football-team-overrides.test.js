'use strict';

// Reviewed team link decisions: a club that exists under another source's name must not be created twice when a new
// competition is first imported.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-import');
const {loadTeamLinkOverrides, DEFAULT_FILE} = require('../server/football-team-overrides');
const {resolve} = require('../server/football-entities');

const NOW = () => '2026-12-18T12:00:00.000Z';
const OVERRIDE = {source: 'flashscore', sourceTeamId: 'fs-wb', sameAs: {source: 'fbref', sourceTeamId: 'fb-wba'}};

const match = (id, home, away, date) => ({
  sourceMatchId: id, date, kickoffTime: `${date}T15:00:00.000Z`, status: 'finished',
  home: {sourceTeamId: home[0], name: home[1], score: 1}, away: {sourceTeamId: away[0], name: away[1], score: 0}, lines: [],
});

// West Bromwich Albion exists from an earlier Premier League season supplied by FBref.
function databaseWithWestBromwich() {
  const db = openDb(':memory:');
  importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2020/21',
    matches: [match('fbm-1', ['fb-wba', 'West Bromwich Albion'], ['fb-oth', 'Fulham'], '2020-12-12')]}, {now: NOW});
  return db;
}

const championship = (teamId = 'fs-wb') => ({source: 'flashscore', competition: 'EFL Championship', seasonLabel: '2026/27',
  matches: [match('fsm-1', [teamId, 'West Brom'], ['fs-derby', 'Derby'], '2026-12-05')]});
const teamCount = db => db.prepare('SELECT COUNT(*) AS n FROM football_teams').get().n;

test('without a reviewed override, the same club is created a second time', () => {
  const db = databaseWithWestBromwich();
  const before = teamCount(db);
  importSourceSeason(db, championship(), {now: NOW, persistedTeamOverrides: []});
  assert.equal(teamCount(db), before + 2, 'West Brom and Derby are both new');
  assert.notEqual(resolve(db, 'flashscore', 'team', 'fs-wb'), resolve(db, 'fbref', 'team', 'fb-wba'));
  db.close();
});

test('a persisted override links the source team to the existing club', () => {
  const db = databaseWithWestBromwich();
  const before = teamCount(db);
  const result = importSourceSeason(db, championship(), {now: NOW, persistedTeamOverrides: [OVERRIDE]});
  assert.equal(teamCount(db), before + 1, 'only Derby is new');
  assert.equal(resolve(db, 'flashscore', 'team', 'fs-wb'), resolve(db, 'fbref', 'team', 'fb-wba'));
  assert.deepEqual(result.skippedTeamOverrides, []);
  const home = db.prepare('SELECT home_team_id AS h FROM football_matches WHERE match_date = ?').get('2026-12-05').h;
  assert.equal(home, resolve(db, 'fbref', 'team', 'fb-wba'));
  db.close();
});

test('an override whose target club is not in this database is skipped and reported, and the import still works', () => {
  const db = openDb(':memory:');
  const result = importSourceSeason(db, championship(), {now: NOW, persistedTeamOverrides: [OVERRIDE]});
  assert.deepEqual(result.skippedTeamOverrides, [{sourceTeamId: 'fs-wb', reason: 'target-not-linked'}]);
  assert.equal(result.matchesWritten, 1);
  db.close();
});

test('an override is not applied once the source team is already linked to a different club', () => {
  const db = databaseWithWestBromwich();
  importSourceSeason(db, championship(), {now: NOW, persistedTeamOverrides: []});
  const existing = resolve(db, 'flashscore', 'team', 'fs-wb');
  const result = importSourceSeason(db, championship(), {now: NOW, persistedTeamOverrides: [OVERRIDE]});
  assert.deepEqual(result.skippedTeamOverrides, [{sourceTeamId: 'fs-wb', reason: 'already-linked-to-another-team'}]);
  assert.equal(resolve(db, 'flashscore', 'team', 'fs-wb'), existing, 'matches already written are not orphaned');
  db.close();
});

test('an override for a team that is not in the import is ignored', () => {
  const db = databaseWithWestBromwich();
  importSourceSeason(db, {source: 'flashscore', competition: 'EFL Championship', seasonLabel: '2026/27',
    matches: [match('fsm-9', ['fs-a', 'Millwall'], ['fs-b', 'Derby'], '2026-12-06')]}, {now: NOW, persistedTeamOverrides: [OVERRIDE]});
  assert.equal(resolve(db, 'flashscore', 'team', 'fs-wb'), null);
  db.close();
});

test('the override file loads, validates, and tolerates being absent', () => {
  const shipped = loadTeamLinkOverrides();
  assert.ok(shipped.some(item => item.sourceTeamId === 'flashscore-football-team-CCBWpzjj' && item.sameAs.sourceTeamId === '60c6b05f'));
  assert.ok(fs.existsSync(DEFAULT_FILE));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overrides-'));
  const write = (name, body) => { const file = path.join(dir, name); fs.writeFileSync(file, body); return file; };
  assert.deepEqual(loadTeamLinkOverrides({file: path.join(dir, 'missing.json')}), []);
  assert.throws(() => loadTeamLinkOverrides({file: write('bad.json', '{not json')}), /not valid JSON/);
  assert.throws(() => loadTeamLinkOverrides({file: write('object.json', '{}')}), /must contain an array/);
  assert.throws(() => loadTeamLinkOverrides({file: write('partial.json', '[{"source": "flashscore"}]')}), /needs source and sourceTeamId/);
  assert.throws(() => loadTeamLinkOverrides({file: write('self.json', JSON.stringify([{source: 'a', sourceTeamId: 'x', sameAs: {source: 'a', sourceTeamId: 'x'}}]))}), /itself/);
  fs.rmSync(dir, {recursive: true, force: true});
});
