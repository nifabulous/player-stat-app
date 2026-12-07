'use strict';
// Usage: node scripts/repair-player-identity.js --spec data/repairs/<id>.json [--apply] [--db data/app.db]
// Default is a dry run. --apply takes a full backup first and writes a before-image log beside it.
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {openDb} = require('../server/db');
const {backupDatabase} = require('../server/migrations');
const {planIdentityRepair, applyIdentityRepair} = require('../server/repair-player-identity');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
}

function main(argv = process.argv.slice(2)) {
  const specPath = argValue(argv, '--spec');
  if (!specPath) throw new Error('--spec is required');
  const dbPath = argValue(argv, '--db') || path.join(__dirname, '..', 'data', 'app.db');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const apply = argv.includes('--apply');
  if (apply) {
    const hour = Number(new Date().toLocaleString('en-GB', {timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false}));
    if (hour === 7 || hour === 8) throw new Error('refusing to run during the 07:30 to 08:30 WAT daily import window');
  }
  if (!apply) {
    // A dry run only reads: open read-only so no migration, backup or WAL checkpoint touches the file.
    const readOnly = new DatabaseSync(dbPath, {readOnly: true});
    try { process.stdout.write(`${JSON.stringify({dryRun: true, ...planIdentityRepair(readOnly, spec)}, null, 2)}\n`); }
    finally { readOnly.close(); }
    return;
  }
  const db = openDb(dbPath);
  try {
    // Nothing to write means nothing to back up: an already-applied repair costs no disk.
    if (planIdentityRepair(db, spec).status === 'already-applied') {
      process.stdout.write(`${JSON.stringify({status: 'already-applied', changes: null, backup: null, log: null}, null, 2)}\n`);
      return;
    }
    const backup = backupDatabase(dbPath);
    const now = new Date().toISOString();
    const result = applyIdentityRepair(db, spec, {now});
    const logPath = path.join(path.dirname(dbPath), 'backups', `repair-${spec.id}-${now.replace(/[:.]/g, '-')}.json`);
    if (result.status === 'applied') fs.writeFileSync(logPath, JSON.stringify({spec: spec.id, appliedAt: now, backup, before: result.before}, null, 2));
    process.stdout.write(`${JSON.stringify({status: result.status, changes: result.changes, backup, log: result.status === 'applied' ? logPath : null}, null, 2)}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Repair failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {main};
