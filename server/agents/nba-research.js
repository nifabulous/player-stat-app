#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentEvidence, recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_HORIZON_HOURS = 24;
const MAX_HORIZON_HOURS = 72;

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function iso(value, field) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return parsed.toISOString();
}

function boundedHours(value) {
  const hours = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HORIZON_HOURS) throw new Error(`hours must be between 1 and ${MAX_HORIZON_HOURS}`);
  return hours;
}

function researchRows(db, {season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  const asOf = iso(now, 'now');
  const hours = boundedHours(horizonHours);
  const end = new Date(Date.parse(asOf) + hours * 60 * 60 * 1000).toISOString();
  const gameClauses = [
    "g.sport = 'basketball'", "g.league = 'NBA'", 'g.season = ?', "g.status = 'scheduled'",
    'g.scheduled_at >= ?', 'g.scheduled_at < ?', 'g.updated_at <= ?',
  ];
  const gameArgs = [season, asOf, end, asOf];
  if (gameId) { gameClauses.push('g.id = ?'); gameArgs.push(gameId); }
  const games = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
      home.name AS homeTeam, away.name AS awayTeam
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE ${gameClauses.join(' AND ')} ORDER BY g.scheduled_at ASC, g.id ASC`).all(...gameArgs);
  if (!games.length) return {asOf, end, games: [], evidence: [], latestEvidence: [], conflicts: []};
  const gameIds = games.map(row => row.gameId);
  const placeholders = gameIds.map(() => '?').join(', ');
  const evidence = db.prepare(`WITH ranked AS (
      SELECT e.id AS sourceId, e.game_id AS gameId, e.player_id AS playerId, e.status,
        e.expected_role AS expectedRole, e.starter_status AS starterStatus, e.source,
        e.source_url AS sourceUrl, e.observed_at AS observedAt, e.confidence, e.payload_json AS payloadJson,
        COALESCE(p.preferred_name, p.display_name) AS playerName,
        ROW_NUMBER() OVER (PARTITION BY e.game_id, e.player_id ORDER BY e.observed_at DESC, e.id DESC) AS evidenceRank
      FROM player_availability_evidence e
      JOIN games g ON g.id = e.game_id
      JOIN canonical_players p ON p.id = e.player_id
      WHERE e.game_id IN (${placeholders}) AND e.observed_at <= ?
    ) SELECT sourceId, gameId, playerId, status, expectedRole, starterStatus, source, sourceUrl,
      observedAt, confidence, payloadJson, playerName, evidenceRank
      FROM ranked ORDER BY gameId, playerName, playerId, evidenceRank`).all(...gameIds, asOf);
  const conflicts = db.prepare(`WITH latest AS (
      SELECT e.game_id AS gameId, e.player_id AS playerId, MAX(e.observed_at) AS observedAt
      FROM player_availability_evidence e
      WHERE e.game_id IN (${placeholders}) AND e.observed_at <= ?
      GROUP BY e.game_id, e.player_id
    ) SELECT e.game_id AS gameId, e.player_id AS playerId, e.observed_at AS observedAt,
    GROUP_CONCAT(DISTINCT e.status) AS statuses, GROUP_CONCAT(e.id) AS sourceIds
      FROM player_availability_evidence e JOIN latest l
        ON l.gameId = e.game_id AND l.playerId = e.player_id AND l.observedAt = e.observed_at
    GROUP BY e.game_id, e.player_id, e.observed_at
      HAVING COUNT(DISTINCT e.status) > 1`).all(...gameIds, asOf).map(row => ({...row,
        statuses: String(row.statuses || '').split(',').sort(), sourceIds: String(row.sourceIds || '').split(',').filter(Boolean),
      }));
  const allEvidence = evidence.map(row => ({...row, payload: parseJson(row.payloadJson, {})}));
  return {asOf, end, games, evidence: allEvidence, latestEvidence: allEvidence.filter(row => row.evidenceRank === 1), conflicts};
}

function buildFindings(research) {
  const gameById = new Map(research.games.map(game => [game.gameId, game]));
  const conflicted = new Set(research.conflicts.map(conflict => `${conflict.gameId}:${conflict.playerId}`));
  const findings = [];
  for (const row of research.latestEvidence) {
    if (!['out', 'questionable'].includes(row.status)) continue;
    if (conflicted.has(`${row.gameId}:${row.playerId}`)) continue;
    const game = gameById.get(row.gameId);
    const severity = row.status === 'out' ? 'high' : 'medium';
    findings.push({
      findingType: row.status === 'out' ? 'PLAYER_OUT' : 'PLAYER_QUESTIONABLE', severity,
      gameId: row.gameId, playerId: row.playerId, evidenceSourceIds: [String(row.sourceId)],
      summary: `${row.playerName} is ${row.status} for ${game.awayTeam} at ${game.homeTeam}`,
      recommendation: row.status === 'out' ? 'exclude_player' : 'review_minutes',
    });
  }
  for (const conflict of research.conflicts) {
    const row = research.evidence.find(item => item.gameId === conflict.gameId && item.playerId === conflict.playerId);
    const game = gameById.get(conflict.gameId);
    findings.push({
      findingType: 'CONFLICTING_AVAILABILITY', severity: 'high', gameId: conflict.gameId, playerId: conflict.playerId,
      evidenceSourceIds: conflict.sourceIds, summary: `${row?.playerName || conflict.playerId} has conflicting availability reports for ${game.awayTeam} at ${game.homeTeam}`,
      recommendation: 'requires_review',
    });
  }
  for (const game of research.games) {
    const hasEvidence = research.latestEvidence.some(row => row.gameId === game.gameId);
    if (!hasEvidence) findings.push({
      findingType: 'DATA_QUALITY', severity: 'low', gameId: game.gameId, playerId: null, evidenceSourceIds: [],
      summary: `No point-in-time availability evidence is stored for ${game.awayTeam} at ${game.homeTeam}`,
      recommendation: 'refresh_availability',
    });
  }
  return findings;
}

function runNBAResearchAgent(db, {sport = 'basketball', competition = 'global', season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  if (sport !== 'basketball') throw new Error('NBA research agent currently supports basketball only');
  assertGlobalCompetition(competition, 'NBA research agent');
  const research = researchRows(db, {season, gameId, now, horizonHours});
  const findings = buildFindings(research);
  const inputRevision = crypto.createHash('sha256').update(JSON.stringify(research)).digest('hex');
  return runAgent(db, {
    agentName: 'nba-research', agentVersion: '1', sport, competition, season,
    scope: {competition, gameId, horizonHours: boundedHours(horizonHours), asOf: research.asOf, inputRevision}, now,
    execute: ({id}) => {
      // Only the current record per player, plus the ones a finding cites. Copying the history each run filled the database.
      const cited = new Set(findings.flatMap(finding => finding.evidenceSourceIds).map(String));
      const current = research.evidence.filter(row => row.evidenceRank === 1 || cited.has(String(row.sourceId)));
      const evidence = current.map(row => ({
        id: `availability-${row.sourceId}`, gameId: row.gameId, playerId: row.playerId,
        sourceType: row.source, sourceUrl: row.sourceUrl, sourceRecordId: String(row.sourceId),
        observedAt: row.observedAt, publishedAt: row.observedAt, payload: {
          ...row.payload, status: row.status, expectedRole: row.expectedRole, starterStatus: row.starterStatus,
          confidence: row.confidence,
        },
      }));
      const persistedEvidence = recordAgentEvidence(db, {agentRunId: id, evidence, now: research.asOf});
      const evidenceIds = new Map(evidence.map((item, index) => [item.sourceRecordId, persistedEvidence.ids[index]]));
      const persistedFindings = findings.map(finding => ({...finding,
        evidenceIds: finding.evidenceSourceIds.map(sourceId => evidenceIds.get(sourceId)).filter(Boolean),
      }));
      const persisted = recordAgentFindings(db, {agentRunId: id, findings: persistedFindings, now: research.asOf});
      return {
        status: research.games.length ? 'completed' : 'skipped', asOf: research.asOf, horizonHours: boundedHours(horizonHours),
        games: research.games.length, evidence: persistedEvidence.inserted, findings: persisted.inserted,
        conflicts: research.conflicts.length, findingSummary: Object.fromEntries([...new Set(findings.map(f => f.findingType))]
          .map(type => [type, findings.filter(f => f.findingType === type).length])),
      };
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
    const result = runNBAResearchAgent(db, {sport: 'basketball', season, gameId: args.gameId || null, horizonHours: args.horizonHours});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return ['failed', 'blocked'].includes(result.status) ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`NBA research agent failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {buildFindings, main, researchRows, runNBAResearchAgent};
