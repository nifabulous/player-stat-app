'use strict';

(function attachPredictionSort(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.PredictionSort = api;
    root.sortPredictionRows = api.sortPredictionRows;
  }
})(typeof globalThis === 'undefined' ? this : globalThis, () => {
  const numericValue = (value) => value === null || value === undefined || value === ''
    ? null
    : Number.isFinite(Number(value)) ? Number(value) : null;

  function predictionSortValue(prediction, key) {
    switch (key) {
      case 'scheduledAt': return numericValue(Date.parse(prediction.scheduledAt || ''));
      case 'playerName': return prediction.playerName || '';
      case 'matchup': return `${prediction.team?.name || ''} v ${prediction.opponent?.name || ''}`;
      case 'minutes': return numericValue(prediction.minutes?.estimate);
      case 'points': return numericValue(prediction.production?.points?.estimate);
      case 'rebounds': return numericValue(prediction.production?.rebounds?.estimate);
      case 'assists': return numericValue(prediction.production?.assists?.estimate);
      case 'threes': return numericValue(prediction.production?.threes?.estimate);
      case 'pra': return numericValue(prediction.production?.pra?.estimate);
      case 'confidence': return numericValue(prediction.probabilities?.confidence);
      case 'actual': return numericValue(prediction.actual?.points);
      default: return null;
    }
  }

  function comparePredictionValues(x, y, dir) {
    const xMissing = x === null || x === undefined || x === '';
    const yMissing = y === null || y === undefined || y === '';
    if (xMissing && yMissing) return 0;
    if (xMissing) return 1;
    if (yMissing) return -1;
    const comparison = typeof x === 'string' || typeof y === 'string'
      ? String(x).localeCompare(String(y), undefined, {sensitivity: 'base'})
      : x === y ? 0 : x > y ? 1 : -1;
    return comparison * dir;
  }

  function sortPredictionRows(rows, {key = 'scheduledAt', dir = 1} = {}) {
    const direction = dir >= 0 ? 1 : -1;
    return rows.slice().sort((a, b) => {
      const primary = comparePredictionValues(predictionSortValue(a, key), predictionSortValue(b, key), direction);
      if (primary) return primary;
      const dateTie = comparePredictionValues(predictionSortValue(a, 'scheduledAt'), predictionSortValue(b, 'scheduledAt'), 1);
      if (dateTie) return dateTie;
      return comparePredictionValues(predictionSortValue(a, 'playerName'), predictionSortValue(b, 'playerName'), 1);
    });
  }

  return {comparePredictionValues, predictionSortValue, sortPredictionRows};
});
