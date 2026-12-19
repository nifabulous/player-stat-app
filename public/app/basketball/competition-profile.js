(function exposeBasketballCompetitionProfile(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./workload-card.js'));
  } else if (root) {
    root.PSLBasketballCompetitionProfile = factory(root.PSLBasketballWorkload);
  }
})(typeof window === 'object' ? window : null, function (workloadLib) {
  'use strict';

  const {escapeHtml, formatValue} = workloadLib;

  function renderCompetitionProfile({
    playerName = 'n/a',
    activeCompetition = {},
    competitionStats = [],
    allCompetitions = [],
  } = {}) {
    const statsRows = competitionStats.length
      ? competitionStats.map(row => `
          <tr>
            <td>${escapeHtml(row.league || 'n/a')}</td>
            <td>${escapeHtml(row.season || 'n/a')}</td>
            <td>${escapeHtml(formatValue(row.games))}</td>
            <td>${escapeHtml(formatValue(row.minutesPerGame, 'm'))}</td>
            <td>${escapeHtml(formatValue(row.pointsPerGame))}</td>
            <td>${escapeHtml(formatValue(row.reboundsPerGame))}</td>
            <td>${escapeHtml(formatValue(row.assistsPerGame))}</td>
          </tr>`).join('')
      : `<tr><td colspan="7">No competition statistics available (n/a)</td></tr>`;

    const comparisonRows = allCompetitions.length
      ? allCompetitions.map(comp => `
          <tr>
            <td>${escapeHtml(comp.name || comp.league || 'n/a')}</td>
            <td>${escapeHtml(comp.priority || 'n/a')}</td>
            <td>${escapeHtml(formatValue(comp.rules?.regulationMinutes ?? comp.regulationMinutes, 'm'))}</td>
            <td>${escapeHtml(comp.rules?.periodCount ? `${comp.rules.periodCount} x ${comp.rules.periodMinutes}m` : 'n/a')}</td>
            <td>${escapeHtml(formatValue(comp.rules?.foulLimit ?? comp.foulLimit))}</td>
            <td>${escapeHtml(comp.readiness || 'n/a')}</td>
          </tr>`).join('')
      : `<tr><td colspan="6">No competitions loaded (n/a)</td></tr>`;

    return `
      <section class="basketball-competition-profile">
        <header class="basketball-card-head">
          <h3>${escapeHtml(playerName)}</h3>
          <span>${escapeHtml(activeCompetition.league || 'NBA')}</span>
        </header>
        <table class="basketball-table">
          <thead>
            <tr><th>Competition</th><th>Season</th><th>GP</th><th>MIN</th><th>PTS</th><th>REB</th><th>AST</th></tr>
          </thead>
          <tbody>${statsRows}</tbody>
        </table>
        <h4>Competition Rules and Readiness</h4>
        <table class="basketball-table">
          <thead>
            <tr><th>Competition</th><th>Tier</th><th>Reg</th><th>Periods</th><th>Fouls</th><th>Readiness</th></tr>
          </thead>
          <tbody>${comparisonRows}</tbody>
        </table>
      </section>
    `.trim();
  }

  return {renderCompetitionProfile};
});
