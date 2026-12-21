'use strict';

const {evaluateAlternateLineLadder} = require('./alternate-lines');

async function handleAlternateLinesRequest({db = null, url, req, readJsonBody, send} = {}) {
  if (url.pathname !== '/api/agents/alternate-lines') return false;
  if (req?.method !== 'POST') {
    return send(405, {error: 'use POST for /api/agents/alternate-lines'});
  }
  let body;
  try { body = await readJsonBody(req); } catch (error) { return send(400, {error: error.message}); }
  if (!body || typeof body !== 'object') return send(400, {error: 'JSON body is required'});
  if (!Array.isArray(body.quotes)) return send(400, {error: 'quotes must be an array'});
  if (body.quotes.length > 50) return send(400, {error: 'at most 50 quotes are supported per request'});
  if (body.maxAgeHours !== undefined && body.maxAgeHours !== null) {
    const parsedAge = Number(body.maxAgeHours);
    if (!Number.isFinite(parsedAge) || parsedAge <= 0 || parsedAge > 168) {
      return send(400, {error: 'maxAgeHours must be between 1 and 168'});
    }
  }
  if (body.asOf !== undefined && body.asOf !== null) {
    const parsedAsOf = Date.parse(body.asOf);
    if (!Number.isFinite(parsedAsOf) || parsedAsOf > Date.now()) {
      return send(400, {error: 'asOf must be a valid non-future timestamp'});
    }
  }
  const effectiveAsOf = body.asOf || new Date().toISOString();
  let effectiveScheduledAt = body.scheduledAt || null;
  if (!effectiveScheduledAt && db && body.gameId) {
    const game = db.prepare('SELECT scheduled_at AS scheduledAt FROM games WHERE id = ?').get(String(body.gameId));
    effectiveScheduledAt = game?.scheduledAt || null;
  }
  try {
    const result = evaluateAlternateLineLadder({
      playerId: body.playerId ? String(body.playerId) : null,
      playerName: body.playerName ? String(body.playerName) : null,
      market: body.market ? String(body.market) : null,
      projection: body.projection,
      probabilities: body.probabilities && typeof body.probabilities === 'object' ? body.probabilities : null,
      history: Array.isArray(body.history) ? body.history : [],
      expectedMinutes: body.expectedMinutes,
      phi: body.phi,
      quotes: body.quotes,
      asOf: effectiveAsOf,
      scheduledAt: effectiveScheduledAt,
      ...(body.maxAgeHours !== undefined ? {maxAgeHours: Number(body.maxAgeHours)} : {}),
    });
    return send(200, result);
  } catch (error) {
    return send(400, {error: error.message});
  }
}

module.exports = {handleAlternateLinesRequest};
