'use strict';

const REASON_EXPLANATIONS = Object.freeze({
  MODEL_PROBABILITY_HIGH: 'Model win probability meets or exceeds the 65% support threshold.',
  MODEL_PROBABILITY_BELOW_SUPPORT_THRESHOLD: 'Model win probability is below the 65% support threshold.',
  MISSING_MODEL_PROBABILITY: 'Model win probability is missing on this selection.',
  POSITIVE_MODEL_EDGE: 'Model probability exceeds implied market probability by more than 5%.',
  EDGE_NOT_ABOVE_5_PERCENT: 'Model edge is 5% or lower against the recorded market price.',
  MISSING_EDGE: 'Model edge could not be computed for this selection.',
  MISSING_EXPECTED_VALUE: 'Expected value is missing. The Analyst requires a positive value.',
  NON_POSITIVE_EXPECTED_VALUE: 'Expected value is zero or negative at this price.',
  POSITIVE_EXPECTED_VALUE: 'Expected value is positive at the recorded decimal odds.',
  PLAYER_OUT: 'Player is listed as out in availability evidence.',
  PLAYER_QUESTIONABLE: 'Player availability is questionable and requires review.',
  AVAILABILITY_BLOCKS_SELECTION: 'Player availability status blocks supporting this selection.',
  AVAILABILITY_REQUIRES_REVIEW: 'Availability uncertainty requires caution or downgrade.',
  STALE_QUOTE: 'Market quote is older than 36 hours or missing a valid capture timestamp.',
  POST_CUTOFF_QUOTE: 'Market quote was captured after the prediction cutoff.',
  MISSING_QUOTE_TIME: 'Market quote timestamp is missing or invalid.',
  SMALL_HISTORICAL_SAMPLE: 'Fewer than 6 recent games are available for this stat line.',
  FRAGILE_HIT_MARGIN: 'Recent results cluster within 1 unit of the line (high near-miss rate).',
  RECENT_HIT_RATE_SUPPORT: 'Recent hit rate against this line is at least 70%.',
  RECENT_HIT_RATE_WEAK: 'Recent hit rate against this line is below 50%.',
  NEUTRAL_HIT_RATE: 'Recent hit rate against this line is between 50% and 70%.',
  STALE_OR_MISSING_AVAILABILITY: 'Availability evidence is stale or missing.',
  MISSING_MARKET_LINE: 'Market line is missing or non-numeric.',
  AWAITING_TEAM_REPORT: 'Awaiting a current, complete team report or direct player confirmation.',
  PRESUMED_AVAILABLE: 'Active roster, recent participation and no listing on a complete team report.',
  MISSING_AVAILABILITY: 'No recent availability status was recorded for the player.',
  AVAILABILITY_UNCONFIRMED: 'Player availability is not confirmed as available.',
});

function parseJson(text, fallback = []) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function maybeNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function explainCode(code) {
  if (Object.prototype.hasOwnProperty.call(REASON_EXPLANATIONS, code)) {
    return {code, text: REASON_EXPLANATIONS[code]};
  }
  const readable = String(code || '').replace(/_/g, ' ').toLowerCase();
  return {code, text: readable ? `${readable.charAt(0).toUpperCase()}${readable.slice(1)}.` : 'No explanation recorded.'};
}

