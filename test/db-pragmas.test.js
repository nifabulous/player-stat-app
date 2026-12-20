'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');

test('openDb configures memory temp_store, 64MB page cache, and bounded WAL autocheckpoint for file DBs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-db-pragma-'));
  const file = path.join(dir, 'test.db');
  const db = openDb(file);
  try {
    assert.equal(db.prepare('PRAGMA temp_store;').get().temp_store, 2);
    assert.equal(db.prepare('PRAGMA cache_size;').get().cache_size, -64000);
    assert.equal(db.prepare('PRAGMA wal_autocheckpoint;').get().wal_autocheckpoint, 1000);
    assert.equal(db.prepare('PRAGMA journal_mode;').get().journal_mode, 'wal');
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
