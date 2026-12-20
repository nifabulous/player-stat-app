/* ---- AI Insights Personal Fouls Specialist (odds-free) ---- */

function pfCodes(codes){
  return Array.isArray(codes) && codes.length
    ? codes.map(code => `<span class="tag">${esc(String(code).replaceAll('_', ' '))}</span>`).join(' ')
    : '<span class="muted">none</span>';
}

function pfPct(value){ return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : `${(Number(value) * 100).toFixed(1)}%`; }
function pfNum(value, digits = 2){ return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : Number(value).toFixed(digits); }

function renderPfSection(){
  if (state.sport !== 'basketball') return '<div class="empty">The PF Specialist currently supports basketball only.</div>';
  const req = state.aiPf || {};
  if (req.loading && !req.data) return '<div class="empty">Loading PF Specialist report…</div>';
  if (req.error && !req.data) return `<div class="empty">Could not load PF Specialist: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
  const report = req.data;
  const result = report?.result || {};
  const projections = Array.isArray(result.projections) ? result.projections : [];
  const query = String(state.insightsPfQuery || '').trim().toLowerCase();
  const visible = projections.filter(item => !query || [item.playerName, item.teamName, item.opponentName, item.matchup, ...(item.reasonCodes || [])].filter(Boolean).join(' ').toLowerCase().includes(query));
  const row = item => `<tr>
    <td class="l"><strong>${esc(item.playerName || item.playerId)}</strong><br><small>${esc(item.matchup || item.teamName || 'n/a')}</small></td>
    <td>${pfNum(item.expectedMinutes, 1)}</td><td>${pfNum(item.foulsPer36, 2)}</td><td><strong>${pfNum(item.expectedPersonalFouls, 2)}</strong></td>
    <td>${pfPct(item.probabilities?.p2Plus)}</td><td>${pfPct(item.probabilities?.p3Plus)}</td><td>${pfPct(item.probabilities?.p4Plus)}</td><td>${pfPct(item.probabilities?.p5Plus)}</td><td>${pfPct(item.probabilities?.p6Plus)}</td>
    <td class="l">${pfCodes(item.reasonCodes)}</td></tr>`;
  return `<section class="card">
    <div class="cardhead"><h3>Personal Fouls Specialist (odds-free, shadow only)</h3><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input class="search" type="search" placeholder="Search player, team, or signal…" value="${esc(state.insightsPfQuery || '')}" data-insights-pf-search aria-label="Search PF projections"><button class="btn" type="button" data-insights-pf-run ${req.running ? 'disabled' : ''}>${req.running ? 'Running…' : 'Run PF Specialist'}</button></div></div>
    <div class="tiles"><div class="tile"><div class="l">Status</div><div class="v">${esc(report?.status || 'never-run')}</div></div><div class="tile"><div class="l">Games covered</div><div class="v">${insightInt(result.gamesCount || 0)}</div></div><div class="tile"><div class="l">Players projected</div><div class="v">${insightInt(result.analyzed || 0)}</div></div><div class="tile"><div class="l">High-foul signals</div><div class="v">${insightInt(result.highFoulCandidatesCount || 0)}</div></div><div class="tile"><div class="l">Questionable or out</div><div class="v">${insightInt(result.injuryExcludedCount || 0)}</div></div><div class="tile"><div class="l">Last run</div><div class="v">${esc(report?.completedAt ? insightTime(report.completedAt) : 'n/a')}</div></div></div>
    <p class="note">Strict pre-cutoff history with minutes reconciliation, opponent foul-drawing adjustment, a bounded six-foul distribution, and descriptive signals. Minutes and PF are conditional on playing; questionable players are flagged. This remains research-only and does not use bookmaker odds.</p>
  </section><section class="card gap"><div class="cardhead"><h3>All projected players</h3><span class="dataset-meta">${fmtInt(visible.length)}${query ? ` of ${fmtInt(projections.length)}` : ''}</span></div><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Player / matchup</th><th>Min (if playing)</th><th>PF/36</th><th>Exp PF (if playing)</th><th>2+</th><th>3+</th><th>4+</th><th>5+</th><th>6+</th><th class="l">Signals</th></tr></thead><tbody>${visible.length ? visible.map(row).join('') : `<tr><td colspan="10" class="empty">${query ? 'No projected players match your search.' : (report?.hasRun ? 'No players in the latest run.' : 'Run the PF Specialist to project upcoming NBA players.')}</td></tr>`}</tbody></table></div></section>`;
}

async function loadAiPf({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const previous = state.aiPf || {};
  if (previous.loading && previous.season === season && !force) return;
  const token = ++state.aiPfRequestToken;
  const sameScope = previous.season === season;
  state.aiPf = {...previous, season, data: sameScope ? previous.data : null, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/pf?sport=basketball&season=${encodeURIComponent(season)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (token !== state.aiPfRequestToken || state.sport !== 'basketball' || (typeof seasonFor === 'function' && seasonFor('basketball') !== season)) return;
    state.aiPf = {season, data: body, loading: false, running: false, error: null};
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
