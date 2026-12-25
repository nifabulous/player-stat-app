'use strict';

const {getAgentInsights} = require('./agent-insights');
const {getAgentEffectiveness} = require('./agent-effectiveness');
const {getSelectionDecisionHistory} = require('./agent-selection-history');
const {ALLOWED_CODES, getPostGameIntelligence} = require('./agent-postgame-report');
const {getStrategyReport} = require('./agents/strategy-research');
const {getModelImprovementReport} = require('./agents/model-improvement');
const {analyzeTicket, getTicketAnalysisReport} = require('./agents/ticket-analysis');
const {getDailyBriefingReport, runDailyBriefingAgent} = require('./agents/daily-briefing');
const {getLatestThreePmReport, getThreePmReportByRunId, runThreePmSpecialist} = require('./agents/three-pm-specialist');
const {evaluateFrozenThreePm} = require('./agents/three-pm-eval');
const {answerAnalystQuestion} = require('./agents/conversational-analyst');
const {handlePfRequest} = require('./agents/pf-route');
const {handleBasketballStatRequest} = require('./agents/basketball-stat-route');
const {handleBasketballGameRequest} = require('./agents/basketball-game-route');
const {handleAlternateLinesRequest} = require('./alternate-lines-route');
const {getSpecialistChanges, AGENTS: SPECIALIST_AGENTS} = require('./agents/specialist-changes');
const {DEFAULT_DAYS, MAX_DAYS, getPlayerChanges, readPlayerIds} = require('./agents/player-changes');
const {memoByDbVersion} = require('./read-cache');

