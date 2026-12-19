'use strict';

const {buildPredictionCoverageReport} = require('./coverage-monitor');
const {listMarketReliabilitySummary} = require('./market-reliability');

function handleMonitoringRequest({db, url, send}) {
  if (url.pathname === '/api/monitoring/coverage') {
    const date = url.searchParams.get('date');
    try {
      send(200, buildPredictionCoverageReport(db, {date: date || null}));
    } catch (error) {
      send(400, {error: error.message});
    }
    return true;
  }
  if (url.pathname === '/api/monitoring/reliability') {
    send(200, {markets: listMarketReliabilitySummary()});
    return true;
  }
  return false;
}

module.exports = {handleMonitoringRequest};
