/* ---- AI Insights view ---- */

function insightTone(status){
  if (status === 'completed' || status === 'supported' || status === 'won' || status === 'ready') return 'ok';
  if (status === 'failed' || status === 'blocked' || status === 'unsupported' || status === 'lost' || status === 'critical' || status === 'high') return 'bad';
  return 'warn';
}

function insightTime(iso){
  if (!iso) return 'n/a';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'n/a';
  return parsed.toLocaleString('en-GB', {day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', hour12:false});
}

function insightDuration(ms){
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return 'n/a';
  const value = Number(ms);
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(2)} s`;
}

function insightPct(value){
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : `${(Number(value) * 100).toFixed(1)}%`;
}

function insightNum(value, decimals = 2){
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : Number(value).toFixed(decimals);
}

function insightInt(value){
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : fmtInt(Number(value));
}

function renderInsightTabs(){
  const active = state.insightsSection || 'overview';
  document.querySelectorAll('[data-insights-section]').forEach(button => {
    const on = button.dataset.insightsSection === active;
    button.setAttribute('aria-selected', String(on));
  });
}

function renderOverviewSection(data){
  const r = data.overview?.readiness || {};
  const agents = data.agents || [];
  const issues = data.overview?.outstandingIssues || [];
  const pubText = r.publicationAllowed === true ? 'Allowed' : r.publicationAllowed === false ? 'Blocked' : 'n/a';
  const pubTone = r.publicationAllowed === true ? 'ok' : r.publicationAllowed === false ? 'bad' : 'warn';
  const agentRows = agents.length
    ? agents.map(a => `<tr>
        <td class="l"><strong>${esc(a.agentName)}</strong></td>
        <td>${fmtInt(a.executions || 0)}</td>
        <td>${fmtInt(a.completed || 0)}</td>
        <td>${fmtInt(a.failed || 0)}</td>
        <td>${fmtInt(a.skipped || 0)}</td>
        <td>${insightDuration(a.avgDurationMs)}</td>
        <td><span class="health-status ${insightTone(a.lastRun?.status)}">${esc(a.lastRun?.status || 'n/a')}</span></td>
        <td class="l">${esc(a.lastRun?.reason || 'n/a')}</td>
      </tr>`).join('')
    : '<tr><td colspan="8" class="empty">No agent executions recorded yet.</td></tr>';
  const issueRows = issues.length
    ? issues.map(f => `<tr>
        <td class="l">${esc(f.agentName)}</td>
        <td class="l">${esc(f.findingType)}</td>
        <td><span class="health-status ${insightTone(f.severity)}">${esc(f.severity)}</span></td>
        <td class="l">${esc(f.playerName || f.fixture || 'General')}</td>
        <td class="l">${esc(f.summary)}</td>
        <td class="l">${esc(f.recommendation || 'n/a')}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="empty">No open issues recorded.</td></tr>';

  return `
    <section class="card">
      <div class="cardhead"><h3>Data readiness</h3><span class="health-status ${pubTone}">${esc(pubText)}</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">Forecasts</div><div class="v">${insightInt(r.forecasts)}</div></div>
        <div class="tile"><div class="l">Ledger selections</div><div class="v">${insightInt(r.liveSelections ?? r.ledgerSelections)}</div></div>
        <div class="tile"><div class="l">Shortlists</div><div class="v">${insightInt(r.shortlists)}</div></div>
        <div class="tile"><div class="l">Evidence records</div><div class="v">${insightInt(r.evidence)}</div></div>
        <div class="tile"><div class="l">Open findings</div><div class="v">${insightInt(data.totals?.openFindings)}</div></div>
        <div class="tile"><div class="l">Stale quotes</div><div class="v">${insightInt(r.staleQuotes)}</div></div>
      </div>
      <p class="note">Last integrity check: ${esc(insightTime(r.checkedAt))}. Missing selections: ${insightInt(r.missingSelections)}. Unresolved players: ${insightInt(r.unresolvedPlayers)}.</p>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Agent health</h3><span class="dataset-meta">${fmtInt(data.totals?.executions || 0)} total runs</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Agent</th><th>Runs</th><th>Completed</th><th>Failed</th><th>Skipped</th><th>Avg duration</th><th>Latest</th><th class="l">Latest note</th></tr></thead>
        <tbody>${agentRows}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Outstanding issues</h3><span class="dataset-meta">${fmtInt(issues.length)} shown</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Agent</th><th class="l">Type</th><th>Severity</th><th class="l">Subject</th><th class="l">Summary</th><th class="l">Recommendation</th></tr></thead>
        <tbody>${issueRows}</tbody>
      </table></div>
    </section>`;
}

function renderActivitySection(data){
  const t = data.totals || {};
  const act = data.activity || {};
  const runs = data.runs || [];
  const rows = runs.length
    ? runs.map(r => `<tr>
        <td class="l"><strong>${esc(r.agentName)}</strong></td>
        <td><span class="health-status ${insightTone(r.status)}">${esc(r.status)}</span></td>
        <td class="l">${esc(insightTime(r.startedAt))}</td>
        <td>${insightDuration(r.durationMs)}</td>
        <td class="l">${esc(r.model || r.provider || 'deterministic')}</td>
        <td class="l">${esc(r.reason || 'Completed cleanly')}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="empty">No runs recorded for this season.</td></tr>';

  return `
    <section class="card">
      <div class="cardhead"><h3>Execution summary</h3><span class="dataset-meta">Season ${esc(data.season)}</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">Executions</div><div class="v">${fmtInt(t.executions || 0)}</div></div>
        <div class="tile"><div class="l">Completed</div><div class="v">${fmtInt(t.completed || 0)}</div></div>
        <div class="tile"><div class="l">Failed</div><div class="v">${fmtInt(t.failed || 0)}</div></div>
        <div class="tile"><div class="l">Skipped</div><div class="v">${fmtInt(t.skipped || 0)}</div></div>
        <div class="tile"><div class="l">Blocked or partial</div><div class="v">${fmtInt((t.blocked || 0) + (t.partial || 0))}</div></div>
        <div class="tile"><div class="l">Average duration</div><div class="v">${esc(insightDuration(act.avgDurationMs))}</div></div>
      </div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Recent executions</h3><span class="dataset-meta">Latest ${fmtInt(runs.length)}</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Agent</th><th>Status</th><th class="l">Started</th><th>Duration</th><th class="l">Engine</th><th class="l">Reason or note</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </section>`;
}

function renderResearchSection(data){
  const res = data.research || {};
  const sources = res.sources || [];
  const injuries = res.injuries || [];
  const rotations = res.rotationChanges || [];
  const sourceRows = sources.length
    ? sources.map(s => `<tr>
        <td class="l"><strong>${esc(s.sourceType)}</strong></td>
        <td>${fmtInt(s.records || 0)}</td>
        <td class="l">${esc(insightTime(s.latestObservedAt))}</td>
        <td class="l">${esc(s.sampleUrl || 'n/a')}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="empty">No evidence sources recorded yet.</td></tr>';
  const findingRows = (items, emptyMsg) => items.length
    ? items.map(f => `<tr>
        <td class="l">${esc(f.playerName || f.fixture || 'General')}</td>
        <td class="l">${esc(f.findingType)}</td>
        <td><span class="health-status ${insightTone(f.severity)}">${esc(f.severity)}</span></td>
        <td class="l">${esc(f.summary)}</td>
        <td class="l">${esc(insightTime(f.createdAt))}</td>
      </tr>`).join('')
    : `<tr><td colspan="5" class="empty">${esc(emptyMsg)}</td></tr>`;

  return `
    <section class="card">
      <div class="cardhead"><h3>Supporting evidence sources</h3><span class="dataset-meta">${fmtInt(res.evidenceCount || 0)} records</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Source type</th><th>Records</th><th class="l">Latest observed</th><th class="l">Sample URL</th></tr></thead>
        <tbody>${sourceRows}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Injuries and availability</h3><span class="dataset-meta">${fmtInt(injuries.length)} findings</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player or game</th><th class="l">Type</th><th>Severity</th><th class="l">Summary</th><th class="l">Recorded</th></tr></thead>
        <tbody>${findingRows(injuries, 'No injury findings recorded yet.')}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Rotation and minutes signals</h3><span class="dataset-meta">${fmtInt(rotations.length)} findings</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player or game</th><th class="l">Type</th><th>Severity</th><th class="l">Summary</th><th class="l">Recorded</th></tr></thead>
        <tbody>${findingRows(rotations, 'No rotation findings recorded yet.')}</tbody>
      </table></div>
    </section>`;
}

function renderPredictionsSection(data){
  const sel = data.selections || {};
  const counts = sel.counts || {};
  const items = sel.items || [];
  const rows = items.length
    ? items.map(item => `<tr>
        <td class="l"><strong>${esc(item.playerName)}</strong></td>
        <td class="l">${esc(item.fixture || 'n/a')}</td>
        <td class="l">${esc(item.market)} ${esc(item.side)} ${insightNum(item.line, 1)}</td>
        <td>${insightNum(item.odds, 2)}</td>
        <td>${insightPct(item.modelProbability)}</td>
        <td><span class="health-status ${insightTone(item.decision)}">${esc(item.decision)}</span></td>
        <td class="l">${esc((item.reasonCodes || []).join(', ') || 'n/a')}</td>
        <td><span class="health-status ${insightTone(item.resultStatus)}">${esc(item.resultStatus)}</span></td>
      </tr>`).join('')
    : '<tr><td colspan="8" class="empty">No shortlisted selections recorded yet.</td></tr>';

  return `
    <section class="card">
      <div class="cardhead"><h3>Selection decisions</h3><span class="dataset-meta">${fmtInt(counts.total || 0)} total</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">Accepted</div><div class="v">${fmtInt(counts.accepted || 0)}</div></div>
        <div class="tile"><div class="l">Rejected</div><div class="v">${fmtInt(counts.rejected || 0)}</div></div>
        <div class="tile"><div class="l">Downgraded</div><div class="v">${fmtInt(counts.downgraded || 0)}</div></div>
        <div class="tile"><div class="l">Pending decision</div><div class="v">${fmtInt(counts.pending || 0)}</div></div>
        <div class="tile"><div class="l">Settled</div><div class="v">${fmtInt(counts.settled || 0)}</div></div>
      </div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Recent selections</h3><span class="dataset-meta">Showing ${fmtInt(items.length)}</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th class="l">Matchup</th><th class="l">Pick</th><th>Odds</th><th>Model</th><th>Decision</th><th class="l">Reasons</th><th>Result</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </section>`;
}

function renderPerformanceSection(data){
  const p = data.performance || {};
  const cohorts = [
    ['Baseline (all selections)', p.baseline || {}],
    ['Agent-assisted (accepted)', p.agentAssisted || {}],
    ['Rejected (unsupported)', p.rejected || {}],
    ['Downgraded (uncertain or wait)', p.downgraded || {}],
  ];
  const rows = cohorts.map(([label, m]) => `<tr>
    <td class="l"><strong>${esc(label)}</strong></td>
    <td>${fmtInt(m.totalSelections || 0)}</td>
    <td>${fmtInt(m.settled || 0)}</td>
    <td>${fmtInt(m.wins || 0)}</td>
    <td>${fmtInt(m.losses || 0)}</td>
    <td>${fmtInt(m.pushes || 0)}</td>
    <td>${insightPct(m.accuracy)}</td>
    <td>${insightNum(m.profit, 2)}</td>
    <td>${insightPct(m.roi)}</td>
  </tr>`).join('');

  return `
    <section class="card">
      <div class="cardhead"><h3>Baseline versus agent-assisted results</h3><span class="dataset-meta">Season ${esc(data.season)}</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Cohort</th><th>Selections</th><th>Settled</th><th>Wins</th><th>Losses</th><th>Pushes</th><th>Accuracy</th><th>Profit (u)</th><th>ROI</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <p class="note">Settled outcomes compare frozen pregame selections using the latest recorded settlement revision. n/a appears when no settled selections exist yet.</p>
    </section>`;
}

function renderAiInsights(){
  renderInsightTabs();
  const el = $('#aiInsightsContent');
  if (!el) return;
  if (state.sport !== 'basketball') {
    el.innerHTML = '<div class="empty">AI Insights currently support basketball only. Switch to Basketball to view agent execution health, research, and decisions.</div>';
    return;
  }
  const req = state.aiInsights;
  if (req.loading && !req.data) { el.innerHTML = '<div class="empty">Loading AI Insights…</div>'; return; }
  if (req.error && !req.data) {
    el.innerHTML = `<div class="empty">Could not load AI Insights: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
    return;
  }
  const data = req.data;
  if (!data) { el.innerHTML = '<div class="empty">Open this tab to load AI Insights.</div>'; return; }
  const section = state.insightsSection || 'overview';
  let notice = '';
  if (req.loading) notice = '<p class="note">Refreshing AI Insights…</p>';
  else if (req.error) notice = `<p class="note">Could not refresh AI Insights: ${esc(req.error)}. Showing last loaded results.</p>`;
  let body = '';
  if (section === 'activity') body = renderActivitySection(data);
  else if (section === 'research') body = renderResearchSection(data);
  else if (section === 'predictions') body = renderPredictionsSection(data);
  else if (section === 'performance') body = renderPerformanceSection(data);
  else body = renderOverviewSection(data);
  el.innerHTML = notice + body;
}

async function loadAiInsights({force = false} = {}){
  if (state.sport !== 'basketball') { renderAiInsights(); return; }
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const sameSeason = state.aiInsights.season === season;
  if (state.aiInsights.loading && sameSeason && !force) return;
  if (force || !sameSeason) state.aiInsightsAbortController?.abort();
  state.aiInsightsRequestToken++;
  const token = state.aiInsightsRequestToken;
  state.aiInsightsAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  const previousData = sameSeason ? state.aiInsights.data : null;
  state.aiInsights = {data: previousData, season, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/insights?sport=basketball&season=${encodeURIComponent(season)}&limit=100`, {signal: state.aiInsightsAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    if (token !== state.aiInsightsRequestToken || state.sport !== 'basketball' || currentSeason !== season) return;
    state.aiInsights = {data: body, season, loading: false, error: null};
    renderAiInsights();
  } catch (error) {
    if (token !== state.aiInsightsRequestToken || error.name === 'AbortError') return;
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    if (currentSeason !== season) return;
    state.aiInsights = {data: previousData, season, loading: false, error: error.message};
    renderAiInsights();
  }
}
