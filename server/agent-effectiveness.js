'use strict';

function parseJson(text, fallback = null) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function roundOrNull(value, decimals = 4) {
  return value === null || !Number.isFinite(value) ? null : Number(value.toFixed(decimals));
}

function confidenceBand(probability) {
  if (probability === null) return 'unknown';
  if (probability >= 0.8) return '80%+';
  if (probability >= 0.7) return '70-79%';
  if (probability >= 0.6) return '60-69%';
  if (probability >= 0.5) return '50-59%';
  return '<50%';
}

function effectiveProfit(row) {
  if (row.profit !== null) return row.profit;
  if (row.resultStatus === 'won') return row.odds !== null && row.odds > 1 ? row.odds - 1 : null;
  if (row.resultStatus === 'lost') return -1;
  if (row.resultStatus === 'push') return 0;
  return null;
}

function computeCohortMetrics(rows, baselineTotal) {
  const totalSelections = rows.length;
  const settledRows = rows.filter(r => r.resultStatus === 'won' || r.resultStatus === 'lost' || r.resultStatus === 'push');
  const settledSelections = settledRows.length;
  const wins = settledRows.filter(r => r.resultStatus === 'won').length;
  const losses = settledRows.filter(r => r.resultStatus === 'lost').length;
  const pushes = settledRows.filter(r => r.resultStatus === 'push').length;
  const decided = wins + losses;
  const accuracy = decided > 0 ? wins / decided : null;

  let totalProfit = 0;
  let pricedSettled = 0;
  let cumulative = 0;
  let peak = 0;
  let maxDrawdown = 0;
  const pricedItems = [];
  for (let i = 0; i < settledRows.length; i++) {
    const row = settledRows[i];
    const p = effectiveProfit(row);
    if (p === null) continue;
    pricedSettled++;
    const clusterKey = row.gameId || row.playerId || row.selectionId || `row:${i}`;
    pricedItems.push({p, clusterKey});
    totalProfit += p;
    cumulative += p;
    if (cumulative > peak) peak = cumulative;
    const dd = peak - cumulative;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }
  const meanRoi = pricedSettled > 0 ? totalProfit / pricedSettled : null;
  const clusterResiduals = new Map();
  if (meanRoi !== null) {
    for (const item of pricedItems) {
      clusterResiduals.set(item.clusterKey, (clusterResiduals.get(item.clusterKey) || 0) + (item.p - meanRoi));
    }
  }
  const roiClusters = clusterResiduals.size;
  let roiStdErr = null;
  if (pricedSettled > 1 && meanRoi !== null && roiClusters > 1) {
    let sumSqClusterResiduals = 0;
    for (const s of clusterResiduals.values()) sumSqClusterResiduals += s * s;
    const clusterVar = (roiClusters / (roiClusters - 1)) * (sumSqClusterResiduals / (pricedSettled * pricedSettled));
    roiStdErr = Math.sqrt(clusterVar);
  }

  const brierRows = settledRows.filter(r => (r.resultStatus === 'won' || r.resultStatus === 'lost') && r.modelProbability !== null);
  const brierScore = brierRows.length
    ? brierRows.reduce((sum, r) => {
      const y = r.resultStatus === 'won' ? 1 : 0;
      return sum + ((r.modelProbability - y) ** 2);
    }, 0) / brierRows.length
    : null;

  let calibrationError = null;
  if (brierRows.length) {
    const bins = new Map();
    for (const r of brierRows) {
      const bin = Math.min(4, Math.max(0, Math.floor(r.modelProbability * 5)));
      if (!bins.has(bin)) bins.set(bin, {n: 0, probSum: 0, winSum: 0});
      const entry = bins.get(bin);
      entry.n += 1;
      entry.probSum += r.modelProbability;
      entry.winSum += r.resultStatus === 'won' ? 1 : 0;
    }
    let ece = 0;
    for (const entry of bins.values()) {
      const avgConf = entry.probSum / entry.n;
      const avgAcc = entry.winSum / entry.n;
      ece += (entry.n / brierRows.length) * Math.abs(avgAcc - avgConf);
    }
    calibrationError = ece;
  }

  return {
    totalSelections,
    settledSelections,
    wins,
    losses,
    pushes,
    accuracy: roundOrNull(accuracy),
    simulatedRoi: meanRoi !== null ? roundOrNull(meanRoi) : null,
    simulatedRoiRaw: meanRoi,
    roiStdErr: roundOrNull(roiStdErr),
    roiStdErrRaw: roiStdErr,
    roiClusters,
    profit: pricedSettled > 0 ? roundOrNull(totalProfit) : null,
    brierScore: roundOrNull(brierScore),
    calibrationError: roundOrNull(calibrationError),
    calibrationErrorRaw: calibrationError,
    maxDrawdown: pricedSettled > 0 ? roundOrNull(maxDrawdown) : null,
    selectionCoverage: baselineTotal > 0 ? roundOrNull(totalSelections / baselineTotal) : null,
  };
}

