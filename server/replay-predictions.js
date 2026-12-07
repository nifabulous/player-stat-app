#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {openDb, readHistoricalDataset, replaceHistoricalDataset} = require('./db');
const {backfillNbaHistory} = require('./backfill-nba-canonical');
const {replaySeason} = require('./prediction-replay');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseReplayArgs(argv = []) {
  const out = {
    season: '2025/26',
    datasetId: null,
    from: null,
    to: null,
    limit: null,
    outputPath: null,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--season') out.season = argv[++index];
    else if (arg === '--dataset-id') out.datasetId = Number(argv[++index]);
    else if (arg === '--from') out.from = argv[++index];
    else if (arg === '--to') out.to = argv[++index];
    else if (arg === '--limit') out.limit = Number(argv[++index]);
    else if (arg === '--output') out.outputPath = argv[++index];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^\d{4}\/\d{2}$/.test(String(out.season))) throw new Error('--season must be YYYY/YY');
  if (out.datasetId !== null && (!Number.isSafeInteger(out.datasetId) || out.datasetId < 1)) throw new Error('--dataset-id must be a positive integer');
  if (out.limit !== null && (!Number.isSafeInteger(out.limit) || out.limit < 1)) throw new Error('--limit must be a positive integer');
  if (out.from && !Number.isFinite(Date.parse(out.from))) throw new Error('--from must be an ISO date or timestamp');
  if (out.to && !Number.isFinite(Date.parse(out.to))) throw new Error('--to must be an ISO date or timestamp');
  out.outputPath = path.resolve(out.outputPath || path.join('data', 'exports', `prediction-replay-${String(out.season).replace('/', '-')}.jsonl`));
  return out;
}

function writeJsonl(outputPath, rows) {
  fs.mkdirSync(path.dirname(outputPath), {recursive: true});
  fs.writeFileSync(outputPath, rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''), 'utf8');
}

function isolatedHistoricalDb(liveDb, datasetId, now = new Date().toISOString()) {
  const snapshot = readHistoricalDataset(liveDb, datasetId);
  if (!snapshot) throw new Error(`historical dataset ${datasetId} not found`);
  if (snapshot.sport !== 'basketball') throw new Error(`historical dataset ${datasetId} is not basketball`);
  const db = openDb(':memory:');
  replaceHistoricalDataset(db, {
    sport: snapshot.sport,
    source: snapshot.source,
    competition: snapshot.competition,
    season: snapshot.season,
    importedAt: snapshot.importedAt,
    data: snapshot.data,
  });
  const backfill = backfillNbaHistory(db, {datasetId: 1, now});
  if (backfill[0]?.status !== 'succeeded') {
    db.close();
    throw new Error(`historical dataset ${datasetId} could not be promoted for replay`);
  }
  return {db, snapshot};
}

function main(argv = process.argv.slice(2), env = process.env, log = message => process.stdout.write(`${message}\n`)) {
  const args = parseReplayArgs(argv);
  const database = env.PSL_DB || DEFAULT_DB;
  const liveDb = openDb(database);
  let replayDb = liveDb;
  let isolated = null;
  try {
    if (args.datasetId !== null) {
      isolated = isolatedHistoricalDb(liveDb, args.datasetId);
      replayDb = isolated.db;
      if (isolated.snapshot.season !== args.season) {
        throw new Error(`dataset ${args.datasetId} is season ${isolated.snapshot.season}, not ${args.season}`);
      }
    }
    const rows = replaySeason(replayDb, {
      season: args.season,
      from: args.from,
      to: args.to,
      limit: args.limit,
      historicalSource: isolated?.snapshot.source || 'hoopR-nba-stats',
    });
    writeJsonl(args.outputPath, rows);
    const result = {
      database,
      season: args.season,
      datasetId: args.datasetId,
      outputPath: args.outputPath,
      rows: rows.length,
      games: new Set(rows.map(row => row.gameId)).size,
    };
    log(JSON.stringify(result));
    return result;
  } finally {
    if (isolated?.db) isolated.db.close();
    liveDb.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { process.stderr.write(`Prediction replay failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {parseReplayArgs, writeJsonl, isolatedHistoricalDb, main};
