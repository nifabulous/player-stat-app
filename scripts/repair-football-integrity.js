'use strict';
// Usage: node scripts/repair-football-integrity.js [--apply] [--db data/app.db]
// Default is a dry run that opens the database read-only. --apply takes a full backup first.
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {backupDatabase} = require('../server/migrations');
const {planFootballIntegrityRepairs, applyFootballIntegrityRepairsAtomically} = require('../server/football-integrity-repair');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
}

function assertOutsideImportWindow(now = new Date()) {
  const lagos = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hour12: false})
    .formatToParts(now).map(part => [part.type, Number(part.value)]));
  const minuteOfDay = (lagos.hour % 24) * 60 + lagos.minute;
  if (minuteOfDay >= 7 * 60 + 30 && minuteOfDay < 8 * 60 + 30) throw new Error('refusing to run during the 07:30 to 08:30 WAT daily import window');
}

function main(argv = process.argv.slice(2)) {
  const dbPath = argValue(argv, '--db') || path.join(__dirname, '..', 'data', 'app.db');
  if (!argv.includes('--apply')) {
    const readOnly = new DatabaseSync(dbPath, {readOnly: true});
    try { process.stdout.write(`${JSON.stringify({dryRun: true, plan: planFootballIntegrityRepairs(readOnly)}, null, 2)}\n`); }
    finally { readOnly.close(); }
    return;
  }
  assertOutsideImportWindow();
  // A plain connection, not openDb: openDb applies pending migrations, and this repair must not change the schema.
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 30000;');
  try {
    const plan = planFootballIntegrityRepairs(db);
    if (plan.prefixedSourceMatches === 0 && plan.nonIsoKickoffMatches === 0) {
      process.stdout.write(`${JSON.stringify({status: 'already-applied', plan, backup: null}, null, 2)}\n`);
      return;
    }
    const backup = backupDatabase(dbPath);
    // The backup can take minutes, so check the window again immediately before writing.
    assertOutsideImportWindow();
    const result = applyFootballIntegrityRepairsAtomically(db);
    process.stdout.write(`${JSON.stringify({status: 'applied', plan, result, backup}, null, 2)}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Repair failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {main, assertOutsideImportWindow};
