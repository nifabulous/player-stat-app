'use strict';

const {selectDueFootballCaptureWindows} = require('./football-market-capture-cycle');
const {evaluateFootballPredictions} = require('./football-predictions');
const {evaluateFootballMarketQuotes} = require('./football-market-evaluation');

function buildFootballCanaryReport(db, {
  competition = 'Premier League', season = '2026/27', now = new Date().toISOString(), toleranceMinutes = 10,
} = {}) {
  const captureWindows = selectDueFootballCaptureWindows(db, {competition, season, now, toleranceMinutes});
  const prediction = evaluateFootballPredictions(db, {competition, season, status: 'settled'});
  const market = evaluateFootballMarketQuotes(db, {competition, season});
  const calibrationReady = Object.values(prediction.calibration?.thresholdReadiness || {}).some(item => item.ready);
  const marketEvidence = Number(market.totals?.settled || 0) > 0;
  const readyForRecommendations = calibrationReady && marketEvidence && captureWindows.length === 0;
  return {
    status: captureWindows.length ? 'capture-due' : 'waiting',
    competition, season, now, toleranceMinutes,
    captureWindows: captureWindows.map(window => ({captureWindow: window.captureWindow, leadTimeMinutes: window.leadTimeMinutes, gameIds: window.gameIds})),
    prediction, marketFamilies: market.families, marketTotals: market.totals,
    gates: {marketEvidence, calibrationReady, readyForRecommendations},
    nextAction: captureWindows.length ? 'run the read-only capture dry-run before refreshing recommendations' : 'wait for the next scheduled capture or settled sample',
  };
}

module.exports = {buildFootballCanaryReport};
