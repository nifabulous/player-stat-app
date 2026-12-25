'use strict';

const {readSport} = require('./db');
const {memoByDbVersion} = require('./read-cache');
const {listPredictionLedger, listBacktestRuns, ledgerTipoffs} = require('./prediction-selections');

function handlePredictionLedgerRequest({db, url, send, validId}) {
  const sport = url.searchParams.get('sport') || 'basketball';
  if (sport !== 'basketball') return send(400, {error: 'predictions currently support basketball only'});
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
  const runId = url.searchParams.get('runId');
  if (runId !== null && !validId(runId)) return send(400, {error: 'run id is invalid'});
  const status = url.searchParams.get('status') || 'all';
  if (!['all', 'pending', 'graded'].includes(status)) return send(400, {error: 'status must be all, pending, or graded'});
  const limitText = url.searchParams.get('limit') || '500';
  if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 5000) return send(400, {error: 'limit must be between 1 and 5000'});
  const season = seasonText || readSport(db, sport).meta.season || '2026/27';
  // A tip-off gives selections a closing-line value but writes nothing, so the key also counts the tip-offs that have
  // passed. The tip-off times are cached too, so a repeated request reads no selections.
  const now = new Date().toISOString();
  const tipoffs = memoByDbVersion(db, `ledger-tipoffs|${JSON.stringify([sport, season])}`, () => ledgerTipoffs(db, {sport, season}));
  const started = tipoffs.filter(tipoff => tipoff <= Date.parse(now)).length;
  return send(200, memoByDbVersion(db, `prediction-ledger|${JSON.stringify([sport, season, runId, status, limitText, started])}`, () => ({
    season, ...listPredictionLedger(db, {sport, season, runId, status, limit: Number(limitText), now}),
    backtests: listBacktestRuns(db, {sport, season}),
  })));
}

module.exports = {handlePredictionLedgerRequest};
