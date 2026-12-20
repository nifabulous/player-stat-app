#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentEvidence, recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');
const {loadPfContext, timestamp} = require('./pf-context');
const {DEFAULTS, scorePfPlayer} = require('./pf-model');
const {reconcileTeamMinutes} = require('../nba-specialist-minutes');
const {persistSpecialistForecasts, settleSpecialistForecasts, listSpecialistForecasts, specialistPerformance} = require('../specialist-forecasts');
const {formatSpecialistReport, getLatestSpecialistReport, getSpecialistReportByRunId} = require('../specialist-reports');

const AGENT_NAME = 'pf-specialist';
const AGENT_VERSION = '1';
const DEFAULT_HORIZON_HOURS = 24;
const MAX_HORIZON_HOURS = 72;

// A 4+ foul tail of at least 25% enters the high-foul shortlist; the stricter 35%
// level raises a research finding. Both are reported in every run so readers
// see exactly which cut was applied.
const THRESHOLDS = Object.freeze({highFoulShortlistP4Plus: 0.25, highFoulFindingP4Plus: 0.35, lowFoulShortlistP2Plus: 0.35});

function hours(value) {
  const number = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(number) || number <= 0 || number > MAX_HORIZON_HOURS) throw new Error(`hours must be between 1 and ${MAX_HORIZON_HOURS}`);
  return number;
}

