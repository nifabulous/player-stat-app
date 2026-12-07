'use strict';
// Imports a public StatsBomb Open Data competition/season. Example:
// npm run import-statsbomb -- 43 3
const path = require('node:path');
const {openDb} = require('./db');
const {importStatsBombDataset} = require('./history');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  if (argv.length < 2 || argv.length > 3) throw new Error('usage: npm run import-statsbomb -- competitionId seasonId [concurrency]');
  const competitionId = Number(argv[0]);
  const seasonId = Number(argv[1]);
  const concurrency = argv[2] === undefined ? 8 : Number(argv[2]);
  if (!Number.isInteger(competitionId) || competitionId < 1) throw new Error('competitionId must be a positive integer');
  if (!Number.isInteger(seasonId) || seasonId < 1) throw new Error('seasonId must be a positive integer');
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('concurrency must be a positive integer');
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDb(database);
  try {
    const result = await importStatsBombDataset(db, {competitionId, seasonId, concurrency});
    log(JSON.stringify({database, ...result}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`StatsBomb import failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {main};
