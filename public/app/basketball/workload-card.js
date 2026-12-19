(function exposeBasketballWorkloadCard(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (root) root.PSLBasketballWorkload = factory();
})(typeof window === 'object' ? window : null, function () {
  'use strict';

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function formatValue(value, suffix = '') {
    if (value === null || value === undefined || Number.isNaN(value)) return 'n/a';
    return `${value}${suffix}`;
  }

  function renderWorkloadCard(workload = {}) {
    const risk = String(workload.fatigueRisk || 'unknown');
    const riskLabel = risk === 'high'
      ? 'High fatigue risk'
      : risk === 'moderate'
        ? 'Moderate fatigue risk'
        : risk === 'low'
          ? 'Low fatigue risk'
          : 'n/a';
    const byComp = Object.entries(workload.byCompetition || {});
    const compRows = byComp.length
      ? byComp.map(([league, stats]) => `
        <tr>
          <td>${escapeHtml(league)}</td>
          <td>${escapeHtml(formatValue(stats?.games))}</td>
          <td>${escapeHtml(formatValue(stats?.minutes, 'm'))}</td>
        </tr>`).join('')
      : `<tr><td colspan="3">No cross-competition appearances recorded (n/a)</td></tr>`;

    return `
      <section class="basketball-workload-card" data-risk="${escapeHtml(risk)}">
        <header class="basketball-card-head">
          <h3>Cross-Competition Workload</h3>
          <span class="workload-badge">${escapeHtml(riskLabel)}</span>
        </header>
        <div class="workload-metrics">
          <div><span>3d min</span><strong>${escapeHtml(formatValue(workload.minutes3d, 'm'))}</strong></div>
          <div><span>7d min</span><strong>${escapeHtml(formatValue(workload.minutes7d, 'm'))}</strong></div>
          <div><span>14d min</span><strong>${escapeHtml(formatValue(workload.minutes14d, 'm'))}</strong></div>
          <div><span>Rest days</span><strong>${escapeHtml(formatValue(workload.daysSinceLastAppearance, 'd'))}</strong></div>
          <div><span>Consecutive</span><strong>${escapeHtml(formatValue(workload.consecutiveGames))}</strong></div>
          <div><span>OT (14d)</span><strong>${escapeHtml(formatValue(workload.overtimeGames14d))}</strong></div>
        </div>
        <table class="basketball-table">
          <thead><tr><th>Competition</th><th>Games</th><th>Minutes</th></tr></thead>
          <tbody>${compRows}</tbody>
        </table>
      </section>
    `.trim();
  }

  return {
    escapeHtml,
    formatValue,
    renderWorkloadCard,
  };
});