function combinedDecision(analystDecision, criticDecision) {
  if (analystDecision === 'unsupported' || criticDecision === 'unsupported') return 'unsupported';
  if (analystDecision === 'uncertain' || analystDecision === 'wait' || criticDecision === 'uncertain' || criticDecision === 'wait') {
    return analystDecision === 'wait' || criticDecision === 'wait' ? 'wait' : 'uncertain';
  }
  if (analystDecision === 'supported' && criticDecision === 'supported') return 'supported';
  return 'pending';
}

function loadPregameSelections(db, sport, season) {
  return db.prepare(`WITH scoped_selections AS (
      SELECT s.id AS selectionId, s.game_id AS gameId, s.player_id AS playerId,
        s.market, s.side, s.line, s.odds, s.model_probability AS modelProbability,
        s.created_at AS createdAt, g.scheduled_at AS scheduledAt
      FROM prediction_selections s
      JOIN prediction_runs pr ON pr.id = s.run_id
      JOIN games g ON g.id = s.game_id
      WHERE pr.sport = ? AND pr.season = ?
        AND julianday(g.scheduled_at) IS NOT NULL
        AND julianday(pr.cutoff_at) < julianday(g.scheduled_at)
        AND julianday(s.quote_captured_at) <= julianday(pr.cutoff_at)
        AND julianday(s.created_at) <= julianday(pr.cutoff_at)
        AND julianday(s.created_at) < julianday(g.scheduled_at)
      -- Selections and prices are frozen at prediction_runs.cutoff_at; pre-tipoff agent decisions
      -- and research findings (decided_at / created_at < scheduled_at) evaluate those frozen selections.
    ), ranked_decisions AS (
      SELECT d.selection_id AS selectionId, r.agent_name AS agentName, d.decision,
        ROW_NUMBER() OVER (PARTITION BY d.selection_id, r.agent_name ORDER BY d.decided_at DESC, d.id DESC) AS dr
      FROM agent_decisions d
      JOIN agent_runs r ON r.id = d.agent_run_id
      JOIN scoped_selections ss ON ss.selectionId = d.selection_id
      WHERE r.sport = ? AND r.season = ?
        AND r.agent_name IN ('prediction-analyst', 'prediction-critic')
        AND julianday(d.decided_at) < julianday(ss.scheduledAt)
    ), latest_results AS (
      SELECT res.selection_id AS selectionId, res.status AS resultStatus, res.profit,
        ROW_NUMBER() OVER (PARTITION BY res.selection_id ORDER BY res.revision DESC) AS rr
      FROM prediction_selection_results res
      WHERE res.selection_id IN (SELECT selectionId FROM scoped_selections)
    ), pregame_research AS (
      SELECT DISTINCT ss.selectionId
      FROM scoped_selections ss
      JOIN agent_findings f ON (
        (f.game_id = ss.gameId AND (f.player_id IS NULL OR f.player_id = ss.playerId))
        OR (f.game_id IS NULL AND f.player_id = ss.playerId)
      )
      JOIN agent_runs r ON r.id = f.agent_run_id
      WHERE r.sport = ? AND r.season = ?
        AND r.agent_name IN ('nba-research', 'playing-minutes', 'market-intelligence')
        AND julianday(f.created_at) < julianday(ss.scheduledAt)
    )
    SELECT ss.*,
      ad.decision AS analystDecision,
      cd.decision AS criticDecision,
      lr.resultStatus,
      lr.profit,
      CASE WHEN prr.selectionId IS NOT NULL THEN 1 ELSE 0 END AS affectedByResearch
    FROM scoped_selections ss
    LEFT JOIN ranked_decisions ad ON ad.selectionId = ss.selectionId AND ad.agentName = 'prediction-analyst' AND ad.dr = 1
    LEFT JOIN ranked_decisions cd ON cd.selectionId = ss.selectionId AND cd.agentName = 'prediction-critic' AND cd.dr = 1
    LEFT JOIN latest_results lr ON lr.selectionId = ss.selectionId AND lr.rr = 1
    LEFT JOIN pregame_research prr ON prr.selectionId = ss.selectionId
    ORDER BY julianday(ss.scheduledAt) ASC, julianday(ss.createdAt) ASC, ss.selectionId ASC`)
    .all(sport, season, sport, season, sport, season)
    .map(row => ({
      selectionId: row.selectionId,
      gameId: row.gameId || null,
      playerId: row.playerId || null,
      market: row.market,
      odds: finiteOrNull(row.odds),
      modelProbability: finiteOrNull(row.modelProbability),
      confidenceBand: confidenceBand(finiteOrNull(row.modelProbability)),
      analystDecision: row.analystDecision || null,
      criticDecision: row.criticDecision || null,
      combinedDecision: combinedDecision(row.analystDecision || null, row.criticDecision || null),
      resultStatus: row.resultStatus || 'pending',
      profit: finiteOrNull(row.profit),
      affectedByResearch: Boolean(row.affectedByResearch),
    }));
}

