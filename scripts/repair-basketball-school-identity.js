'use strict';
// Usage: node scripts/repair-basketball-school-identity.js [--apply] [--db data/app.db]
// Default is a dry run that opens the database read-only. --apply takes a full backup first.
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {backupDatabase} = require('../server/migrations');
const {applySchoolIdentityRepair, planSchoolIdentityRepair} = require('../server/basketball/school-identity-repair');
const {assertOutsideImportWindow} = require('./repair-football-integrity');

function main(argv = process.argv.slice(2), {write = text => process.stdout.write(text), now = () => new Date()} = {}) {
  const dbIndex = argv.indexOf('--db');
  const dbPath = dbIndex >= 0 ? argv[dbIndex + 1] : path.join(__dirname, '..', 'data', 'app.db');
  if (!dbPath) throw new Error('--db needs a path');
  const print = value => write(`${JSON.stringify(value, null, 2)}\n`);
  const readPlan = () => {
    const readOnly = new DatabaseSync(dbPath, {readOnly: true});
    try { return planSchoolIdentityRepair(readOnly); }
    finally { readOnly.close(); }
  };

  const plan = readPlan();
  if (!argv.includes('--apply')) return print({dryRun: true, plan});
  if (!plan.summary.mergedTeams && !plan.summary.blockers) return print({status: 'already-applied', plan, backup: null});
  // Skip the multi-gigabyte backup when the repair is going to refuse anyway.
  if (plan.summary.blockers) throw new Error(`repair blocked: ${plan.blockers.map(item => `${item.canonicalName}: ${item.reason}`).join('; ')}`);

  assertOutsideImportWindow(now());
  const backup = backupDatabase(dbPath);
  // The backup can take minutes, so check the window again immediately before writing.
  assertOutsideImportWindow(now());
  // A plain connection, not openDb: openDb applies pending migrations, and this repair must not change the schema.
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 30000;');
    const result = applySchoolIdentityRepair(db, {now: now().toISOString()});
    return print({status: 'applied', plan, result, backup});
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Repair failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {main};
