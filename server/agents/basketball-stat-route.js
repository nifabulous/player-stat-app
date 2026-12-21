'use strict';

const {listSupportedStats, resolveStatSpec} = require('./basketball-stat-specs');
const {
  getBasketballStatReportByRunId,
  getLatestBasketballStatReport,
  runBasketballStatSpecialist,
} = require('./basketball-stat-specialist');

function validSeason(value) { return /^\d{4}\/\d{2}$/.test(String(value || '')); }
function validRunId(value) { return /^[A-Za-z0-9._-]{1,200}$/.test(String(value || '').trim()); }

async function handleBasketballStatRequest({db, url, req, readJsonBody, send} = {}) {
  if (url.pathname !== '/api/agents/basketball-specialists') return false;

  if (req?.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch (error) { return send(400, {error: error.message}); }
    const sport = body?.sport || url.searchParams.get('sport') || 'basketball';
    if (sport !== 'basketball') return send(400, {error: 'Basketball specialists support basketball only'});
    const season = body?.season || url.searchParams.get('season') || '2026/27';
    if (!validSeason(season)) return send(400, {error: 'season must be YYYY/YY'});
    const horizonHours = body?.horizonHours === undefined ? 24 : Number(body.horizonHours);
    if (!Number.isFinite(horizonHours) || horizonHours <= 0 || horizonHours > 72) {
      return send(400, {error: 'horizonHours must be between 1 and 72'});
    }
    if (body?.now !== undefined && body?.now !== null && (!Number.isFinite(Date.parse(body.now)) || Date.parse(body.now) > Date.now())) {
      return send(400, {error: 'now must be a valid non-future timestamp'});
    }
    const statParam = body?.stat || url.searchParams.get('stat');
    if (!statParam) {
      return send(400, {error: `stat is required. Supported: ${listSupportedStats().join(', ')}`});
    }
    try {
      const spec = resolveStatSpec(statParam);
      const run = runBasketballStatSpecialist(db, {
        stat: spec.key,
        sport,
        season,
        horizonHours,
        ...(body?.gameId ? {gameId: String(body.gameId)} : {}),
        ...(body?.now ? {now: body.now} : {}),
      });
      const report = getBasketballStatReportByRunId(db, {stat: spec.key, runId: run.id, sport, season});
      return report ? send(200, report) : send(404, {error: 'Specialist run not found'});
    } catch (error) {
      return send(400, {error: error.message});
    }
  }

  if (req?.method && req.method !== 'GET') {
    return send(405, {error: 'use GET or POST for /api/agents/basketball-specialists'});
  }
  const sport = url.searchParams.get('sport') || 'basketball';
  if (sport !== 'basketball') return send(400, {error: 'Basketball specialists support basketball only'});
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !validSeason(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
  const season = seasonText || '2026/27';
  const statParam = url.searchParams.get('stat');
  if (!statParam) {
    return send(200, {
      sport,
      season,
      supportedStats: listSupportedStats(),
      specialists: listSupportedStats().map(key => {
        const latest = getLatestBasketballStatReport(db, {stat: key, sport, season});
        return {
          stat: key,
          label: latest.label,
          agentName: latest.agentName,
          status: latest.status,
          runId: latest.runId || null,
          asOf: latest.asOf || null,
          analyzed: latest.analyzed || 0,
          shortlistCount: (latest.shortlist || []).length,
          excludedCount: (latest.excluded || []).length,
        };
      }),
    });
  }

  let spec;
  try { spec = resolveStatSpec(statParam); } catch (error) { return send(400, {error: error.message}); }
  const runIdParam = url.searchParams.get('runId');
  if (runIdParam !== null) {
    if (!validRunId(runIdParam)) return send(400, {error: 'runId must be a valid run identifier'});
    const report = getBasketballStatReportByRunId(db, {stat: spec.key, runId: runIdParam.trim(), sport, season});
    return report ? send(200, report) : send(404, {error: 'Specialist run not found'});
  }
  return send(200, getLatestBasketballStatReport(db, {stat: spec.key, sport, season}));
}

module.exports = {handleBasketballStatRequest};
