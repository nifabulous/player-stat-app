'use strict';

const MAX_INSIGHT_EXECUTIONS = 10000;

function parseJsonSafe(text, fallback = null) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function durationMs(startedAt, completedAt) {
  const start = Date.parse(startedAt || '');
  const end = Date.parse(completedAt || '');
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
}

function runReason(row) {
  if (row.errorMessage) return row.errorMessage;
  const parsed = parseJsonSafe(row.resultJson, null);
  if (!parsed) return null;
  if (row.status === 'skipped') {
    if (parsed.reason) return String(parsed.reason);
    if (Number(parsed.analyzed) === 0) return 'Skipped: 0 selections to analyze';
    return 'Skipped by orchestration gate';
  }
  if (row.status === 'partial' && Array.isArray(parsed.failedAgents) && parsed.failedAgents.length) {
    return `Partial: failed agents (${parsed.failedAgents.join(', ')})`;
  }
  if (row.status === 'blocked' && Array.isArray(parsed.failedAgents) && parsed.failedAgents.length) {
    return `Blocked: ${parsed.failedAgents.join(', ')}`;
  }
  return null;
}

function normalizeRun(row) {
  return {
    id: row.id,
    agentName: row.agentName,
    agentVersion: row.agentVersion,
    status: row.status,
    provider: row.provider,
    model: row.model,
    inputTokens: row.inputTokens === null ? null : Number(row.inputTokens),
    outputTokens: row.outputTokens === null ? null : Number(row.outputTokens),
    costUsd: row.costUsd === null ? null : Number(row.costUsd),
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    durationMs: durationMs(row.startedAt, row.completedAt),
    errorMessage: row.errorMessage || null,
    reason: runReason(row),
  };
}

function emptyAgentSummary(agentName) {
  return {
    agentName,
    executions: 0,
    completed: 0,
    failed: 0,
    blocked: 0,
    partial: 0,
    skipped: 0,
    avgDurationMs: null,
    lastRun: null,
  };
}

function queryFindingDetails(db, sport, season, extraClause, limit = 30) {
  return db.prepare(`SELECT f.id, r.agent_name AS agentName, f.finding_type AS findingType, f.severity, f.summary,
      f.recommendation, f.status, f.game_id AS gameId, f.player_id AS playerId,
      COALESCE(cp.preferred_name, cp.display_name) AS playerName,
      CASE WHEN ht.name IS NOT NULL AND at.name IS NOT NULL THEN at.name || ' @ ' || ht.name ELSE NULL END AS fixture,
      f.created_at AS createdAt
    FROM agent_findings f
    JOIN agent_runs r ON r.id = f.agent_run_id
    LEFT JOIN canonical_players cp ON cp.id = f.player_id
    LEFT JOIN games g ON g.id = f.game_id
    LEFT JOIN canonical_teams ht ON ht.id = g.home_team_id
    LEFT JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE r.sport = ? AND r.season = ? ${extraClause}
    ORDER BY CASE f.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, f.created_at DESC
    LIMIT ?`).all(sport, season, limit);
}

function cohortMetrics(row) {
  const totalSelections = Number(row?.totalSelections || 0);
  const wins = Number(row?.wins || 0);
  const losses = Number(row?.losses || 0);
  const pushes = Number(row?.pushes || 0);
  const settled = wins + losses + pushes;
  const decidedCount = wins + losses;
  const profit = settled > 0 ? Number(Number(row?.profit || 0).toFixed(4)) : null;
  const accuracy = decidedCount > 0 ? wins / decidedCount : null;
  const roi = settled > 0 && profit !== null ? Number((profit / settled).toFixed(4)) : null;
  return {totalSelections, settled, wins, losses, pushes, accuracy, profit, roi};
}

