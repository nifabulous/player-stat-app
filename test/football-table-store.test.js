'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, replaceHistoricalDataset, listHistoricalDatasets, readHistoricalDataset} = require('../server/db');
const linking = require('../server/football-linking');
const {readFootballSeason, listFootballMatchDatasets: listCanonicalMatchDatasets} = require('../server/football-table-store');
const {canonicalFlashscoreInput} = require('../server/football-source-adapters');

const NOW = () => '2026-11-28T12:00:00.000Z';

function importSeason(db, {withLines = true} = {}) {
  return linking.importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches: [
      {sourceMatchId: 'fs-1', date: '2026-08-15', status: 'finished',
        home: {sourceTeamId: 'ars', name: 'Arsenal', score: 2},
        away: {sourceTeamId: 'che', name: 'Chelsea', score: 1},
        lines: withLines ? [{sourcePlayerId: 'p-1', sourceTeamId: 'ars', name: 'Captain A', minutes: 90, stats: {goals: 1, shots: 2}}] : []},
      {sourceMatchId: 'fs-2', date: '2026-08-22', status: 'scheduled',
        home: {sourceTeamId: 'che', name: 'Chelsea'}, away: {sourceTeamId: 'ars', name: 'Arsenal'}, lines: []},
    ],
  }, {now: NOW});
}

test('canonical football readers expose match totals and omit match bodies by default', () => {
  const db = openDb(':memory:');
  const imported = importSeason(db);
  const listing = listCanonicalMatchDatasets(db);
  assert.deepEqual(listing.map(row => row.matchCount), [2]);
  assert.equal(listing[0].id, imported.seasonId);
  assert.equal(listing[0].source, 'flashscore');

  const snapshot = readFootballSeason(db, imported.seasonId);
  assert.equal(snapshot.data.matches, undefined);
  assert.equal(snapshot.data.history.matches, 1, 'history matches count only line-bearing matches');
  assert.equal(snapshot.data.history.players, 1);

  const withMatches = readFootballSeason(db, imported.seasonId, {withMatches: true});
  assert.equal(withMatches.data.matches.length, 2);
  assert.deepEqual(withMatches.data.matches.find(match => match.id !== withMatches.data.matches[0].id)?.score, undefined);
  db.close();
});

test('football seasons without player lines use the explicit compatibility source label', () => {
  const db = openDb(':memory:');
  const imported = importSeason(db, {withLines: false});
  const snapshot = readFootballSeason(db, imported.seasonId);
  assert.equal(snapshot.source, 'flashscore-football');
  assert.equal(listCanonicalMatchDatasets(db)[0].source, 'flashscore-football');
  db.close();
});

test('passed legacy football blobs redirect to canonical seasons and disappear from listings', () => {
  const db = openDb(':memory:');
  const imported = importSeason(db);
  const old = replaceHistoricalDataset(db, {
    sport: 'football', source: 'flashscore-football', competition: 'Premier League', season: '2026/27',
    importedAt: '2026-11-27T12:00:00.000Z',
    data: {history: {players: 1, matches: 1}, dataset: {sport: 'football', source: 'flashscore-football', season: '2026/27', teams: [], players: [], splits: []}},
  });
  db.prepare(`INSERT INTO football_blob_migrations (blob_id, season_id, replaced_by, parity_status, checked_at)
    VALUES (?, ?, 'migration', 'passed', ?)`).run(old.id, imported.seasonId, NOW());
  assert.equal(readHistoricalDataset(db, old.id).id, imported.seasonId);
  assert.equal(listHistoricalDatasets(db, 'football').some(row => row.id === old.id), false);
  assert.equal(listHistoricalDatasets(db, 'football').some(row => row.id === imported.seasonId), true);
  db.close();
});

test('the Flashscore adapter preserves ratings and keeps xG-on-target-faced separate', () => {
  const [match] = canonicalFlashscoreInput({sport: 'football', competition: 'Premier League', season: '2026/27',
    teams: [{id: 'home', name: 'Home'}, {id: 'away', name: 'Away'}], matches: [{id: 'm1', date: '2026-08-15', status: 'finished',
      teams: ['home', 'away'], score: {home: 1, away: 0}, lines: [{playerId: 'p1', teamId: 'home', name: 'Player', pos: 'FW', rating: 7.4,
        counts: {min: 90, xgT: 8, sotf: 1.2}}]}]}).matches;
  assert.deepEqual(match.lines[0].stats, {
    goals: null, own_goals: null, assists: null, shots: null, shots_on_target: null, shots_outside_box: null,
    key_passes: null, passes: null, passes_completed: null, tackles: null, interceptions: null,
    aerials_attempted: null, aerials_won: null, fouls: null, offsides: null, yellow_cards: null, red_cards: null,
    xg: 0.8, xa: null, shots_on_target_faced: null, xgot_faced: 1.2, saves: null, rating: 7.4,
  });
});
