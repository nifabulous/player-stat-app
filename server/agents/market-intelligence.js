#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');

const DEFAULT_HORIZON_HOURS = 24;

function timestamp(value, field) {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return result.toISOString();
}

function horizon(value) {
  const result = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(result) || result < 1 || result > 72) throw new Error('hours must be between 1 and 72');
  return result;
}

function marketSnapshots(db, {season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  const asOf = timestamp(now, 'now');
  const end = new Date(Date.parse(asOf) + horizon(horizonHours) * 3600000).toISOString();
  const clauses = ["g.sport = 'basketball'", "g.league = 'NBA'", 'g.season = ?', "g.status = 'scheduled'", 'g.scheduled_at >= ?', 'g.scheduled_at < ?', 'g.updated_at <= ?', 'ml.captured_at <= ?'];
  const args = [season, asOf, end, asOf, asOf];
  if (gameId) { clauses.push('g.id = ?'); args.push(gameId); }
  return db.prepare(`SELECT ml.id, ml.game_id AS gameId, ml.player_id AS playerId, ml.team_id AS teamId,
      ml.market, ml.selection, ml.line, ml.odds, ml.over_odds AS overOdds, ml.under_odds AS underOdds,
      ml.provider, ml.captured_at AS capturedAt, ml.source_url AS sourceUrl, g.scheduled_at AS scheduledAt
    FROM market_lines ml JOIN games g ON g.id = ml.game_id
    WHERE ${clauses.join(' AND ')} ORDER BY ml.game_id, ml.player_id, ml.market, ml.selection, ml.captured_at ASC, ml.id ASC`).all(...args);
}

function analyzeMovement(rows) {
  const sideOdds = row => {
    const raw = row.odds ?? (row.selection === 'under' ? row.underOdds : row.overOdds);
    if (raw === null || raw === undefined || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  const groups = new Map();
  for (const row of rows) {
    const key = [row.gameId, row.playerId || row.teamId || 'game', row.market, row.selection || ''].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const findings = [];
  for (const snapshots of groups.values()) {
    const first = snapshots[0];
    const latest = snapshots[snapshots.length - 1];
    const lineMoved = first.line !== null && latest.line !== null && Number(first.line) !== Number(latest.line);
    const firstOdds = sideOdds(first);
    const latestOdds = sideOdds(latest);
    const priceMoved = Number.isFinite(firstOdds) && Number.isFinite(latestOdds) && Math.abs(firstOdds - latestOdds) >= 0.1;
    if (!lineMoved && !priceMoved) continue;
    const subject = first.playerId ? `player ${first.playerId}` : first.teamId ? `team ${first.teamId}` : 'game market';
    findings.push({
      findingType: lineMoved ? 'LINE_MOVED' : 'PRICE_MOVED', severity: lineMoved ? 'medium' : 'low', gameId: first.gameId, playerId: first.playerId,
      summary: `${subject} ${first.market} ${first.selection || ''} ${lineMoved ? 'line' : 'price'} moved from ${lineMoved ? first.line : firstOdds} to ${lineMoved ? latest.line : latestOdds}`.trim(),
      recommendation: lineMoved ? 'recheck_model_edge' : 'monitor_price', evidenceIds: [],
      movement: {firstCapturedAt: first.capturedAt, latestCapturedAt: latest.capturedAt, firstLine: first.line, latestLine: latest.line, firstOdds, latestOdds, snapshots: snapshots.length},
    });
  }
  const providerGroups = new Map();
  for (const row of rows) {
    const key = [row.gameId, row.playerId || row.teamId || 'game', row.market, row.selection || ''].join('|');
    if (!providerGroups.has(key)) providerGroups.set(key, new Map());
    const provider = providerGroups.get(key);
    const current = provider.get(row.provider);
    if (!current || row.capturedAt > current.capturedAt) provider.set(row.provider, row);
  }
  for (const snapshots of providerGroups.values()) {
    const providers = [...snapshots.values()];
    if (providers.length < 2) continue;
    const first = providers[0];
    const providerTimes = providers.map(row => row.capturedAt).sort();
    const providerHandover = new Set(providerTimes).size > 1;
    findings.push({findingType: providerHandover ? 'PROVIDER_SWITCH' : 'PROVIDER_COVERAGE', severity: 'low', gameId: first.gameId, playerId: first.playerId,
      summary: `${providerHandover ? 'market source changed providers' : 'market covered by multiple providers'} for ${first.market} ${first.selection || ''}`.trim(),
      recommendation: 'compare_provider_prices', evidenceIds: [], movement: {providers: providers.map(row => row.provider)}});
    const lines = new Set(providers.filter(row => row.line !== null && row.line !== undefined).map(row => Number(row.line)));
    const odds = providers.map(sideOdds).filter(value => value !== null);
    const oddsDiffer = odds.length >= 2 && Math.max(...odds) - Math.min(...odds) >= 0.1;
    if (lines.size < 2 && !oddsDiffer) continue;
    findings.push({findingType: 'PROVIDER_DISAGREEMENT', severity: 'low', gameId: first.gameId, playerId: first.playerId,
      summary: `providers disagree on ${first.market} ${first.selection || ''} for ${first.playerId || first.teamId || 'game market'}`.trim(),
      recommendation: 'compare_provider_prices', evidenceIds: [], movement: {providers: providers.map(row => row.provider), lines: [...lines], odds}});
  }
  return findings;
}

function runMarketIntelligenceAgent(db, {sport = 'basketball', season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  if (sport !== 'basketball') throw new Error('market intelligence agent currently supports basketball only');
  const asOf = timestamp(now, 'now');
  const rows = marketSnapshots(db, {season, gameId, now: asOf, horizonHours});
  const findings = analyzeMovement(rows);
  const inputRevision = crypto.createHash('sha256').update(JSON.stringify({rows, findings})).digest('hex');
  return runAgent(db, {
    agentName: 'market-intelligence', agentVersion: '1', sport, season,
    scope: {gameId, horizonHours: horizon(horizonHours), asOf, inputRevision}, now,
    execute: ({id}) => {
      const stored = recordAgentFindings(db, {agentRunId: id, findings, now: asOf});
      return {status: findings.length ? 'completed' : 'skipped', asOf, horizonHours: horizon(horizonHours), snapshots: rows.length,
        findings: stored.inserted, movements: findings};
    },
  });
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--season') args.season = argv[++index];
    else if (argv[index] === '--game-id') args.gameId = argv[++index];
    else if (argv[index] === '--hours') args.horizonHours = Number(argv[++index]);
    else throw new Error(`unknown argument: ${argv[index]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runMarketIntelligenceAgent(db, {season, gameId: args.gameId || null, horizonHours: args.horizonHours});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Market intelligence failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {analyzeMovement, main, marketSnapshots, runMarketIntelligenceAgent};