async function handleAgentInsightsRequest({db, url, req, readJsonBody, send}) {
  if (url.pathname === '/api/agents/three-pm/eval') {
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET for /api/agents/three-pm/eval'});
    const reqSport = url.searchParams.get('sport') || 'basketball';
    if (reqSport !== 'basketball') return send(400, {error: '3PM evaluation currently supports basketball only'});
    const seasonText = url.searchParams.get('season');
    if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
    const ver = url.searchParams.get('agentVersion');
    return send(200, evaluateFrozenThreePm(db, {season: seasonText || '2026/27', ...(ver ? {agentVersion: ver} : {})}));
  }
  if (url.pathname === '/api/agents/specialist-changes') {
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET for /api/agents/specialist-changes'});
    const agent = url.searchParams.get('agent');
    if (!Object.prototype.hasOwnProperty.call(SPECIALIST_AGENTS, agent || '')) return send(400, {error: `agent must be one of: ${Object.keys(SPECIALIST_AGENTS).join(', ')}`});
    const reqSport = url.searchParams.get('sport') || 'basketball';
    if (reqSport !== 'basketball') return send(400, {error: 'specialist changes currently support basketball only'});
    const seasonText = url.searchParams.get('season');
    if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
    const baseRunId = url.searchParams.get('baseRunId');
    if (baseRunId !== null && (baseRunId.length > 200 || !/^[A-Za-z0-9._-]+$/.test(baseRunId))) return send(400, {error: 'baseRunId is invalid'});
    return send(200, getSpecialistChanges(db, {agent, sport: reqSport, season: seasonText || '2026/27', baseRunId}));
  }
  if (url.pathname === '/api/agents/player-changes') {
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET for /api/agents/player-changes'});
    if ((url.searchParams.get('sport') || 'basketball') !== 'basketball') return send(400, {error: 'player changes currently support basketball only'});
    const season = url.searchParams.get('season') ?? '2026/27';
    if (!/^\d{4}\/\d{2}$/.test(season)) return send(400, {error: 'season must be YYYY/YY'});
    const daysText = url.searchParams.get('days') ?? String(DEFAULT_DAYS);
    const days = /^\d{1,2}$/.test(daysText) ? Number(daysText) : 0;
    if (days < 1 || days > MAX_DAYS) return send(400, {error: `days must be between 1 and ${MAX_DAYS}`});
    const {ids, error} = readPlayerIds(url.searchParams.get('players'));
    if (error) return send(400, {error});
    // The next game and the change window depend on the clock, so a stored answer lasts one minute at most.
    return send(200, memoByDbVersion(db, `player-changes|${JSON.stringify([season, days, ids])}`, () => getPlayerChanges(db, {playerIds: ids, season, days}), {maxAgeMs: 60_000}));
  }
  if (url.pathname === '/api/agents/pf' || url.pathname.startsWith('/api/agents/pf/')) {
    return handlePfRequest({db, url, req, readJsonBody, send});
  }
  if (url.pathname === '/api/agents/basketball-specialists') {
    return handleBasketballStatRequest({db, url, req, readJsonBody, send});
  }
  if (url.pathname === '/api/agents/basketball-games' || url.pathname === '/api/agents/basketball-games/backtest') {
    return handleBasketballGameRequest({db, url, req, readJsonBody, send});
  }
  if (url.pathname === '/api/agents/alternate-lines') {
    return handleAlternateLinesRequest({db, url, req, readJsonBody, send});
  }
  if (url.pathname === '/api/agents/three-pm') {
    if (req?.method === 'POST') {
      let body;
      try { body = await readJsonBody(req); }
      catch (error) { return send(400, {error: error.message}); }
      const reqSport = body?.sport || url.searchParams.get('sport') || 'basketball';
      if (reqSport !== 'basketball') return send(400, {error: '3PM specialist currently supports basketball only'});
      const reqSeason = body?.season || url.searchParams.get('season') || '2026/27';
      if (!/^\d{4}\/\d{2}$/.test(reqSeason)) return send(400, {error: 'season must be YYYY/YY'});
      const horizonHours = body?.horizonHours === undefined ? 24 : Number(body.horizonHours);
      if (!Number.isFinite(horizonHours) || horizonHours <= 0 || horizonHours > 72) {
        return send(400, {error: 'horizonHours must be between 1 and 72'});
      }
      if (body?.now !== undefined && body?.now !== null) {
        const parsedNowMs = Date.parse(body.now);
        if (!Number.isFinite(parsedNowMs)) return send(400, {error: 'now must be a valid timestamp'});
        if (parsedNowMs > Date.now()) return send(400, {error: 'now cannot be in the future'});
      }
      try {
        const run = runThreePmSpecialist(db, {
          sport: reqSport,
          season: reqSeason,
          horizonHours,
          ...(body?.gameId ? {gameId: String(body.gameId)} : {}),
          ...(body?.now ? {now: body.now} : {}),
        });
        const report = getThreePmReportByRunId(db, {runId: run.id, sport: reqSport, season: reqSeason});
        return report ? send(200, report) : send(404, {error: '3PM specialist run not found'});
      } catch (error) {
        return send(400, {error: error.message});
      }
    }
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET or POST for /api/agents/three-pm'});
    const reqSport = url.searchParams.get('sport') || 'basketball';
    if (reqSport !== 'basketball') return send(400, {error: '3PM specialist currently supports basketball only'});
    const seasonText = url.searchParams.get('season');
    if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
    const season = seasonText || '2026/27';
    const runIdParam = url.searchParams.get('runId');
    if (runIdParam !== null) {
      const trimmedRunId = runIdParam.trim();
      if (!trimmedRunId || trimmedRunId.length > 200 || !/^[A-Za-z0-9._-]+$/.test(trimmedRunId)) {
        return send(400, {error: 'runId must be a valid run identifier'});
      }
      const report = getThreePmReportByRunId(db, {runId: trimmedRunId, sport: reqSport, season});
      return report ? send(200, report) : send(404, {error: '3PM specialist run not found'});
    }
    return send(200, getLatestThreePmReport(db, {sport: reqSport, season}));
  }
  if (url.pathname === '/api/agents/chat') {
    if (req?.method !== 'POST') return send(405, {error: 'use POST for /api/agents/chat'});
    let body;
    try { body = await readJsonBody(req); }
    catch (error) { return send(400, {error: error.message}); }
    const sport = body?.sport || url.searchParams.get('sport') || 'basketball';
    const season = body?.season || url.searchParams.get('season') || '2026/27';
    try {
      return send(200, answerAnalystQuestion(db, {question: body?.question, sport, season}));
    } catch (error) {
      return send(400, {error: error.message});
    }
  }
  if (url.pathname === '/api/agents/ticket-analysis') {
    if (req?.method === 'POST') {
      let body;
      try { body = await readJsonBody(req); }
      catch (error) { return send(400, {error: error.message}); }
      const reqSport = body?.sport || url.searchParams.get('sport') || 'basketball';
      if (reqSport !== 'basketball') return send(400, {error: 'ticket analysis agent currently supports basketball only'});
      const reqSeason = body?.season || url.searchParams.get('season') || '2026/27';
      if (!/^\d{4}\/\d{2}$/.test(reqSeason)) return send(400, {error: 'season must be YYYY/YY'});
      if (body?.minEdge !== undefined) {
        if (body.minEdge === null || typeof body.minEdge === 'boolean' || !Number.isFinite(Number(body.minEdge)) || Number(body.minEdge) < 0 || Number(body.minEdge) > 0.5) {
          return send(400, {error: 'minEdge must be between 0 and 0.5'});
        }
      }
      if (body?.now !== undefined && body?.now !== null) {
        const parsedNowMs = Date.parse(body.now);
        if (!Number.isFinite(parsedNowMs)) return send(400, {error: 'now must be a valid timestamp'});
        if (parsedNowMs > Date.now()) return send(400, {error: 'now cannot be in the future'});
      }
      try {
        return send(200, analyzeTicket(db, {
          sport: reqSport,
          season: reqSeason,
          legs: body?.legs ?? null,
          minEdge: body?.minEdge,
          maxLegs: body?.maxLegs,
          maxSameGameLegs: body?.maxSameGameLegs,
          maxPerPlayer: body?.maxPerPlayer,
          ...(body?.now ? {now: body.now} : {}),
        }));
      } catch (error) {
        return send(400, {error: error.message});
      }
    }
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET or POST for /api/agents/ticket-analysis'});
  }
  if (url.pathname === '/api/agents/briefing') {
    if (req?.method === 'POST') {
      let body;
      try { body = await readJsonBody(req); }
      catch (error) { return send(400, {error: error.message}); }
      const reqSport = body?.sport || url.searchParams.get('sport') || 'basketball';
      if (!['basketball', 'football'].includes(reqSport)) return send(400, {error: 'sport must be football or basketball'});
      const reqSeason = body?.season || url.searchParams.get('season') || '2026/27';
      if (!/^\d{4}\/\d{2}$/.test(reqSeason)) return send(400, {error: 'season must be YYYY/YY'});
      if (body?.minSample !== undefined) {
        if (body.minSample === null || typeof body.minSample === 'boolean' || !Number.isInteger(Number(body.minSample)) || Number(body.minSample) < 10 || Number(body.minSample) > 100) {
          return send(400, {error: 'minSample must be between 10 and 100'});
        }
      }
      if (body?.minEdge !== undefined) {
        if (body.minEdge === null || typeof body.minEdge === 'boolean' || !Number.isFinite(Number(body.minEdge)) || Number(body.minEdge) < 0 || Number(body.minEdge) > 0.5) {
          return send(400, {error: 'minEdge must be between 0 and 0.5'});
        }
      }
      if (body?.now !== undefined && body?.now !== null) {
        const parsedNowMs = Date.parse(body.now);
        if (!Number.isFinite(parsedNowMs)) return send(400, {error: 'now must be a valid timestamp'});
        if (parsedNowMs > Date.now()) return send(400, {error: 'now cannot be in the future'});
      }
      try {
        return send(200, runDailyBriefingAgent(db, {
          sport: reqSport,
          season: reqSeason,
          minSample: body?.minSample,
          minEdge: body?.minEdge,
          ...(body?.now ? {now: body.now} : {}),
        }));
      } catch (error) {
        return send(400, {error: error.message});
      }
    }
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET or POST for /api/agents/briefing'});
  }
  const sport = url.searchParams.get('sport') || 'basketball';
  if (!['basketball', 'football'].includes(sport)) return send(400, {error: 'sport must be football or basketball'});
  if (url.pathname === '/api/agents/selection-history') {
    const selectionId = (url.searchParams.get('selectionId') || '').trim();
    if (!selectionId || selectionId.length > 200) return send(400, {error: 'selectionId is required'});
    const history = getSelectionDecisionHistory(db, {selectionId, sport});
    return history ? send(200, history) : send(404, {error: 'selection not found'});
  }
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
  const season = seasonText || '2026/27';
  if (url.pathname === '/api/agents/effectiveness') {
    return send(200, getAgentEffectiveness(db, {sport, season}));
  }
  if (url.pathname === '/api/agents/post-game') {
    if (sport !== 'basketball') return send(400, {error: 'post-game intelligence currently supports basketball only'});
    const limitText = url.searchParams.get('limit') || '100';
    if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 500) return send(400, {error: 'limit must be between 1 and 500'});
    const code = (url.searchParams.get('code') || 'ALL').toUpperCase();
    if (!ALLOWED_CODES.has(code)) return send(400, {error: 'invalid post-game classification code'});
    return send(200, getPostGameIntelligence(db, {sport, season, limit: Number(limitText), code}));
  }
  if (url.pathname === '/api/agents/strategy') {
    if (sport !== 'basketball') return send(400, {error: 'strategy research currently supports basketball only'});
    const minSampleText = url.searchParams.get('minSample') || '15';
    if (!/^\d+$/.test(minSampleText) || Number(minSampleText) < 10 || Number(minSampleText) > 100) return send(400, {error: 'minSample must be between 10 and 100'});
    return send(200, getStrategyReport(db, {sport, season, minSample: Number(minSampleText)}));
  }
  if (url.pathname === '/api/agents/model-improvement') {
    if (sport !== 'basketball') return send(400, {error: 'model improvement agent currently supports basketball only'});
    const minSampleText = url.searchParams.get('minSample') || '15';
    if (!/^\d+$/.test(minSampleText) || Number(minSampleText) < 10 || Number(minSampleText) > 100) return send(400, {error: 'minSample must be between 10 and 100'});
    return send(200, getModelImprovementReport(db, {sport, season, minSample: Number(minSampleText)}));
  }
  if (url.pathname === '/api/agents/ticket-analysis') {
    const minEdgeText = url.searchParams.get('minEdge');
    if (minEdgeText !== null && (!Number.isFinite(Number(minEdgeText)) || Number(minEdgeText) < 0 || Number(minEdgeText) > 0.5)) {
      return send(400, {error: 'minEdge must be between 0 and 0.5'});
    }
    return send(200, getTicketAnalysisReport(db, {sport, season, minEdge: minEdgeText === null ? undefined : Number(minEdgeText)}));
  }
  if (url.pathname === '/api/agents/briefing') {
    const minSampleText = url.searchParams.get('minSample') || '15';
    if (!/^\d+$/.test(minSampleText) || Number(minSampleText) < 10 || Number(minSampleText) > 100) return send(400, {error: 'minSample must be between 10 and 100'});
    const minEdgeText = url.searchParams.get('minEdge');
    if (minEdgeText !== null && (minEdgeText.trim() === '' || !Number.isFinite(Number(minEdgeText)) || Number(minEdgeText) < 0 || Number(minEdgeText) > 0.5)) {
      return send(400, {error: 'minEdge must be between 0 and 0.5'});
    }
    return send(200, getDailyBriefingReport(db, {
      sport,
      season,
      minSample: Number(minSampleText),
      minEdge: minEdgeText === null ? undefined : Number(minEdgeText),
    }));
  }
  const limitText = url.searchParams.get('limit') || '100';
  if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 500) return send(400, {error: 'limit must be between 1 and 500'});
  try { return send(200, getAgentInsights(db, {sport, season, limit: Number(limitText)})); }
  catch (error) {
    if (String(error.message || '').startsWith('agent insight history exceeds ')) return send(400, {error: error.message});
    throw error;
  }
}

module.exports = {handleAgentInsightsRequest};
