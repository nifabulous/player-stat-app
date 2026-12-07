'use strict';
// Imports a public hoopR/SportsDataverse NBA player-game-log release. Run with:
// npm run import-hoopr -- 2025 all
const path = require('node:path');
const {openDb} = require('./db');
const {importHoopRSeason} = require('./history');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const SEASON_TYPES = new Set(['all', 'regular', 'playoffs']);

async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  if (argv.length < 1 || argv.length > 2) throw new Error('usage: npm run import-hoopr -- endingYear [all|regular|playoffs]');
  const endingYear = String(argv[0]);
  const seasonType = argv[1] || 'all';
  if (!/^\d{4}$/.test(endingYear)) throw new Error('endingYear must be a four-digit year, for example 2025');
  if (!SEASON_TYPES.has(seasonType)) throw new Error('season type must be all, regular, or playoffs');
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDb(database);
  try {
    const result = await importHoopRSeason(db, {endingYear, seasonType});
    log(JSON.stringify({database, ...result}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`hoopR import failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {main};
