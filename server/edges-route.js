'use strict';

const fs = require('node:fs');
const {forecastAudit} = require('./nba-forecast-audit');
const {paperReport} = require('./nba-paper-report');
const {seedPath} = require('./nba-rate-trial');
const {listUnifiedEdges, analyzeSlipXRay} = require('./edges-workbench');
const {submittedPickJudge} = require('./submitted-picks');

function forwardSeedToken(db, season) {
  const file = seedPath(db, season);
  if (!file) return 'none';
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    throw error;
  }
}

async function handleEdgesRequest({db, url, req, readJsonBody, memoByDbVersion, send}) {
  const reply = (status, body, type, options) => { send(status, body, type, options); return true; };
  if (url.pathname === '/api/edges/paper') {
    const season = url.searchParams.get('season') || process.env.PSL_BASKETBALL_SEASON || '2026/27';
    if (!/^\d{4}(?:\/\d{2})?$/.test(season)) return reply(400, {error: 'season is invalid'});
    const data = memoByDbVersion(db, 'nba-paper|' + season + '|' + forwardSeedToken(db, season), () => {
      const {entries, byMarket, ...report} = paperReport(db, season);
      const fixture = db.prepare(`SELECT h.name AS home, a.name AS away, g.scheduled_at AS tip
        FROM games g JOIN canonical_teams h ON g.home_team_id=h.id
        JOIN canonical_teams a ON g.away_team_id=a.id WHERE g.id=?`);
      for (const row of report.analysis.byGame) {
        const game = fixture.get(row.label);
        if (game) row.label = game.tip.slice(0, 10) + ' ' + game.away + ' at ' + game.home;
      }
      report.audit = forecastAudit(db, season, entries);
      return report;
    });
    return reply(200, data);
  }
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
    const winningPath = url.searchParams.get('winningPath') === 'true';
    const bucket = cutoffText || `m:${Math.floor(Date.now() / 60000)}`;
    const cacheKey = `edges|${JSON.stringify([sport, season, minEdgeText, limitText, winningPath, bucket])}`;
    const payload = memoByDbVersion(db, cacheKey, () => listUnifiedEdges(db, {
      sport, season, minEdge: Number(minEdgeText), limit: Number(limitText), cutoffAt, winningPath,
    }));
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
      return reply(200, analyzeSlipXRay(db, {legs: body.legs, quotedOdds: body.quotedOdds, bankroll, maxKeep, cutoffAt: body.cutoff || new Date().toISOString(),
        evaluatePick: submittedPickJudge(db, {cutoffAt: body.cutoff})}));
    } catch (error) {
      return reply(400, {error: error.message});
    }
  }
  return false;
}

module.exports = {handleEdgesRequest};
