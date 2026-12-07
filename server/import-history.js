'use strict';
// Imports one already-normalized, licensed historical snapshot. Run with:
// npm run import-history -- path/to/history.json
const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');
const {importHistoricalDataset} = require('./history');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  if (argv.length !== 1) throw new Error('usage: npm run import-history -- path/to/normalized-history.json');
  const inputPath = path.resolve(process.cwd(), argv[0]);
  let input;
  try {
    input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`invalid JSON in ${argv[0]}`);
    throw new Error(`cannot read ${argv[0]}: ${error.message}`);
  }

  if (input?.sport === 'football') {
    throw new Error('football historical blob imports are disabled; use a canonical football source importer');
  }

  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDb(database);
  try {
    const result = importHistoricalDataset(db, input);
    log(JSON.stringify({database, ...result}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try {
    main();
  } catch (error) {
    console.error(`History import failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {main};
