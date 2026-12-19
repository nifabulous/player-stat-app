(function exposeBasketballRotationPredictions(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./workload-card.js'));
  } else if (root) {
    root.PSLBasketballRotationPredictions = factory(root.PSLBasketballWorkload);
  }
})(typeof window === 'object' ? window : null, function (workloadLib) {
  'use strict';

  const {escapeHtml, formatValue} = workloadLib;

  function renderRotationAndPredictions({
    league = 'NBA',
    adjustments = [],
    replaySummary = null,
  } = {}) {
    const rotationRows = adjustments.length
      ? adjustments.map(adj => `
          <tr>
            <td>${escapeHtml(adj.playerName || adj.playerId || 'n/a')}</td>
            <td>${escapeHtml(formatValue(adj.baselineMinutes, 'm'))}</td>
            <td>${escapeHtml(formatValue(adj.challengerMinutes, 'm'))}</td>
            <td>${escapeHtml(adj.delta === null || adj.delta === undefined ? 'n/a' : `${adj.delta >= 0 ? '+' : ''}${adj.delta}m`)}</td>
            <td>${escapeHtml((adj.reasons || []).join(', ') || 'n/a')}</td>
          </tr>`).join('')
      : `<tr><td colspan="5">No rotation adjustments for this slate (n/a)</td></tr>`;

    const replayBlock = replaySummary
      ? `
        <div class="basketball-replay-summary">
          <span>Games ${escapeHtml(formatValue(replaySummary.gamesEvaluated))}</span>
          <span>Min MAE ${escapeHtml(formatValue(replaySummary.minutesError?.mae, 'm'))}</span>
          <span>ROI ${escapeHtml(formatValue(replaySummary.profitability?.roiPct, '%'))}</span>
        </div>`
      : `<div class="basketball-replay-summary"><span>Replay summary n/a</span></div>`;

    return `
      <section class="basketball-rotation-predictions">
        <header class="basketball-card-head">
          <h3>Rotation and Forecast Summary (${escapeHtml(league)})</h3>
        </header>
        ${replayBlock}
        <table class="basketball-table">
          <thead>
            <tr><th>Player</th><th>Baseline</th><th>Challenger</th><th>Delta</th><th>Drivers</th></tr>
          </thead>
          <tbody>${rotationRows}</tbody>
        </table>
      </section>
    `.trim();
  }

  return {renderRotationAndPredictions};
});
