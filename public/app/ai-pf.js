/* ---- AI Insights Personal Fouls Specialist (odds-free) ---- */

function pfCodes(codes){
  return Array.isArray(codes) && codes.length
    ? codes.map(code => `<span class="tag">${esc(String(code).replaceAll('_', ' '))}</span>`).join(' ')
    : '<span class="muted">none</span>';
}

function pfPct(value){ return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : `${(Number(value) * 100).toFixed(1)}%`; }
function pfNum(value, digits = 2){ return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : Number(value).toFixed(digits); }

function pfPlayerCell(item){
  const last5 = Array.isArray(item.lastFiveFouls) && item.lastFiveFouls.length
    ? item.lastFiveFouls.map(v => `<span class="tag" style="padding:1px 5px;font-size:11px;min-width:18px;text-align:center">${esc(String(v))}</span>`).join(' ')
    : '<span class="muted" style="font-size:11px">n/a</span>';
  return `<strong>${esc(item.playerName || item.playerId)}</strong><br><small>${esc(item.matchup || item.teamName || 'n/a')}</small><div style="display:flex;gap:3px;align-items:center;margin-top:2px;flex-wrap:wrap"><span class="muted" style="font-size:11px">L5 PF:</span> ${last5}</div>`;
}

function renderPfPerformanceCard(perf){
  if (!perf) return '<p class="note">Performance summary loads automatically with the PF report.</p>';
  const versions = Object.entries(perf.byModelVersion || {});
  const rows = versions.length
    ? versions.map(([ver, v]) => `<tr>
        <td class="l">v${esc(ver)}</td>
        <td>${insightInt(v.forecasts || 0)}</td>
        <td>${insightInt(v.settled || 0)}</td>
        <td>${insightInt(v.pending || 0)}</td>
        <td>${insightInt(v.dnp || 0)}</td>
        <td>${insightInt(v.injuryExcluded || 0)}</td>
        <td>${v.mae === null || v.mae === undefined ? 'n/a' : pfNum(v.mae, 3)}</td>
        <td>${v.thresholds?.p3Plus?.brier === null || v.thresholds?.p3Plus?.brier === undefined ? 'n/a' : pfNum(v.thresholds.p3Plus.brier, 4)}</td>
        <td>${v.thresholds?.p4Plus?.brier === null || v.thresholds?.p4Plus?.brier === undefined ? 'n/a' : pfNum(v.thresholds.p4Plus.brier, 4)}</td>
      </tr>`).join('')
    : '<tr><td colspan="9" class="empty">No settled PF forecasts recorded yet.</td></tr>';
  const trunc = perf.truncated ? ` (truncated at ${insightInt(perf.evaluationLimit)} of ${insightInt(perf.totalUnique)} unique forecasts)` : '';
  return `<div class="tableWrap"><table class="grid-table">
    <thead><tr><th class="l">Version</th><th>Forecasts</th><th>Settled</th><th>Pending</th><th>DNP</th><th>Excluded</th><th>MAE</th><th>3+ Brier</th><th>4+ Brier</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  <p class="note">Immutable forecast ledger settled against personal foul observations first, then box-score counts${trunc}.</p>`;
}

