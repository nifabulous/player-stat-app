/* ---- AI Insights Over 3PM Specialist ---- */

function renderThreePmSection(){
  if (state.sport !== 'basketball') {
    return '<div class="empty">The 3PM Specialist currently supports basketball only. Switch to Basketball to view Over 3PM candidates.</div>';
  }
  const req = state.aiThreePm || {};
  if (req.loading && !req.data) return '<div class="empty">Loading 3PM Specialist report…</div>';
  if (req.error && !req.data) {
    return `<div class="empty">Could not load 3PM Specialist: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
  }
  const report = req.data;
  const result = report?.result || {};
  const overCandidates = Array.isArray(result.overCandidates) ? result.overCandidates : [];
  const hotWarnings = Array.isArray(result.avoidHotStreaks) ? result.avoidHotStreaks : [];
  const busy = Boolean(req.running);

  const signalTags = codes => (Array.isArray(codes) && codes.length)
    ? codes.map(code => `<span class="tag">${esc(code.replaceAll('_', ' '))}</span>`).join(' ')
    : '<span class="muted">none</span>';

  const overRows = overCandidates.length
    ? overCandidates.map(item => `<tr>
        <td class="l"><strong>${esc(item.playerName || item.playerId)}</strong></td>
        <td>Over ${insightNum(item.line, 1)}</td>
        <td>${insightNum(item.overOdds, 2)}</td>
        <td>${insightNum(item.expectedTpa, 2)}</td>
        <td>${insightPct(item.expectedTpp)}</td>
        <td>${insightNum(item.expectedTpm, 2)}</td>
        <td>${insightPct(item.overProbability)}</td>
        <td>${insightPct(item.overExpectedValue)}</td>
        <td class="l">${signalTags(item.reasonCodes)}</td>
      </tr>`).join('')
    : `<tr><td colspan="9" class="empty">${report?.hasRun ? 'No positive-EV Over 3PM candidates found in the latest run.' : 'Run the 3PM Specialist to score upcoming two-sided threes lines.'}</td></tr>`;

  const hotRows = hotWarnings.length
    ? hotWarnings.map(item => `<tr>
        <td class="l"><strong>${esc(item.playerName || item.playerId)}</strong></td>
        <td>Over ${insightNum(item.line, 1)}</td>
        <td>${insightPct(item.l5Tpp)}</td>
        <td>${insightPct(item.expectedTpp)}</td>
        <td>${insightNum(item.expectedTpa, 2)}</td>
        <td>${insightPct(item.overProbability)}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="empty">No hot-streak regression warnings in the latest run.</td></tr>';

  return `
    <section class="card">
      <div class="cardhead">
        <h3>Over 3PM Specialist (shadow only)</h3>
        <button class="btn" type="button" data-insights-three-pm-run ${busy ? 'disabled' : ''}>${busy ? 'Running…' : 'Run 3PM Specialist'}</button>
      </div>
      <div class="tiles">
        <div class="tile"><div class="l">Status</div><div class="v">${esc(report?.status || 'never-run')}</div></div>
        <div class="tile"><div class="l">Lines analyzed</div><div class="v">${insightInt(result.analyzed ?? 0)}</div></div>
        <div class="tile"><div class="l">Over candidates</div><div class="v">${insightInt(result.overCandidatesCount ?? overCandidates.length)}</div></div>
        <div class="tile"><div class="l">Hot-streak warnings</div><div class="v">${insightInt(result.avoidHotStreaksCount ?? hotWarnings.length)}</div></div>
        <div class="tile"><div class="l">Last run</div><div class="v">${esc(report?.completedAt ? insightTime(report.completedAt) : 'n/a')}</div></div>
      </div>
      <p class="note">Two-stage Beta-Binomial and Negative Binomial model that separates 3-point attempt volume from short-term shooting luck. Shadow only, does not alter production recommendations.</p>
      ${req.error ? `<p class="note">Could not update 3PM Specialist: ${esc(req.error)}.</p>` : ''}
      ${result.reason === 'no-upcoming-threes-lines' ? '<p class="note">No upcoming scheduled NBA games with pregame two-sided threes lines were found in the next 24 hours.</p>' : ''}
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Over 3PM candidates</h3><span class="dataset-meta">${fmtInt(overCandidates.length)} lines</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th>Line</th><th>Odds</th><th>Proj 3PA</th><th>Shrunk 3P%</th><th>Proj 3PM</th><th>Over Prob</th><th>EV</th><th class="l">Signals</th></tr></thead>
        <tbody>${overRows}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Hot-streak regression warnings</h3><span class="dataset-meta">${fmtInt(hotWarnings.length)} lines</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th>Line</th><th>L5 3P%</th><th>Shrunk 3P%</th><th>Proj 3PA</th><th>Over Prob</th></tr></thead>
        <tbody>${hotRows}</tbody>
      </table></div>
    </section>`;
}

async function loadAiThreePm({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const prev = state.aiThreePm || {};
  if (prev.loading && prev.season === season && !force) return;
  if (force || prev.season !== season) state.aiThreePmAbortController?.abort();
  state.aiThreePmAbortController = new AbortController();
  state.aiThreePm = {...prev, season, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/three-pm?sport=basketball&season=${encodeURIComponent(season)}`, {signal: state.aiThreePmAbortController.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (state.sport !== 'basketball') return;
    state.aiThreePm = {season, data: body, loading: false, running: false, error: null};
  } catch (error) {
    if (error.name === 'AbortError' || state.sport !== 'basketball') return;
    state.aiThreePm = {...(state.aiThreePm || {}), season, loading: false, running: false, error: error.message};
  }
  renderAiInsights();
}

async function runAiThreePm(){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  state.aiThreePm = {...(state.aiThreePm || {}), season, running: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch('/api/agents/three-pm', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({sport: 'basketball', season, horizonHours: 24}),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (state.sport !== 'basketball') return;
    state.aiThreePm = {season, data: body, loading: false, running: false, error: null};
  } catch (error) {
    if (state.sport !== 'basketball') return;
    state.aiThreePm = {...(state.aiThreePm || {}), season, running: false, error: error.message};
  }
  renderAiInsights();
}

function handleAiThreePmAction(d){
  if (d.insightsThreePmRun !== undefined) {
    void runAiThreePm();
    return true;
  }
  return false;
}