function playingTimeImprovement(db, sport, season) {
  const minuteRuns = db.prepare(`SELECT ar.completed_at AS completedAt, ar.result_json AS resultJson
    FROM agent_runs ar
    WHERE ar.sport = ? AND ar.season = ? AND ar.agent_name = 'playing-minutes' AND ar.status = 'completed'
      AND ar.completed_at IS NOT NULL
    ORDER BY ar.completed_at DESC, ar.id DESC`).all(sport, season);

  const predRows = db.prepare(`SELECT pp.id, pp.actual_json AS actualJson, g.scheduled_at AS scheduledAt
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id
    JOIN games g ON g.id = pp.game_id
    WHERE pr.sport = ? AND pr.season = ?`).all(sport, season);
  const predCache = new Map(predRows.map(row => [row.id, row]));
  const latestByPrediction = new Map();

  for (const run of minuteRuns) {
    const runMs = Date.parse(run.completedAt || '');
    if (!Number.isFinite(runMs)) continue;
    const parsed = parseJson(run.resultJson, null);
    for (const a of Array.isArray(parsed?.assessments) ? parsed.assessments : []) {
      if (!a?.predictionId || latestByPrediction.has(a.predictionId)) continue;
      const base = finiteOrNull(a.baselineMinutes);
      const rev = finiteOrNull(a.revisedMinutes);
      if (base === null || rev === null) continue;
      const row = predCache.get(a.predictionId);
      const schedMs = row?.scheduledAt ? Date.parse(row.scheduledAt) : NaN;
      if (!Number.isFinite(schedMs) || runMs >= schedMs) continue;
      latestByPrediction.set(a.predictionId, {baselineMinutes: base, revisedMinutes: rev, actualJson: row.actualJson});
    }
  }
  if (!latestByPrediction.size) return {assessedCount: 0, settledCount: 0, baselineMae: null, revisedMae: null, maeImprovement: null};

  let assessedCount = 0;
  let settledCount = 0;
  let baselineErrSum = 0;
  let revisedErrSum = 0;
  for (const item of latestByPrediction.values()) {
    assessedCount++;
    const actual = parseJson(item.actualJson, null);
    const actualMin = finiteOrNull(actual?.minutes);
    if (actualMin === null) continue;
    settledCount++;
    baselineErrSum += Math.abs(item.baselineMinutes - actualMin);
    revisedErrSum += Math.abs(item.revisedMinutes - actualMin);
  }
  const baselineMae = settledCount > 0 ? roundOrNull(baselineErrSum / settledCount, 3) : null;
  const revisedMae = settledCount > 0 ? roundOrNull(revisedErrSum / settledCount, 3) : null;
  const maeImprovement = baselineMae !== null && revisedMae !== null ? roundOrNull(baselineMae - revisedMae, 3) : null;
  return {assessedCount, settledCount, baselineMae, revisedMae, maeImprovement};
}

