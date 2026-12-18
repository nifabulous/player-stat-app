/* ---- AI Insights Strategy Research ---- */

function renderStrategySection(){
  if (state.sport !== 'basketball') {
    return '<div class="empty">Strategy research currently supports basketball only. Switch to Basketball to view strategy opportunities and risks.</div>';
  }
  const req = state.aiStrategy || {};
  if (req.loading && !req.data) return '<div class="empty">Loading strategy research…</div>';
  if (req.error && !req.data) {
    return `<div class="empty">Could not load strategy research: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
  }
  const st = req.data;
  if (!st) return '<div class="empty">Open this tab to load strategy research.</div>';

  const opps = st.opportunities || [];
  const risks = st.risks || [];
  const calibrationAlerts = st.calibrationAlerts || [];
  const recs = st.recommendations || [];
  const segmentRows = (items, emptyMsg) => items.length
    ? items.map(item => `<tr>
        <td class="l"><strong>${esc(item.dimension)}</strong></td>
        <td class="l">${esc(item.segment)}</td>
        <td>${insightInt(item.settledSelections)}</td>
        <td>${insightPct(item.accuracy)}</td>
        <td>${insightPct(item.simulatedRoi)}</td>
        <td>${insightNum(item.calibrationError, 4)}</td>
      </tr>`).join('')
    : `<tr><td colspan="6" class="empty">${esc(emptyMsg)}</td></tr>`;

  const recRows = recs.length
    ? recs.map(r => `<tr>
        <td class="l"><strong>${esc(r.type)}</strong></td>
        <td><span class="health-status ${insightTone(r.severity)}">${esc(r.severity)}</span></td>
        <td class="l">${esc(r.summary)}</td>
        <td class="l">${esc(r.recommendation)}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="empty">No agent gate or post-game strategy alerts flagged yet.</td></tr>';

  return `
    <section class="card">
      <div class="cardhead"><h3>Strategy research summary</h3><span class="dataset-meta">${esc(st.source)} (min ${insightInt(st.minSample)} settled)</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">Analyzed selections</div><div class="v">${insightInt(st.analyzedSelections)}</div></div>
        <div class="tile"><div class="l">Settled selections</div><div class="v">${insightInt(st.settledSelections)}</div></div>
        <div class="tile"><div class="l">Opportunities</div><div class="v">${insightInt(opps.length)}</div></div>
        <div class="tile"><div class="l">Risks flagged</div><div class="v">${insightInt(risks.length)}</div></div>
        <div class="tile"><div class="l">Analyst + Critic ROI delta</div><div class="v">${insightPct(st.roiDelta)}</div></div>
        <div class="tile"><div class="l">Rejection precision</div><div class="v">${insightPct(st.rejectionPrecision)}</div></div>
      </div>
      <p class="note">Research-only recommendations derived from frozen pregame selections and original recorded prices. Season ${esc(st.season)}, generated ${esc(insightTime(st.generatedAt))}.</p>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Positive-ROI opportunities</h3><span class="dataset-meta">${fmtInt(opps.length)} segments</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Dimension</th><th class="l">Segment</th><th>Settled</th><th>Accuracy</th><th>Simulated ROI</th><th>Calibration err</th></tr></thead>
        <tbody>${segmentRows(opps, 'No segments meet the minimum settled sample with 5%+ ROI yet.')}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Underperforming segments (Holm-adjusted)</h3><span class="dataset-meta">${fmtInt(risks.length)} segments</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Dimension</th><th class="l">Segment</th><th>Settled</th><th>Accuracy</th><th>Simulated ROI</th><th>Calibration err</th></tr></thead>
        <tbody>${segmentRows(risks, 'No underperforming segments flagged.')}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Calibration watch (descriptive)</h3><span class="dataset-meta">${fmtInt(calibrationAlerts.length)} segments</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Dimension</th><th class="l">Segment</th><th>Settled</th><th>Accuracy</th><th>Simulated ROI</th><th>Calibration err</th></tr></thead>
        <tbody>${segmentRows(calibrationAlerts, 'No elevated calibration-error segments observed.')}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Gate and post-game recommendations</h3><span class="dataset-meta">${fmtInt(recs.length)} items</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Signal</th><th>Severity</th><th class="l">Summary</th><th class="l">Suggested action</th></tr></thead>
        <tbody>${recRows}</tbody>
      </table></div>
    </section>`;
}

async function loadAiStrategy({force = false} = {}){
  if (state.sport !== 'basketball') {
    state.aiStrategyRequestToken++;
    state.aiStrategyAbortController?.abort();
    state.aiStrategy = {data: null, season: null, loading: false, error: null};
    if (typeof renderAiInsights === 'function') renderAiInsights();
    return;
  }
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const sameSeason = state.aiStrategy.season === season;
  if (state.aiStrategy.loading && sameSeason && !force) return;
  if (force || !sameSeason) state.aiStrategyAbortController?.abort();
  state.aiStrategyRequestToken++;
  const token = state.aiStrategyRequestToken;
  state.aiStrategyAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  const previousData = sameSeason ? state.aiStrategy.data : null;
  state.aiStrategy = {data: previousData, season, loading: true, error: null};
  if (typeof renderAiInsights === 'function') renderAiInsights();
  try {
    const response = await fetch(`/api/agents/strategy?sport=basketball&season=${encodeURIComponent(season)}`, {signal: state.aiStrategyAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    if (token !== state.aiStrategyRequestToken) return;
    if (state.sport !== 'basketball' || currentSeason !== season) {
      state.aiStrategy = {data: state.sport === 'basketball' && currentSeason === season ? previousData : null, season: state.sport === 'basketball' ? currentSeason : null, loading: false, error: null};
      return;
    }
    state.aiStrategy = {data: body, season, loading: false, error: null};
    if (typeof renderAiInsights === 'function') renderAiInsights();
  } catch (error) {
    if (token !== state.aiStrategyRequestToken) return;
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    if (error.name === 'AbortError' || state.sport !== 'basketball' || currentSeason !== season) {
      state.aiStrategy = {data: state.sport === 'basketball' && currentSeason === season ? previousData : null, season: state.sport === 'basketball' ? currentSeason : null, loading: false, error: null};
      return;
    }
    state.aiStrategy = {data: previousData, season, loading: false, error: error.message};
    if (typeof renderAiInsights === 'function') renderAiInsights();
  }
}
