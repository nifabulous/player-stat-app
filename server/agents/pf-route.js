'use strict';

const {getLatestPfReport, getPfHistory, getPfPerformance, getPfReportByRunId, runPfSpecialist} = require('./pf-specialist');

function validSeason(value) { return /^\d{4}\/\d{2}$/.test(String(value || '')); }
function validRunId(value) { return /^[A-Za-z0-9._-]{1,200}$/.test(String(value || '').trim()); }

async function handlePfRequest({db, url, req, readJsonBody, send} = {}) {
  const path = url.pathname;
  if (path === '/api/agents/pf/performance') {
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET for /api/agents/pf/performance'});
    const sport = url.searchParams.get('sport') || 'basketball';
    const season = url.searchParams.get('season') || '2026/27';
    const modelVersion = url.searchParams.get('modelVersion');
    const limitText = url.searchParams.get('limit') || '10000';
    if (sport !== 'basketball') return send(400, {error: 'PF specialist currently supports basketball only'});
    if (!validSeason(season)) return send(400, {error: 'season must be YYYY/YY'});
    if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 100000) return send(400, {error: 'limit must be between 1 and 100000'});
    return send(200, getPfPerformance(db, {sport, season, maxForecasts: Number(limitText), ...(modelVersion ? {modelVersion} : {})}));
  }
  if (path === '/api/agents/pf/history') {
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET for /api/agents/pf/history'});
    const sport = url.searchParams.get('sport') || 'basketball';
    const season = url.searchParams.get('season') || '2026/27';
    if (sport !== 'basketball') return send(400, {error: 'PF specialist currently supports basketball only'});
    if (!validSeason(season)) return send(400, {error: 'season must be YYYY/YY'});
    const playerId = url.searchParams.get('playerId');
    const gameId = url.searchParams.get('gameId');
    const limit = Number(url.searchParams.get('limit') || 100);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return send(400, {error: 'limit must be between 1 and 500'});
    return send(200, {sport, season, playerId: playerId || null, gameId: gameId || null, forecasts: getPfHistory(db, {sport, season, playerId, gameId, limit})});
  }
  if (path !== '/api/agents/pf') return false;
  if (req?.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch (error) { return send(400, {error: error.message}); }
    const sport = body?.sport || url.searchParams.get('sport') || 'basketball';
    const season = body?.season || url.searchParams.get('season') || '2026/27';
    const horizonHours = body?.horizonHours === undefined ? 24 : Number(body.horizonHours);
    if (sport !== 'basketball') return send(400, {error: 'PF specialist currently supports basketball only'});
    if (!validSeason(season)) return send(400, {error: 'season must be YYYY/YY'});
    if (!Number.isFinite(horizonHours) || horizonHours <= 0 || horizonHours > 72) return send(400, {error: 'horizonHours must be between 1 and 72'});
    if (body?.now !== undefined && body?.now !== null && (!Number.isFinite(Date.parse(body.now)) || Date.parse(body.now) > Date.now())) return send(400, {error: 'now must be a valid non-future timestamp'});
    try {
      const run = runPfSpecialist(db, {sport, season, horizonHours, ...(body?.gameId ? {gameId: String(body.gameId)} : {}), ...(body?.now ? {now: body.now} : {})});
      const report = getPfReportByRunId(db, {runId: run.id, sport, season});
      return report ? send(200, report) : send(404, {error: 'PF specialist run not found'});
    } catch (error) { return send(400, {error: error.message}); }
  }
  if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET or POST for /api/agents/pf'});
  const sport = url.searchParams.get('sport') || 'basketball';
  const season = url.searchParams.get('season') || '2026/27';
  if (sport !== 'basketball') return send(400, {error: 'PF specialist currently supports basketball only'});
  if (!validSeason(season)) return send(400, {error: 'season must be YYYY/YY'});
  const runId = url.searchParams.get('runId');
  if (runId !== null) {
    if (!validRunId(runId)) return send(400, {error: 'runId must be a valid run identifier'});
    const report = getPfReportByRunId(db, {runId: runId.trim(), sport, season});
    return report ? send(200, report) : send(404, {error: 'PF specialist run not found'});
  }
  return send(200, getLatestPfReport(db, {sport, season}));
}

module.exports = {handlePfRequest};
