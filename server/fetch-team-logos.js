#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {fetchEspnTeamLogos, DEFAULT_BASE_URL} = require('./team-logos');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = []) {
  const out = {season: '2026/27', baseUrl: DEFAULT_BASE_URL};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--season') out.season = argv[++index];
    else if (arg === '--base-url') out.baseUrl = argv[++index];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^\d{4}\/\d{2}$/.test(String(out.season))) throw new Error('--season must be YYYY/YY');
  if (!out.baseUrl || !/^https:\/\//i.test(out.baseUrl)) throw new Error('--base-url must be HTTPS');
  return out;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const result = await fetchEspnTeamLogos({db, season: args.season, baseUrl: args.baseUrl, now: new Date().toISOString()});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => { process.stderr.write(`Team logo fetch failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {parseArgs, main};
