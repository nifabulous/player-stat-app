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

let pfModulePromise = null;
function ensurePfModule(){
  if (typeof loadAiPf === 'function') return Promise.resolve();
  if (pfModulePromise) return pfModulePromise;
  pfModulePromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/app/ai-pf.js';
    script.async = false;
    script.onload = () => resolve();
    script.onerror = () => { pfModulePromise = null; reject(new Error('Could not load PF Specialist module')); };
    document.head.appendChild(script);
  });
  return pfModulePromise;
}

const statSpecialistSection = id => typeof renderSpecialistWorkspace === 'function' && isStatSpecialist(id);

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

function renderSelectionHistoryCard(){
  const req = state.aiSelectionHistory || {};
  if (!req.selectionId) return '';
  if (req.loading && !req.data) return '<section class="card gap"><div class="empty">Loading selection decision history…</div></section>';
  if (req.error && !req.data) {
    return `<section class="card gap"><div class="empty">Could not load selection history: ${esc(req.error)}</div></section>`;
  }
  const detail = req.data;
  if (!detail || !detail.selection) return '';
  const s = detail.selection;
  const decisions = detail.decisions || [];
  const findings = detail.findings || [];
  const timelineRows = decisions.length
    ? decisions.map(d => {
      const timing = d.isPregame === true ? 'Pre-tipoff' : d.isPregame === false ? 'Post-tipoff' : 'n/a';
      const expList = (d.explanations || []).length
        ? d.explanations.map(e => `<li><strong>${esc(e.code)}</strong>: ${esc(e.text)}</li>`).join('')
        : '<li>No reason codes recorded.</li>';
      return `<tr>
        <td class="l"><strong>${esc(d.agentName)}</strong> <small>v${esc(d.agentVersion)}</small></td>
        <td><span class="health-status ${insightTone(d.decision)}">${esc(d.decision)}</span></td>
        <td class="l">${esc(insightTime(d.decidedAt))}<br><small>${esc(timing)}</small></td>
        <td class="l"><ul class="prediction-health-reasons">${expList}</ul></td>
        <td class="l">${esc((d.supportingEvidence || []).join(', ') || 'n/a')}</td>
        <td class="l">${esc((d.opposingEvidence || []).join(', ') || 'n/a')}</td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="6" class="empty">No agent decisions recorded for this selection yet.</td></tr>';
  const findingRows = findings.length
    ? findings.map(f => `<tr>
        <td class="l">${esc(f.agentName)}</td>
        <td class="l">${esc(f.findingType)}</td>
        <td><span class="health-status ${insightTone(f.severity)}">${esc(f.severity)}</span></td>
        <td class="l">${esc(f.summary)}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="empty">No pre-cutoff findings linked to this game or player.</td></tr>';

  return `
    <section class="card gap">
      <div class="cardhead">
        <div>
          <h3>${esc(s.playerName)} (${esc(s.market)} ${esc(s.side)} ${insightNum(s.line, 1)} at ${insightNum(s.odds, 2)})</h3>
          <p class="note">${esc(s.fixture || 'n/a')}, Cutoff ${esc(insightTime(s.cutoffAt))}, Quote ${esc(insightTime(s.quoteCapturedAt))}</p>
        </div>
        <span class="health-status ${insightTone(s.resultStatus)}">${esc(s.resultStatus)}</span>
      </div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Agent</th><th>Decision</th><th class="l">Decided at</th><th class="l">Explanations</th><th class="l">Supporting</th><th class="l">Opposing</th></tr></thead>
        <tbody>${timelineRows}</tbody>
      </table></div>
      <div class="cardhead gap"><h4>Pre-cutoff context findings</h4><span class="dataset-meta">${fmtInt(findings.length)} found</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Agent</th><th class="l">Type</th><th>Severity</th><th class="l">Summary</th></tr></thead>
        <tbody>${findingRows}</tbody>
      </table></div>
    </section>`;
}

function renderPredictionsSection(data){
  const sel = data.selections || {};
  const counts = sel.counts || {};
  const activeFilter = state.insightsSelectionFilter || 'ALL';
  const allItems = sel.items || [];
  const items = allItems.filter(item => {
    if (activeFilter === 'supported') return item.decision === 'supported';
    if (activeFilter === 'unsupported') return item.decision === 'unsupported';
    if (activeFilter === 'downgraded') return item.decision === 'uncertain' || item.decision === 'wait';
    if (activeFilter === 'pending') return item.decision === 'pending';
    return true;
  });
  const filterButtons = [
    ['ALL', 'All'],
    ['supported', 'Accepted'],
    ['unsupported', 'Rejected'],
    ['downgraded', 'Downgraded'],
    ['pending', 'Pending'],
  ].map(([id, label]) => `<button type="button" class="btn" data-insights-filter="${id}" aria-pressed="${activeFilter === id}">${esc(label)}</button>`).join('');
  const selectedId = state.aiSelectionHistory?.selectionId;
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
        <td><button type="button" class="btn" data-insights-selection="${esc(item.selectionId)}" aria-pressed="${selectedId === item.selectionId}">History</button></td>
      </tr>`).join('')
    : '<tr><td colspan="9" class="empty">No selections match this filter.</td></tr>';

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
      <div class="cardhead"><h3>Recent selections</h3><div class="rowbtns">${filterButtons}</div></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th class="l">Matchup</th><th class="l">Pick</th><th>Odds</th><th>Model</th><th>Decision</th><th class="l">Reasons</th><th>Result</th><th>Detail</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </section>
    ${renderSelectionHistoryCard()}`;
}

function renderPerformanceSection(data){
  const effReq = state.aiEffectiveness || {};
  const eff = effReq.data || data.effectiveness || {};
  const cohorts = eff.cohorts || {};
  const base = cohorts.baseline || data.performance?.baseline || {};
  const analyst = cohorts.analyst || {};
  const both = cohorts.analystCritic || data.performance?.agentAssisted || {};
  const metricRows = [
    ['Total selections', insightInt(base.totalSelections), insightInt(analyst.totalSelections), insightInt(both.totalSelections)],
    ['Settled selections', insightInt(base.settledSelections ?? base.settled), insightInt(analyst.settledSelections), insightInt(both.settledSelections ?? both.settled)],
    ['Accuracy', insightPct(base.accuracy), insightPct(analyst.accuracy), insightPct(both.accuracy)],
    ['Simulated ROI', insightPct(base.simulatedRoi ?? base.roi), insightPct(analyst.simulatedRoi), insightPct(both.simulatedRoi ?? both.roi)],
    ['Brier score', insightNum(base.brierScore, 4), insightNum(analyst.brierScore, 4), insightNum(both.brierScore, 4)],
    ['Calibration error', insightNum(base.calibrationError, 4), insightNum(analyst.calibrationError, 4), insightNum(both.calibrationError, 4)],
    ['Maximum drawdown (u)', insightNum(base.maxDrawdown, 2), insightNum(analyst.maxDrawdown, 2), insightNum(both.maxDrawdown, 2)],
    ['Selection coverage', insightPct(base.selectionCoverage), insightPct(analyst.selectionCoverage), insightPct(both.selectionCoverage)],
  ].map(([label, b, a, c]) => `<tr><td class="l"><strong>${esc(label)}</strong></td><td>${esc(b)}</td><td>${esc(a)}</td><td>${esc(c)}</td></tr>`).join('');

  const rej = eff.rejections || {};
  const down = eff.downgraded || {};
  const resImpact = eff.researchImpact || {};
  const pt = eff.playingTime || {};
  const breakdownTable = (title, items, emptyMsg) => {
    const rows = (items || []).length
      ? items.map(item => `<tr>
          <td class="l"><strong>${esc(item.key)}</strong></td>
          <td>${insightInt(item.baseline?.settledSelections)} / ${insightInt(item.baseline?.totalSelections)}</td>
          <td>${insightPct(item.baseline?.accuracy)}</td>
          <td>${insightPct(item.baseline?.simulatedRoi)}</td>
          <td>${insightPct(item.analyst?.simulatedRoi)}</td>
          <td>${insightPct(item.analystCritic?.simulatedRoi)}</td>
        </tr>`).join('')
      : `<tr><td colspan="6" class="empty">${esc(emptyMsg)}</td></tr>`;
    return `<section class="card gap">
      <div class="cardhead"><h3>${esc(title)}</h3><span class="dataset-meta">Frozen pregame prices</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Segment</th><th>Baseline settled</th><th>Baseline acc</th><th>Baseline ROI</th><th>Analyst ROI</th><th>Analyst + Critic ROI</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </section>`;
  };

  return `
    <section class="card">
      <div class="cardhead"><h3>Baseline versus agent effectiveness</h3><span class="dataset-meta">Season ${esc(data.season)}</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Metric</th><th>Baseline</th><th>Analyst</th><th>Analyst + Critic</th></tr></thead>
        <tbody>${metricRows}</tbody>
      </table></div>
      <p class="note">All cohorts evaluate the same pregame selection set (frozen at prediction cutoff) and original recorded prices, using pre-tipoff agent decisions and research. n/a appears when no settled selections exist yet.</p>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Rejection, downgrade, research, and minutes impact</h3><span class="dataset-meta">Pregame decisions</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">Losses correctly rejected</div><div class="v">${insightInt(rej.losingCorrectlyRejected)}</div></div>
        <div class="tile"><div class="l">Wins incorrectly rejected</div><div class="v">${insightInt(rej.winningIncorrectlyRejected)}</div></div>
        <div class="tile"><div class="l">Rejection precision</div><div class="v">${insightPct(rej.rejectionPrecision)}</div></div>
        <div class="tile"><div class="l">Downgraded ROI</div><div class="v">${insightPct(down.simulatedRoi)}</div></div>
        <div class="tile"><div class="l">Research-associated ROI</div><div class="v">${insightPct(resImpact.simulatedRoi)}</div></div>
        <div class="tile"><div class="l">Playing-time MAE delta</div><div class="v">${insightNum(pt.maeImprovement, 3)}</div></div>
      </div>
      <p class="note">Downgraded selections: ${insightInt(down.totalSelections)} (${insightInt(down.settledSelections)} settled, ${insightPct(down.accuracy)} accuracy). Selections with pre-tipoff research findings (observational association): ${insightInt(resImpact.totalSelections)}. Playing-time MAE: baseline ${insightNum(pt.baselineMae, 3)} min, revised ${insightNum(pt.revisedMae, 3)} min (${insightInt(pt.settledCount)} settled).</p>
    </section>
    ${breakdownTable('Performance by market', eff.byMarket, 'No market breakdown available yet.')}
    ${breakdownTable('Performance by confidence band', eff.byConfidenceBand, 'No confidence band breakdown available yet.')}`;
}

function renderAiInsights(){
  renderInsightTabs();
  const el = $('#aiInsightsContent');
  if (!el) return;
  if (state.sport !== 'basketball') {
    el.innerHTML = '<div class="empty">AI Insights currently support basketball only. Switch to Basketball to view agent execution health, research, and decisions.</div>';
    return;
  }
  const section = state.insightsSection || 'overview';
  if (section === 'postgame') {
    const pgReq = state.aiPostGame || {};
    const pgNotice = pgReq.loading && pgReq.data ? '<p class="note">Refreshing post-game intelligence…</p>' : pgReq.error && pgReq.data ? `<p class="note">Could not refresh post-game intelligence: ${esc(pgReq.error)}.</p>` : '';
    el.innerHTML = pgNotice + (typeof renderPostGameSection === 'function' ? renderPostGameSection() : '<div class="empty">Post-game module not loaded.</div>');
    return;
  }
  if (section === 'strategy') {
    const stReq = state.aiStrategy || {};
    const stNotice = stReq.loading && stReq.data ? '<p class="note">Refreshing strategy research…</p>' : stReq.error && stReq.data ? `<p class="note">Could not refresh strategy research: ${esc(stReq.error)}.</p>` : '';
    el.innerHTML = stNotice + (typeof renderStrategySection === 'function' ? renderStrategySection() : '<div class="empty">Strategy module not loaded.</div>');
    return;
  }
  if (section === 'analyst') {
    el.innerHTML = typeof renderAnalystSection === 'function' ? renderAnalystSection() : '<div class="empty">Analyst module not loaded.</div>';
    return;
  }
  if (section === 'three-pm') {
    el.innerHTML = typeof renderThreePmSection === 'function' ? renderThreePmSection() : '<div class="empty">3PM Specialist module not loaded.</div>';
    return;
  }
  if (statSpecialistSection(section)) { el.innerHTML = renderSpecialistWorkspace(section); return; }
  if (section === 'pf') {
    if (typeof renderPfSection !== 'function') { void ensurePfModule().then(() => renderAiInsights()).catch(() => {}); }
    el.innerHTML = typeof renderPfSection === 'function' ? renderPfSection() : '<div class="empty">PF Specialist module not loaded.</div>';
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
  const effReq = section === 'performance' ? state.aiEffectiveness : null;
  let notice = '';
  if (req.loading || effReq?.loading) notice = '<p class="note">Refreshing AI Insights…</p>';
  else if (req.error) notice = `<p class="note">Could not refresh AI Insights: ${esc(req.error)}. Showing last loaded results.</p>`;
  else if (effReq?.error) notice = `<p class="note">Could not load effectiveness report: ${esc(effReq.error)}.</p>`;
  let body = '';
  if (section === 'activity') body = renderActivitySection(data);
  else if (section === 'research') body = renderResearchSection(data);
  else if (section === 'predictions') body = renderPredictionsSection(data);
  else if (section === 'performance') body = renderPerformanceSection(data);
  else body = renderOverviewSection(data);
  el.innerHTML = notice + body;
}

async function loadAiInsights({force = false} = {}){
  const sport = state.sport;
  const season = typeof seasonFor === 'function' ? seasonFor(sport) : '2026/27';
  const sameScope = state.aiInsights.sport === sport && state.aiInsights.season === season;
  if (state.aiInsights.loading && sameScope && !force) return;
  if (force || !sameScope) state.aiInsightsAbortController?.abort();
  state.aiInsightsRequestToken++;
  const token = state.aiInsightsRequestToken;
  state.aiInsightsAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  const previousData = sameScope ? state.aiInsights.data : null;
  state.aiInsights = {data: previousData, sport, season, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/insights?sport=${encodeURIComponent(sport)}&season=${encodeURIComponent(season)}&limit=100`, {signal: state.aiInsightsAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    const currentSeason = typeof seasonFor === 'function' ? seasonFor(state.sport) : '2026/27';
    if (token !== state.aiInsightsRequestToken) return;
    if (state.sport !== sport || currentSeason !== season) {
      state.aiInsights = {data: previousData, sport, season, loading: false, error: null};
      return;
    }
    state.aiInsights = {data: body, sport, season, loading: false, error: null};
    renderAiInsights();
  } catch (error) {
    if (token !== state.aiInsightsRequestToken) return;
    const currentSeason = typeof seasonFor === 'function' ? seasonFor(state.sport) : '2026/27';
    if (error.name === 'AbortError' || state.sport !== sport || currentSeason !== season) {
      state.aiInsights = {data: previousData, sport, season, loading: false, error: null};
      return;
    }
    state.aiInsights = {data: previousData, sport, season, loading: false, error: error.message};
    renderAiInsights();
  }
}

async function loadAiEffectiveness({force = false} = {}){
  const sport = state.sport;
  const season = typeof seasonFor === 'function' ? seasonFor(sport) : '2026/27';
  const sameScope = state.aiEffectiveness.sport === sport && state.aiEffectiveness.season === season;
  if (state.aiEffectiveness.loading && sameScope && !force) return;
  if (force || !sameScope) state.aiEffectivenessAbortController?.abort();
  state.aiEffectivenessRequestToken++;
  const token = state.aiEffectivenessRequestToken;
  state.aiEffectivenessAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  const previousData = sameScope ? state.aiEffectiveness.data : null;
  state.aiEffectiveness = {data: previousData, sport, season, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/effectiveness?sport=${encodeURIComponent(sport)}&season=${encodeURIComponent(season)}`, {signal: state.aiEffectivenessAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    const currentSeason = typeof seasonFor === 'function' ? seasonFor(state.sport) : '2026/27';
    if (token !== state.aiEffectivenessRequestToken) return;
    if (state.sport !== sport || currentSeason !== season) {
      state.aiEffectiveness = {data: previousData, sport, season, loading: false, error: null};
      return;
    }
    state.aiEffectiveness = {data: body, sport, season, loading: false, error: null};
    renderAiInsights();
  } catch (error) {
    if (token !== state.aiEffectivenessRequestToken) return;
    const currentSeason = typeof seasonFor === 'function' ? seasonFor(state.sport) : '2026/27';
    if (error.name === 'AbortError' || state.sport !== sport || currentSeason !== season) {
      state.aiEffectiveness = {data: previousData, sport, season, loading: false, error: null};
      return;
    }
    state.aiEffectiveness = {data: previousData, sport, season, loading: false, error: error.message};
    renderAiInsights();
  }
}

async function loadAiSelectionHistory(selectionId){
  const cleanId = String(selectionId || '').trim();
  if (!cleanId || state.sport !== 'basketball') return;
  if (state.aiSelectionHistory.selectionId === cleanId && state.aiSelectionHistory.loading) return;
  state.aiSelectionHistoryAbortController?.abort();
  state.aiSelectionHistoryRequestToken++;
  const token = state.aiSelectionHistoryRequestToken;
  state.aiSelectionHistoryAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.aiSelectionHistory = {selectionId: cleanId, data: null, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/selection-history?selectionId=${encodeURIComponent(cleanId)}`, {signal: state.aiSelectionHistoryAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.aiSelectionHistoryRequestToken) return;
    if (state.sport !== 'basketball') {
      state.aiSelectionHistory = {selectionId: null, data: null, loading: false, error: null};
      return;
    }
    state.aiSelectionHistory = {selectionId: cleanId, data: body, loading: false, error: null};
    renderAiInsights();
  } catch (error) {
    if (token !== state.aiSelectionHistoryRequestToken) return;
    if (error.name === 'AbortError' || state.sport !== 'basketball') {
      state.aiSelectionHistory = {selectionId: null, data: null, loading: false, error: null};
      return;
    }
    state.aiSelectionHistory = {selectionId: cleanId, data: null, loading: false, error: error.message};
    renderAiInsights();
  }
}

function handleAiInsightsAction(d){
  if (d.insightsSection !== undefined) {
    state.insightsSection = d.insightsSection;
    renderAiInsights();
    if (d.insightsSection === 'performance') void loadAiEffectiveness();
    if (d.insightsSection === 'postgame' && typeof loadAiPostGame === 'function') void loadAiPostGame();
    if (d.insightsSection === 'strategy' && typeof loadAiStrategy === 'function') void loadAiStrategy();
    if (d.insightsSection === 'three-pm' && typeof loadAiThreePm === 'function') void loadAiThreePm();
    if (d.insightsSection === 'pf') void ensurePfModule().then(() => loadAiPf());
    if (statSpecialistSection(d.insightsSection)) void loadStatSpecialist(d.insightsSection);
    syncViewUrl({mode:'push'});
    return true;
  }
  if (d.insightsRetry !== undefined) {
    if (state.insightsSection === 'postgame' && typeof loadAiPostGame === 'function') {
      void loadAiPostGame({force:true});
      return true;
    }
    if (state.insightsSection === 'strategy' && typeof loadAiStrategy === 'function') {
      void loadAiStrategy({force:true});
      return true;
    }
    if (state.insightsSection === 'three-pm' && typeof loadAiThreePm === 'function') {
      void loadAiThreePm({force:true});
      return true;
    }
    if (statSpecialistSection(state.insightsSection)) {
      void loadStatSpecialist(state.insightsSection);
      return true;
    }
    if (state.insightsSection === 'pf') {
      void ensurePfModule().then(() => loadAiPf({force:true}));
      return true;
    }
    void loadAiInsights({force:true});
    if (state.insightsSection === 'performance') void loadAiEffectiveness({force:true});
    return true;
  }
  if (d.insightsFilter !== undefined) {
    state.insightsSelectionFilter = d.insightsFilter;
    renderAiInsights();
    return true;
  }
  if (d.insightsPgCode !== undefined) {
    state.insightsPostGameCode = d.insightsPgCode;
    if (typeof loadAiPostGame === 'function') void loadAiPostGame();
    else renderAiInsights();
    return true;
  }
  if (d.insightsSelection !== undefined) {
    void loadAiSelectionHistory(d.insightsSelection);
    return true;
  }
  if (typeof handleAiThreePmAction === 'function' && handleAiThreePmAction(d)) return true;
  if (typeof handleAiPfAction === 'function' && handleAiPfAction(d)) return true;
  if (typeof handleStatSpecialistAction === 'function' && handleStatSpecialistAction(d)) return true;
  if (typeof handleAiAnalystAction === 'function' && handleAiAnalystAction(d)) return true;
  return false;
}
