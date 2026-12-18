/* ---- AI Insights Post-game Intelligence ---- */

function renderPostGameSection(){
  if (state.sport !== 'basketball') {
    return '<div class="empty">Post-game intelligence currently supports basketball only. Switch to Basketball to view post-game diagnostics.</div>';
  }
  const req = state.aiPostGame || {};
  if (req.loading && !req.data) return '<div class="empty">Loading post-game intelligence…</div>';
  if (req.error && !req.data) {
    return `<div class="empty">Could not load post-game intelligence: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
  }
  const pg = req.data;
  if (!pg) return '<div class="empty">Open this tab to load post-game intelligence.</div>';
  const s = pg.summary || {};
  const breakdown = pg.codeBreakdown || [];
  const allFindings = pg.findings || [];
  const activeCode = state.insightsPostGameCode || 'ALL';
  const items = allFindings;

  const codeButtons = [
    ['ALL', 'All'],
    ['MINUTES_ERROR', 'Minutes error'],
    ['BLOWOUT', 'Blowout'],
    ['LARGE_VARIANCE', 'Large variance'],
    ['NORMAL_VARIANCE', 'Normal variance'],
    ['UNKNOWN', 'Unknown'],
  ].map(([id, label]) => `<button type="button" class="btn" data-insights-pg-code="${id}" aria-pressed="${activeCode === id}">${esc(label)}</button>`).join('');

  const breakdownRows = breakdown.length
    ? breakdown.map(b => `<tr>
        <td class="l"><strong>${esc(b.code)}</strong></td>
        <td class="l">${esc(b.label)}</td>
        <td>${insightInt(b.count)}</td>
        <td>${insightInt(b.wins)}</td>
        <td>${insightInt(b.losses)}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="empty">No post-game classifications recorded yet.</td></tr>';

  const findingRows = items.length
    ? items.map(f => `<tr>
        <td class="l"><strong>${esc(f.playerName)}</strong></td>
        <td class="l">${esc(f.fixture || 'n/a')}</td>
        <td class="l">${esc(f.market || 'n/a')} (${insightNum(f.line, 1)})</td>
        <td>${insightNum(f.projectedValue, 1)} / ${insightNum(f.actualValue, 1)}</td>
        <td>${insightNum(f.projectedMinutes, 1)} / ${insightNum(f.actualMinutes, 1)}</td>
        <td>${insightInt(f.gameMargin)}</td>
        <td><span class="health-status ${insightTone(f.resultStatus)}">${esc(f.resultStatus)}</span></td>
        <td class="l">${esc((f.codes || []).join(', ') || 'n/a')}</td>
      </tr>`).join('')
    : '<tr><td colspan="8" class="empty">No post-game findings match this classification.</td></tr>';

  return `
    <section class="card">
      <div class="cardhead"><h3>Post-game intelligence summary</h3><span class="dataset-meta">Season ${esc(pg.season)}</span></div>
      <div class="tiles">
        <div class="tile"><div class="l">Analyzed</div><div class="v">${insightInt(s.analyzedSelections)}</div></div>
        <div class="tile"><div class="l">Minutes errors</div><div class="v">${insightInt(s.minutesErrors)}</div></div>
        <div class="tile"><div class="l">Blowouts</div><div class="v">${insightInt(s.blowouts)}</div></div>
        <div class="tile"><div class="l">Large variance</div><div class="v">${insightInt(s.largeVariance)}</div></div>
        <div class="tile"><div class="l">Avg minutes error</div><div class="v">${insightNum(s.avgMinutesError, 2)}</div></div>
        <div class="tile"><div class="l">Avg stat error</div><div class="v">${insightNum(s.avgStatError, 2)}</div></div>
      </div>
      <p class="note">Post-game runs: ${insightInt(s.runsCount)}. Wins: ${insightInt(s.wins)}, Losses: ${insightInt(s.losses)}, Unknown actuals: ${insightInt(s.unknown)}.</p>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Classification breakdown</h3><span class="dataset-meta">${fmtInt(breakdown.length)} categories</span></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Code</th><th class="l">Meaning</th><th>Count</th><th>Wins</th><th>Losses</th></tr></thead>
        <tbody>${breakdownRows}</tbody>
      </table></div>
    </section>
    <section class="card gap">
      <div class="cardhead"><h3>Settled forecast post-mortem</h3><div class="rowbtns">${codeButtons}</div></div>
      <div class="tableWrap"><table class="grid-table">
        <thead><tr><th class="l">Player</th><th class="l">Matchup</th><th class="l">Market (line)</th><th>Stat proj / act</th><th>Min proj / act</th><th>Margin</th><th>Result</th><th class="l">Codes</th></tr></thead>
        <tbody>${findingRows}</tbody>
      </table></div>
    </section>`;
}

async function loadAiPostGame({force = false} = {}){
  if (state.sport !== 'basketball') {
    state.aiPostGameRequestToken++;
    state.aiPostGameAbortController?.abort();
    state.aiPostGame = {data: null, season: null, code: null, loading: false, error: null};
    if (typeof renderAiInsights === 'function') renderAiInsights();
    return;
  }
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const code = state.insightsPostGameCode || 'ALL';
  const sameQuery = state.aiPostGame.season === season && state.aiPostGame.code === code;
  if (state.aiPostGame.loading && sameQuery && !force) return;
  if (force || !sameQuery) state.aiPostGameAbortController?.abort();
  state.aiPostGameRequestToken++;
  const token = state.aiPostGameRequestToken;
  state.aiPostGameAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  const previousData = sameQuery ? state.aiPostGame.data : null;
  state.aiPostGame = {data: previousData, season, code, loading: true, error: null};
  if (typeof renderAiInsights === 'function') renderAiInsights();
  try {
    const response = await fetch(`/api/agents/post-game?sport=basketball&season=${encodeURIComponent(season)}&code=${encodeURIComponent(code)}&limit=100`, {signal: state.aiPostGameAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    const currentCode = state.insightsPostGameCode || 'ALL';
    if (token !== state.aiPostGameRequestToken) return;
    if (state.sport !== 'basketball' || currentSeason !== season || currentCode !== code) {
      state.aiPostGame = {data: state.sport === 'basketball' && currentSeason === season && currentCode === code ? previousData : null, season: state.sport === 'basketball' ? currentSeason : null, code: currentCode, loading: false, error: null};
      return;
    }
    state.aiPostGame = {data: body, season, code, loading: false, error: null};
    if (typeof renderAiInsights === 'function') renderAiInsights();
  } catch (error) {
    if (token !== state.aiPostGameRequestToken) return;
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    const currentCode = state.insightsPostGameCode || 'ALL';
    if (error.name === 'AbortError' || state.sport !== 'basketball' || currentSeason !== season || currentCode !== code) {
      state.aiPostGame = {data: state.sport === 'basketball' && currentSeason === season && currentCode === code ? previousData : null, season: state.sport === 'basketball' ? currentSeason : null, code: currentCode, loading: false, error: null};
      return;
    }
    state.aiPostGame = {data: previousData, season, code, loading: false, error: error.message};
    if (typeof renderAiInsights === 'function') renderAiInsights();
  }
}
