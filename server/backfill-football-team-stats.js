#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {backfillTeamStatsFromPlayerLines, backfillFlashscoreTeamStats} = require('./football-team-stats');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = []) {
  const out = {seasons: null, flashscore: false, allMatches: false, limit: 500};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--season') out.seasons = String(argv[++index] || '').split(',').map(s => s.trim()).filter(Boolean);
    else if (arg === '--flashscore') out.flashscore = true;
    else if (arg === '--all-matches') out.allMatches = true;
    else if (arg === '--limit') out.limit = Number(argv[++index] || 500);
    else throw new Error(`unknown option "${arg}"`);
  }
  return out;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const lines = backfillTeamStatsFromPlayerLines(db, {seasonLabels: options.seasons});
    let flashscore = null;
    if (options.flashscore) {
      flashscore = await backfillFlashscoreTeamStats(db, {
        onlyQuoted: !options.allMatches,
        seasonLabels: options.seasons,
        limit: options.limit,
      });
    }
    console.log(JSON.stringify({lines, flashscore}, null, 2));
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`Football team stats backfill failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {parseArgs, main};
