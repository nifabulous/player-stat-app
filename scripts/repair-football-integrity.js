'use strict';
// Usage: node scripts/repair-football-integrity.js [--apply] [--db data/app.db]
// Default is a dry run that opens the database read-only. --apply takes a full backup first.
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {openDb} = require('../server/db');
const {backupDatabase} = require('../server/migrations');
const {planFootballIntegrityRepairs, applyFootballIntegrityRepairs} = require('../server/football-integrity-repair');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
}

function main(argv = process.argv.slice(2)) {
  const dbPath = argValue(argv, '--db') || path.join(__dirname, '..', 'data', 'app.db');
  if (!argv.includes('--apply')) {
    const readOnly = new DatabaseSync(dbPath, {readOnly: true});
    try { process.stdout.write(`${JSON.stringify({dryRun: true, plan: planFootballIntegrityRepairs(readOnly)}, null, 2)}\n`); }
    finally { readOnly.close(); }
    return;
  }
  const hour = Number(new Date().toLocaleString('en-GB', {timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false}));
  if (hour === 7 || hour === 8) throw new Error('refusing to run during the 07:30 to 08:30 WAT daily import window');
  const db = openDb(dbPath);
  try {
    const plan = planFootballIntegrityRepairs(db);
    if (plan.prefixedSourceMatches === 0 && plan.nonIsoKickoffMatches === 0) {
      process.stdout.write(`${JSON.stringify({status: 'already-applied', plan, backup: null}, null, 2)}\n`);
      return;
    }
    const backup = backupDatabase(dbPath);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = applyFootballIntegrityRepairs(db);
      db.exec('COMMIT');
      process.stdout.write(`${JSON.stringify({status: 'applied', plan, result, backup}, null, 2)}\n`);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Repair failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {main};
