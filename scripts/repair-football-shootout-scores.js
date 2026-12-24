'use strict';
// Usage: node scripts/repair-football-shootout-scores.js [--apply] [--db data/app.db]
// Flashscore imports before the shootout fix stored one extra goal for the winner of a penalty shootout. This corrects
// the rows listed in data/football-shootout-score-corrections.json. Default is a dry run that opens the database
// read-only. --apply takes a full backup first. A row is changed only while it still holds the listed score.
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {backupDatabase} = require('../server/migrations');
const {applySourceScoreCorrections} = require('../server/football-team-merge');
const {assertOutsideImportWindow} = require('./repair-football-integrity');
const CORRECTIONS = require('../data/football-shootout-score-corrections.json');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
}

function pending(db, corrections = CORRECTIONS) {
  const find = db.prepare(`SELECT 1 FROM football_source_matches
    WHERE source = ? AND source_match_id = ? AND home_score = ? AND away_score = ?`);
  return corrections.filter(item => find.get(item.source, item.sourceMatchId, ...item.from));
}

function applyAtomically(db, corrections = CORRECTIONS) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const applied = applySourceScoreCorrections(db, corrections);
    db.exec('COMMIT');
    return applied;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function main(argv = process.argv.slice(2)) {
  const dbPath = argValue(argv, '--db') || path.join(__dirname, '..', 'data', 'app.db');
  if (!argv.includes('--apply')) {
    const readOnly = new DatabaseSync(dbPath, {readOnly: true});
    try {
      const rows = pending(readOnly);
      process.stdout.write(`${JSON.stringify({dryRun: true, listed: CORRECTIONS.length, pending: rows.length, rows}, null, 2)}\n`);
    } finally { readOnly.close(); }
    return;
  }
  assertOutsideImportWindow();
  // A plain connection, not openDb: openDb applies pending migrations, and this repair must not change the schema.
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 30000;');
  try {
    if (!pending(db).length) {
      process.stdout.write(`${JSON.stringify({status: 'already-applied', backup: null}, null, 2)}\n`);
      return;
    }
    const backup = backupDatabase(dbPath);
    // The backup can take minutes, so check the window again immediately before writing.
    assertOutsideImportWindow();
    const applied = applyAtomically(db);
    process.stdout.write(`${JSON.stringify({status: 'applied', count: applied.length, backup}, null, 2)}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Repair failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {CORRECTIONS, pending, applyAtomically, main};
