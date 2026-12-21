#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {getAgentInsights} = require('../agent-insights');
const {getAgentEffectiveness} = require('../agent-effectiveness');
const {getPostGameIntelligence} = require('../agent-postgame-report');
const {listUnifiedEdges} = require('../edges-workbench');
const {getStrategyReport} = require('./strategy-research');
const {getModelImprovementReport} = require('./model-improvement');
const {getTicketAnalysisReport} = require('./ticket-analysis');
const {recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_MIN_SAMPLE = 15;
const DEFAULT_MIN_EDGE = 0.03;

function pct(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? 'n/a'
    : `${(Number(value) * 100).toFixed(1)}%`;
}

function num(value, decimals = 2) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? 'n/a'
    : Number(value).toFixed(decimals);
}

const HEALTHY_STATUSES = new Set(['available', 'probable']);

function latestObservedTimestamp(db, {sport, season}) {
  const candidates = [
    db.prepare(`SELECT MAX(generated_at) AS ts FROM prediction_runs WHERE sport = ? AND season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(cutoff_at) AS ts FROM prediction_runs WHERE sport = ? AND season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(pp.generated_at) AS ts
      FROM player_predictions pp
      JOIN prediction_runs pr ON pr.id = pp.run_id
      WHERE pr.sport = ? AND pr.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(pp.cutoff_at) AS ts
      FROM player_predictions pp
      JOIN prediction_runs pr ON pr.id = pp.run_id
      WHERE pr.sport = ? AND pr.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(s.created_at) AS ts
      FROM prediction_selections s
      JOIN prediction_runs pr ON pr.id = s.run_id
      WHERE pr.sport = ? AND pr.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(s.quote_captured_at) AS ts
      FROM prediction_selections s
      JOIN prediction_runs pr ON pr.id = s.run_id
      WHERE pr.sport = ? AND pr.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(res.graded_at) AS ts
      FROM prediction_selection_results res
      JOIN prediction_selections s ON s.id = res.selection_id
      JOIN prediction_runs pr ON pr.id = s.run_id
      WHERE pr.sport = ? AND pr.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(pgl.updated_at) AS ts
      FROM player_game_lines pgl
      JOIN games g ON g.id = pgl.game_id
      WHERE g.sport = ? AND g.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(updated_at) AS ts FROM games WHERE sport = ? AND season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(observed_at) AS ts FROM player_injury_reports WHERE sport = ? AND season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(ml.captured_at) AS ts
      FROM market_lines ml
      JOIN games g ON g.id = ml.game_id
      WHERE g.sport = ? AND g.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(ad.decided_at) AS ts
      FROM agent_decisions ad
      JOIN agent_runs ar ON ar.id = ad.agent_run_id
      WHERE ar.sport = ? AND ar.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(COALESCE(af.updated_at, af.created_at)) AS ts
      FROM agent_findings af
      JOIN agent_runs ar ON ar.id = af.agent_run_id
      WHERE ar.sport = ? AND ar.season = ? AND ar.agent_name != 'daily-briefing'`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(COALESCE(completed_at, started_at)) AS ts
      FROM agent_runs
      WHERE sport = ? AND season = ? AND agent_name != 'daily-briefing'`).get(sport, season)?.ts,
  ].filter(Boolean);
  let latestMs = null;
  for (const raw of candidates) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && (latestMs === null || ms > latestMs)) latestMs = ms;
  }
  return latestMs;
}

function formatBriefingMarkdown({date, season, headline, actionItems, sections}) {
  const lines = [
    `# Daily Intelligence Briefing (${date}, ${season})`,
    '',
    `> ${headline}`,
    '',
    '## Priority Action Items',
  ];
  if (actionItems.length) {
    for (const item of actionItems) {
      lines.push(`- **[${item.priority.toUpperCase()}] ${item.category}:** ${item.summary}`);
    }
  } else {
    lines.push('- No urgent action items.');
  }

  lines.push(
    '',
    '## Slate & Tickets',
    `- **Edges (>= ${pct(sections.slateEdges.minEdge)}):** ${sections.slateEdges.approvedCount} approved bets from ${sections.slateEdges.totalEdges} model candidates`,
    `- **Ticket Readiness:** ${sections.tickets.recommendedSingles} approved singles, ${sections.tickets.recommendedSameGameMultis} approved SGMs (${sections.tickets.blockedSameGameMultis} blocked), ${sections.tickets.criticConflicts} critic conflicts, ${sections.tickets.availabilityRisks} availability risks`,
    `- **Injury Alerts:** ${sections.injuries.count} active pre-cutoff alerts`,
    '',
    '## Effectiveness & Model Health',
    `- **Baseline:** ${sections.effectiveness.baselineSettled} settled, ${pct(sections.effectiveness.baselineAccuracy)} accuracy, ${pct(sections.effectiveness.baselineRoi)} ROI`,
    `- **Analyst + Critic:** ${sections.effectiveness.analystCriticSettled} settled, ${pct(sections.effectiveness.analystCriticAccuracy)} accuracy, ${pct(sections.effectiveness.analystCriticRoi)} ROI`,
    `- **Post-Game:** ${sections.postgame.analyzedSelections} analyzed (${sections.postgame.wins}W / ${sections.postgame.losses}L, ${sections.postgame.minutesErrors} minutes misses)`,
    `- **Strategy:** ${sections.strategy.opportunities} opportunities, ${sections.strategy.risks} risks`,
    `- **Model Improvement:** ${sections.modelImprovement.proposals} proposals (ECE ${num(sections.modelImprovement.weightedCalibrationError, 4)}, Brier ${num(sections.modelImprovement.brierScore, 4)})`,
  );

  if (sections.slateEdges.topEdges.length) {
    lines.push('', sections.slateEdges.approvedCount ? '## Approved Bets' : '## Model Candidates (No Bet)');
    for (const e of sections.slateEdges.topEdges) {
      lines.push(`- **${e.playerName || e.fixture || 'Match'}** (${e.market} ${e.side} ${e.line ?? ''} @ ${num(e.odds)}): Model ${pct(e.modelProbability)}, Bookmaker ${pct(e.marketProbability)}, EV after market check ${pct(e.betExpectedValue)}, ${e.approved ? 'Bet' : 'No bet'}`);
    }
  }
  return lines.join('\n');
}

/**
 * Builds a unified pregame and postgame daily intelligence briefing from
 * agent health, slate edges, ticket readiness, injuries, effectiveness, strategy,
 * and model-improvement diagnostics.
 */
function buildDailyBriefing(db, {
  sport = 'basketball',
  season = '2026/27',
  now = new Date().toISOString(),
  minSample = DEFAULT_MIN_SAMPLE,
  minEdge = DEFAULT_MIN_EDGE,
  enforceCutoff = true,
} = {}) {
  if (!['basketball', 'football'].includes(sport)) throw new Error('daily briefing supports football or basketball');
  if (typeof season !== 'string' || !/^\d{4}\/\d{2}$/.test(season)) throw new Error('season must be YYYY/YY');
  const parsedNow = new Date(now);
  if (!Number.isFinite(parsedNow.getTime())) throw new Error('now must be a valid timestamp');
  const asOf = parsedNow.toISOString();
  if (enforceCutoff) {
    if (parsedNow.getTime() > Date.now()) {
      throw new Error('now cannot be in the future');
    }
    const latestMs = latestObservedTimestamp(db, {sport, season});
    if (latestMs !== null && parsedNow.getTime() < latestMs) {
      throw new Error('now cannot precede the latest prediction or agent data timestamp');
    }
  }
  const safeMinSample = Math.max(10, Math.min(100, Number(minSample) || DEFAULT_MIN_SAMPLE));
  const safeMinEdge = Number.isFinite(Number(minEdge)) ? Math.max(0, Math.min(0.5, Number(minEdge))) : DEFAULT_MIN_EDGE;

  const insights = getAgentInsights(db, {sport, season, limit: 50});
  const effectiveness = getAgentEffectiveness(db, {sport, season});
  const postgame = sport === 'basketball' ? getPostGameIntelligence(db, {sport, season, limit: 100}) : {summary: {}};
  const strategy = sport === 'basketball' ? getStrategyReport(db, {sport, season, minSample: safeMinSample}) : {opportunities: [], risks: [], calibrationAlerts: []};
  const modelImprovement = sport === 'basketball' ? getModelImprovementReport(db, {sport, season, minSample: safeMinSample}) : {proposals: [], weightedCalibrationError: null, brierScore: null};
  const ticketReport = sport === 'basketball' ? getTicketAnalysisReport(db, {sport, season, minEdge: safeMinEdge}) : {status: 'skipped', conflicts: [], summary: {}};

  const edgeResult = sport === 'basketball' ? listUnifiedEdges(db, {
    sport,
    season,
    cutoffAt: asOf,
    minEdge: safeMinEdge,
    limit: 1000,
  }) : {edges: [], counts: {}};
  const allEdges = Array.isArray(edgeResult) ? edgeResult : (edgeResult?.edges || []);
  const totalEdges = Number(edgeResult?.counts?.basketball ?? allEdges.length);
  const approvedEdges = allEdges.filter(e => e.approved);
  const topEdges = (approvedEdges.length ? approvedEdges : allEdges).slice(0, 5).map(e => ({
    id: e.id,
    playerName: e.playerName || null,
    fixture: e.fixture || null,
    market: e.market,
    side: e.side,
    line: e.line ?? null,
    odds: e.odds ?? null,
    modelProbability: e.modelProbability ?? null,
    edge: e.edge ?? null,
    expectedValue: e.expectedValue ?? null,
    marketProbability: e.marketProbability ?? null,
    betExpectedValue: e.betExpectedValue ?? null,
    approved: Boolean(e.approved),
    decisionReason: e.decisionReason ?? null,
  }));

  const injuryFreshStart = new Date(parsedNow.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const reportRows = db.prepare(`WITH ranked AS (
      SELECT canonical_player_id AS playerId, player_name AS playerName,
        team_name AS teamName, availability_status AS availabilityStatus, reported_status AS reportedStatus,
        detail, observed_at AS observedAt,
        ROW_NUMBER() OVER (
          PARTITION BY COALESCE(canonical_player_id, player_name)
          ORDER BY observed_at DESC, id DESC
        ) AS rn
      FROM player_injury_reports
      WHERE sport = ? AND season = ? AND observed_at >= ? AND observed_at <= ?
    )
    SELECT playerId, playerName, teamName, availabilityStatus, reportedStatus, detail, observedAt
    FROM ranked
    WHERE rn = 1
      AND LOWER(COALESCE(availabilityStatus, reportedStatus, '')) NOT IN ('', 'available', 'probable')
    ORDER BY observedAt DESC
    LIMIT 8`).all(sport, season, injuryFreshStart, asOf);
  const injuries = reportRows.map(r => ({
    playerId: r.playerId || null,
    playerName: r.playerName,
    teamName: r.teamName || null,
    status: r.availabilityStatus || r.reportedStatus,
    detail: r.detail || null,
    observedAt: r.observedAt,
  }));

  const recentWindowStart = new Date(parsedNow.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const runStats = db.prepare(`SELECT
      COUNT(*) AS executions,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
    FROM agent_runs
    WHERE sport = ? AND season = ? AND agent_name != 'daily-briefing'
      AND started_at >= ? AND started_at <= ?`).get(sport, season, recentWindowStart, asOf) || {};
  const openFindingsCount = Number(db.prepare(`SELECT COUNT(*) AS count
    FROM agent_findings af
    JOIN agent_runs ar ON ar.id = af.agent_run_id
    WHERE ar.sport = ? AND ar.season = ? AND ar.agent_name != 'daily-briefing' AND af.status = 'open' AND af.created_at <= ?`)
    .get(sport, season, asOf)?.count || 0);
  const totals = {
    executions: Number(runStats.executions || 0),
    completed: Number(runStats.completed || 0),
    failed: Number(runStats.failed || 0),
    skipped: Number(runStats.skipped || 0),
    openFindings: openFindingsCount,
  };
  const base = effectiveness.cohorts?.baseline || {};
  const both = effectiveness.cohorts?.analystCritic || {};
  const pg = postgame.summary || {};
  const ts = ticketReport.summary || {};

  const actionItems = [];
  if ((totals.failed || 0) > 0) {
    actionItems.push({
      priority: 'high',
      category: 'System Health',
      summary: `${totals.failed} agent execution(s) failed in the recent window; inspect AI Insights before trusting downstream outputs.`,
    });
  }
  for (const c of (ticketReport.conflicts || []).filter(item => item.severity === 'high').slice(0, 3)) {
    actionItems.push({priority: 'high', category: 'Ticket Guardrail', summary: c.summary});
  }
  for (const p of (modelImprovement.proposals || []).filter(item => item.severity === 'high').slice(0, 3)) {
    actionItems.push({priority: 'high', category: 'Model Drift', summary: p.summary});
  }
  for (const o of (strategy.opportunities || []).slice(0, 2)) {
    actionItems.push({
      priority: 'medium',
      category: 'Strategy Opportunity',
      summary: `${o.dimension} ${o.segment}: ${pct(o.simulatedRoi)} ROI across ${o.settledSelections} settled (${pct(o.accuracy)} accuracy).`,
    });
  }
  if (injuries.length) {
    actionItems.push({
      priority: 'medium',
      category: 'Availability',
      summary: `${injuries.length} active pre-cutoff injury/availability alert(s): ${injuries.slice(0, 3).map(i => `${i.playerName} (${i.status})`).join(', ')}.`,
    });
  }
  if (approvedEdges.length) {
    const lead = topEdges[0];
    actionItems.push({
      priority: 'info',
      category: 'Approved Bet',
      summary: `${lead.playerName || lead.fixture || 'Match'} ${lead.market} ${lead.side} ${lead.line ?? ''} @ ${num(lead.odds)} (${pct(lead.betExpectedValue)} EV after market check).`,
    });
  }

  const sections = {
    readiness: {
      executions: Number(totals.executions || 0),
      completed: Number(totals.completed || 0),
      failed: Number(totals.failed || 0),
      skipped: Number(totals.skipped || 0),
      openFindings: Number(totals.openFindings || 0),
    },
    slateEdges: {
      minEdge: safeMinEdge,
      totalEdges,
      approvedCount: approvedEdges.length,
      topEdges,
    },
    tickets: {
      status: ticketReport.status,
      recommendedSingles: Number(ts.recommendedSingles || 0),
      recommendedSameGameMultis: Number(ts.recommendedSameGameMultis || 0),
      blockedSameGameMultis: Number(ts.blockedSameGameMultis || 0),
      criticConflicts: Number(ts.criticConflicts || 0),
      availabilityRisks: Number(ts.availabilityRisks || 0),
    },
    injuries: {
      count: injuries.length,
      items: injuries,
    },
    effectiveness: {
      baselineSettled: Number(base.settledSelections || 0),
      baselineAccuracy: base.accuracy ?? null,
      baselineRoi: base.simulatedRoi ?? null,
      analystCriticSettled: Number(both.settledSelections || 0),
      analystCriticAccuracy: both.accuracy ?? null,
      analystCriticRoi: both.simulatedRoi ?? null,
    },
    postgame: {
      analyzedSelections: Number(pg.analyzedSelections || 0),
      wins: Number(pg.wins || 0),
      losses: Number(pg.losses || 0),
      minutesErrors: Number(pg.minutesErrors || 0),
    },
    strategy: {
      opportunities: (strategy.opportunities || []).length,
      risks: (strategy.risks || []).length,
      calibrationAlerts: (strategy.calibrationAlerts || []).length,
    },
    modelImprovement: {
      proposals: (modelImprovement.proposals || []).length,
      weightedCalibrationError: modelImprovement.weightedCalibrationError ?? null,
      brierScore: modelImprovement.brierScore ?? null,
    },
  };

  const date = asOf.slice(0, 10);
  const headline = `${approvedEdges.length ? `${approvedEdges.length} approved bets` : 'No bet'} from ${totalEdges} model candidate${totalEdges === 1 ? '' : 's'}, ${sections.tickets.recommendedSingles} approved singles, ${injuries.length} injury alerts, ${actionItems.filter(a => a.priority === 'high').length} high-priority items.`;
  const markdown = formatBriefingMarkdown({date, season, headline, actionItems, sections});

  return {
    sport,
    season,
    date,
    asOf,
    minSample: safeMinSample,
    minEdge: safeMinEdge,
    headline,
    actionItems,
    sections,
    markdown,
  };
}

function briefingRevision(briefing) {
  return crypto.createHash('sha256').update(JSON.stringify({
    date: briefing.date,
    minSample: briefing.minSample,
    minEdge: briefing.minEdge,
    headline: briefing.headline,
    actionItems: briefing.actionItems,
    sections: briefing.sections,
  })).digest('hex');
}

function runDailyBriefingAgent(db, {
  sport = 'basketball',
  competition = 'global',
  season = '2026/27',
  now = new Date().toISOString(),
  minSample = DEFAULT_MIN_SAMPLE,
  minEdge = DEFAULT_MIN_EDGE,
} = {}) {
  assertGlobalCompetition(competition, 'daily briefing');
  const briefing = buildDailyBriefing(db, {sport, season, now, minSample, minEdge, enforceCutoff: true});
  const revision = briefingRevision(briefing);

  return runAgent(db, {
    agentName: 'daily-briefing',
    agentVersion: '1',
    sport,
    competition,
    season,
    scope: {competition, date: briefing.date, minSample: briefing.minSample, minEdge: briefing.minEdge, revision},
    now: briefing.asOf,
    execute: ({id: agentRunId}) => {
      const highFindings = briefing.actionItems
        .filter(item => item.priority === 'high')
        .map(item => ({
          findingType: 'BRIEFING_HIGH_PRIORITY',
          severity: 'high',
          summary: `${item.category}: ${item.summary}`,
          recommendation: `review_${String(item.category).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
          evidenceIds: [],
        }));
      if (highFindings.length) {
        recordAgentFindings(db, {agentRunId, findings: highFindings, now: briefing.asOf});
      }
      return {
        status: 'completed',
        date: briefing.date,
        minSample: briefing.minSample,
        minEdge: briefing.minEdge,
        headline: briefing.headline,
        actionItems: briefing.actionItems,
        sections: briefing.sections,
        markdown: briefing.markdown,
      };
    },
  });
}

function getDailyBriefingReport(db, {
  sport = 'basketball',
  season = '2026/27',
  minSample = DEFAULT_MIN_SAMPLE,
  minEdge = DEFAULT_MIN_EDGE,
} = {}) {
  const live = buildDailyBriefing(db, {sport, season, minSample, minEdge});
  const currentRevision = briefingRevision(live);
  const latestRun = db.prepare(`SELECT id, started_at AS startedAt, completed_at AS completedAt, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs
    WHERE sport = ? AND season = ? AND agent_name = 'daily-briefing' AND status = 'completed'
    ORDER BY COALESCE(completed_at, started_at) DESC, id DESC
    LIMIT 1`).get(sport, season);

  let latestRevision = null;
  try { latestRevision = latestRun?.scopeJson ? JSON.parse(latestRun.scopeJson)?.revision || null : null; } catch {}

  if (latestRun?.resultJson && latestRevision === currentRevision) {
    const parsed = JSON.parse(latestRun.resultJson);
    return {
      sport,
      season,
      source: 'latest-run',
      runId: latestRun.id,
      generatedAt: latestRun.completedAt || latestRun.startedAt,
      date: parsed.date || live.date,
      minSample: parsed.minSample ?? live.minSample,
      minEdge: parsed.minEdge ?? live.minEdge,
      headline: parsed.headline || live.headline,
      actionItems: parsed.actionItems || [],
      sections: parsed.sections || live.sections,
      markdown: parsed.markdown || live.markdown,
    };
  }

  return {
    sport,
    season,
    source: 'live-preview',
    runId: null,
    generatedAt: live.asOf,
    date: live.date,
    minSample: live.minSample,
    minEdge: live.minEdge,
    headline: live.headline,
    actionItems: live.actionItems,
    sections: live.sections,
    markdown: live.markdown,
  };
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {markdown: false};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--season') args.season = argv[++i];
    else if (argv[i] === '--min-sample') args.minSample = Number(argv[++i]);
    else if (argv[i] === '--min-edge') args.minEdge = Number(argv[++i]);
    else if (argv[i] === '--markdown') args.markdown = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runDailyBriefingAgent(db, {
      sport: 'basketball',
      season,
      minSample: args.minSample ?? DEFAULT_MIN_SAMPLE,
      minEdge: args.minEdge ?? DEFAULT_MIN_EDGE,
    });
    if (args.markdown && result.result?.markdown) {
      process.stdout.write(`${result.result.markdown}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Daily briefing failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {buildDailyBriefing, getDailyBriefingReport, runDailyBriefingAgent};