function getAgentInsights(db, {sport = 'basketball', season = '2026/27', limit = 100} = {}) {
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  const totalRunCount = Number(db.prepare('SELECT COUNT(*) AS count FROM agent_runs WHERE sport = ? AND season = ?').get(sport, season).count || 0);
  if (totalRunCount > MAX_INSIGHT_EXECUTIONS) throw new Error(`agent insight history exceeds ${MAX_INSIGHT_EXECUTIONS} executions; narrow retention before loading insights`);

  const runRows = db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, status, provider, model,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cost_usd AS costUsd,
      started_at AS startedAt, completed_at AS completedAt, error_message AS errorMessage, result_json AS resultJson
    FROM agent_runs WHERE sport = ? AND season = ? ORDER BY started_at DESC, id DESC LIMIT ?`).all(sport, season, safeLimit);
  const runs = runRows.map(normalizeRun);

  const agents = new Map();
  const executionCounts = db.prepare(`SELECT agent_name AS agentName, status, COUNT(*) AS count,
      AVG(CASE WHEN completed_at IS NOT NULL THEN (julianday(completed_at) - julianday(started_at)) * 86400000 END) AS avgDurationMs
    FROM agent_runs WHERE sport = ? AND season = ? GROUP BY agent_name, status`).all(sport, season);
  for (const row of executionCounts) {
    if (!agents.has(row.agentName)) agents.set(row.agentName, emptyAgentSummary(row.agentName));
    const summary = agents.get(row.agentName);
    const count = Number(row.count || 0);
    summary.executions += count;
    if (row.status === 'completed') summary.completed += count;
    else if (row.status === 'failed') summary.failed += count;
    else if (row.status === 'blocked') summary.blocked += count;
    else if (row.status === 'partial') summary.partial += count;
    else if (row.status === 'skipped') summary.skipped += count;
  }

  const avgDurations = db.prepare(`SELECT agent_name AS agentName,
      AVG(CASE WHEN completed_at IS NOT NULL THEN (julianday(completed_at) - julianday(started_at)) * 86400000 END) AS avgDurationMs
    FROM agent_runs WHERE sport = ? AND season = ? GROUP BY agent_name`).all(sport, season);
  for (const row of avgDurations) {
    if (agents.has(row.agentName) && row.avgDurationMs !== null) {
      agents.get(row.agentName).avgDurationMs = Math.round(Number(row.avgDurationMs));
    }
  }

  const latestRuns = db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, status, provider, model,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cost_usd AS costUsd,
      started_at AS startedAt, completed_at AS completedAt, error_message AS errorMessage, result_json AS resultJson
    FROM (SELECT ar.*, ROW_NUMBER() OVER (PARTITION BY agent_name ORDER BY started_at DESC, id DESC) AS runRank
      FROM agent_runs ar WHERE sport = ? AND season = ?) ranked WHERE runRank = 1`).all(sport, season);
  for (const row of latestRuns) {
    if (!agents.has(row.agentName)) agents.set(row.agentName, emptyAgentSummary(row.agentName));
    agents.get(row.agentName).lastRun = normalizeRun(row);
  }

  const findings = db.prepare(`SELECT finding_type AS findingType, severity, f.status AS status, COUNT(*) AS count
    FROM agent_findings f JOIN agent_runs r ON r.id = f.agent_run_id
    WHERE r.sport = ? AND r.season = ? GROUP BY finding_type, severity, f.status ORDER BY count DESC, findingType ASC`).all(sport, season)
    .map(row => ({...row, count: Number(row.count || 0)}));

  const outstandingIssues = queryFindingDetails(db, sport, season, "AND f.status = 'open'", 30);
  const injuryFindings = queryFindingDetails(db, sport, season, "AND r.agent_name = 'nba-research'", 30);
  const rotationFindings = queryFindingDetails(db, sport, season, "AND r.agent_name = 'playing-minutes'", 30);

  const decisions = db.prepare(`WITH scoped_decisions AS (
      SELECT d.selection_id, d.decision
      FROM agent_decisions d
      JOIN agent_runs r ON r.id = d.agent_run_id
      WHERE r.sport = ? AND r.season = ?
    ), latest_results AS (
      SELECT r.selection_id, r.status
      FROM prediction_selection_results r
      WHERE r.selection_id IN (SELECT DISTINCT selection_id FROM scoped_decisions)
        AND r.revision = (SELECT MAX(r2.revision) FROM prediction_selection_results r2 WHERE r2.selection_id = r.selection_id)
    ) SELECT sd.decision, COUNT(*) AS total,
      SUM(CASE WHEN lr.status = 'won' THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN lr.status = 'lost' THEN 1 ELSE 0 END) AS losses,
      SUM(CASE WHEN lr.status = 'push' THEN 1 ELSE 0 END) AS pushes,
      SUM(CASE WHEN lr.status IS NULL THEN 1 ELSE 0 END) AS pending
    FROM scoped_decisions sd
    LEFT JOIN latest_results lr ON lr.selection_id = sd.selection_id
    GROUP BY sd.decision ORDER BY sd.decision`).all(sport, season)
    .map(row => ({decision: row.decision, total: Number(row.total || 0), wins: Number(row.wins || 0), losses: Number(row.losses || 0), pushes: Number(row.pushes || 0), pending: Number(row.pending || 0)}));

  const selectionAggregates = db.prepare(`WITH scoped_selections AS (
      SELECT s.id AS selectionId, s.odds, g.scheduled_at AS scheduledAt
      FROM prediction_selections s
      JOIN prediction_runs pr ON pr.id = s.run_id
      JOIN games g ON g.id = s.game_id
      WHERE pr.sport = ? AND pr.season = ?
        AND julianday(g.scheduled_at) IS NOT NULL
        AND julianday(pr.cutoff_at) < julianday(g.scheduled_at)
        AND julianday(s.quote_captured_at) <= julianday(pr.cutoff_at)
        AND julianday(s.created_at) < julianday(g.scheduled_at)
    ), latest_decisions AS (
      SELECT d.selection_id, d.decision,
        ROW_NUMBER() OVER (PARTITION BY d.selection_id ORDER BY d.decided_at DESC, d.id DESC) AS dr
      FROM agent_decisions d
      JOIN agent_runs r ON r.id = d.agent_run_id
      JOIN scoped_selections ss ON ss.selectionId = d.selection_id
      WHERE r.sport = ? AND r.season = ?
        AND julianday(d.decided_at) < julianday(ss.scheduledAt)
    ), latest_results AS (
      SELECT res.selection_id, res.status AS resultStatus, res.profit,
        ROW_NUMBER() OVER (PARTITION BY res.selection_id ORDER BY res.revision DESC) AS rr
      FROM prediction_selection_results res
      WHERE res.selection_id IN (SELECT selectionId FROM scoped_selections)
    ), joined AS (
      SELECT COALESCE(ld.decision, 'pending') AS decision,
        lr.resultStatus,
        CASE
          WHEN lr.profit IS NOT NULL THEN lr.profit
          WHEN lr.resultStatus = 'won' THEN ss.odds - 1
          WHEN lr.resultStatus = 'lost' THEN -1
          ELSE 0
        END AS effectiveProfit
      FROM scoped_selections ss
      LEFT JOIN latest_decisions ld ON ld.selection_id = ss.selectionId AND ld.dr = 1
      LEFT JOIN latest_results lr ON lr.selection_id = ss.selectionId AND lr.rr = 1
    )
    SELECT decision,
      COUNT(*) AS totalSelections,
      SUM(CASE WHEN resultStatus = 'won' THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN resultStatus = 'lost' THEN 1 ELSE 0 END) AS losses,
      SUM(CASE WHEN resultStatus = 'push' THEN 1 ELSE 0 END) AS pushes,
      SUM(CASE WHEN resultStatus IN ('won', 'lost', 'push') THEN effectiveProfit ELSE 0 END) AS profit
    FROM joined GROUP BY decision`).all(sport, season, sport, season);

  const selectionItems = db.prepare(`WITH scoped_selections AS (
      SELECT s.id AS selectionId, s.game_id, s.player_id, s.market, s.side, s.line, s.odds,
        s.model_probability AS modelProbability, s.edge, s.expected_value AS expectedValue, s.created_at AS createdAt,
        g.scheduled_at AS scheduledAt
      FROM prediction_selections s
      JOIN prediction_runs pr ON pr.id = s.run_id
      JOIN games g ON g.id = s.game_id
      WHERE pr.sport = ? AND pr.season = ?
        AND julianday(g.scheduled_at) IS NOT NULL
        AND julianday(pr.cutoff_at) < julianday(g.scheduled_at)
        AND julianday(s.quote_captured_at) <= julianday(pr.cutoff_at)
        AND julianday(s.created_at) < julianday(g.scheduled_at)
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT 80
    ), latest_decisions AS (
      SELECT d.selection_id, d.decision, d.reason_codes_json AS reasonCodesJson, d.decided_at AS decidedAt,
        ROW_NUMBER() OVER (PARTITION BY d.selection_id ORDER BY d.decided_at DESC, d.id DESC) AS dr
      FROM agent_decisions d
      JOIN agent_runs r ON r.id = d.agent_run_id
      JOIN scoped_selections ss ON ss.selectionId = d.selection_id
      WHERE r.sport = ? AND r.season = ?
        AND julianday(d.decided_at) < julianday(ss.scheduledAt)
    ), latest_results AS (
      SELECT res.selection_id, res.status AS resultStatus, res.profit, res.actual_value AS actualValue,
        ROW_NUMBER() OVER (PARTITION BY res.selection_id ORDER BY res.revision DESC) AS rr
      FROM prediction_selection_results res
      WHERE res.selection_id IN (SELECT selectionId FROM scoped_selections)
    )
    SELECT ss.selectionId, ss.market, ss.side, ss.line, ss.odds, ss.modelProbability,
      ss.edge, ss.expectedValue, ss.createdAt,
      COALESCE(cp.preferred_name, cp.display_name) AS playerName,
      CASE WHEN ht.name IS NOT NULL AND at.name IS NOT NULL THEN at.name || ' @ ' || ht.name ELSE NULL END AS fixture,
      g.scheduled_at AS scheduledAt,
      ld.decision, ld.reasonCodesJson, ld.decidedAt,
      lr.resultStatus, lr.profit, lr.actualValue
    FROM scoped_selections ss
    LEFT JOIN canonical_players cp ON cp.id = ss.player_id
    LEFT JOIN games g ON g.id = ss.game_id
    LEFT JOIN canonical_teams ht ON ht.id = g.home_team_id
    LEFT JOIN canonical_teams at ON at.id = g.away_team_id
    LEFT JOIN latest_decisions ld ON ld.selection_id = ss.selectionId AND ld.dr = 1
    LEFT JOIN latest_results lr ON lr.selection_id = ss.selectionId AND lr.rr = 1
    ORDER BY ss.createdAt DESC, ss.selectionId DESC`).all(sport, season, sport, season)
    .map(row => ({
      selectionId: row.selectionId,
      playerName: row.playerName || 'Unknown player',
      fixture: row.fixture || null,
      scheduledAt: row.scheduledAt || null,
      market: row.market,
      side: row.side,
      line: Number(row.line),
      odds: Number(row.odds),
      modelProbability: row.modelProbability === null ? null : Number(row.modelProbability),
      edge: row.edge === null ? null : Number(row.edge),
      expectedValue: row.expectedValue === null ? null : Number(row.expectedValue),
      decision: row.decision || 'pending',
      reasonCodes: parseJsonSafe(row.reasonCodesJson, []),
      decidedAt: row.decidedAt || null,
      resultStatus: row.resultStatus || 'pending',
      profit: row.profit === null ? null : Number(row.profit),
      actualValue: row.actualValue === null ? null : Number(row.actualValue),
    }));

  const evidenceSources = db.prepare(`SELECT e.source_type AS sourceType, COUNT(*) AS records,
      MAX(e.observed_at) AS latestObservedAt, MIN(e.source_url) AS sampleUrl
    FROM agent_evidence e JOIN agent_runs r ON r.id = e.agent_run_id
    WHERE r.sport = ? AND r.season = ?
    GROUP BY e.source_type ORDER BY records DESC, sourceType ASC`).all(sport, season)
    .map(row => ({...row, records: Number(row.records || 0)}));

  const evidenceCount = evidenceSources.reduce((sum, s) => sum + s.records, 0);
  const shortlistCount = Number(db.prepare(`SELECT COUNT(*) AS count FROM agent_shortlists s
    JOIN agent_runs r ON r.id = s.agent_run_id WHERE r.sport = ? AND r.season = ?`).get(sport, season)?.count || 0);

  const maybeInt = value => (value === null || value === undefined ? null : Number(value));
  const latestIntegrityRow = db.prepare(`SELECT id, started_at AS startedAt, status, result_json AS resultJson
    FROM agent_runs WHERE sport = ? AND season = ? AND agent_name = 'data-integrity'
    ORDER BY started_at DESC, id DESC LIMIT 1`).get(sport, season);
  const integrityParsed = latestIntegrityRow ? parseJsonSafe(latestIntegrityRow.resultJson, null) : null;
  const integrityReport = integrityParsed?.report || {};

  const aggByDecision = new Map(selectionAggregates.map(row => [row.decision, row]));
  const sumRows = rows => rows.reduce((acc, row) => ({
    totalSelections: acc.totalSelections + Number(row?.totalSelections || 0),
    wins: acc.wins + Number(row?.wins || 0),
    losses: acc.losses + Number(row?.losses || 0),
    pushes: acc.pushes + Number(row?.pushes || 0),
    profit: acc.profit + Number(row?.profit || 0),
  }), {totalSelections: 0, wins: 0, losses: 0, pushes: 0, profit: 0});
  const baselineAgg = sumRows(selectionAggregates);
  const acceptedAgg = aggByDecision.get('supported') || null;
  const rejectedAgg = aggByDecision.get('unsupported') || null;
  const downgradedAgg = sumRows([aggByDecision.get('uncertain'), aggByDecision.get('wait')].filter(Boolean));
  const pendingAgg = aggByDecision.get('pending') || null;
  const totalSelections = baselineAgg.totalSelections;
  const settledSelections = baselineAgg.wins + baselineAgg.losses + baselineAgg.pushes;
  const pendingDecisionCount = Number(pendingAgg?.totalSelections || 0);

  const activityStats = db.prepare(`SELECT
      AVG(CASE WHEN completed_at IS NOT NULL THEN (julianday(completed_at) - julianday(started_at)) * 86400000 END) AS avgDurationMs,
      SUM(COALESCE(input_tokens, 0)) AS totalInputTokens,
      SUM(COALESCE(output_tokens, 0)) AS totalOutputTokens,
      SUM(COALESCE(cost_usd, 0)) AS totalCostUsd
    FROM agent_runs WHERE sport = ? AND season = ?`).get(sport, season);
  const avgDurationMs = activityStats?.avgDurationMs === null || activityStats?.avgDurationMs === undefined
    ? null
    : Math.round(Number(activityStats.avgDurationMs));

  const totals = {
    executions: totalRunCount,
    completed: executionCounts.filter(row => row.status === 'completed').reduce((sum, row) => sum + Number(row.count || 0), 0),
    failed: executionCounts.filter(row => row.status === 'failed').reduce((sum, row) => sum + Number(row.count || 0), 0),
    blocked: executionCounts.filter(row => row.status === 'blocked').reduce((sum, row) => sum + Number(row.count || 0), 0),
    partial: executionCounts.filter(row => row.status === 'partial').reduce((sum, row) => sum + Number(row.count || 0), 0),
    skipped: executionCounts.filter(row => row.status === 'skipped').reduce((sum, row) => sum + Number(row.count || 0), 0),
    openFindings: findings.filter(row => row.status === 'open').reduce((sum, row) => sum + row.count, 0),
    decisions: decisions.reduce((sum, row) => sum + row.total, 0),
    evidence: evidenceCount,
    shortlists: shortlistCount,
    pendingSelections: pendingDecisionCount,
  };

  return {
    sport,
    season,
    generatedAt: new Date().toISOString(),
    limit: safeLimit,
    runs,
    totals,
    agents: [...agents.values()],
    findings,
    decisions,
    overview: {
      readiness: {
        runId: latestIntegrityRow?.id || null,
        checkedAt: latestIntegrityRow?.startedAt || null,
        status: latestIntegrityRow?.status || null,
        publicationAllowed: integrityParsed?.publicationAllowed ?? null,
        forecasts: maybeInt(integrityReport.forecasts),
        recommendations: maybeInt(integrityReport.recommendations),
        ledgerSelections: maybeInt(integrityReport.ledgerSelections),
        liveSelections: totalSelections,
        shortlists: shortlistCount,
        evidence: evidenceCount,
        staleQuotes: maybeInt(integrityReport.staleQuotes?.count),
        missingSelections: maybeInt(integrityReport.missingSelectionCount),
        unresolvedPlayers: maybeInt(integrityReport.unresolvedPlayers?.count),
        pendingSettlements: maybeInt(integrityReport.pendingSettlements?.count),
      },
      outstandingIssues,
    },
    activity: {
      avgDurationMs,
      totalInputTokens: Number(activityStats?.totalInputTokens || 0),
      totalOutputTokens: Number(activityStats?.totalOutputTokens || 0),
      totalCostUsd: Number(Number(activityStats?.totalCostUsd || 0).toFixed(6)),
    },
    research: {
      evidenceCount,
      sources: evidenceSources,
      injuries: injuryFindings,
      rotationChanges: rotationFindings,
    },
    selections: {
      counts: {
        total: totalSelections,
        accepted: Number(acceptedAgg?.totalSelections || 0),
        rejected: Number(rejectedAgg?.totalSelections || 0),
        downgraded: downgradedAgg.totalSelections,
        pending: pendingDecisionCount,
        settled: settledSelections,
      },
      items: selectionItems,
    },
    performance: {
      baseline: cohortMetrics(baselineAgg),
      agentAssisted: cohortMetrics(acceptedAgg),
      rejected: cohortMetrics(rejectedAgg),
      downgraded: cohortMetrics(downgradedAgg),
    },
  };
}

module.exports = {getAgentInsights};
