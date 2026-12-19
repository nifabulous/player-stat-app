'use strict';
// Usage: node scripts/merge-football-duplicate-clubs.js [--apply] [--db data/app.db]
// Default is a dry run that opens the database read-only. --apply takes a full backup first.
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {backupDatabase} = require('../server/migrations');
const {planTeamMerges, applyTeamMergesAtomically} = require('../server/football-team-merge');
const {assertOutsideImportWindow} = require('./repair-football-integrity');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
}

function summary(plans) {
  return plans.map(plan => ({keep: plan.keep, drop: plan.drop, status: plan.status, twins: plan.twins,
    dropMatches: plan.dropRows?.matches, keepMatches: plan.keepRows?.matches, problems: plan.problems}));
}

function main(argv = process.argv.slice(2)) {
  const dbPath = argValue(argv, '--db') || path.join(__dirname, '..', 'data', 'app.db');
  if (!argv.includes('--apply')) {
    const readOnly = new DatabaseSync(dbPath, {readOnly: true});
    try { process.stdout.write(`${JSON.stringify({dryRun: true, plan: summary(planTeamMerges(readOnly))}, null, 2)}\n`); }
    finally { readOnly.close(); }
    return;
  }
  assertOutsideImportWindow();
  // A plain connection, not openDb: openDb applies pending migrations, and this merge must not change the schema.
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 30000;');
  try {
    const plan = planTeamMerges(db);
    if (plan.every(item => item.status === 'already-merged')) {
      process.stdout.write(`${JSON.stringify({status: 'already-applied', backup: null}, null, 2)}\n`);
      return;
    }
    const backup = backupDatabase(dbPath);
    // The backup can take minutes, so check the window again immediately before writing.
    assertOutsideImportWindow();
    const result = applyTeamMergesAtomically(db);
    process.stdout.write(`${JSON.stringify({status: 'applied', result, backup}, null, 2)}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Merge failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {main};