function getSelectionDecisionHistory(db, {selectionId, sport = 'basketball'} = {}) {
  const cleanId = String(selectionId || '').trim();
  if (!cleanId || cleanId.length > 200) throw new Error('selectionId is required');

  const selection = db.prepare(`WITH latest_result AS (
      SELECT res.selection_id, res.status AS resultStatus, res.actual_value AS actualValue,
        res.profit, res.graded_at AS gradedAt,
        ROW_NUMBER() OVER (PARTITION BY res.selection_id ORDER BY res.revision DESC) AS rr
      FROM prediction_selection_results res
      WHERE res.selection_id = ?
    )
    SELECT s.id AS selectionId, s.game_id AS gameId, s.player_id AS playerId,
      s.provider, s.market, s.side, s.line, s.odds,
      s.model_probability AS modelProbability, s.edge, s.expected_value AS expectedValue,
      s.quote_captured_at AS quoteCapturedAt, s.created_at AS createdAt,
      pr.id AS predictionRunId, pr.sport, pr.season, pr.model_name AS modelName,
      pr.model_version AS modelVersion, pr.cutoff_at AS cutoffAt,
      g.scheduled_at AS scheduledAt,
      COALESCE(cp.preferred_name, cp.display_name) AS playerName,
      CASE WHEN ht.name IS NOT NULL AND at.name IS NOT NULL THEN at.name || ' @ ' || ht.name ELSE NULL END AS fixture,
      lr.resultStatus, lr.actualValue, lr.profit, lr.gradedAt
    FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id
    LEFT JOIN games g ON g.id = s.game_id
    LEFT JOIN canonical_players cp ON cp.id = s.player_id
    LEFT JOIN canonical_teams ht ON ht.id = g.home_team_id
    LEFT JOIN canonical_teams at ON at.id = g.away_team_id
    LEFT JOIN latest_result lr ON lr.selection_id = s.id AND lr.rr = 1
    WHERE s.id = ? AND pr.sport = ?`).get(cleanId, cleanId, sport);

  if (!selection) return null;

  const schedMs = selection.scheduledAt ? Date.parse(selection.scheduledAt) : NaN;
  const decisions = db.prepare(`SELECT d.id, d.agent_run_id AS agentRunId, r.agent_name AS agentName,
      r.agent_version AS agentVersion, d.decision, d.decision_version AS decisionVersion,
      d.supersedes_id AS supersedesId, d.decided_at AS decidedAt,
      d.reason_codes_json AS reasonCodesJson,
      d.supporting_evidence_json AS supportingEvidenceJson,
      d.opposing_evidence_json AS opposingEvidenceJson
    FROM agent_decisions d
    JOIN agent_runs r ON r.id = d.agent_run_id
    WHERE d.selection_id = ?
    ORDER BY d.decided_at ASC, d.id ASC`).all(cleanId).map(row => {
    const reasonCodes = parseJson(row.reasonCodesJson, []);
    const supportingEvidence = parseJson(row.supportingEvidenceJson, []);
    const opposingEvidence = parseJson(row.opposingEvidenceJson, []);
    const decidedMs = Date.parse(row.decidedAt || '');
    const isPregame = Number.isFinite(schedMs) && Number.isFinite(decidedMs) ? decidedMs < schedMs : null;
    return {
      id: row.id,
      agentRunId: row.agentRunId,
      agentName: row.agentName,
      agentVersion: row.agentVersion,
      decision: row.decision,
      decisionVersion: row.decisionVersion,
      supersedesId: row.supersedesId || null,
      decidedAt: row.decidedAt,
      isPregame,
      reasonCodes,
      supportingEvidence,
      opposingEvidence,
      explanations: reasonCodes.map(explainCode),
    };
  });

  const findings = db.prepare(`SELECT f.id, r.agent_name AS agentName, f.finding_type AS findingType,
      f.severity, f.summary, f.recommendation, f.status, f.created_at AS createdAt
    FROM agent_findings f
    JOIN agent_runs r ON r.id = f.agent_run_id
    WHERE r.sport = ? AND r.season = ?
      AND (
        (f.game_id = ? AND (f.player_id IS NULL OR f.player_id = ?))
        OR (f.game_id IS NULL AND f.player_id = ?)
      )
      AND (? IS NOT NULL AND julianday(f.created_at) <= julianday(?))
      AND (? IS NULL OR julianday(f.created_at) < julianday(?))
    ORDER BY f.created_at DESC, f.id DESC
    LIMIT 20`).all(
    selection.sport,
    selection.season,
    selection.gameId,
    selection.playerId,
    selection.playerId,
    selection.cutoffAt || null,
    selection.cutoffAt || null,
    selection.scheduledAt || null,
    selection.scheduledAt || null,
  );

  const pregameDecisions = decisions.filter(d => d.isPregame === true);
  const latestOf = (list, agent) => list.filter(d => d.agentName === agent).at(-1)?.decision || null;
  const latestDecision = decisions.at(-1)?.decision || 'pending';
  const latestPregameDecision = pregameDecisions.at(-1)?.decision || 'pending';

  return {
    selection: {
      selectionId: selection.selectionId,
      gameId: selection.gameId,
      playerId: selection.playerId,
      playerName: selection.playerName || 'Unknown player',
      fixture: selection.fixture || null,
      scheduledAt: selection.scheduledAt || null,
      sport: selection.sport,
      season: selection.season,
      modelName: selection.modelName,
      modelVersion: selection.modelVersion,
      cutoffAt: selection.cutoffAt,
      quoteCapturedAt: selection.quoteCapturedAt,
      createdAt: selection.createdAt,
      provider: selection.provider,
      market: selection.market,
      side: selection.side,
      line: maybeNumber(selection.line),
      odds: maybeNumber(selection.odds),
      modelProbability: maybeNumber(selection.modelProbability),
      edge: maybeNumber(selection.edge),
      expectedValue: maybeNumber(selection.expectedValue),
      resultStatus: selection.resultStatus || 'pending',
      actualValue: maybeNumber(selection.actualValue),
      profit: maybeNumber(selection.profit),
      gradedAt: selection.gradedAt || null,
    },
    summary: {
      decisionCount: decisions.length,
      latestDecision,
      latestPregameDecision,
      analystDecision: latestOf(pregameDecisions, 'prediction-analyst'),
      criticDecision: latestOf(pregameDecisions, 'prediction-critic'),
      hasPostTipoffDecision: decisions.some(d => d.isPregame === false),
    },
    decisions,
    findings,
  };
}

module.exports = {REASON_EXPLANATIONS, explainCode, getSelectionDecisionHistory};
