'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {dbVersion} = require('../server/read-cache');
const {ensureCompetitionRegistry, handleCompetitionRequest} = require('../server/competition-route');
const {listCompetitionCatalog, syncCompetitionRegistry, upsertCompetitionHealth} = require('../server/platform/competition-store');

test('competition store syncs registry and carries readiness health', () => {
  const db = openDb(':memory:');
  assert.equal(syncCompetitionRegistry(db).competitions > 0, true);
  const nba = listCompetitionCatalog(db, {sport: 'basketball'}).find(item => item.key === 'nba');
  assert.equal(nba.active, true);
  db.prepare("UPDATE competition_sources SET config_json = '{\"apiKeyEnv\":\"PSL_TEST_KEY\"}' WHERE competition_id = ? AND provider = 'stake-sportsbook'").run(nba.id);
  syncCompetitionRegistry(db);
  assert.equal(db.prepare("SELECT config_json AS config FROM competition_sources WHERE competition_id = ? AND provider = 'stake-sportsbook'").get(nba.id).config, '{"apiKeyEnv":"PSL_TEST_KEY"}');
  upsertCompetitionHealth(db, {competitionId: nba.id, season: '2026/27', status: 'partial', coverage: {fixtures: 12}});
  const health = listCompetitionCatalog(db, {sport: 'basketball', season: '2026/27'}).find(item => item.id === nba.id).health;
  assert.equal(health.status, 'partial');
  assert.deepEqual(health.coverage, {fixtures: 12});
  assert.equal(typeof health.checkedAt, 'string');
  upsertCompetitionHealth(db, {competitionId: nba.id, season: '2025/26', status: 'ready', coverage: {fixtures: 40}, checkedAt: '2026-12-19T00:00:00Z'});
  assert.equal(listCompetitionCatalog(db, {sport: 'basketball'}).filter(item => item.id === nba.id).length, 1);
  db.close();
});

test('reading competitions after startup writes nothing, so page loads keep the cached payloads', () => {
  const db = openDb(':memory:');
  const get = () => {
    let reply;
    handleCompetitionRequest(db, new URL('http://localhost/api/competitions?sport=basketball'), (status, body) => { reply = {status, body}; });
    return reply;
  };
  ensureCompetitionRegistry(db);
  const version = dbVersion(db);
  const first = get();
  assert.equal(first.status, 200);
  assert.ok(first.body.competitions.some(item => item.key === 'nba'));
  assert.deepEqual(get(), first);
  assert.equal(dbVersion(db), version, 'a read must not change the database');
  db.close();
});
