'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {openDb} = require('../server/db');
const {memoByDbVersion} = require('../server/read-cache');

test('reuses a computed read until this connection writes', () => {
  const db = openDb(':memory:');
  let computed = 0;
  const read = () => memoByDbVersion(db, 'evaluation|2026/27', () => ++computed);
  assert.equal(read(), 1);
  assert.equal(read(), 1, 'second read is served from the cache');
  db.prepare("INSERT INTO meta (key, value) VALUES ('probe', '1')").run();
  assert.equal(read(), 2, 'a write on the same connection invalidates the cache');
  db.close();
});

test('a commit from another connection invalidates the cached read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-read-cache-'));
  const file = path.join(dir, 'app.db');
  const server = openDb(file);
  const importer = new DatabaseSync(file);
  let computed = 0;
  const read = () => memoByDbVersion(server, 'dataset|basketball', () => ++computed);
  assert.equal(read(), 1);
  assert.equal(read(), 1);
  importer.prepare("INSERT INTO meta (key, value) VALUES ('daily-import', 'done')").run();
  assert.equal(read(), 2, 'the daily import process committing must invalidate the server cache');
  importer.close();
  server.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('keys are independent and the cache stays bounded', () => {
  const db = openDb(':memory:');
  for (let i = 0; i < 100; i++) memoByDbVersion(db, `key-${i}`, () => i);
  let recomputed = false;
  memoByDbVersion(db, 'key-0', () => { recomputed = true; return 0; });
  assert.equal(recomputed, true, 'old keys are evicted once the cache is full');
  assert.equal(memoByDbVersion(db, 'key-99', () => -1), 99, 'recent keys stay cached');
  db.close();
});

test('a payload with an age limit is recomputed once it expires', t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2026-12-22T10:00:00.000Z')});
  const db = openDb(':memory:');
  let computed = 0;
  const read = () => memoByDbVersion(db, 'player-props', () => ++computed, {maxAgeMs: 60_000});
  assert.equal(read(), 1);
  t.mock.timers.tick(59_000);
  assert.equal(read(), 1);
  t.mock.timers.tick(1_000);
  assert.equal(read(), 2, 'a cutoff that defaults to now must move on');
  db.close();
});

test('a value read inside a transaction is not kept after a rollback', {skip: new DatabaseSync(':memory:').isTransaction === undefined}, () => {
  const db = openDb(':memory:');
  const read = () => memoByDbVersion(db, 'probe', () => db.prepare("SELECT COUNT(*) AS n FROM meta WHERE key = 'probe'").get().n);
  db.exec('BEGIN');
  db.prepare("INSERT INTO meta (key, value) VALUES ('probe', '1')").run();
  assert.equal(read(), 1);
  db.exec('ROLLBACK');
  assert.equal(read(), 0);
  db.close();
});
