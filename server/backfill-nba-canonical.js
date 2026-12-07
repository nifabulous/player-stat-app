#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readHistoricalDataset} = require('./db');
const {startImportRun, finishImportRun} = require('./canonical-store');
const {promoteNbaBatch} = require('./promote-nba-batch');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function batchFromHistoricalSnapshot(snapshot, {now = new Date().toISOString()} = {}) {
  const rawMatches = snapshot.data?.matches;
  if (!Array.isArray(rawMatches) || rawMatches.length === 0) return null;
  const datasetTeams = snapshot.data?.dataset?.teams || [];
  const teamById = new Map(datasetTeams.map(team => [team.id, team]));
  const teamIds = new Set(rawMatches.flatMap(match => match.teams || []));
  const teams = [...teamIds].map(id => ({providerTeamId: id, name: teamById.get(id)?.name || id, sourceUrl: null}));
  const games = rawMatches.map(match => {
    if (!Array.isArray(match.teams) || match.teams.length !== 2) throw new Error(`historical match ${match.id} must have two teams`);
    const lines = (match.lines || []).map(line => ({
      providerPlayerId: line.playerId,
      providerName: line.name,
      providerTeamId: line.teamId,
      birthDate: null,
      started: null,
      rawPosition: snapshot.source === 'hoopR-nba-stats' || snapshot.source === 'flashscore-web' && line.pos === 'SF' ? null : (line.pos || null),
      positionEvidence: null,
      minutes: line.counts?.min ?? null,
      points: line.points ?? null,
      counts: line.counts,
      rating: line.rating ?? null,
      sourceUrl: match.sourceUrl || null,
    }));
    const score = match.score || {};
    const homeScore = score.home ?? lines.filter(line => line.providerTeamId === match.teams[0]).reduce((sum, line) => sum + (line.points || 0), 0);
    const awayScore = score.away ?? lines.filter(line => line.providerTeamId === match.teams[1]).reduce((sum, line) => sum + (line.points || 0), 0);
    if (lines.some(line => line.points === null) && (score.home === undefined || score.away === undefined)) throw new Error(`historical match ${match.id} has no complete points or score`);
    return {
      providerGameId: match.id,
      scheduledAt: match.date,
      status: 'final',
      homeProviderTeamId: match.teams[0],
      awayProviderTeamId: match.teams[1],
      homeScore,
      awayScore,
      sourceUrl: match.sourceUrl || null,
      payload: match,
      playerLines: lines,
    };
  });
  return {sport: 'basketball', league: snapshot.competition || 'NBA', season: snapshot.season, provider: snapshot.source, fetchedAt: now, requestedDate: null, teams, games};
}

function snapshotRows(db, datasetId = null) {
  const rows = datasetId === null
    ? db.prepare("SELECT id FROM historical_datasets WHERE sport = 'basketball' ORDER BY season, id").all()
    : db.prepare("SELECT id FROM historical_datasets WHERE sport = 'basketball' AND id = ?").all(datasetId);
  return rows.map(row => readHistoricalDataset(db, row.id));
}

function backfillNbaHistory(db, {datasetId = null, dryRun = false, now = new Date().toISOString(), snapshots = null} = {}) {
  const results = [];
  for (const snapshot of snapshots || snapshotRows(db, datasetId)) {
    const batch = batchFromHistoricalSnapshot(snapshot, {now});
    if (!batch) {
      results.push({id: snapshot.id, season: snapshot.season, status: 'skipped', reason: 'historical snapshot has no raw matches; retain source snapshot until the provider log is re-imported'});
      continue;
    }
    const run = startImportRun(db, {season: snapshot.season, requestedSource: snapshot.source, selectedSource: snapshot.source, now});
    try {
      const result = promoteNbaBatch(db, batch, {importRunId: run.id, now, dryRun, rebuildReadModel: false});
      if (dryRun) {
        finishImportRun(db, run.id, {status: 'succeeded', finishedAt: now, counters: result.counters || {}, summary: {dryRun: true, warnings: result.warnings || []}});
      }
      results.push({id: snapshot.id, season: snapshot.season, source: snapshot.source, runId: run.id, ...result, ...(result.counters || {})});
    } catch (error) {
      results.push({id: snapshot.id, season: snapshot.season, source: snapshot.source, runId: run.id, status: 'failed', error: error.message});
    }
  }
  return results;
}

function main(argv = process.argv.slice(2), env = process.env) {
  const dryRun = argv.includes('--dry-run');
  const datasetIndex = argv.indexOf('--dataset-id');
  const datasetId = datasetIndex >= 0 ? Number(argv[datasetIndex + 1]) : null;
  if (datasetIndex >= 0 && (!Number.isSafeInteger(datasetId) || datasetId < 1)) throw new Error('--dataset-id must be a positive integer');
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const result = backfillNbaHistory(db, {datasetId, dryRun, now: new Date().toISOString()});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { process.stderr.write(`NBA canonical backfill failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {batchFromHistoricalSnapshot, backfillNbaHistory, main};
