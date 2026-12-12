function edgePercent(value){
  return value != null && Number.isFinite(Number(value)) ? `${(Number(value) * 100).toFixed(1)}%` : 'n/a';
}

function edgeNumber(value){
  return value != null && Number.isFinite(Number(value)) ? Number(value).toFixed(2) : 'n/a';
}

function edgeMarketLabel(market){
  return String(market || '').replace(/^player_/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function renderSlipXRayResult(){
  const wb = state.edgeWorkbench;
  if (wb.xrayLoading) return '<p class="note">Running Slip X-Ray and copula simulation...</p>';
  if (wb.xrayError) return `<p class="note">Slip X-Ray error: ${esc(wb.xrayError)}</p>`;
  const xray = wb.xray;
  if (!xray) return '<p class="note">Select edges above and click Audit slip to simulate correlated hit probability and trim weak legs.</p>';
  const full = xray.fullSlip || {};
  const best = xray.trimmedBestSlip || {};
  const keptList = (best.legs || []).map(l => `<li>${esc(l.playerName || l.fixture || l.id)}: ${esc(edgeMarketLabel(l.market))} ${esc(l.side || '')} ${l.line ?? ''} @ ${edgeNumber(l.odds)} (EV ${edgePercent(l.expectedValue)})</li>`).join('') || '<li>No positive-EV non-stale legs.</li>';
  const warnRows = (xray.legs || []).filter(l => (l.warnings || []).length).map(l => `<li>${esc(l.playerName || l.id)}: ${esc(l.warnings.join(', '))}</li>`).join('');
  function pricing(slip) {
    if (slip.combinedOdds == null) return 'Unpriced. EV and stake unavailable.';
    const source = slip.pricingSource === 'manual' ? 'Entered odds' : 'Single odds';
    return `${source} ${edgeNumber(slip.combinedOdds)} · EV ${edgePercent(slip.expectedValue)} · 0.25 Kelly ${edgeNumber(slip.recommendedStake)}u`;
  }
  return `<div class="tiles">
    <div class="tile"><div class="l">Full slip hit probability</div><div class="v">${edgePercent(full.jointProbability)}</div>
      <p>Fair odds ${edgeNumber(full.fairOdds)}</p><p>${pricing(full)}</p></div>
    <div class="tile"><div class="l">Trimmed slip (${fmtInt((best.legs || []).length)})</div>
      <div class="v">${edgePercent(best.jointProbability)}</div><p>${best.legs?.length ? pricing(best) : 'No qualifying selections'}</p></div>
    </div><details open><summary>Recommended trimmed slip (${fmtInt(best.strippedCount || 0)} stripped)</summary><ul>${keptList}</ul></details>${warnRows ? `<details><summary>Audit warnings (${fmtInt(xray.warningsCount || 0)})</summary><ul>${warnRows}</ul></details>` : ''}`;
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
  const controls = ['all', 'basketball', 'football'].map(sp => {
    const label = sp === 'all' ? 'All sports' : sp === 'basketball' ? 'NBA' : 'Football';
    const active = wb.sport === sp ? ' aria-pressed="true"' : '';
    return `<button type="button" class="btn btn-quiet" data-edges-sport="${sp}"${active}>${label}</button>`;
  }).join('');
  if (wb.error) {
    el.innerHTML = `<section class="card gap"><div class="cardhead"><h3>Unified edge screener</h3><div class="filters">${controls}<button type="button" class="btn btn-quiet" data-edges-refresh>Retry</button></div></div><p class="note">Could not load edges: ${esc(wb.error)}</p></section>`;
    return;
  }
  const edges = wb.data?.edges || [];
  const selected = new Set(wb.selectedIds || []);
  const rows = edges.slice(0, 30).map(item => {
    const clv = Number.isFinite(Number(item.clvPriceDelta)) ? `${item.clvPriceDelta >= 0 ? '+' : ''}${edgeNumber(item.clvPriceDelta)}` : 'n/a';
    const checked = selected.has(item.id) ? ' checked' : '';
    return `<tr><td><input type="checkbox" data-edges-pick="${esc(item.id)}"${checked} aria-label="Select edge"></td><td class="l">${esc(item.playerName || item.fixture)}<small>${esc(item.sport)} : ${esc(item.fixture)}</small></td><td>${esc(edgeMarketLabel(item.market))} ${esc(item.side || '')} ${item.line ?? ''}</td><td>${edgeNumber(item.odds)} <small>open ${item.openingOdds == null ? 'n/a' : edgeNumber(item.openingOdds)} (${clv})</small></td><td>${edgePercent(item.modelProbability)}</td><td>${edgePercent(item.edge)}</td><td>${edgePercent(item.expectedValue)}</td><td>${edgeNumber(item.quarterKelly?.units)}u</td></tr>`;
  }).join('') || '<tr><td colspan="8" class="l">No positive-edge picks available before kickoff or tipoff.</td></tr>';
  el.innerHTML = `<section class="card gap"><div class="cardhead"><div><h3>Unified edge screener</h3><p class="note">Cross-sport +EV feed with opening-to-latest line movement and quarter-Kelly sizing.</p></div><div class="filters">${controls}<label>Full slip decimal odds <input type="number" step="any" min="1" placeholder="Optional" data-slip-price value="${esc(wb.quote || '')}"></label><button type="button" class="btn btn-quiet" data-edges-xray${!selected.size || selected.size > 12 || wb.loading || wb.xrayLoading ? ' disabled' : ''}>Audit slip (${fmtInt(selected.size)})</button><button type="button" class="btn btn-quiet" data-edges-refresh>Refresh</button></div></div><div class="tableWrap"><table class="grid-table"><thead><tr><th>Pick</th><th class="l">Target</th><th>Market</th><th>Odds (open)</th><th>Model prob</th><th>Edge</th><th>EV</th><th>0.25 Kelly</th></tr></thead><tbody>${rows}</tbody></table></div><div class="gap"><h4>Slip X-Ray audit</h4><p class="note">Select 1 to 12 picks. Enter the bookmaker price for this exact slip to see its expected value. Changing picks clears the price.</p><div data-slip-result>${renderSlipXRayResult()}</div></div></section>`;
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
    const res = await fetch(`/api/edges?${params.toString()}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
    if (wb.loadId !== loadId) return;
    resetSlipAudit(wb);
    wb.selectedIds = wb.selectedIds.filter(id => body.edges?.slice(0, 30).some(item => item.id === id));
    wb.data = body;
    wb.loading = false;
    if (!wb.selectedIds.length && Array.isArray(body.edges) && body.edges.length >= 2) {
      wb.selectedIds = body.edges.slice(0, 4).map(item => item.id);
    }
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
  const quotedOdds = wb.quote ? Number(wb.quote) : null;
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
  host.querySelector('[data-edges-xray]').disabled = wb.loading || !wb.selectedIds.length || wb.selectedIds.length > 12;
});
