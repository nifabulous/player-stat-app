'use strict';

const {listUnifiedEdges, analyzeSlipXRay} = require('./edges-workbench');

async function handleEdgesRequest({db, url, req, readJsonBody, memoByDbVersion, send}) {
  const reply = (status, body, type, options) => { send(status, body, type, options); return true; };
  if (url.pathname === '/api/edges') {
    const sport = url.searchParams.get('sport') || 'all';
    if (!['all', 'basketball', 'football'].includes(sport)) return reply(400, {error: 'sport must be all, basketball, or football'});
    const season = url.searchParams.get('season') || '2026/27';
    if (!/^\d{4}(?:\/\d{2})?$/.test(season)) return reply(400, {error: 'season is invalid'});
    const minEdgeText = url.searchParams.get('minEdge') ?? '0.02';
    if (!Number.isFinite(Number(minEdgeText))) return reply(400, {error: 'minEdge must be numeric'});
    const limitText = url.searchParams.get('limit') || '100';
    if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 500) {
      return reply(400, {error: 'limit must be between 1 and 500'});
    }
    const cutoffText = url.searchParams.get('cutoff');
    if (cutoffText !== null && !Number.isFinite(Date.parse(cutoffText))) {
      return reply(400, {error: 'cutoff must be an ISO timestamp'});
    }
    const cutoffAt = cutoffText || new Date().toISOString();
    const cacheKey = `edges|${JSON.stringify([sport, season, minEdgeText, limitText, cutoffText || 'live'])}`;
    const payload = cutoffText
      ? memoByDbVersion(db, cacheKey, () => listUnifiedEdges(db, {sport, season, minEdge: Number(minEdgeText), limit: Number(limitText), cutoffAt}))
      : listUnifiedEdges(db, {sport, season, minEdge: Number(minEdgeText), limit: Number(limitText), cutoffAt});
    return reply(200, payload, 'application/json; charset=utf-8', {cacheControl: 'private, max-age=30, stale-while-revalidate=60'});
  }

  if (url.pathname === '/api/slip-xray') {
    if (req.method !== 'POST') return reply(405, {error: 'use POST for /api/slip-xray'});
    let body;
    try { body = await readJsonBody(req); } catch (error) { return reply(400, {error: error.message}); }
    if (!body || typeof body !== 'object') return reply(400, {error: 'JSON object body required'});
    const bankroll = body.bankroll == null ? 100 : Number(body.bankroll);
    const maxKeep = body.maxKeep == null ? 3 : Number(body.maxKeep);
    if (!Number.isFinite(bankroll) || bankroll <= 0) return reply(400, {error: 'bankroll must be positive'});
    try {
      return reply(200, analyzeSlipXRay(db, {legs: body.legs, bankroll, maxKeep, cutoffAt: body.cutoff || new Date().toISOString()}));
    } catch (error) {
      return reply(400, {error: error.message});
    }
  }
  return false;
}

module.exports = {handleEdgesRequest};
