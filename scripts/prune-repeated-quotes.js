'use strict';

const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {pruneRepeatedLines} = require('../server/market-line-repeats');

function parseArgs(argv = []) {
  const out = {apply: false, vacuum: true, dbPath: null};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') out.apply = false;
    else if (arg === '--apply') out.apply = true;
    else if (arg === '--no-vacuum') out.vacuum = false;
    else if (arg === '--db') out.dbPath = path.resolve(argv[++index]);
    else throw new Error(`unknown option: ${arg}`);
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const dbPath = args.dbPath || path.join(__dirname, '..', 'data', 'app.db');
  const db = new DatabaseSync(dbPath, {readOnly: !args.apply});
  try {
    if (args.apply) db.exec('PRAGMA busy_timeout = 10000;');
    const result = pruneRepeatedLines(db, {apply: args.apply});
    if (args.apply && args.vacuum) db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
    console.log(JSON.stringify({dryRun: !args.apply, dbPath, ...result}));
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) {
    console.error(`Price pruning failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {main, parseArgs};
