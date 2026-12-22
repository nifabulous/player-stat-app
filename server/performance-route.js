'use strict';

const {readSport} = require('./db');
const {loadPerformance, buildReport, readFilters} = require('./performance-report');

function handlePerformanceRequest({db, url, send, memoByDbVersion}) {
  if (url.pathname !== '/api/performance/report') return false;
  const reply = (status, body) => { send(status, body); return true; };
  if ((url.searchParams.get('sport') || 'basketball') !== 'basketball') {
    return reply(400, {error: 'performance currently covers basketball only'});
  }
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return reply(400, {error: 'season must be YYYY/YY'});
  const {filters, error} = readFilters(url.searchParams);
  if (error) return reply(400, {error});
  const season = seasonText || readSport(db, 'basketball').meta.season || '2026/27';
  // Reading the selections is the slow part, so filter changes reuse them until the database changes.
  const data = memoByDbVersion(db, `performance|${season}`, () => loadPerformance(db, season));
  return reply(200, buildReport(data, filters, season));
}

module.exports = {handlePerformanceRequest};
