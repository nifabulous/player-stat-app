'use strict';

const {getAgentInsights} = require('../agent-insights');
const {getAgentEffectiveness} = require('../agent-effectiveness');
const {getPostGameIntelligence} = require('../agent-postgame-report');
const {getSelectionDecisionHistory} = require('../agent-selection-history');
const {getStrategyReport} = require('./strategy-research');
const {getModelImprovementReport} = require('./model-improvement');
const {getTicketAnalysisReport} = require('./ticket-analysis');
const {getDailyBriefingReport} = require('./daily-briefing');
const {listInjuryReports} = require('../injury-reports');
const {listUnifiedEdges} = require('../edges-workbench');

const DEFAULT_SUGGESTIONS = Object.freeze([
  'How are agents performing vs baseline?',
  'What are the top strategy opportunities and risks?',
  'Why did recent selections miss post-game?',
  'What injuries and readiness issues are open?',
  'Are there any approved bets right now?',
]);

function pct(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : `${(Number(value) * 100).toFixed(1)}%`;
}

function num(value, decimals = 2) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : Number(value).toFixed(decimals);
}

function classifyQuestion(question) {
  const q = String(question || '').toLowerCase();
  if (/\b(briefings?|daily summary|daily report|morning brief|today'?s brief)\b/.test(q)) return 'daily-briefing';
  if (/\b(tickets?|sgms?|same[- ]game[- ]multis?|parlays?|combos?|betslips?)\b/.test(q)) return 'ticket-analysis';
  if (/\b(edges?|winning path|props?|best plays?|picks?|bets?|ev)\b/.test(q)) return 'edges';
  if (/\b(injur\w*|questionable|out|doubtful|rotation|lineup)\b/.test(q)) return 'injuries';
  if (/\b(post-?game|error code|minutes miss)\b/.test(q)) return 'postgame';
  if (/\b(model\w*|improv\w*|bias|mae|rmse|interval coverage|challenger|retrain|drift)\b/.test(q)) return 'model-improvement';
  if (/\b(miss|missed)\b/.test(q)) return 'postgame';
  if (/\b(strateg\w*|opportunit\w*|risks?|calibrat\w*|holm|market breakdown|confidence band)\b/.test(q)) return 'strategy';
  if (/\b(roi|accuracy|brier|drawdown|baseline|critic|rejection precision|effectiv\w*|perform\w*)\b/.test(q)) return 'effectiveness';
  if (/\b(readiness|health|stale|unresolved|skipped|failed|activity|status)\b/.test(q)) return 'readiness';
  if (/\b(why|reject\w*|downgrad\w*|support\w*|decision\w*|explain)\b/.test(q)) return 'selection';
  return 'overview';
}

function findMatchingPlayer(db, question, sport) {
  const tokens = String(question || '')
    .replace(/[^a-zA-Z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .map(t => t.trim().toLowerCase())
    .filter(t => t.length >= 3 && !['why', 'was', 'did', 'the', 'for', 'and', 'with', 'about', 'what', 'how', 'rejected', 'downgraded', 'supported', 'props', 'player', 'miss', 'post', 'game'].includes(t));
  if (!tokens.length) return null;

  const players = db.prepare(`SELECT id, display_name AS displayName FROM canonical_players WHERE sport = ?`).all(sport);
  let matchedPlayer = null;
  let bestScore = 0;
  for (const p of players) {
    const name = String(p.displayName || '').toLowerCase();
    const score = tokens.reduce((acc, tok) => (name.includes(tok) ? acc + 1 : acc), 0);
    if (score > bestScore && (score >= 2 || tokens.some(t => t.length >= 5 && name.includes(t)))) {
      bestScore = score;
      matchedPlayer = p;
    }
  }
  return matchedPlayer;
}

function latestPregameInjury(playerInjuries, asOfIso) {
  const asOfMs = Date.parse(asOfIso || '');
  if (!Number.isFinite(asOfMs)) return null;
  let best = null;
  let bestMs = -Infinity;
  for (const r of playerInjuries) {
    const obsMs = Date.parse(r.observedAt || '');
    if (!Number.isFinite(obsMs) || obsMs > asOfMs) continue;
    if (obsMs > bestMs) {
      bestMs = obsMs;
      best = r;
    }
  }
  return best;
}

function findPlayerSelectionContext(db, player, sport, season) {
  const selections = db.prepare(`SELECT s.id AS selectionId, pr.cutoff_at AS cutoffAt, g.scheduled_at AS scheduledAt
    FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN games g ON g.id = s.game_id
    WHERE pr.sport = ? AND pr.season = ? AND s.player_id = ?
    ORDER BY julianday(g.scheduled_at) DESC, s.created_at DESC
    LIMIT 5`).all(sport, season, player.id);

  const playerInjuries = listInjuryReports(db, {season, limit: 200, latestOnly: false})
    .filter(r => r.playerId === player.id);

  const detailed = selections.map(row => {
    const history = getSelectionDecisionHistory(db, {selectionId: row.selectionId, sport});
    if (!history) return null;
    const asOf = row.cutoffAt || row.scheduledAt;
    const injury = latestPregameInjury(playerInjuries, asOf);
    return {history, cutoffAt: asOf, injury};
  }).filter(Boolean);

  return {selections: detailed};
}

function formatOverview(insights, eff, strategy) {
  const r = insights.overview?.readiness || {};
  const base = eff.cohorts?.baseline || {};
  const both = eff.cohorts?.analystCritic || {};
  return [
    `Data readiness: publication ${r.publicationAllowed ? 'allowed' : 'blocked'}, ${r.forecasts ?? 0} forecasts, ${r.liveSelections ?? r.ledgerSelections ?? 0} selections, ${r.staleQuotes ?? 0} stale quotes, ${insights.totals?.openFindings ?? 0} open findings.`,
    `Performance (${eff.season}): Baseline ${base.settledSelections ?? 0} settled (${pct(base.accuracy)} accuracy, ${pct(base.simulatedRoi)} ROI) vs Analyst+Critic ${both.settledSelections ?? 0} settled (${pct(both.accuracy)} accuracy, ${pct(both.simulatedRoi)} ROI).`,
    `Strategy: ${strategy.opportunities?.length ?? 0} Holm-significant opportunities, ${strategy.risks?.length ?? 0} ROI risks, ${strategy.calibrationAlerts?.length ?? 0} calibration watch alerts.`,
  ].join('\n');
}

function answerAnalystQuestion(db, {question, sport = 'basketball', season = '2026/27'} = {}) {
  if (sport !== 'basketball') throw new Error('conversational analyst currently supports basketball only');
  if (typeof season !== 'string' || !/^\d{4}\/\d{2}$/.test(season)) throw new Error('season must be YYYY/YY');
  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) throw new Error('question is required');
  if (cleanQuestion.length > 1000) throw new Error('question must be 1000 characters or fewer');

  const intent = classifyQuestion(cleanQuestion);
  const citations = [];
  const player = findMatchingPlayer(db, cleanQuestion, sport);

  if (intent === 'daily-briefing') {
    if (sport !== 'basketball') {
      return {sport, season, question: cleanQuestion, intent, answer: 'Daily intelligence briefing currently supports basketball only.', citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
    }
    const br = getDailyBriefingReport(db, {sport, season});
    citations.push({type: 'report', label: 'Daily briefing', id: br.runId || 'live-preview', detail: br.source});
    const lines = [`Daily briefing (${br.source}, ${br.date}): ${br.headline}`];
    for (const item of (br.actionItems || []).slice(0, 4)) {
      lines.push(`* [${item.priority}] ${item.category}: ${item.summary}`);
    }
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (intent === 'ticket-analysis') {
    if (sport !== 'basketball') {
      return {sport, season, question: cleanQuestion, intent, answer: 'Ticket analysis currently supports basketball only.', citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
    }
    const ta = getTicketAnalysisReport(db, {sport, season});
    citations.push({type: 'report', label: 'Ticket analysis', id: ta.runId || 'live-preview', detail: ta.source});
    const s = ta.summary || {};
    const lines = [
      `Ticket analysis (${ta.source}, ${s.eligibleLegs ?? 0}/${s.totalLegs ?? 0} eligible legs): ${s.recommendedSingles ?? 0} approved singles, ${s.recommendedSameGameMultis ?? 0} approved SGMs (${s.blockedSameGameMultis ?? 0} blocked), ${s.criticConflicts ?? 0} critic conflicts, ${s.availabilityRisks ?? 0} availability risks.`,
    ];
    for (const c of (ta.conflicts || []).slice(0, 3)) {
      lines.push(`* [${c.severity}] ${c.type}: ${c.summary}`);
    }
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (intent === 'edges') {
    // listUnifiedEdges() always returns an object with an edges array, never a bare array.
    const {edges: candidates} = listUnifiedEdges(db, {sport, season, minEdge: 0.03, limit: 500});
    const edges = player ? candidates.filter(e => e.playerId === player.id || e.playerName === player.displayName) : candidates;
    const approved = edges.filter(e => e.approved);
    if (!edges.length) {
      return {sport, season, question: cleanQuestion, intent, answer: `No priced pregame edges (>= 3% edge) are currently available${player ? ` for ${player.displayName}` : ''}.`, citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
    }
    const scope = player ? ` for ${player.displayName}` : '';
    const lines = [approved.length
      ? `${approved.length} approved bets${scope} from ${edges.length} model candidates:`
      : `No bet${scope}. The model has ${edges.length} candidates, but none passes the market check. The largest model gaps, for research only:`];
    for (const e of (approved.length ? approved : edges).slice(0, 5)) {
      lines.push(`* ${e.playerName || e.fixture || 'Match'}: ${e.market} ${e.side} ${e.line ?? ''} @ ${num(e.odds)} (model ${pct(e.modelProbability)}, bookmaker ${pct(e.marketProbability)}, EV after market check ${pct(e.betExpectedValue)}).`);
      citations.push({type: 'edge', label: `${e.playerName || e.fixture} ${e.market}`, id: e.selectionKey || e.id || e.market, detail: e.approved ? `EV ${pct(e.betExpectedValue)}` : 'No bet'});
    }
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (intent === 'injuries') {
    const injuries = listInjuryReports(db, {season, limit: 100, latestOnly: true});
    const scoped = player ? injuries.filter(r => r.playerId === player.id) : injuries;
    const active = scoped.filter(r => {
      const status = r.availabilityStatus || r.reportedStatus || '';
      return status && !/available|probable/i.test(status);
    });
    if (!active.length) {
      return {sport, season, question: cleanQuestion, intent, answer: `No active Out/Questionable/Doubtful injury snapshots are currently recorded${player ? ` for ${player.displayName}` : ''} in ${season}.`, citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
    }
    const lines = [`Active injury snapshots${player ? ` for ${player.displayName}` : ''} (${active.length} of ${scoped.length} latest reports):`];
    for (const r of active.slice(0, 8)) {
      const status = [r.availabilityStatus, r.reportedStatus].find(value => value && value !== 'unknown') || 'Awaiting confirmation';
      const detail = r.detail || r.shortComment || '';
      lines.push(`* ${r.playerName || r.playerId} (${r.teamName || r.teamId || 'n/a'}): ${status}${detail ? `, ${detail}` : ''} (observed ${r.observedAt || 'n/a'}).`);
      citations.push({type: 'injury', label: r.playerName || r.playerId, id: r.id || r.playerId, detail: `${status} (${r.observedAt || 'n/a'})`});
    }
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (intent === 'postgame') {
    const pg = getPostGameIntelligence(db, {sport, season, limit: 100});
    const s = pg.summary || {};
    const items = player
      ? (pg.items || []).filter(item => item.playerId === player.id || item.playerName === player.displayName)
      : (pg.items || []);
    citations.push({type: 'report', label: 'Post-game intelligence', id: 'post-game', detail: `${s.analyzedSelections ?? 0} analyzed`});
    const lines = [
      `Post-game intelligence (${season}): ${s.analyzedSelections ?? 0} analyzed selections, ${s.minutesErrors ?? 0} minutes misses, ${s.varianceLosses ?? 0} variance losses, ${s.processErrors ?? 0} process errors, ${s.wins ?? 0} wins.`,
    ];
    if (player && !items.length) {
      lines.push(`No settled post-game items matched ${player.displayName}.`);
    } else {
      for (const item of items.slice(0, 4)) {
        lines.push(`* ${item.playerName || item.fixture || 'Selection'} (${item.market}): ${item.classificationCode}, ${item.explanation || item.summary || 'settled'}.`);
      }
    }
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (intent === 'model-improvement') {
    if (sport !== 'basketball') {
      return {sport, season, question: cleanQuestion, intent, answer: 'Model improvement analysis currently supports basketball only.', citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
    }
    const mi = getModelImprovementReport(db, {sport, season, minSample: 15});
    citations.push({type: 'report', label: 'Model improvement', id: mi.runId || 'live-preview', detail: mi.source});
    const lines = [
      `Model improvement (${mi.source}, ${mi.totals?.settled ?? 0} settled predictions, ECE ${num(mi.weightedCalibrationError, 4)}, Brier ${num(mi.brierScore, 4)}): ${mi.proposals.length} improvement proposals.`,
    ];
    for (const p of mi.proposals.slice(0, 4)) {
      lines.push(`* [${p.severity}] ${p.type} (${p.target}): ${p.summary}`);
    }
    if (!mi.proposals.length) lines.push('* No model drift or calibration proposals triggered at the current minimum sample.');
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (intent === 'strategy') {
    const st = getStrategyReport(db, {sport, season, minSample: 15});
    citations.push({type: 'report', label: 'Strategy research', id: st.runId || 'live-preview', detail: st.source});
    const lines = [
      `Strategy research (${st.source}, min ${st.minSample} settled, ${st.analyzedSelections} analyzed): ${st.opportunities.length} Holm-significant opportunities, ${st.risks.length} ROI risks, ${(st.calibrationAlerts || []).length} calibration watch alerts.`,
    ];
    for (const o of st.opportunities.slice(0, 3)) {
      lines.push(`* Opportunity: ${o.dimension} ${o.segment}, ${pct(o.simulatedRoi)} ROI across ${o.settledSelections} selections (${o.roiClusters} games, Holm p=${num(o.adjustedPValue, 4)}).`);
    }
    for (const r of st.risks.slice(0, 3)) {
      lines.push(`* Risk: ${r.dimension} ${r.segment}, ${pct(r.simulatedRoi)} ROI across ${r.settledSelections} selections (${r.roiClusters} games, Holm p=${num(r.adjustedPValue, 4)}).`);
    }
    for (const c of (st.calibrationAlerts || []).slice(0, 2)) {
      lines.push(`* Calibration watch: ${c.dimension} ${c.segment}, ECE ${num(c.calibrationError, 4)} across ${c.settledSelections} selections.`);
    }
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (intent === 'effectiveness') {
    const eff = getAgentEffectiveness(db, {sport, season});
    const b = eff.cohorts?.baseline || {};
    const a = eff.cohorts?.analyst || {};
    const c = eff.cohorts?.analystCritic || {};
    const rej = eff.rejections || {};
    citations.push({type: 'report', label: 'Agent effectiveness', id: 'effectiveness', detail: `${b.settledSelections ?? 0} settled baseline`});
    const lines = [
      `Agent effectiveness (${season}):`,
      `* Baseline: ${b.settledSelections ?? 0} settled, ${pct(b.accuracy)} accuracy, ${pct(b.simulatedRoi)} ROI, Brier ${num(b.brierScore, 4)}, ECE ${num(b.calibrationError, 4)}.`,
      `* Analyst: ${a.settledSelections ?? 0} settled (${pct(a.selectionCoverage)} coverage), ${pct(a.accuracy)} accuracy, ${pct(a.simulatedRoi)} ROI.`,
      `* Analyst + Critic: ${c.settledSelections ?? 0} settled (${pct(c.selectionCoverage)} coverage), ${pct(c.accuracy)} accuracy, ${pct(c.simulatedRoi)} ROI.`,
      `* Rejections: ${rej.totalRejected ?? 0} rejected, rejection precision ${pct(rej.rejectionPrecision)} (${rej.losingCorrectlyRejected ?? 0} losses caught vs ${rej.winningIncorrectlyRejected ?? 0} wins rejected).`,
    ];
    return {sport, season, question: cleanQuestion, intent, answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  if (player && (intent === 'selection' || intent === 'overview')) {
    const ctx = findPlayerSelectionContext(db, player, sport, season);
    citations.push({type: 'player', label: player.displayName, id: player.id, detail: `${ctx.selections.length} recent selections`});
    const lines = [`Player context for ${player.displayName} (${season}):`];
    if (ctx.selections.length) {
      for (const entry of ctx.selections.slice(0, 3)) {
        const s = entry.history.selection || {};
        const decs = (entry.history.decisions || []).map(d => {
          const codes = Array.isArray(d.reasonCodes) && d.reasonCodes.length ? ` (${d.reasonCodes.join(', ')})` : '';
          return `${d.agentName}: ${d.decision}${codes}`;
        }).join('; ') || 'no agent decisions recorded';
        lines.push(`* ${s.market} ${s.side} ${s.line} @ ${s.odds ?? 'n/a'} (prob ${pct(s.modelProbability)}, cutoff ${entry.cutoffAt || 'n/a'}): ${decs}.`);
        if (entry.injury) {
          const injStatus = [entry.injury.availabilityStatus, entry.injury.reportedStatus].find(value => value && value !== 'unknown') || 'Awaiting confirmation';
          lines.push(`  Pre-cutoff injury (${entry.injury.observedAt}): ${injStatus}${entry.injury.detail ? `, ${entry.injury.detail}` : ''}.`);
          citations.push({type: 'injury', label: `${player.displayName} injury`, id: entry.injury.id || player.id, detail: `${injStatus} @ ${entry.injury.observedAt}`});
        }
        citations.push({type: 'selection', label: `${s.market} ${s.side} ${s.line}`, id: s.selectionId, detail: decs});
      }
    } else {
      lines.push('No frozen prediction selections recorded for this player in the selected season.');
    }
    return {sport, season, question: cleanQuestion, intent: 'player-lookup', answer: lines.join('\n'), citations, suggestions: DEFAULT_SUGGESTIONS, generatedAt: new Date().toISOString()};
  }

  const insights = getAgentInsights(db, {sport, season, limit: 100});
  const eff = getAgentEffectiveness(db, {sport, season});
  const strategy = getStrategyReport(db, {sport, season, minSample: 15});
  citations.push({type: 'report', label: 'AI Insights', id: 'insights', detail: `${insights.totals?.executions ?? 0} agent runs`});
  citations.push({type: 'report', label: 'Effectiveness', id: 'effectiveness', detail: `${eff.cohorts?.baseline?.settledSelections ?? 0} settled`});
  citations.push({type: 'report', label: 'Strategy', id: strategy.runId || 'live-preview', detail: strategy.source});
  return {
    sport,
    season,
    question: cleanQuestion,
    intent,
    answer: formatOverview(insights, eff, strategy),
    citations,
    suggestions: DEFAULT_SUGGESTIONS,
    generatedAt: new Date().toISOString(),
  };
}

module.exports = {
  DEFAULT_SUGGESTIONS,
  answerAnalystQuestion,
  classifyQuestion,
};
