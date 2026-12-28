'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {openDb} = require('../server/db');
const {main, parseArgs} = require('../scripts/prune-injury-copies');

function seed(file) {
  const db = openDb(file);
  db.exec(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p', 'basketball', 'Player', '2026-12-01T00:00:00.000Z');`);
  const run = db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
    VALUES (?, ?, '1', 'basketball', '2026/27', '{}', ?, 'completed', '2026-12-18T00:00:00.000Z')`);
  run.run('research', 'nba-research', 'a');
  run.run('minutes', 'playing-minutes', 'b');
  const evidence = db.prepare(`INSERT INTO agent_evidence (id, agent_run_id, player_id, source_type, observed_at, content_hash, evidence_json, created_at)
    VALUES (?, ?, 'p', 'espn-injuries', ?, ?, '{}', '2026-12-18T00:00:00.000Z')`);
  for (const [id, runId, observedAt] of [
    ['latest', 'research', '2026-12-17T23:00:00.000Z'], ['cited', 'research', '2026-12-17T22:00:00.000Z'],
    ['copied', 'research', '2026-12-17T21:00:00.000Z'], ['other-new', 'minutes', '2026-12-17T23:00:00.000Z'],
    ['other-old', 'minutes', '2026-12-17T21:00:00.000Z'],
  ]) evidence.run(id, runId, observedAt, id);
  db.prepare(`INSERT INTO agent_findings (id, agent_run_id, finding_type, severity, summary, evidence_ids_json, status, fingerprint, created_at, updated_at)
    VALUES ('f', 'research', 'PLAYER_OUT', 'high', 'Player is out', '["cited"]', 'open', 'f', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z')`).run();
  db.close();
}

const ids = file => {
  const db = openDb(file, {migrate: false});
  try { return db.prepare('SELECT id FROM agent_evidence ORDER BY id').all().map(row => row.id); } finally { db.close(); }
};

test('only copied injury history goes: latest, cited and other agents stay, and a dry run changes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-copies-'));
  const file = path.join(dir, 'app.db');
  seed(file);
  const write = process.stdout.write;
  process.stdout.write = () => true;
  let dry;
  let applied;
  try {
    dry = main(['--db', file]);
    assert.equal(ids(file).length, 5);
    applied = main(['--db', file, '--apply']);
  } finally { process.stdout.write = write; }
  assert.equal(dry.evidence.removable, 1);
  assert.equal(dry.evidence.removed, 0);
  assert.equal(applied.evidence.removed, 1);
  assert.deepEqual(ids(file), ['cited', 'latest', 'other-new', 'other-old']);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('a database path is required, so the script never picks one by itself', () => {
  assert.throws(() => parseArgs(['--apply']), /--db is required/);
  assert.throws(() => parseArgs(['--db', 'x', '--force']), /unknown option/);
});
