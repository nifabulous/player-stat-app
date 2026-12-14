'use strict';

function comparison(entries) {
  // Compare the exact same priced decisions. Integer lines may push.
  const paired = entries.filter(e => ['win', 'loss'].includes(e.result)
    && Number.isFinite(e.marketProbability) && !Number.isInteger(e.line));
  const count = paired.length;
  const average = fn => count ? paired.reduce((sum, e) => sum + fn(e), 0) / count : null;
  const hit = e => Number(e.result === 'win');
  return {count, hitRate: average(hit), model: average(e => e.modelProbability),
    market: average(e => e.marketProbability),
    modelBrier: average(e => (e.modelProbability - hit(e)) ** 2),
    marketBrier: average(e => (e.marketProbability - hit(e)) ** 2)};
}

function analyzePaper(entries, summarize) {
  const stats = group => ({...summarize(group), games: new Set(group.map(e => e.gameId)).size,
    comparison: comparison(group)});
  const breakdown = key => Object.entries(Object.groupBy(entries, key))
    .map(([label, group]) => ({label, ...stats(group)}));
  const byGame = breakdown(e => e.gameId).sort((a, b) => a.profit - b.profit);
  const inSweetSpot = e => e.modelProbability >= 0.7 && e.modelProbability < 0.9;
  const blendedEv = e => Number.isFinite(e.marketProbability)
    ? ((0.5 * e.modelProbability + 0.5 * e.marketProbability) * e.odds) - 1
    : null;
  const strategies = [
    ['All picks', () => true],
    ['Overs', e => e.side === 'over'],
    ['Unders', e => e.side === 'under'],
    ['Model probability 70% or higher', e => e.modelProbability >= 0.7],
    ['Model probability 70% to below 90%', inSweetSpot],
    ['70% to below 90% excluding assists/points Overs', e => inSweetSpot(e) && !(e.side === 'over' && (e.market === 'assists' || e.market === 'points'))],
    ['70% to below 90% soft markets (fouls, threes, rebounds, pra)', e => inSweetSpot(e) && ['personalFouls', 'threes', 'rebounds', 'pra'].includes(e.market)],
    ['70% to below 90% Unders', e => inSweetSpot(e) && e.side === 'under'],
    ['70% to below 90% with blended EV > 5%', e => inSweetSpot(e) && (blendedEv(e) ?? -1) > 0.05],
    ['Quote age under 2 hours', e => Date.parse(e.generatedAt) - Date.parse(e.capturedAt) < 7200000],
  ].map(([label, keep]) => ({label, ...stats(entries.filter(keep))}));
  const bands = breakdown(e => Math.min(9, Math.floor(e.modelProbability * 10)))
    .sort((a, b) => Number(a.label) - Number(b.label))
    .map(row => ({...row, label: row.label === '9' ? '90% to 100%' : row.label + '0% to below ' + (Number(row.label) + 1) * 10 + '%'}));
  return {comparison: comparison(entries), strategies, bands, byGame,
    byDate: breakdown(e => e.scheduledAt.slice(0, 10)).sort((a, b) => a.label.localeCompare(b.label)),
    markets: breakdown(e => e.market).sort((a, b) => a.profit - b.profit)};
}

module.exports = {analyzePaper};
