function edgePercent(value){
  return value != null && Number.isFinite(Number(value)) ? `${(Number(value) * 100).toFixed(1)}%` : 'n/a';
}

function edgeNumber(value){
  return value != null && Number.isFinite(Number(value)) ? Number(value).toFixed(2) : 'n/a';
}

function edgeMarketLabel(market){
  if (market === 'total25') return 'Total goals';
  return String(market || '').replace(/^player_/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function renderSlipXRayResult(){
  const wb = state.edgeWorkbench;
  if (wb.xrayLoading) return '<p class="note">Running Slip X-Ray and copula simulation...</p>';
  if (wb.xrayError) return `<p class="note">Slip X-Ray error: ${esc(wb.xrayError)}</p>`;
  const xray = wb.xray;
  if (!xray) return '<p class="note">Select edges above and click Audit slip to see its chance of winning and which legs are approved.</p>';
  const full = xray.fullSlip || {};
  const best = xray.trimmedBestSlip || {};
  const keptList = (best.legs || []).map(l => `<li>${esc(l.playerName || l.fixture || l.id)}: ${esc(edgeMarketLabel(l.market))} ${esc(l.side || '')} ${l.line ?? ''} @ ${edgeNumber(l.odds)} (EV ${edgePercent(l.betExpectedValue)})</li>`).join('') || '<li>No bet. None of these legs is approved.</li>';
  const warnRows = (xray.legs || []).filter(l => (l.warnings || []).length).map(l => `<li>${esc(l.playerName || l.id)}: ${esc(l.warnings.map(w => w === 'negative-ev' ? 'negative expected value' : pickReasonLabel(w)).join(', '))}</li>`).join('');
  function pricing(slip) {
    if (slip.combinedOdds == null) return 'Unpriced. EV and stake unavailable.';
    const source = slip.pricingSource === 'manual' ? 'Entered odds' : 'Single odds';
    if (slip.priceIncomplete) return `${source} ${edgeNumber(slip.combinedOdds)}. No return estimate, because only one side of a price is available.`;
    if (slip.correlationAssumed) return `${source} ${edgeNumber(slip.combinedOdds)}. No return estimate, because the link between these same-game legs is not measured.`;
    const stake = slip.recommendedStake == null ? 'No stake' : `0.25 Kelly ${edgeNumber(slip.recommendedStake)}u`;
    return `${source} ${edgeNumber(slip.combinedOdds)}, EV ${edgePercent(slip.expectedValue)}. ${stake}.`;
  }
  return `<div class="tiles">
    <div class="tile"><div class="l">Full slip hit probability</div><div class="v">${full.priceIncomplete ? 'n/a' : edgePercent(full.jointProbability)}</div>
      <p>Fair odds ${full.priceIncomplete ? 'n/a' : edgeNumber(full.fairOdds)}</p><p>${pricing(full)}</p></div>
    <div class="tile"><div class="l">Trimmed slip (${fmtInt((best.legs || []).length)})</div>
      <div class="v">${edgePercent(best.jointProbability)}</div><p>${best.legs?.length ? pricing(best) : 'No qualifying selections'}</p></div>
    </div><details open><summary>Approved legs (${fmtInt(best.strippedCount || 0)} stripped)</summary><ul>${keptList}</ul></details>${warnRows ? `<details><summary>Audit warnings (${fmtInt(xray.warningsCount || 0)})</summary><ul>${warnRows}</ul></details>` : ''}`;
}

function renderEdgeWorkbench(){
  const el = $('#edgeWorkbench');
  if (!el) return;
  const wb = state.edgeWorkbench;
  if (!wb) return;
  if (wb.loading && !wb.data) {
    el.innerHTML = predictionSkeleton('Unified edge screener', 4);
    return;
  }
  const wpControl = wb.sport === 'basketball'
    ? `<button type="button" class="btn btn-quiet" data-edges-winning-path aria-pressed="${wb.winningPath ? 'true' : 'false'}">High model confidence</button>`
    : '';
  const controls = ['all', 'basketball', 'football'].map(sp => {
    const label = sp === 'all' ? 'All sports' : sp === 'basketball' ? 'NBA' : 'Football';
    const active = wb.sport === sp ? ' aria-pressed="true"' : '';
    return `<button type="button" class="btn btn-quiet" data-edges-sport="${sp}"${active}>${label}</button>`;
  }).join('') + wpControl;
  if (wb.error) {
    el.innerHTML = `<section class="card gap"><div class="cardhead"><h3>Unified edge screener</h3><div class="filters">${controls}<button type="button" class="btn btn-quiet" data-edges-refresh>Retry</button></div></div><p class="note">Could not load edges: ${esc(wb.error)}</p></section>`;
    return;
  }
  const edges = wb.data?.edges || [];
  const selected = new Set(wb.selectedIds || []);
  const rows = edges.slice(0, 30).map(item => {
    const opening = item.openingOdds == null ? '' : `<small>open ${edgeNumber(item.openingOdds)}</small>`;
    const name = item.playerName || item.fixture;
    const context = name === item.fixture ? item.competition : item.fixture;
    const decision = item.approved ? `<strong>Bet</strong><small>${edgeNumber(item.quarterKelly?.units)}u stake</small>` : `No bet<small>${esc(pickReasonLabel(item.decisionReason))}</small>`;
    const checked = selected.has(item.id) ? ' checked' : '';
    return `<tr><td><input type="checkbox" data-edges-pick="${esc(item.id)}"${checked} aria-label="Select edge"></td><td class="l">${esc(name)}${context ? `<small>${esc(context)}</small>` : ''}</td><td class="l">${decision}</td><td>${esc(edgeMarketLabel(item.market))} ${esc(item.side || '')} ${item.line ?? ''}</td><td>${edgeNumber(item.odds)}${opening}</td><td>${edgePercent(item.marketProbability)}</td><td>${edgePercent(item.modelProbability)}</td><td>${edgePercent(item.betExpectedValue)}</td></tr>`;
  }).join('') || '<tr><td colspan="8" class="l">No model candidates before kickoff or tipoff.</td></tr>';
  const approved = wb.data?.counts?.approved || 0;
  const headline = !wb.data || !edges.length ? ''
    : approved ? `<p><strong>${fmtInt(approved)} approved bet${approved === 1 ? '' : 's'}.</strong> Approved bets are listed first.</p>`
    : `<p><strong>No bet right now.</strong> ${wb.data.provenMarkets?.length ? 'No candidate has value after the market check.' : 'No market has beaten the bookmaker in settled tests yet.'} The rows below are model candidates for research.</p>`;
  const quoteInvalid = String(wb.quote ?? '').trim() && (!Number.isFinite(Number(wb.quote)) || Number(wb.quote) <= 1);
  el.innerHTML = `<section class="card gap"><div class="cardhead"><div><h3>Unified edge screener</h3><p class="note">Each candidate starts from the bookmaker probability without its margin. The model changes it only in markets where it has beaten the bookmaker.</p></div><div class="filters">${controls}<label>Full slip decimal odds <input type="number" step="any" min="1.01" placeholder="Optional" data-slip-price value="${esc(wb.quote || '')}"></label><button type="button" class="btn btn-quiet" data-edges-xray${!selected.size || selected.size > 12 || wb.loading || wb.xrayLoading || quoteInvalid ? ' disabled' : ''}>Audit slip (${fmtInt(selected.size)})</button><button type="button" class="btn btn-quiet" data-edges-refresh>Refresh</button></div></div>${headline}<div class="tableWrap"><table class="grid-table"><thead><tr><th>Pick</th><th class="l">Target</th><th class="l">Decision</th><th>Market</th><th>Odds</th><th>Bookmaker</th><th>Model</th><th>EV after check</th></tr></thead><tbody>${rows}</tbody></table></div><div class="gap"><h4>Slip X-Ray audit</h4><p class="note">Select 1 to 12 picks. Enter the bookmaker price for this exact slip to see its expected value. Changing picks clears the price.</p><div data-slip-result>${renderSlipXRayResult()}</div></div></section>`;
}

async function loadEdgeWorkbench({force = false} = {}){
  const wb = state.edgeWorkbench;
  if (!wb || (wb.loading && !force)) return;
  resetSlipAudit(wb);
  const loadId = wb.loadId = (wb.loadId || 0) + 1;
  wb.loading = true;
  wb.error = null;
  renderEdgeWorkbench();
  try {
    const params = new URLSearchParams({sport: wb.sport || 'all', minEdge: '0.02', limit: '40'});
    if (wb.winningPath && wb.sport === 'basketball') params.set('winningPath', 'true');
    const res = await fetch(`/api/edges?${params.toString()}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
    if (wb.loadId !== loadId) return;
    resetSlipAudit(wb);
    wb.selectedIds = wb.selectedIds.filter(id => body.edges?.slice(0, 30).some(item => item.id === id));
    wb.data = body;
    wb.loading = false;
    // Never prefill a slip with unapproved legs.
    if (!wb.selectedIds.length) wb.selectedIds = (body.edges || []).filter(item => item.approved).slice(0, 3).map(item => item.id);
    renderEdgeWorkbench();
  } catch (error) {
    if (wb.loadId !== loadId) return;
    wb.loading = false;
    wb.error = error.message;
    renderEdgeWorkbench();
  }
}

async function runSlipXRay(){
  const wb = state.edgeWorkbench;
  if (!wb) return;
  const all = wb.data?.edges || [];
  const legs = all.slice(0, 30).filter(item => wb.selectedIds.includes(item.id));
  if (!legs.length || legs.length > 12 || wb.loading) return;
  const quotedOdds = String(wb.quote ?? '').trim() ? Number(wb.quote) : null;
  if (quotedOdds !== null && (!Number.isFinite(quotedOdds) || quotedOdds <= 1)) {
    wb.xrayLoading = false;
    wb.xrayError = 'Enter decimal odds greater than 1.';
    renderEdgeWorkbench();
    return;
  }
  const auditId = wb.auditId = (wb.auditId || 0) + 1;
  wb.xrayLoading = true;
  wb.xrayError = null;
  renderEdgeWorkbench();
  try {
    const res = await fetch('/api/slip-xray', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({bankroll: 100, legs, quotedOdds}),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
    if (wb.auditId !== auditId) return;
    wb.xray = body;
    wb.xrayLoading = false;
    renderEdgeWorkbench();
  } catch (error) {
    if (wb.auditId !== auditId) return;
    wb.xrayLoading = false;
    wb.xrayError = error.message;
    renderEdgeWorkbench();
  }
}

document.addEventListener('click', event => {
  const host = event.target?.closest?.('#edgeWorkbench');
  if (!host) return;
  const sportBtn = event.target.closest('[data-edges-sport]');
  if (sportBtn) {
    state.edgeWorkbench.sport = sportBtn.dataset.edgesSport;
    if (state.edgeWorkbench.sport !== 'basketball') state.edgeWorkbench.winningPath = false;
    state.edgeWorkbench.selectedIds = [];
    state.edgeWorkbench.xray = null;
    void loadEdgeWorkbench({force: true});
    return;
  }
  const wpBtn = event.target.closest('[data-edges-winning-path]');
  if (wpBtn) {
    state.edgeWorkbench.winningPath = !state.edgeWorkbench.winningPath;
    state.edgeWorkbench.selectedIds = [];
    state.edgeWorkbench.xray = null;
    void loadEdgeWorkbench({force: true});
    return;
  }
  if (event.target.closest('[data-edges-refresh]')) { void loadEdgeWorkbench({force: true}); return; }
  if (event.target.closest('[data-edges-xray]')) { void runSlipXRay(); }
});

document.addEventListener('change', event => {
  const box = event.target?.closest?.('[data-edges-pick]');
  if (!box) return;
  const id = box.dataset.edgesPick;
  const set = new Set(state.edgeWorkbench.selectedIds || []);
  if (box.checked) set.add(id);
  else set.delete(id);
  resetSlipAudit(state.edgeWorkbench);
  state.edgeWorkbench.selectedIds = [...set];
  renderEdgeWorkbench();
});

function resetSlipAudit(wb){
  wb.auditId = (wb.auditId || 0) + 1;
  wb.xrayLoading = false;
  wb.xrayError = null;
  wb.xray = null;
  wb.quote = '';
}

document.addEventListener('input', event => {
  if (!event.target?.matches?.('[data-slip-price]')) return;
  const wb = state.edgeWorkbench;
  resetSlipAudit(wb);
  wb.quote = event.target.value;
  const host = event.target.closest('#edgeWorkbench');
  host.querySelector('[data-slip-result]').innerHTML = renderSlipXRayResult();
  const invalid = wb.quote.trim() && (!Number.isFinite(Number(wb.quote)) || Number(wb.quote) <= 1);
  host.querySelector('[data-edges-xray]').disabled = wb.loading || !wb.selectedIds.length || wb.selectedIds.length > 12 || invalid;
});

function paperDashboardHtml(report){
  const {totals, analysis, games, repeated, season} = report;
  if (!games) return '<p class="note">No eligible NBA recommendations for this season.</p>' + nbaForecastAuditHtml(report.audit);
  const paired = analysis.comparison;
  const groups = [['Strategy comparison', analysis.strategies], ['Markets', analysis.markets],
    ['Model confidence', analysis.bands], ['Games', analysis.byGame], ['Tipoff dates (UTC)', analysis.byDate]];
  const tables = groups.map(([title, rows], index) => `<details${index === 0 ? ' open' : ''}>
    <summary>${title}</summary><div class="tableWrap"><table class="grid-table">
    <thead><tr><th class="l">Group</th><th>Games</th><th>Wins</th><th>Losses</th><th>Hit rate</th>
    <th>Net units</th><th>ROI</th><th>Paired picks</th><th>Model</th><th>Market</th><th>Paired hit rate</th></tr></thead>
    <tbody>${rows.map(row => `<tr><td class="l">${esc(index === 1 ? edgeMarketLabel(row.label.replace(/([A-Z])/g, ' $1')) : row.label)}</td>
      <td>${fmtInt(row.games)}</td><td>${fmtInt(row.win)}</td><td>${fmtInt(row.loss)}</td>
      <td>${edgePercent(row.hitRate)}</td><td>${edgeNumber(row.profit)}</td><td>${edgePercent(row.roi)}</td>
      <td>${fmtInt(row.comparison.count)}</td><td>${edgePercent(row.comparison.model)}</td>
      <td>${edgePercent(row.comparison.market)}</td><td>${edgePercent(row.comparison.hitRate)}</td></tr>`).join('')}</tbody>
    </table></div></details>`).join('');
  const tiles = [['Net units', edgeNumber(totals.profit)], ['Simulated ROI', edgePercent(totals.roi)],
    ['Hit rate', edgePercent(totals.hitRate)], ['Games', fmtInt(games)]];
  const score = value => value == null ? 'n/a' : value.toFixed(3);
  return `<p class="note">${esc(season)}. First eligible pick per player, game and market. ${fmtInt(repeated)} repeats removed.
    Picks from the same game can move together. Strategy groups overlap.</p>
    <div class="tiles">${tiles.map(([label, value]) => `<div class="tile"><div class="l">${label}</div><div class="v">${value}</div></div>`).join('')}</div>
    <p class="note">${fmtInt(totals.units)} simulated units including ${fmtInt(totals.push)} pushes.
    ${fmtInt(totals.void)} void, ${fmtInt(totals.pending)} pending, ${fmtInt(totals.missing)} missing stats.</p>
    <p>On ${fmtInt(paired.count)} settled picks with two prices and no possible push, the model averaged ${edgePercent(paired.model)},
    the market averaged ${edgePercent(paired.market)} after removing its margin, and ${edgePercent(paired.hitRate)} won.</p>
    <p class="note">Lower Brier scores indicate more accurate probabilities. Model ${score(paired.modelBrier)}, market ${score(paired.marketBrier)}.</p>${nbaForecastAuditHtml(report.audit)}${tables}`;
}

document.addEventListener('click', async event => {
  const button = event.target?.closest?.('[data-load-paper]');
  if (!button || button.disabled) return;
  const output = button.closest('#paperDashboard').querySelector('[data-paper-results]');
  button.disabled = true;
  output.textContent = 'Loading saved picks...';
  try {
    const response = await fetch('/api/edges/paper');
    if (!response.ok) throw new Error('Could not load NBA paper results.');
    output.innerHTML = paperDashboardHtml(await response.json());
    button.textContent = 'Refresh results';
  } catch {
    output.textContent = 'Could not load NBA paper results. Try again.';
  } finally { button.disabled = false; }
});

function nbaForecastAuditHtml(audit){
  if (!audit) return '';
  const {calibration: c, production, daily, coverage, usage} = audit;
  const decimal = x => Number.isFinite(x) ? x.toFixed(3) : 'n/a';
  const table = (headers, rows) => `<div class="tableWrap"><table class="grid-table">
    <thead><tr>${headers.map(label => `<th>${esc(label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(value => `<td>${esc(String(value))}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  const f = audit.forward;
  const scorecard = (f, title, open) => `<details ${open ? 'open' : ''}><summary>${title}</summary>
    ${f.unmatched ? `<p>${fmtInt(f.unmatched)} of ${fmtInt(f.registered)} registered forecasts could not be verified.</p>` : ''}
    <p>${fmtInt(f.locked)} player forecasts locked before tipoff across ${fmtInt(f.games)} games.
    ${fmtInt(f.scored)} scored, ${fmtInt(f.pending)} pending and ${fmtInt(f.excluded)} excluded.</p>
    <p class="note">Both forecasts use the same minutes. A negative change in mean absolute error favours the trial.</p>
    ${f.scored ? table(['Stat','Matched results','Saved error','Trial error','Change'], f.metrics.map(m =>
      [edgeMarketLabel(m.key), m.count, decimal(m.baseline), decimal(m.trial), decimal(m.delta)]))
    : '<p class="note">Waiting for the first eligible final box score.</p>'}
    ${f.fixtures?.length ? table(['Tipoff (local time)', 'Game', 'Status', 'Locked', 'Scored', 'Pending', 'Excluded'],
      f.fixtures.map(g => [new Date(g.tip).toLocaleString(), g.away + ' at ' + g.home, g.status,
        g.locked, g.scored, g.pending, g.excluded])) : ''}</details>`;
  const forward = f ? (f.original ? scorecard(f.original, 'Forward test of production per minute (original group)', true) : '')
    + scorecard(f, f.original ? 'All forecasts including later games' : 'Forward test of production per minute', !f.original) : '';
  const scores = [['Saved model', c.model], ['Prior forecast errors', c.empirical],
    ['Equal model and market weights', c.blend], ['Market without margin', c.market]];
  const probability = c.count ? `<p>${fmtInt(c.count)} picks across ${fmtInt(c.games)} games on ${fmtInt(c.dates)} UTC tipoff date(s).
    ${edgePercent(c.hitRate)} won. Lower Brier scores are better.</p>
    ${table(['Method','Average probability','Brier score'], scores.map(([name, score]) =>
      [name, edgePercent(score.mean), decimal(score.brier)]))}`
    : '<p>Waiting for settled two-sided picks with at least 50 earlier observations across five games per market.</p>';
  const productionRows = production.map(m => [edgeMarketLabel(m.key), m.games, m.count, decimal(m.baseline),
    decimal(m.minutesOnly), decimal(m.rateOnly), decimal(m.both)]);
  const changes = daily.map(group => [group.date, ...group.metrics.map(m =>
    m.count ? decimal(m.both - m.baseline) : 'n/a')]);
  return `<h4>Forecast research for version ${esc(String(audit.modelVersion))}</h4>
    <p class="note">These comparisons leave live predictions unchanged. ${coverage.priced} of ${coverage.games} completed games have pregame player prices.
    ${coverage.pricedForecast} of ${coverage.withForecast} games with forecasts have prices. ${fmtInt(coverage.missingWindows)} scheduled capture windows are missing.</p>
    ${forward}
    <details open><summary>Probability calibration</summary>${probability}</details>
    <details open><summary>Minutes and production</summary>
    <p class="note">Average absolute error per player and game. Lower is better. The trials give equal weight to the saved forecast and recent median minutes or production per minute.</p>
    ${table(['Stat','Games','Players × games','Saved','Minutes only','Rate only','Combined'], productionRows)}
    <p class="note">Combined error minus saved error by UTC date. Negative values mean improvement.</p>
    ${table(['Tipoff', ...production.map(m => edgeMarketLabel(m.key))], changes)}</details>
    <details><summary>Teammate absences</summary>
    <p class="note">Average absolute error for players who received a usage increase. The comparison removes only that increase and keeps projected minutes fixed.</p>
    ${table(['Stat','Games','Players × games','With increase','Without increase'], usage.map(m =>
      [edgeMarketLabel(m.key), m.games, m.count, decimal(m.baseline), decimal(m.neutral)]))}</details>`;
}
