#!/usr/bin/env node
'use strict';

// Imports a season from the pre-scraped worldfootballR_data FBref release.
// Usage: npm run import-fbref -- [--dir DATA_DIR] [--source SOURCE] ENG 1st 2025 [competition label]
const path = require('node:path');
const {openDb} = require('./db');
const {importFbrefDataset} = require('./history');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const args = [...argv];
  let dataDir;
  let source = 'fbref-worldfootballR';
  const dirFlag = args.findIndex(arg => arg === '--dir' || String(arg).startsWith('--dir='));
  if (dirFlag >= 0) {
    const flag = args[dirFlag];
    dataDir = flag === '--dir' ? args[dirFlag + 1] : String(flag).slice('--dir='.length);
    const removeCount = flag === '--dir' ? 2 : 1;
    args.splice(dirFlag, removeCount);
    if (!dataDir) throw new Error('--dir requires a data directory');
  }
  const sourceFlag = args.findIndex(arg => arg === '--source' || String(arg).startsWith('--source='));
  if (sourceFlag >= 0) {
    const flag = args[sourceFlag];
    source = flag === '--source' ? args[sourceFlag + 1] : String(flag).slice('--source='.length);
    const removeCount = flag === '--source' ? 2 : 1;
    args.splice(sourceFlag, removeCount);
    if (!source) throw new Error('--source requires a source label');
  }
  const [country = '', tier = '', seasonEndYear = '', ...labelParts] = args;
  if (!country || !tier || !seasonEndYear) {
    throw new Error('usage: npm run import-fbref -- [--dir DATA_DIR] [--source SOURCE] COUNTRY TIER SEASON_END_YEAR [competition label]');
  }
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDb(database);
  try {
    const result = await importFbrefDataset(db, {
      country,
      tier,
      seasonEndYear,
      dataDir: dataDir ? path.resolve(dataDir) : undefined,
      source,
      competition: labelParts.join(' ') || undefined,
    });
    log(JSON.stringify({database, ...result}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`FBref import failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {main};
