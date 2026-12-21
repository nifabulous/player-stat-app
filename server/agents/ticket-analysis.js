#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {listUnifiedEdges} = require('../edges-workbench');
const {buildTicketPlan} = require('../ticket-plan');
const {recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_MIN_EDGE = 0.03;

function parseJson(text, fallback = null) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function loadLatestDecisionsMap(db, {sport, season, asOf, legs = []}) {
  const gameIds = [...new Set(legs.map(l => l.gameId).filter(Boolean))];
  if (!gameIds.length) return new Map();
  const placeholders = gameIds.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT s.game_id AS gameId, s.player_id AS playerId, s.market, s.side, s.line,
      ar.agent_name AS agentName, ad.decision, ad.reason_codes_json AS reasonCodesJson, ad.decided_at AS decidedAt
    FROM agent_decisions ad
    JOIN agent_runs ar ON ar.id = ad.agent_run_id
    JOIN prediction_selections s ON s.id = ad.selection_id
    JOIN prediction_runs pr ON pr.id = s.run_id
    WHERE pr.sport = ? AND pr.season = ?
      AND s.game_id IN (${placeholders})
      AND ar.agent_name IN ('prediction-analyst', 'prediction-critic')
      AND ad.decided_at <= ?
    ORDER BY ad.decided_at DESC, ad.id DESC`).all(sport, season, ...gameIds, asOf);

  const map = new Map();
  for (const row of rows) {
    const key = `${row.gameId}|${row.playerId || ''}|${row.market}|${row.side}|${row.line ?? ''}`;
    if (!map.has(key)) map.set(key, {});
    const entry = map.get(key);
    const agentKey = row.agentName === 'prediction-critic' ? 'critic' : 'analyst';
    if (!entry[agentKey]) {
      entry[agentKey] = {
        decision: row.decision,
        reasonCodes: parseJson(row.reasonCodesJson, []),
        decidedAt: row.decidedAt,
      };
    }
  }
  return map;
}

function loadVerifiedSelectionsMap(db, {sport, season, asOf, legs = []}) {
  const gameIds = [...new Set(legs.map(l => l.gameId).filter(Boolean))];
  if (!gameIds.length) return new Map();
  const placeholders = gameIds.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT s.game_id AS gameId, s.player_id AS playerId, s.market, s.side, s.line,
      s.odds, s.model_probability AS modelProbability, s.edge, s.expected_value AS expectedValue
    FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN player_predictions pp ON pp.id = s.prediction_id
    WHERE pr.sport = ? AND pr.season = ?
      AND s.game_id IN (${placeholders})
      AND pr.generated_at <= ?
      AND pr.cutoff_at <= ?
      AND pp.generated_at <= ?
      AND pp.cutoff_at <= ?
      AND s.quote_captured_at <= ?
      AND s.created_at <= ?`).all(sport, season, ...gameIds, asOf, asOf, asOf, asOf, asOf, asOf);
  const map = new Map();
  for (const row of rows) {
    const key = `${row.gameId}|${row.playerId || ''}|${row.market}|${row.side}|${row.line ?? ''}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({
      odds: Number(row.odds),
      modelProbability: Number(row.modelProbability),
      edge: Number(row.edge),
      expectedValue: Number(row.expectedValue),
    });
  }
  return map;
}

function loadAvailabilityMap(db, {season, asOf, legs = []}) {
  const playerIds = [...new Set(legs.map(l => l.playerId).filter(Boolean))];
  if (!playerIds.length) return new Map();
  const placeholders = playerIds.map(() => '?').join(', ');
  const map = new Map();
  const evidenceRows = db.prepare(`SELECT game_id AS gameId, player_id AS playerId, status, observed_at AS observedAt
    FROM player_availability_evidence
    WHERE player_id IN (${placeholders}) AND observed_at <= ?
    ORDER BY observed_at DESC, id DESC`).all(...playerIds, asOf);
  for (const row of evidenceRows) {
    if (!row.playerId) continue;
    const key = `${row.gameId || ''}|${row.playerId}`;
    if (!map.has(key)) {
      map.set(key, {
        status: String(row.status || '').toLowerCase() || 'unknown',
        detail: null,
        observedAt: row.observedAt,
      });
    }
  }
  const reportRows = db.prepare(`SELECT canonical_player_id AS playerId, availability_status AS availabilityStatus,
      reported_status AS reportedStatus, observed_at AS observedAt, detail
    FROM player_injury_reports
    WHERE season = ? AND canonical_player_id IN (${placeholders}) AND observed_at <= ?
    ORDER BY observed_at DESC, id DESC`).all(season, ...playerIds, asOf);
  for (const r of reportRows) {
    if (!r.playerId) continue;
    const key = `|${r.playerId}`;
    if (!map.has(key)) {
      map.set(key, {
        status: String(r.availabilityStatus || r.reportedStatus || '').toLowerCase() || 'unknown',
        detail: r.detail || null,
        observedAt: r.observedAt,
      });
    }
  }
  return map;
}

function candidateLegsFromEdges(db, {season, asOf, minEdge}) {
  const result = listUnifiedEdges(db, {
    sport: 'basketball',
    season,
    cutoffAt: asOf,
    minEdge,
    limit: 100,
  });
  const edges = Array.isArray(result) ? result : (result?.edges || []);
  return edges.map(edge => ({
    id: edge.id,
    sport: edge.sport,
    marketProbability: edge.marketProbability,
    gameId: edge.gameId,
    playerId: edge.playerId,
    playerName: edge.playerName,
    market: edge.market,
    side: edge.side,
    line: edge.line,
    odds: edge.odds,
    modelProbability: edge.modelProbability,
    edge: edge.edge,
    expectedValue: edge.expectedValue,
    stale: Boolean(edge.stale),
    winningPath: Boolean(edge.winningPath),
    softMarket: Boolean(edge.softMarket),
  }));
}

/**
 * Analyzes candidate ticket legs against portfolio constraints, SGM correlation
 * quality gates, pre-cutoff availability evidence, and analyst/critic decisions.
 */
function analyzeTicket(db, {
  sport = 'basketball',
  season = '2026/27',
  legs = null,
  minEdge = DEFAULT_MIN_EDGE,
  maxLegs = 3,
  maxSameGameLegs = 3,
  maxPerPlayer = 1,
  now = new Date().toISOString(),
  iterations = 5000,
  evaluatePick,
} = {}) {
  if (sport !== 'basketball') throw new Error('ticket analysis agent currently supports basketball only');
  const parsedNow = new Date(now);
  if (!Number.isFinite(parsedNow.getTime())) throw new Error('now must be a valid timestamp');
  const asOf = parsedNow.toISOString();
  const safeMinEdge = Number.isFinite(Number(minEdge)) ? Math.max(0, Math.min(0.5, Number(minEdge))) : DEFAULT_MIN_EDGE;

  const candidateLegs = legs !== null && legs !== undefined
    ? (Array.isArray(legs) ? legs : (() => { throw new Error('legs must be an array'); })())
    : candidateLegsFromEdges(db, {season, asOf, minEdge: safeMinEdge});

  const asOfMs = Date.parse(asOf);
  const provenanceRejected = [];
  const verifiableLegs = [];
  if (legs !== null && legs !== undefined) {
    for (const [index, raw] of candidateLegs.entries()) {
      const leg = raw && typeof raw === 'object' ? {...raw} : {};
      const id = String(leg.id || `leg-${index + 1}`);
      const marketTsRaw = leg.capturedAt ?? leg.quoteCapturedAt ?? leg.marketCapturedAt ?? null;
      const modelTsRaw = leg.cutoffAt ?? leg.modelCutoffAt ?? leg.observedAt ?? null;
      const marketMs = marketTsRaw ? Date.parse(marketTsRaw) : NaN;
      const modelMs = modelTsRaw ? Date.parse(modelTsRaw) : NaN;
      if (!Number.isFinite(marketMs) || !Number.isFinite(modelMs)) {
        provenanceRejected.push({...leg, id, reasons: ['missing-provenance']});
      } else if (marketMs > asOfMs || modelMs > asOfMs) {
        provenanceRejected.push({...leg, id, reasons: ['post-cutoff-provenance']});
      } else {
        verifiableLegs.push({...leg, id});
      }
    }
  } else {
    verifiableLegs.push(...candidateLegs);
  }

  if (!candidateLegs.length) {
    return {
      status: 'skipped',
      skipReason: 'no-candidate-legs',
      asOf,
      minEdge: safeMinEdge,
      summary: {
        totalLegs: 0,
        eligibleLegs: 0,
        rejectedLegs: 0,
        recommendedSingles: 0,
        recommendedSameGameMultis: 0,
        blockedSameGameMultis: 0,
        criticConflicts: 0,
        availabilityRisks: 0,
      },
      eligible: [],
      rejected: [],
      recommendedSingles: [],
      sameGameMultis: [],
      multiGame: {legs: [], gameCount: 0},
      shortCombos: {twoLeg: {legs: [], gameCount: 0}, threeLeg: {legs: [], gameCount: 0}},
      conflicts: [],
      findings: [],
    };
  }

  if (!verifiableLegs.length) {
    return {
      status: 'completed',
      asOf,
      minEdge: safeMinEdge,
      summary: {
        totalLegs: candidateLegs.length,
        eligibleLegs: 0,
        rejectedLegs: provenanceRejected.length,
        recommendedSingles: 0,
        recommendedSameGameMultis: 0,
        blockedSameGameMultis: 0,
        criticConflicts: 0,
        availabilityRisks: 0,
      },
      eligible: [],
      rejected: provenanceRejected,
      recommendedSingles: [],
      sameGameMultis: [],
      multiGame: {legs: [], gameCount: 0, ticketApproved: false},
      shortCombos: {twoLeg: {legs: [], gameCount: 0, ticketApproved: false}, threeLeg: {legs: [], gameCount: 0, ticketApproved: false}},
      conflicts: [],
      findings: [],
    };
  }

  const plan = buildTicketPlan(verifiableLegs.map(leg => ({...leg, sport})), {
    db,
    season,
    before: asOf,
    maxLegs,
    maxSameGameLegs,
    maxPerPlayer,
    minEdge: safeMinEdge,
    iterations,
    evaluatePick,
  });

  const isCallerSupplied = legs !== null && legs !== undefined;
  const decisionsMap = loadLatestDecisionsMap(db, {sport, season, asOf, legs: plan.eligible});
  const availabilityMap = loadAvailabilityMap(db, {season, asOf, legs: plan.eligible});
  const verifiedMap = isCallerSupplied
    ? loadVerifiedSelectionsMap(db, {sport, season, asOf, legs: plan.eligible})
    : null;

  const conflicts = [];
  const findings = [];

  const annotateLeg = leg => {
    const decKey = `${leg.gameId}|${leg.playerId || ''}|${leg.market}|${leg.side}|${leg.line ?? ''}`;
    const dec = decisionsMap.get(decKey) || {};
    const gameAvail = leg.playerId ? availabilityMap.get(`${leg.gameId || ''}|${leg.playerId}`) || null : null;
    const playerAvail = leg.playerId ? availabilityMap.get(`|${leg.playerId}`) || null : null;
    const avail = gameAvail && playerAvail
      ? (Date.parse(playerAvail.observedAt || '') > Date.parse(gameAvail.observedAt || '') ? playerAvail : gameAvail)
      : (gameAvail || playerAvail);
    const warnings = [];
    const criticDecision = dec.critic?.decision || null;
    const analystDecision = dec.analyst?.decision || null;

    let provenanceVerified = true;
    if (isCallerSupplied) {
      const candidates = verifiedMap.get(decKey) || [];
      provenanceVerified = candidates.some(
        c => Math.abs(c.odds - leg.odds) <= 1e-4
          && Math.abs(c.modelProbability - leg.modelProbability) <= 1e-4
          && Math.abs(c.edge - leg.edge) <= 1e-4
          && Math.abs(c.expectedValue - (leg.suppliedExpectedValue ?? leg.expectedValue)) <= 1e-4,
      );
      if (!provenanceVerified) {
        warnings.push('UNVERIFIED_LEG_PROVENANCE');
        const summary = `${leg.playerName || leg.playerId || leg.id} (${leg.market} ${leg.side}) could not be verified against pre-cutoff server selections.`;
        conflicts.push({type: 'TICKET_UNVERIFIED_PROVENANCE', severity: 'high', legId: leg.id, summary});
      }
    }

    if (criticDecision === 'unsupported') {
      warnings.push('CRITIC_UNSUPPORTED');
      const summary = `${leg.playerName || leg.playerId || leg.id} (${leg.market} ${leg.side}) was marked unsupported by Prediction Critic.`;
      conflicts.push({type: 'TICKET_CRITIC_CONFLICT', severity: 'high', legId: leg.id, summary});
      findings.push({
        findingType: 'TICKET_CRITIC_CONFLICT',
        severity: 'high',
        gameId: leg.gameId,
        playerId: leg.playerId,
        summary,
        recommendation: 'exclude_leg_from_ticket',
        evidenceIds: [],
      });
    }

    if (avail && ['out', 'doubtful', 'questionable'].includes(avail.status)) {
      const severity = avail.status === 'out' || avail.status === 'doubtful' ? 'high' : 'medium';
      warnings.push(`AVAILABILITY_${avail.status.toUpperCase()}`);
      const summary = `${leg.playerName || leg.playerId || leg.id} has ${avail.status} pre-cutoff availability (${avail.observedAt}).`;
      conflicts.push({type: 'TICKET_AVAILABILITY_RISK', severity, legId: leg.id, summary});
      findings.push({
        findingType: 'TICKET_AVAILABILITY_RISK',
        severity,
        gameId: leg.gameId,
        playerId: leg.playerId,
        summary,
        recommendation: severity === 'high' ? 'remove_unavailable_player_leg' : 'downgrade_or_verify_lineup',
        evidenceIds: [],
      });
    }

    return {
      ...leg,
      analystDecision,
      criticDecision,
      availabilityStatus: avail?.status || null,
      provenanceVerified,
      warnings,
      ticketApproved: provenanceVerified
        && !warnings.includes('CRITIC_UNSUPPORTED')
        && !warnings.includes('AVAILABILITY_OUT')
        && !warnings.includes('AVAILABILITY_DOUBTFUL')
        && !warnings.includes('AVAILABILITY_QUESTIONABLE'),
    };
  };

  const eligible = plan.eligible.map(annotateLeg);
  const eligibleById = new Map(eligible.map(l => [l.id, l]));
  const recommendedSingles = plan.singles
    .map(l => eligibleById.get(l.id) || l)
    .filter(l => l.ticketApproved !== false);

  const sameGameMultis = plan.sameGameMultis.map(group => {
    const annotatedLegs = group.legs.map(l => eligibleById.get(l.id) || l);
    const gatePassed = group.simulation?.qualityGate?.passed === true;
    const allApproved = annotatedLegs.every(l => l.ticketApproved !== false);
    if (!gatePassed) {
      const summary = `SGM for game ${group.gameId} failed simulation quality gate (${group.simulation?.qualityGate?.reason || 'unverified correlation'}).`;
      conflicts.push({type: 'TICKET_SGM_QUALITY_GATE_FAILED', severity: 'medium', gameId: group.gameId, summary});
      findings.push({
        findingType: 'TICKET_SGM_QUALITY_GATE_FAILED',
        severity: 'medium',
        gameId: group.gameId,
        summary,
        recommendation: 'split_sgm_into_singles',
        evidenceIds: [],
      });
    }
    return {
      ...group,
      legs: annotatedLegs,
      ticketApproved: gatePassed && allApproved,
    };
  });

  const gameCounts = new Map();
  for (const leg of eligible) gameCounts.set(leg.gameId, (gameCounts.get(leg.gameId) || 0) + 1);
  if (eligible.length >= 4) {
    for (const [gameId, count] of gameCounts.entries()) {
      if (count / eligible.length > 0.5) {
        const summary = `${count} of ${eligible.length} eligible legs are concentrated in game ${gameId}.`;
        conflicts.push({type: 'TICKET_CONCENTRATION_RISK', severity: 'medium', gameId, summary});
        findings.push({
          findingType: 'TICKET_CONCENTRATION_RISK',
          severity: 'medium',
          gameId,
          summary,
          recommendation: 'diversify_across_games',
          evidenceIds: [],
        });
      }
    }
  }

  const approvedByGame = [];
  const seenComboGames = new Set();
  for (const leg of recommendedSingles) {
    if (seenComboGames.has(leg.gameId)) continue;
    seenComboGames.add(leg.gameId);
    approvedByGame.push(leg);
  }
  const safeMultiLimit = Math.min(plan.limits.maxLegs, plan.limits.maxMultiLegs);
  const multiGameLegs = approvedByGame.slice(0, safeMultiLimit);
  const twoLegs = approvedByGame.slice(0, Math.min(2, safeMultiLimit));
  const threeLegs = approvedByGame.slice(0, Math.min(3, safeMultiLimit));

  const allRejected = [...provenanceRejected, ...plan.rejected]
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));

  return {
    status: 'completed',
    asOf,
    minEdge: safeMinEdge,
    summary: {
      totalLegs: candidateLegs.length,
      eligibleLegs: eligible.length,
      rejectedLegs: allRejected.length,
      recommendedSingles: recommendedSingles.length,
      recommendedSameGameMultis: sameGameMultis.filter(g => g.ticketApproved).length,
      blockedSameGameMultis: sameGameMultis.filter(g => !g.ticketApproved).length,
      criticConflicts: conflicts.filter(c => c.type === 'TICKET_CRITIC_CONFLICT').length,
      availabilityRisks: conflicts.filter(c => c.type === 'TICKET_AVAILABILITY_RISK').length,
    },
    eligible,
    rejected: allRejected,
    recommendedSingles,
    sameGameMultis,
    multiGame: {
      legs: multiGameLegs,
      gameCount: new Set(multiGameLegs.map(l => l.gameId)).size,
      ticketApproved: multiGameLegs.length >= 2,
    },
    shortCombos: {
      twoLeg: {legs: twoLegs, gameCount: new Set(twoLegs.map(l => l.gameId)).size, ticketApproved: twoLegs.length === 2 && safeMultiLimit >= 2},
      threeLeg: {legs: threeLegs, gameCount: new Set(threeLegs.map(l => l.gameId)).size, ticketApproved: threeLegs.length === 3 && safeMultiLimit >= 3},
    },
    conflicts,
    findings,
  };
}

function ticketRevision(analysis) {
  return crypto.createHash('sha256').update(JSON.stringify({
    status: analysis.status,
    skipReason: analysis.skipReason || null,
    minEdge: analysis.minEdge,
    summary: analysis.summary,
    eligible: analysis.eligible,
    recommendedSingles: analysis.recommendedSingles,
    sameGameMultis: analysis.sameGameMultis,
    multiGame: analysis.multiGame,
    shortCombos: analysis.shortCombos,
    rejected: analysis.rejected,
    conflicts: analysis.conflicts,
  })).digest('hex');
}

function runTicketAnalysisAgent(db, {
  sport = 'basketball',
  competition = 'global',
  season = '2026/27',
  legs = null,
  minEdge = DEFAULT_MIN_EDGE,
  maxLegs = 3,
  maxSameGameLegs = 3,
  maxPerPlayer = 1,
  now = new Date().toISOString(),
} = {}) {
  if (sport !== 'basketball') throw new Error('ticket analysis agent currently supports basketball only');
  assertGlobalCompetition(competition, 'ticket analysis agent');
  const analysis = analyzeTicket(db, {sport, season, legs, minEdge, maxLegs, maxSameGameLegs, maxPerPlayer, now});
  const revision = ticketRevision(analysis);

  return runAgent(db, {
    agentName: 'ticket-analysis',
    agentVersion: '1',
    sport,
    competition,
    season,
    scope: {competition, minEdge: analysis.minEdge, maxLegs, revision},
    now: analysis.asOf,
    execute: ({id: agentRunId}) => {
      if (analysis.findings.length) {
        recordAgentFindings(db, {agentRunId, findings: analysis.findings, now: analysis.asOf});
      }
      return {
        status: analysis.status,
        skipReason: analysis.skipReason || null,
        minEdge: analysis.minEdge,
        summary: analysis.summary,
        recommendedSingles: analysis.recommendedSingles,
        sameGameMultis: analysis.sameGameMultis,
        multiGame: analysis.multiGame,
        shortCombos: analysis.shortCombos,
        rejected: analysis.rejected,
        conflicts: analysis.conflicts,
      };
    },
  });
}

function getTicketAnalysisReport(db, {sport = 'basketball', season = '2026/27', minEdge = DEFAULT_MIN_EDGE} = {}) {
  if (sport !== 'basketball') throw new Error('ticket analysis agent currently supports basketball only');
  const safeMinEdge = Number.isFinite(Number(minEdge)) ? Math.max(0, Math.min(0.5, Number(minEdge))) : DEFAULT_MIN_EDGE;
  const latestRun = db.prepare(`SELECT id, started_at AS startedAt, completed_at AS completedAt, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs
    WHERE sport = ? AND season = ? AND agent_name = 'ticket-analysis' AND status IN ('completed', 'skipped')
    ORDER BY COALESCE(completed_at, started_at) DESC, id DESC
    LIMIT 1`).get(sport, season);

  const live = analyzeTicket(db, {sport, season, minEdge: safeMinEdge});
  const currentRevision = ticketRevision(live);
  let latestRevision = null;
  try { latestRevision = latestRun?.scopeJson ? JSON.parse(latestRun.scopeJson)?.revision || null : null; } catch {}

  if (latestRun?.resultJson && latestRevision === currentRevision) {
    const parsed = parseJson(latestRun.resultJson, {});
    return {
      sport,
      season,
      source: 'latest-run',
      runId: latestRun.id,
      generatedAt: latestRun.completedAt || latestRun.startedAt,
      status: parsed.status || live.status,
      skipReason: parsed.skipReason || null,
      minEdge: parsed.minEdge ?? safeMinEdge,
      summary: parsed.summary || live.summary,
      recommendedSingles: parsed.recommendedSingles || [],
      sameGameMultis: parsed.sameGameMultis || [],
      multiGame: parsed.multiGame || {legs: [], gameCount: 0},
      shortCombos: parsed.shortCombos || {twoLeg: {legs: [], gameCount: 0}, threeLeg: {legs: [], gameCount: 0}},
      rejected: parsed.rejected || [],
      conflicts: parsed.conflicts || [],
    };
  }

  return {
    sport,
    season,
    source: 'live-preview',
    runId: null,
    generatedAt: live.asOf,
    status: live.status,
    skipReason: live.skipReason || null,
    minEdge: live.minEdge,
    summary: live.summary,
    recommendedSingles: live.recommendedSingles,
    sameGameMultis: live.sameGameMultis,
    multiGame: live.multiGame,
    shortCombos: live.shortCombos,
    rejected: live.rejected,
    conflicts: live.conflicts,
  };
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--season') args.season = argv[++i];
    else if (argv[i] === '--min-edge') args.minEdge = Number(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runTicketAnalysisAgent(db, {sport: 'basketball', season, minEdge: args.minEdge ?? DEFAULT_MIN_EDGE});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Ticket analysis failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {analyzeTicket, getTicketAnalysisReport, runTicketAnalysisAgent};
