'use strict';

const {readSport} = require('./db');
const {memoByDbVersion} = require('./read-cache');
const {auditPredictionIntegrity} = require('./prediction-integrity');
const {buildNbaRecoveryReport} = require('./nba-recovery-report');
const {parseStrictUtcMs} = require('./ledger-sequence');

function handlePredictionIntegrityRequest({db, url, send, validId}) {
  const sport = url.searchParams.get('sport') || 'basketball';
  if (sport !== 'basketball') return send(400, {error: 'predictions currently support basketball only'});
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
  const season = seasonText || readSport(db, sport).meta.season || '2026/27';
  if (url.pathname === '/api/predictions/recovery-readiness') {
    const asOf = url.searchParams.get('asOf') || null;
    if (asOf !== null && !Number.isFinite(parseStrictUtcMs(asOf))) return send(400, {error: 'asOf must be a valid ISO timestamp'});
    return send(200, memoByDbVersion(db, `recovery-readiness|${JSON.stringify([sport, season, asOf])}`, () =>
      buildNbaRecoveryReport(db, {season, asOf})));
  }
  const runId = url.searchParams.get('runId');
  if (runId !== null && !validId(runId)) return send(400, {error: 'run id is invalid'});
  const limitText = url.searchParams.get('limit') || '100';
  if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 1000) return send(400, {error: 'limit must be between 1 and 1000'});
  return send(200, memoByDbVersion(db, `prediction-integrity|${JSON.stringify([sport, season, runId, limitText])}`, () =>
    auditPredictionIntegrity(db, {sport, season, runId, detailLimit: Number(limitText)})));
}

module.exports = {handlePredictionIntegrityRequest};
