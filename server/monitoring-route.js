'use strict';

const {buildPredictionCoverageReport} = require('./coverage-monitor');
const {listMarketReliabilitySummary} = require('./market-reliability');

function isValidationError(error) {
  const message = String(error?.message || '');
  return /^date must be (YYYY-MM-DD|a valid calendar date)$/.test(message)
    || message === 'now must be an ISO timestamp';
}

function handleMonitoringRequest({db, url, send}) {
  if (url.pathname === '/api/monitoring/coverage') {
    const date = url.searchParams.get('date');
    try {
      send(200, buildPredictionCoverageReport(db, {date: date || null}));
    } catch (error) {
      if (isValidationError(error)) {
        send(400, {error: error.message});
      } else {
        send(500, {error: 'Coverage report failed'});
      }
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
