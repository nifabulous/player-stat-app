'use strict';

const {
  getBasketballGameReportByRunId,
  getLatestBasketballGameReport,
  listSupportedLeagues,
  runBasketballGameBacktest,
  runBasketballGameSpecialist,
} = require('./basketball-game-specialist');

function validRunId(value) { return /^[A-Za-z0-9._-]{1,200}$/.test(String(value || '').trim()); }

async function handleBasketballGameRequest({db, url, req, readJsonBody, send} = {}) {
  if (url.pathname === '/api/agents/basketball-games/backtest') {
    if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET for /api/agents/basketball-games/backtest'});
    const league = url.searchParams.get('league') || 'all';
    return send(200, runBasketballGameBacktest(db, {league}));
  }
  if (url.pathname !== '/api/agents/basketball-games') return false;

  if (req?.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch (error) { return send(400, {error: error.message}); }
    const league = String(body?.league || url.searchParams.get('league') || 'all').trim() || 'all';
    const season = String(body?.season || url.searchParams.get('season') || '2026/27');
    if (!/^\d{4}\/\d{2}$/.test(season)) return send(400, {error: 'season must be YYYY/YY'});
    const horizonHours = body?.horizonHours === undefined ? 48 : Number(body.horizonHours);
    if (!Number.isFinite(horizonHours) || horizonHours <= 0 || horizonHours > 168) {
      return send(400, {error: 'horizonHours must be between 1 and 168'});
    }
    if (body?.now !== undefined && body?.now !== null && (!Number.isFinite(Date.parse(body.now)) || Date.parse(body.now) > Date.now())) {
      return send(400, {error: 'now must be a valid non-future timestamp'});
    }
    try {
      const run = runBasketballGameSpecialist(db, {
        league,
        season,
        horizonHours,
        ...(body?.now ? {now: body.now} : {}),
      });
      const report = getBasketballGameReportByRunId(db, {runId: run.id, season});
      return report ? send(200, report) : send(404, {error: 'Basketball game specialist run not found'});
    } catch (error) {
      return send(400, {error: error.message});
    }
  }

  if (req?.method && req.method !== 'GET') return send(405, {error: 'use GET or POST for /api/agents/basketball-games'});
  const season = url.searchParams.get('season') || '2026/27';
  if (!/^\d{4}\/\d{2}$/.test(season)) return send(400, {error: 'season must be YYYY/YY'});
  const runId = url.searchParams.get('runId');
  if (runId !== null) {
    if (!validRunId(runId)) return send(400, {error: 'runId must be a valid run identifier'});
    const report = getBasketballGameReportByRunId(db, {runId: runId.trim(), season});
    return report ? send(200, report) : send(404, {error: 'Basketball game specialist run not found'});
  }
  const latest = getLatestBasketballGameReport(db, {season});
  return send(200, {...latest, supportedLeagues: listSupportedLeagues(db)});
}

module.exports = {handleBasketballGameRequest};