function breakdownByKey(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()].map(([key, groupRows]) => {
    const baselineTotal = groupRows.length;
    const analystRows = groupRows.filter(r => r.analystDecision === 'supported');
    const bothRows = groupRows.filter(r => r.combinedDecision === 'supported');
    return {
      key,
      baseline: computeCohortMetrics(groupRows, baselineTotal),
      analyst: computeCohortMetrics(analystRows, baselineTotal),
      analystCritic: computeCohortMetrics(bothRows, baselineTotal),
    };
  }).sort((a, b) => b.baseline.totalSelections - a.baseline.totalSelections || String(a.key).localeCompare(String(b.key)));
}

function getAgentEffectiveness(db, {sport = 'basketball', season = '2026/27'} = {}) {
  const selections = loadPregameSelections(db, sport, season);
  const baselineTotal = selections.length;
  const analystRows = selections.filter(r => r.analystDecision === 'supported');
  const analystCriticRows = selections.filter(r => r.combinedDecision === 'supported');
  const rejectedRows = selections.filter(r => r.combinedDecision === 'unsupported');
  const downgradedRows = selections.filter(r => r.combinedDecision === 'uncertain' || r.combinedDecision === 'wait');
  const researchAffectedRows = selections.filter(r => r.affectedByResearch);

  const correctlyRejectedLosses = rejectedRows.filter(r => r.resultStatus === 'lost').length;
  const incorrectlyRejectedWins = rejectedRows.filter(r => r.resultStatus === 'won').length;
  const rejectedDecided = correctlyRejectedLosses + incorrectlyRejectedWins;

  return {
    sport,
    season,
    generatedAt: new Date().toISOString(),
    cohorts: {
      baseline: computeCohortMetrics(selections, baselineTotal),
      analyst: computeCohortMetrics(analystRows, baselineTotal),
      analystCritic: computeCohortMetrics(analystCriticRows, baselineTotal),
    },
    rejections: {
      totalRejected: rejectedRows.length,
      settledRejected: rejectedRows.filter(r => r.resultStatus === 'won' || r.resultStatus === 'lost' || r.resultStatus === 'push').length,
      losingCorrectlyRejected: correctlyRejectedLosses,
      winningIncorrectlyRejected: incorrectlyRejectedWins,
      rejectionPrecision: rejectedDecided > 0 ? roundOrNull(correctlyRejectedLosses / rejectedDecided) : null,
    },
    downgraded: computeCohortMetrics(downgradedRows, baselineTotal),
    researchImpact: computeCohortMetrics(researchAffectedRows, baselineTotal),
    playingTime: playingTimeImprovement(db, sport, season),
    byMarket: breakdownByKey(selections, r => r.market),
    byConfidenceBand: breakdownByKey(selections, r => r.confidenceBand),
  };
}

module.exports = {getAgentEffectiveness, computeCohortMetrics};
