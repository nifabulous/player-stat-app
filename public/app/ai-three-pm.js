/* ---- AI Insights Over 3PM Specialist (Odds-Free) ---- */

function renderThreePmSection(){
  if (state.sport !== 'basketball') {
    return '<div class="empty">The 3PM Specialist currently supports basketball only. Switch to Basketball to view Over 3PM projections.</div>';
  }
  const req = state.aiThreePm || {};
  const evalData = state.aiThreePmEval || null;
  if (req.loading && !req.data) return '<div class="empty">Loading 3PM Specialist report…</div>';
  if (req.error && !req.data) {
    return `<div class="empty">Could not load 3PM Specialist: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
  }
  const report = req.data;
  const result = report?.result || {};
  const allOver = Array.isArray(result.overCandidates) ? result.overCandidates : [];
  const allHot = Array.isArray(result.avoidHotStreaks) ? result.avoidHotStreaks : [];
  const allExcluded = Array.isArray(result.injuryExcluded) ? result.injuryExcluded : [];
  const allProjections = Array.isArray(result.projections) && result.projections.length
    ? result.projections
    : [...new Map([...allOver, ...allHot, ...allExcluded].map(item => [`${item.gameId || ''}:${item.playerId || ''}`, item])).values()];
  const topShooterKeys = new Set(allOver.map(item => `${item.gameId || ''}:${item.playerId || ''}`));
  const projectionStatus = item => {
    const codes = Array.isArray(item.reasonCodes) ? item.reasonCodes : [];
    if (codes.includes('INJURY_OUT')) return {label: 'Injury out', cls: 'bad'};
    if (codes.includes('HOT_STREAK_REGRESSION_RISK')) return {label: 'Hot streak', cls: 'warn'};
    if (topShooterKeys.has(`${item.gameId || ''}:${item.playerId || ''}`)) return {label: 'Top shooter', cls: 'ok'};
    if (Number(item.expectedTpa) < 3.0) return {label: 'Low volume', cls: ''};
    return {label: 'Projected', cls: ''};
  };
  const query = String(state.insightsThreePmQuery || '').trim().toLowerCase();
  const matches = (item, extra = '') => {
    if (!query) return true;
    const hay = [
      item.playerName, item.playerId, item.matchup, item.teamName, item.opponentName,
      ...(Array.isArray(item.reasonCodes) ? item.reasonCodes.map(c => c.replaceAll('_', ' ')) : []),
      ...(Array.isArray(item.beneficiaryOf) ? item.beneficiaryOf : []),
      extra,
    ].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(query);
  };
  const overCandidates = allOver.filter(item => matches(item));
  const hotWarnings = allHot.filter(item => matches(item));
  const injuryExcluded = allExcluded.filter(item => matches(item, `${item.injuryReport?.reportedStatus || item.injuryStatus || ''} ${item.injuryReport?.shortComment || ''}`));
  const filteredProjections = allProjections.filter(item => matches(item, `${projectionStatus(item).label} ${item.injuryReport?.reportedStatus || item.injuryStatus || ''} ${item.injuryReport?.shortComment || ''}`));
  const busy = Boolean(req.running);

  const signalTags = codes => (Array.isArray(codes) && codes.length)
    ? codes.map(code => `<span class="tag">${esc(code.replaceAll('_', ' '))}</span>`).join(' ')
    : '<span class="muted">none</span>';

  const playerCell = item => {
    const pic = typeof playerPic === 'function' ? playerPic(item.playerId, item.playerName, item.position, 'sm') : '';
    const last5 = Array.isArray(item.l5TpmGames) && item.l5TpmGames.length
      ? item.l5TpmGames.map(v => `<span class="tag" style="padding:1px 5px;font-size:11px;min-width:18px;text-align:center">${esc(String(v))}</span>`).join(' ')
      : '<span class="muted" style="font-size:11px">n/a</span>';
    return `<div style="display:flex;align-items:center;gap:8px">${pic}<div style="min-width:0"><div><strong>${esc(item.playerName || item.playerId)}</strong></div><div style="display:flex;gap:3px;align-items:center;margin-top:2px;flex-wrap:wrap"><span class="muted" style="font-size:11px">L5 3PM:</span> ${last5}</div></div></div>`;
  };

  const overRows = overCandidates.length
    ? overCandidates.map(item => `<tr>
        <td class="l">${playerCell(item)}</td>
        <td class="l">${esc(item.matchup || item.teamName || 'n/a')}</td>
        <td>${insightNum(item.expectedMinutes, 1)}</td>
        <td>${insightNum(item.expectedTpa, 2)}</td>
        <td>${insightPct(item.expectedTpp)}</td>
        <td><strong>${insightNum(item.expectedTpm, 2)}</strong></td>
        <td>${insightPct(item.p1Plus)}</td>
        <td>${insightPct(item.p2Plus)}</td>
        <td>${insightPct(item.p3Plus)}</td>
        <td>${insightPct(item.p4Plus)}</td>
        <td class="l">${signalTags(item.reasonCodes)}</td>
      </tr>`).join('')
    : `<tr><td colspan="11" class="empty">${report?.hasRun ? 'No upcoming rotation players found in the latest run.' : 'Run the 3PM Specialist to project every upcoming NBA player.'}</td></tr>`;

  const hotRows = hotWarnings.length
    ? hotWarnings.map(item => `<tr>
        <td class="l">${playerCell(item)}</td>
        <td class="l">${esc(item.matchup || item.teamName || 'n/a')}</td>
        <td>${insightPct(item.l5Tpp)}</td>
        <td>${insightPct(item.expectedTpp)}</td>
        <td>${insightNum(item.expectedTpa, 2)}</td>
        <td>${insightNum(item.expectedTpm, 2)}</td>
        <td>${insightPct(item.p2Plus)}</td>
      </tr>`).join('')
    : '<tr><td colspan="7" class="empty">No hot-streak regression warnings in the latest run.</td></tr>';

  const injuryRows = injuryExcluded.length
    ? injuryExcluded.map(item => `<tr>
        <td class="l">${playerCell(item)}</td>
        <td class="l">${esc(item.matchup || item.teamName || 'n/a')}</td>
        <td><span class="health-status bad">${esc(item.injuryReport?.reportedStatus || item.injuryStatus || 'out')}</span></td>
        <td>${insightNum(item.expectedTpa, 2)}</td>
        <td>${insightNum(item.expectedTpm, 2)}</td>
        <td class="l">${esc(item.injuryReport?.shortComment || 'n/a')}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="empty">No players excluded by the injury report in the latest run.</td></tr>';

  const allPlayerRows = filteredProjections.length
    ? filteredProjections.map(item => {
        const status = projectionStatus(item);
        const statusBadge = status.cls
          ? `<span class="health-status ${status.cls}">${esc(status.label)}</span>`
          : `<span class="tag">${esc(status.label)}</span>`;
        return `<tr>
          <td class="l">${playerCell(item)}</td>
          <td class="l">${esc(item.matchup || item.teamName || 'n/a')}</td>
          <td>${statusBadge}</td>
          <td>${insightNum(item.expectedMinutes, 1)}</td>
          <td>${insightNum(item.expectedTpa, 2)}</td>
          <td>${insightPct(item.expectedTpp)}</td>
          <td><strong>${insightNum(item.expectedTpm, 2)}</strong></td>
          <td>${insightPct(item.p1Plus)}</td>
          <td>${insightPct(item.p2Plus)}</td>
          <td>${insightPct(item.p3Plus)}</td>
          <td>${insightPct(item.p4Plus)}</td>
          <td class="l">${signalTags(item.reasonCodes)}</td>
        </tr>`;
      }).join('')
    : `<tr><td colspan="12" class="empty">${query ? 'No projected players match your search.' : (report?.hasRun ? 'No projected players found in the latest run.' : 'Run the 3PM Specialist to project every upcoming NBA player.')}</td></tr>`;

  return `
    <section class="card">
      <div class="cardhead">
        <h3>Over 3PM Specialist (odds-free, shadow only)</h3>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input class="search" type="search" placeholder="Search player, team, or tag…" value="${esc(state.insightsThreePmQuery || '')}" data-insights-three-pm-search aria-label="Search 3PM projections">
          <button class="btn" type="button" data-insights-three-pm-run ${busy ? 'disabled' : ''}>${busy ? 'Running…' : 'Run 3PM Specialist'}</button>
        </div>
      </div>
      <div class="tiles">
        <div class="tile"><div class="l">Status</div><div class="v">${esc(report?.status || 'never-run')}</div></div>
        <div class="tile"><div class="l">Games covered</div><div class="v">${insightInt(result.gamesCount ?? 0)}</div></div>
        <div class="tile"><div class="l">Players projected</div><div class="v">${insightInt(result.analyzed ?? 0)}</div></div>
        <div class="tile"><div class="l">Top shooters</div><div class="v">${insightInt(result.overCandidatesCount ?? overCandidates.length)}</div></div>
        <div class="tile"><div class="l">Hot-streak warnings</div><div class="v">${insightInt(result.avoidHotStreaksCount ?? hotWarnings.length)}</div></div>
        <div class="tile"><div class="l">Injury excluded</div><div class="v">${insightInt(result.injuryExcludedCount ?? injuryExcluded.length)}</div></div>
        <div class="tile"><div class="l">Last run</div><div class="v">${esc(report?.completedAt ? insightTime(report.completedAt) : 'n/a')}</div></div>
      </div>
      <p class="note">Pure odds-free forecast using two-stage Beta-Binomial and Negative Binomial math. Separates 3-point attempt volume from short-term shooting luck. Player team assignments use each player's most recent finalized NBA game before the run cutoff.</p>
      ${req.error ? `<p class="note">Could not update 3PM Specialist: ${esc(req.error)}.</p>` : ''}
      ${result.reason === 'no-upcoming-games' ? '<p class="note">No upcoming scheduled NBA games were found in the next 24 hours.</p>' : ''}
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Frozen performance by version</h3><span class="dataset-meta">auto-evaluated</span></div>
      ${evalData ? (() => {
        const verEntries = Object.entries(evalData.byVersion || {});
        const verRows = verEntries.length
          ? verEntries.map(([ver, v]) => `<tr>
              <td class="l">v${esc(ver)}</td>
              <td>${insightInt(v.settledPlayerGames)}</td>
              <td>${insightInt(v.pendingPlayerGames)}</td>
              <td>${insightInt(v.uniqueGames)} / ${insightInt(v.uniqueGameDays)}</td>
              <td>${insightInt(v.exclusions?.confirmedDnp ?? 0)}</td>
              <td>${insightInt(v.exclusions?.missingPlayerGameRecord ?? 0)}</td>
              <td>${v.overall?.observedRate === null ? 'n/a' : insightPct(v.overall.observedRate)}</td>
              <td>${v.overall?.meanPredicted === null ? 'n/a' : insightPct(v.overall.meanPredicted)}</td>
              <td>${v.overall?.logLoss === null ? 'n/a' : insightNum(v.overall.logLoss, 4)}</td>
            </tr>`).join('')
          : '<tr><td colspan="9" class="empty">No frozen runs recorded yet.</td></tr>';
        const standalone = evalData.market?.standalone || {};
        const unspecified = evalData.market?.unspecified || {};
        const sgm = evalData.market?.sgm || {};
        const fmtLl = v => (v === null || v === undefined ? 'n/a' : insightNum(v, 4));
        const fmtRoi = v => (v === null || v === undefined ? 'n/a' : insightPct(v));
        return `<div class="tableWrap"><table class="grid-table">
          <thead><tr><th class="l">Version</th><th>Settled</th><th>Pending</th><th>Games / days</th><th>DNP</th><th>Missing row</th><th>Observed</th><th>Predicted</th><th>Log loss</th></tr></thead>
          <tbody>${verRows}</tbody>
        </table></div>
        <p class="note">Verified standalone vs closing market: ${insightInt(standalone.count ?? 0)} settled, market LL ${fmtLl(standalone.marketLogLoss)}, frozen LL ${fmtLl(standalone.frozenLogLoss)}, simulated over ROI ${fmtRoi(standalone.overSimulatedRoi)}. Unclassified product: ${insightInt(unspecified.count ?? 0)} settled (market LL ${fmtLl(unspecified.marketLogLoss)}, frozen LL ${fmtLl(unspecified.frozenLogLoss)}). SGM tracked separately: ${insightInt(sgm.count ?? 0)} settled. Pending quotes: ${insightInt(evalData.market?.pendingQuotes ?? 0)}.</p>`;
      })() : '<p class="note">Performance summary loads automatically with the 3PM report.</p>'}
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Top projected 3PM shooters (odds-free)</h3><span class="dataset-meta">${fmtInt(overCandidates.length)} players</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th class="l">Matchup</th><th>Min</th><th>Proj 3PA</th><th>Shrunk 3P%</th><th>Proj 3PM</th><th>1+</th><th>2+</th><th>3+</th><th>4+</th><th class="l">Signals</th></tr></thead>
        <tbody>${overRows}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Hot-streak regression warnings</h3><span class="dataset-meta">${fmtInt(hotWarnings.length)} players</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th class="l">Matchup</th><th>L5 3P%</th><th>Shrunk 3P%</th><th>Proj 3PA</th><th>Proj 3PM</th><th>2+</th></tr></thead>
        <tbody>${hotRows}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Excluded by injury report</h3><span class="dataset-meta">${fmtInt(injuryExcluded.length)} players</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th class="l">Matchup</th><th>Status</th><th>Proj 3PA</th><th>Proj 3PM</th><th class="l">Report note</th></tr></thead>
        <tbody>${injuryRows}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>All projected players</h3><span class="dataset-meta">${query ? `${fmtInt(filteredProjections.length)} of ${fmtInt(allProjections.length)} players` : `${fmtInt(allProjections.length)} players`}</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th class="l">Matchup</th><th>Status</th><th>Min</th><th>Proj 3PA</th><th>Shrunk 3P%</th><th>Proj 3PM</th><th>1+</th><th>2+</th><th>3+</th><th>4+</th><th class="l">Signals</th></tr></thead>
        <tbody>${allPlayerRows}</tbody>
      </table></div>
    </section>`;
}

async function loadAiThreePm({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const prev = state.aiThreePm || {};
  if (prev.loading && prev.season === season && !force) return;
  if (force || prev.season !== season) {
    state.aiThreePmAbortController?.abort();
    if (prev.season !== season) state.aiThreePmEval = null;
  }
  const controller = new AbortController();
  state.aiThreePmAbortController = controller;
  state.aiThreePm = {...prev, season, loading: true, error: null};
  renderAiInsights();
  try {
    if (typeof loadPlayerPhotos === 'function' && typeof PLAYER_PHOTOS === 'object' && !Object.keys(PLAYER_PHOTOS).length) {
      void loadPlayerPhotos();
    }
    const response = await fetch(`/api/agents/three-pm?sport=basketball&season=${encodeURIComponent(season)}`, {signal: controller.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (state.sport !== 'basketball' || state.aiThreePmAbortController !== controller) return;
    state.aiThreePm = {season, data: body, loading: false, running: false, error: null};
    fetch(`/api/agents/three-pm/eval?sport=basketball&season=${encodeURIComponent(season)}`, {signal: controller.signal})
      .then(r => (r.ok ? r.json() : null))
      .then(evalBody => {
        if (evalBody && state.sport === 'basketball' && state.aiThreePmAbortController === controller && evalBody.season === season) {
          state.aiThreePmEval = evalBody;
          renderAiInsights();
        }
      })
      .catch(() => {});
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

if (typeof document !== 'undefined' && !window.__pslThreePmSearchBound) {
  window.__pslThreePmSearchBound = true;
  document.addEventListener('input', event => {
    const target = event.target;
    if (!(target && target.matches && target.matches('[data-insights-three-pm-search]'))) return;
    const pos = target.selectionStart;
    state.insightsThreePmQuery = target.value;
    renderAiInsights();
    const next = document.querySelector('[data-insights-three-pm-search]');
    if (next) {
      next.focus();
      try { if (pos !== null) next.setSelectionRange(pos, pos); } catch {}
    }
  });
}