function round(value, digits = 4) {
  if (!Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function stableCodes(codes = []) { return [...new Set(codes.filter(Boolean))]; }

function cleanProjection(item) {
  const output = {...item};
  output.expectedMinutesIfPlaying = output.expectedMinutesIfPlaying ?? output.expectedMinutes;
  output.expectedPersonalFoulsIfPlaying = output.expectedPersonalFoulsIfPlaying ?? output.expectedPersonalFouls;
  output.projectionCondition = output.reasonCodes?.includes('INJURY_OUT') ? 'excluded' : 'conditional-on-playing';
  output.availabilityConditional = output.injuryStatus === 'questionable';
  delete output._history;
  delete output._modelOptions;
  return output;
}

function applyFinalMinutes(item, minutes) {
  if (item.reasonCodes.includes('INJURY_OUT')) {
    const conditionalMinutes = item.conditionalMinutes ?? item.expectedMinutes;
    const conditionalFouls = item.expectedPersonalFouls ?? item.rawExpectedPersonalFouls;
    item.expectedMinutes = 0;
    item.rawExpectedPersonalFouls = 0;
    item.expectedPersonalFouls = 0;
    item.expectedFouls = 0;
    item.probabilities = {p1Plus: 0, p2Plus: 0, p3Plus: 0, p4Plus: 0, p5Plus: 0, p6Plus: 0};
    for (const key of ['p1Plus', 'p2Plus', 'p3Plus', 'p4Plus', 'p5Plus', 'p6Plus']) item[key] = 0;
    item.expectedMinutesIfPlaying = conditionalMinutes;
    item.expectedPersonalFoulsIfPlaying = conditionalFouls;
    item.projectionCondition = 'excluded';
    item.availabilityConditional = false;
    return;
  }
  const scored = scorePfPlayer(item._history, {...item._modelOptions, expectedMinutes: minutes, baseMinutes: item.conditionalMinutes});
  const contextCodes = item.reasonCodes.filter(code => ['INJURY_QUESTIONABLE', 'INJURY_OUT', 'TEAMMATE_OUT_CONTEXT'].includes(code));
  Object.assign(item, scored, {expectedMinutes: round(minutes, 2), reasonCodes: stableCodes([...scored.reasonCodes, ...contextCodes])});
  item.expectedMinutesIfPlaying = item.expectedMinutes;
  item.expectedPersonalFoulsIfPlaying = item.expectedPersonalFouls;
  item.projectionCondition = 'conditional-on-playing';
  item.availabilityConditional = item.injuryStatus === 'questionable';
}

function formatInjury(injury) {
  return injury ? {
    reportedStatus: injury.reportedStatus || injury.status,
    shortComment: injury.shortComment || null,
    source: injury.source || null,
    observedAt: injury.observedAt || null,
  } : null;
}

function availabilityFor(status) {
  if (status === 'out') return 'out';
  if (status === 'doubtful') return 'doubtful';
  if (status === 'questionable') return 'questionable';
  if (status === 'available') return 'confirmed-available';
  if (status === 'probable') return 'probable';
  if (status === 'unknown') return 'unverified';
  return 'no-report';
}

function shortlistEligibility(item) {
  const reasons = [];
  if (item.expectedMinutes < 15) reasons.push('MINUTES_BELOW_15');
  if (item.games < 8) reasons.push('PF_HISTORY_BELOW_8_GAMES');
  if (Number(item.recentAppearanceCount || 0) < 5) reasons.push('RECENT_APPEARANCES_BELOW_5');
  if (item.reasonCodes.includes('MISSING_PF_HISTORY')) reasons.push('MISSING_PF_HISTORY');
  if (item.reasonCodes.includes('INJURY_OUT') || item.reasonCodes.includes('INJURY_QUESTIONABLE')) reasons.push('AVAILABILITY_REVIEW');
  return {eligible: reasons.length === 0, reasons};
}

function runPfSpecialist(db, {
  sport = 'basketball', competition = 'global', season = '2026/27', gameId = null,
  now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS,
} = {}) {
  assertGlobalCompetition(competition, AGENT_NAME);
  const asOf = timestamp(now, 'now');
  const horizon = hours(horizonHours);
  return runAgent(db, {
    agentName: AGENT_NAME,
    agentVersion: AGENT_VERSION,
    sport,
    competition,
    season,
    scope: {gameId, asOf, horizonHours: horizon, mode: 'shadow', oddsFree: true},
    now: asOf,
    execute: ({id}) => {
      const context = loadPfContext(db, {season, asOf, horizonHours: horizon, gameId});
      if (!context.games.length) return {
        status: 'skipped', reason: 'no-upcoming-games', shadowOnly: true, oddsFree: true,
        asOf, dataCutoff: asOf, gamesCount: 0, analyzed: 0, projections: [], highFoulCandidates: [], lowFoulCandidates: [], injuryExcluded: [],
      };
      const projections = [];
      const teamMinutesSummary = [];
      const evidenceItems = [];
      const findings = [];
      for (const game of context.games) {
        const matchup = `${game.awayTeamName} @ ${game.homeTeamName}`;
        const sides = [
          {teamId: game.homeTeamId, teamName: game.homeTeamName, opponentId: game.awayTeamId, opponentName: game.awayTeamName},
          {teamId: game.awayTeamId, teamName: game.awayTeamName, opponentId: game.homeTeamId, opponentName: game.homeTeamName},
        ];
        for (const side of sides) {
          const teamItems = [];
          const opponentFactor = context.opponentFactorFor(side.opponentId);
          const roster = context.rosterByTeam.get(side.teamId) || [];
          for (const player of roster) {
            const history = context.playerHistory.get(player.playerId) || [];
            const injury = context.injuryFor(game.gameId, player.playerId);
            const status = injury?.status || null;
            const out = status === 'out' || status === 'doubtful';
            const questionable = status === 'questionable';
            const modelOptions = {
              leagueFoulRate: context.leagueFoulRate,
              leagueMinutes: context.leagueMinutes,
              opponentFactor,
              foulRateHalfLife: DEFAULTS.foulRateHalfLife,
              priorMinutes: DEFAULTS.priorMinutes,
              overdispersionPhi: DEFAULTS.overdispersionPhi,
              maxFouls: DEFAULTS.maxFouls,
              recentFormWindow: DEFAULTS.recentFormWindow,
              missingGames: context.playerMissing.get(player.playerId) || 0,
              position: player.position,
            };
            const scored = scorePfPlayer(history, modelOptions);
            const item = {
              gameId: game.gameId, scheduledAt: game.scheduledAt, matchup,
              playerId: player.playerId, playerName: player.playerName, teamName: side.teamName,
              opponentName: side.opponentName, position: player.position, teamSource: 'latest-pre-cutoff-game',
              injuryStatus: status, injuryReport: formatInjury(injury), availability: availabilityFor(status),
              ...scored, beneficiaryOf: [],
            };
            item._history = history;
            item._modelOptions = modelOptions;
            if (out) item.reasonCodes = stableCodes([...item.reasonCodes, 'INJURY_OUT']);
            else if (questionable) item.reasonCodes = stableCodes([...item.reasonCodes, 'INJURY_QUESTIONABLE']);
            teamItems.push(item);
          }
          const outPlayers = teamItems.filter(item => item.reasonCodes.includes('INJURY_OUT') && item.rawExpectedPersonalFouls > 0);
          for (const item of teamItems) {
            if (!item.reasonCodes.includes('INJURY_OUT') && outPlayers.length) {
              item.beneficiaryOf = outPlayers.map(player => player.playerName);
              item.reasonCodes = stableCodes([...item.reasonCodes, 'TEAMMATE_OUT_CONTEXT']);
            }
          }
          const summary = reconcileTeamMinutes(teamItems, {
            teamId: side.teamId,
            teamRecentGameIds: context.teamRecentGameIds.get(side.teamId) || [],
            playerPlayedGameIds: context.playerPlayedGameIds,
            onReconcile: applyFinalMinutes,
          });
          teamMinutesSummary.push({gameId: game.gameId, matchup, teamName: side.teamName, ...summary});
          for (const item of teamItems) {
            const clean = cleanProjection(item);
            clean.shortlistEligibility = shortlistEligibility(clean);
            projections.push(clean);
            evidenceItems.push({gameId: game.gameId, playerId: item.playerId, sourceType: 'model', sourceName: `${AGENT_NAME}-v${AGENT_VERSION}`, observedAt: asOf, payload: {...clean, dataCutoff: asOf}});
            if (item.reasonCodes.includes('INJURY_OUT')) findings.push({gameId: game.gameId, playerId: item.playerId, findingType: 'pf-injury-excluded', severity: 'low', summary: `${item.playerName} (${side.teamName}) excluded from active PF projections (${statusLabel(item.injuryStatus)})`, recommendation: 'Wait for confirmed availability.'});
            if ((item.probabilities?.p4Plus || 0) >= THRESHOLDS.highFoulFindingP4Plus && !item.reasonCodes.includes('INJURY_OUT')) findings.push({gameId: game.gameId, playerId: item.playerId, findingType: 'pf-high-tail', severity: 'informational', summary: `${item.playerName} projects ${round(item.expectedPersonalFouls, 2)} PF with ${round(item.probabilities.p4Plus * 100, 1)}% for 4+`, recommendation: 'Research-only high-foul tail signal; do not treat as a validated recommendation.'});
          }
        }
      }
      if (evidenceItems.length) recordAgentEvidence(db, {agentRunId: id, evidence: evidenceItems, now: asOf});
      if (findings.length) recordAgentFindings(db, {agentRunId: id, findings, now: asOf});
      const storage = persistSpecialistForecasts(db, {agentRunId: id, agentName: AGENT_NAME, modelVersion: AGENT_VERSION, season, forecastAt: asOf, dataCutoff: asOf, projections});
      projections.sort((left, right) => (right.expectedPersonalFouls || 0) - (left.expectedPersonalFouls || 0) || String(left.playerName).localeCompare(String(right.playerName)));
      const injuryExcluded = projections.filter(item => item.reasonCodes.includes('INJURY_OUT'));
      const highFoulSignals = projections.filter(item => !item.reasonCodes.includes('INJURY_OUT') && (item.probabilities?.p4Plus || 0) >= THRESHOLDS.highFoulShortlistP4Plus);
      const highFoulCandidates = highFoulSignals.filter(item => item.shortlistEligibility?.eligible);
      const highFoulShortlistExcluded = highFoulSignals.filter(item => !item.shortlistEligibility?.eligible);
      const lowFoulCandidates = projections.filter(item => item.shortlistEligibility?.eligible && !item.reasonCodes.includes('INJURY_OUT') && (item.probabilities?.p2Plus || 0) <= THRESHOLDS.lowFoulShortlistP2Plus);
      const lowFoulShortlistExcluded = projections.filter(item => !item.shortlistEligibility?.eligible && !item.reasonCodes.includes('INJURY_OUT') && (item.probabilities?.p2Plus || 0) <= THRESHOLDS.lowFoulShortlistP2Plus);
      const questionableCandidates = projections.filter(item => item.reasonCodes.includes('INJURY_QUESTIONABLE'));
      return {
        status: 'completed', shadowOnly: true, oddsFree: true, injuryAware: true, modelVersion: AGENT_VERSION,
        rosterSource: 'latest-pre-cutoff-game', asOf, dataCutoff: asOf, horizonHours: horizon,
        gamesCount: context.games.length, analyzed: projections.length,
        highFoulCandidatesCount: highFoulCandidates.length, highFoulCandidatesAllCount: highFoulSignals.length,
        highFoulShortlistExcludedCount: highFoulShortlistExcluded.length, lowFoulCandidatesCount: lowFoulCandidates.length,
        lowFoulShortlistExcludedCount: lowFoulShortlistExcluded.length, questionableCount: questionableCandidates.length,
        injuryExcludedCount: injuryExcluded.length, storage, coverage: context.coverage, teamMinutesSummary, thresholds: THRESHOLDS,
        highFoulCandidates, lowFoulCandidates, injuryExcluded, projections,
      };
    },
  });
}

function statusLabel(value) { return value || 'out'; }

function getLatestPfReport(db, {sport = 'basketball', season = '2026/27'} = {}) {
  return getLatestSpecialistReport(db, {agentName: AGENT_NAME, sport, season});
}

function getPfReportByRunId(db, {runId, sport = 'basketball', season = '2026/27'} = {}) {
  return getSpecialistReportByRunId(db, {agentName: AGENT_NAME, runId, sport, season});
}

function getPfHistory(db, options = {}) { return listSpecialistForecasts(db, {agentName: AGENT_NAME, ...options}); }
function getPfPerformance(db, options = {}) { return specialistPerformance(db, {agentName: AGENT_NAME, ...options}); }

function main() {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  const db = openDb(process.env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = readSport(db, 'basketball').meta.season || '2026/27';
    process.stdout.write(`${JSON.stringify(runPfSpecialist(db, {season}), null, 2)}\n`);
  } finally { db.close(); }
}

if (require.main === module) { try { main(); } catch (error) { process.stderr.write(`PF specialist failed: ${error.message}\n`); process.exitCode = 1; } }

module.exports = {
  AGENT_NAME,
  AGENT_VERSION,
  THRESHOLDS,
  getLatestPfReport,
  getPfHistory,
  getPfPerformance,
  getPfReportByRunId,
  runPfSpecialist,
  runPersonalFoulsSpecialist: runPfSpecialist,
  scorePfPlayer,
  settlePfForecasts: settleSpecialistForecasts,
};
