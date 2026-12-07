'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, readSport} = require('../server/db');
const {promoteNbaBatch} = require('../server/promote-nba-batch');
const {startImportRun} = require('../server/canonical-store');
const {buildCanonicalSeasonDataset, rebuildCurrentBasketballDataset} = require('../server/rebuild-basketball-history');

function batch() {
  return {sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'fixture', fetchedAt: '2026-11-24T09:00:00.000Z', teams: [{providerTeamId: 't1', name: 'Home'}, {providerTeamId: 't2', name: 'Away'}], games: [{providerGameId: 'g1', scheduledAt: '2026-11-24T00:00:00.000Z', status: 'final', homeProviderTeamId: 't1', awayProviderTeamId: 't2', homeScore: 20, awayScore: 18, payload: {id: 'g1'}, playerLines: [{providerPlayerId: 'p1', providerName: 'Home Player', providerTeamId: 't1', rawPosition: null, minutes: 30, points: 20, counts: {gp: 1, min: 30, fga: 10, fgm: 7, tpa: 3, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 4, stl: 1, blk: 0, tov: 2}}, {providerPlayerId: 'p2', providerName: 'Away Player', providerTeamId: 't2', rawPosition: 'C', minutes: 30, points: 18, counts: {gp: 1, min: 30, fga: 10, fgm: 6, tpa: 2, tpm: 1, fta: 5, ftm: 4, reb: 6, ast: 3, stl: 0, blk: 1, tov: 2}}]}]};
}

test('rebuilds the legacy basketball read model from canonical lines', () => {
  const db = openDb(':memory:');
  const run = startImportRun(db, {season: '2026/27', requestedSource: 'fixture', selectedSource: 'fixture'});
  promoteNbaBatch(db, batch(), {importRunId: run.id});
  const canonical = buildCanonicalSeasonDataset(db, {season: '2026/27', now: '2026-11-24T10:00:00.000Z'});
  assert.equal(canonical.players.some(player => player.pos === 'UN'), true);
  const result = rebuildCurrentBasketballDataset(db, {season: '2026/27', now: '2026-11-24T10:00:00.000Z'});
  assert.equal(result.players, 2);
  const live = readSport(db, 'basketball');
  assert.equal(live.players.find(player => player.name === 'Home Player').pos, 'UN');
  db.close();
});

test('the read model shows the preferred public name, not the identity name', () => {
  const db = openDb(':memory:');
  const run = startImportRun(db, {season: '2026/27', requestedSource: 'fixture', selectedSource: 'fixture'});
  promoteNbaBatch(db, batch(), {importRunId: run.id});
  db.prepare("UPDATE canonical_players SET preferred_name = 'Home P. Public' WHERE display_name = 'Home Player'").run();
  rebuildCurrentBasketballDataset(db, {season: '2026/27', now: '2026-11-24T10:00:00.000Z'});
  const names = readSport(db, 'basketball').players.map(player => player.name).sort();
  assert.deepEqual(names, ['Away Player', 'Home P. Public']);
  assert.equal(db.prepare("SELECT display_name FROM canonical_players WHERE preferred_name = 'Home P. Public'").get().display_name, 'Home Player');
  db.close();
});

test('every query that shows a player name prefers the public name', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const offenders = [];
  for (const name of ['research-queries.js', 'prediction-queries.js', 'prediction-evaluation.js', 'prediction-generation.js', 'prediction-training.js', 'rebuild-basketball-history.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server', name), 'utf8');
    source.split('\n').forEach((line, index) => {
      if (/\b\w+\.display_name AS (name|playerName)\b/.test(line) || /SELECT id, display_name AS name/.test(line)) offenders.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('a rebuild refreshes public names from ESPN aliases first', () => {
  const {putPlayerAlias} = require('../server/canonical-store');
  const db = openDb(':memory:');
  const run = startImportRun(db, {season: '2026/27', requestedSource: 'fixture', selectedSource: 'fixture'});
  promoteNbaBatch(db, batch(), {importRunId: run.id});
  const id = db.prepare("SELECT id FROM canonical_players WHERE display_name = 'Home Player'").get().id;
  putPlayerAlias(db, {provider: 'espn-schedule', providerPlayerId: '77', season: '2026/27', canonicalPlayerId: id, providerName: 'H.P. Espn', canonicalTeamId: null, resolution: 'reviewed', confidence: 1});
  rebuildCurrentBasketballDataset(db, {season: '2026/27', now: '2026-11-24T10:00:00.000Z'});
  assert.ok(readSport(db, 'basketball').players.some(player => player.name === 'H.P. Espn'));
  db.close();
});

test('a did-not-play line adds no game played and does not blank season shooting stats', () => {
  const db = openDb(':memory:');
  const run = startImportRun(db, {season: '2026/27', requestedSource: 'fixture', selectedSource: 'fixture'});
  promoteNbaBatch(db, batch(), {importRunId: run.id});
  const playerId = db.prepare("SELECT id FROM canonical_players WHERE display_name = 'Home Player'").get().id;
  const teamId = db.prepare('SELECT team_id FROM player_game_lines WHERE player_id = ?').get(playerId).team_id;
  const away = db.prepare("SELECT away_team_id AS id FROM games LIMIT 1").get().id;
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES ('g-dnp', 'basketball', 'NBA', '2026/27', '2026-11-26T00:00:00.000Z', 'final', ?, ?, 100, 90, 'espn-schedule', '2026-11-26T06:00:00.000Z')`).run(teamId, away);
  // ESPN's shape for a DNP before the fix: gp 1 and null shooting counts.
  db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status, not_played_reason)
    VALUES ('g-dnp', ?, ?, 'espn-schedule', 0, NULL, 0, 0, ?, NULL, NULL, '2026-11-26T06:00:00.000Z', 0, 'did-not-play', 'LOW BACK MUSCLE SPASMS')`)
    .run(playerId, teamId, JSON.stringify({gp: 1, min: 0, fga: null, fgm: null, tpa: null, tpm: null, fta: null, ftm: null, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0}));
  rebuildCurrentBasketballDataset(db, {season: '2026/27', now: '2026-11-26T10:00:00.000Z'});
  const {toDataset} = require('../server/dataset');
  const player = toDataset(readSport(db, 'basketball')).players.find(row => row.id === playerId);
  assert.equal(player.counts.gp, 1, 'one game played, not two');
  assert.equal(player.counts.fga, 10, 'shooting totals survive the DNP');
  db.close();
});