function renderPfSection(){
  if (state.sport !== 'basketball') return '<div class="empty">The PF Specialist currently supports basketball only.</div>';
  const req = state.aiPf || {};
  const perf = state.aiPfPerformance || null;
  if (req.loading && !req.data) return '<div class="empty">Loading PF Specialist report…</div>';
  if (req.error && !req.data) return `<div class="empty">Could not load PF Specialist: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
  const report = req.data;
  const result = report?.result || {};
  const projections = Array.isArray(result.projections) ? result.projections : [];
  const highFoul = Array.isArray(result.highFoulCandidates) ? result.highFoulCandidates : [];
  const query = String(state.insightsPfQuery || '').trim().toLowerCase();
  const matches = item => !query || [item.playerName, item.teamName, item.opponentName, item.matchup, ...(item.reasonCodes || [])].filter(Boolean).join(' ').toLowerCase().includes(query);
  const visible = projections.filter(matches);
  const visibleHigh = highFoul.filter(matches);
  const row = item => `<tr>
    <td class="l">${pfPlayerCell(item)}</td>
    <td>${pfNum(item.expectedMinutes, 1)}</td><td>${pfNum(item.foulsPer36, 2)}</td><td><strong>${pfNum(item.expectedPersonalFouls, 2)}</strong></td>
    <td>${pfPct(item.probabilities?.p1Plus)}</td><td>${pfPct(item.probabilities?.p2Plus)}</td><td>${pfPct(item.probabilities?.p3Plus)}</td><td>${pfPct(item.probabilities?.p4Plus)}</td><td>${pfPct(item.probabilities?.p5Plus)}</td><td>${pfPct(item.probabilities?.p6Plus)}</td>
    <td class="l">${pfCodes(item.reasonCodes)}</td></tr>`;
  const cov = result.coverage || {};
  const covNote = cov.historyRows ? ` PF history coverage: ${insightInt(cov.foulRows || 0)} of ${insightInt(cov.historyRows)} played rows.` : '';
  return `<section class="card">
    <div class="cardhead"><h3>Personal Fouls Specialist (odds-free, shadow only)</h3><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input class="search" type="search" placeholder="Search player, team, or signal…" value="${esc(state.insightsPfQuery || '')}" data-insights-pf-search aria-label="Search PF projections"><button class="btn" type="button" data-insights-pf-run ${req.running ? 'disabled' : ''}>${req.running ? 'Running…' : 'Run PF Specialist'}</button></div></div>
    <div class="tiles">
      <div class="tile"><div class="l">Status</div><div class="v">${esc(report?.status || 'never-run')}</div></div>
      <div class="tile"><div class="l">Games covered</div><div class="v">${insightInt(result.gamesCount || 0)}</div></div>
      <div class="tile"><div class="l">Players projected</div><div class="v">${insightInt(result.analyzed || 0)}</div></div>
      <div class="tile"><div class="l">High-foul signals</div><div class="v">${insightInt(result.highFoulCandidatesCount || 0)}</div></div>
      <div class="tile"><div class="l">Questionable</div><div class="v">${insightInt(result.questionableCount || 0)}</div></div>
      <div class="tile"><div class="l">Excluded (out)</div><div class="v">${insightInt(result.injuryExcludedCount || 0)}</div></div>
      <div class="tile"><div class="l">Last run</div><div class="v">${esc(report?.completedAt ? insightTime(report.completedAt) : 'n/a')}</div></div>
    </div>
    <p class="note">Strict pre-cutoff history with minutes reconciliation, opponent foul-drawing adjustment, a bounded six-foul distribution, and descriptive signals. Minutes and PF are conditional on playing; questionable players are flagged.${covNote} This remains research-only and does not use bookmaker odds.</p>
  </section>
  <section class="card gap">
    <div class="cardhead"><h3>Performance by version</h3><span class="dataset-meta">auto-settled</span></div>
    ${renderPfPerformanceCard(perf)}
  </section>
  <section class="card gap">
    <div class="cardhead"><h3>High-foul shortlist (4+ at 25%+)</h3><span class="dataset-meta">${fmtInt(visibleHigh.length)}${query ? ` of ${fmtInt(highFoul.length)}` : ''}</span></div>
    <div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Player / matchup</th><th>Min (if playing)</th><th>PF/36</th><th>Exp PF (if playing)</th><th>1+</th><th>2+</th><th>3+</th><th>4+</th><th>5+</th><th>6+</th><th class="l">Signals</th></tr></thead><tbody>${visibleHigh.length ? visibleHigh.map(row).join('') : '<tr><td colspan="11" class="empty">No high-foul shortlist candidates in the latest run.</td></tr>'}</tbody></table></div>
  </section>
  <section class="card gap">
    <div class="cardhead"><h3>All projected players</h3><span class="dataset-meta">${fmtInt(visible.length)}${query ? ` of ${fmtInt(projections.length)}` : ''}</span></div>
    <div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Player / matchup</th><th>Min (if playing)</th><th>PF/36</th><th>Exp PF (if playing)</th><th>1+</th><th>2+</th><th>3+</th><th>4+</th><th>5+</th><th>6+</th><th class="l">Signals</th></tr></thead><tbody>${visible.length ? visible.map(row).join('') : `<tr><td colspan="11" class="empty">${query ? 'No projected players match your search.' : (report?.hasRun ? 'No players in the latest run.' : 'Run the PF Specialist to project upcoming NBA players.')}</td></tr>`}</tbody></table></div>
  </section>`;
}

async function loadAiPf({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const previous = state.aiPf || {};
  if (previous.loading && previous.season === season && !force) return;
  const token = ++state.aiPfRequestToken;
  const sameScope = previous.season === season;
  if (!sameScope) state.aiPfPerformance = null;
  state.aiPf = {...previous, season, data: sameScope ? previous.data : null, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/pf?sport=basketball&season=${encodeURIComponent(season)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (token !== state.aiPfRequestToken || state.sport !== 'basketball' || (typeof seasonFor === 'function' && seasonFor('basketball') !== season)) return;
    state.aiPf = {season, data: body, loading: false, running: false, error: null};
    fetch(`/api/agents/pf/performance?sport=basketball&season=${encodeURIComponent(season)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(perf => {
        if (perf && token === state.aiPfRequestToken && state.sport === 'basketball' && (typeof seasonFor !== 'function' || seasonFor('basketball') === season)) {
          state.aiPfPerformance = perf;
          renderAiInsights();
        }
      })
      .catch(() => {});
  } catch (error) {
    if (token !== state.aiPfRequestToken) return;
    state.aiPf = {...(state.aiPf || {}), season, loading: false, running: false, error: error.message};
  }
  renderAiInsights();
}

async function runAiPf(){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const token = ++state.aiPfRequestToken;
  state.aiPf = {...(state.aiPf || {}), season, running: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch('/api/agents/pf', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({sport:'basketball', season, horizonHours:24})});
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (token !== state.aiPfRequestToken || state.sport !== 'basketball' || (typeof seasonFor === 'function' && seasonFor('basketball') !== season)) return;
    state.aiPf = {season, data: body, loading: false, running: false, error: null};
    fetch(`/api/agents/pf/performance?sport=basketball&season=${encodeURIComponent(season)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(perf => {
        if (perf && token === state.aiPfRequestToken && state.sport === 'basketball' && (typeof seasonFor !== 'function' || seasonFor('basketball') === season)) {
          state.aiPfPerformance = perf;
          renderAiInsights();
        }
      })
      .catch(() => {});
  } catch (error) {
    if (token !== state.aiPfRequestToken) return;
    state.aiPf = {...(state.aiPf || {}), season, running: false, error: error.message};
  }
  renderAiInsights();
}

function handleAiPfAction(d){ if (d.insightsPfRun !== undefined) { void runAiPf(); return true; } return false; }

if (typeof document !== 'undefined' && !window.__pslPfSearchBound) {
  window.__pslPfSearchBound = true;
  document.addEventListener('input', event => {
    const target = event.target;
    if (!(target && target.matches && target.matches('[data-insights-pf-search]'))) return;
    state.insightsPfQuery = target.value;
    renderAiInsights();
    const next = document.querySelector('[data-insights-pf-search]');
    if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
  });
}
