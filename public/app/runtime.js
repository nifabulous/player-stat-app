/* ---- Compare view ---- */

function renderCompare(){
  const s = state.sport, mk = MK[s];
  const sel = state.compare.map(id => ALL.find(x => x.id === id)).filter(Boolean);
  const picks = sel.length
    ? sel.map((p, i) => `<span class="pick" style="--c:${COLORS[i]}"><i></i>${playerPic(p.id, p.name, p.pos, 'xs')}${esc(p.name)}`
        + `<button class="x" type="button" data-cmp="${p.id}" aria-label="Remove ${esc(p.name)}">×</button></span>`).join('')
    : '<span class="note">No players selected. Tick Compare in Players, or use the button on a profile.</span>';
  let html = `<div class="toolbar"><div class="picks">${picks}</div>`
    + `<div class="rowbtns">${poolSeg()}${sel.length ? '<button class="btn" type="button" data-clear-cmp="1">Clear</button>' : ''}</div></div>`;

  if (sel.length < 2) {
    html += '<div class="empty">Select at least two players to compare them.</div>';
  } else {
    const axes = radarAxes(sel);
    const series = sel.map((p, i) => ({name:p.name, color:COLORS[i], vals:axes.map(([k]) => pctOf(p, mk[k]) ?? 0)}));
    const legend = `<ul class="legend">${sel.map((p, i) => `<li style="--c:${COLORS[i]}">${esc(p.name)}</li>`).join('')}</ul>`;
    const metrics = METRICS[s].filter(m => (m.tier === 'core' || state.adv) && sel.some(p => m.roles.includes(p.pos)));
    const rows = metrics.map(m => {
      const vals = sel.map(p => valOf(p, m.key));
      const ok = sel.map((p, i) => m.roles.includes(p.pos) && vals[i] !== null);
      const cand = vals.filter((_, i) => ok[i]);
      const target = cand.length ? (m.hi ? Math.max(...cand) : Math.min(...cand)) : null;
      const same = cand.every(v => v === cand[0]);
      const cells = sel.map((p, i) => ok[i]
        ? `<td class="${!same && vals[i] === target ? 'best' : ''}">${m.fmt(vals[i])}</td>`
        : '<td class="na">n/a</td>').join('');
      return `<tr><th scope="row" class="l">${m.label}</th>${cells}</tr>`;
    }).join('');
    const headCells = sel.map((p, i) =>
      `<th style="--c:${COLORS[i]}">${playerPic(p.id, p.name, p.pos, 'xs')}${esc(p.name)}<small>${esc(p.team)}, ${p.pos}</small></th>`).join('');
    const trendNote = s === 'football'
      ? `Each line shows the main stat for the player’s role: goals + assists per 90 for outfield players, saves per 90 for goalkeepers. ${esc(seasonFor(s))} is the selected season.`
      : `Points per 36 minutes. ${esc(seasonFor(s))} is the selected season.`;
    html += `
      <div class="grid2">
        <section class="card">
          <h3>Percentile profile</h3>
          ${radar(series, axes)}
          ${legend}
          <p class="note">Percentiles compare each player with ${poolNote(s)}.</p>
        </section>
        <section class="card">
          <h3>Head to head</h3>
          <div class="tableWrap">
            <table class="ct">
              <thead><tr><th class="l">Metric</th>${headCells}</tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          ${state.vs === 'ALL' ? '' : `<p class="note">Values come from matches against ${esc(oppName(state.vs))} only. The radar and trend use the full season.</p>`}
          <p class="note">Shaded cells mark the best value on each row. For turnovers and fouls, the lowest value is best. n/a means the stat does not apply to that player's position, or the player did not play against the selected opponent.</p>
        </section>
      </div>
      <section class="card gap">
        <h3>Trend</h3>
        ${legend}
        ${sel.some(p => p.trend) ? lineChart(sel.filter(p => p.trend).map(p => ({name:p.name, color:COLORS[sel.indexOf(p)], values:p.trend})), SEASONS, TREND_DEC[s]) : '<p class="note">No season history is available from the data source yet.</p>'}
        <p class="note">${trendNote}</p>
      </section>`;
  }
  $('#compare').innerHTML = html;
}

/* ---- Shared rendering and events ---- */

// The edge list is slower than the football forecasts, so it waits for them.
let footballForecasts = Promise.resolve();
function renderAll({syncUrl = true} = {}){
  const previousSuppression = suppressUrlSync;
  suppressUrlSync = previousSuppression || !syncUrl;
  try {
    const matchAvailable = (state.sport === 'basketball' && state.dataset.basketball === 'live')
      || (state.sport === 'football' && FOOTBALL.datasets.length > 0);
    const predictionAvailable = (state.sport === 'basketball' && state.dataset.basketball === 'live')
      || (state.sport === 'football' && state.dataset.football === 'live');
    const footballPredictionView = state.view === 'predictions' && state.sport === 'football';
    // The football view hides every basketball panel, so it must not request their data.
    const basketballPredictionView = state.view === 'predictions' && state.sport === 'basketball' && predictionAvailable;
  if (!matchAvailable && state.view === 'match') state.view = 'players';
  if (!predictionAvailable && state.view === 'predictions') state.view = 'players';
  // The shell may also move state.view when a destination is unavailable, so it runs before the URL and views sync.
  window.PSLShell?.sync();
  syncViewUrl();
  document.querySelectorAll('[data-sport]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sport === state.sport)));
  for (const v of ['players','teams','leaders','player','compare','history','match','predictions','health','insights','today','performance','watchlist']) $('#view-' + v).hidden = state.view !== v;
  $('#adv').checked = state.adv;
  renderDatasetPicker();
  const predictionTitle = $('#predictionTitle');
  const predictionMeta = $('#predictionMeta');
  if (predictionTitle) predictionTitle.textContent = state.sport === 'football' ? 'Football predictions' : 'Player predictions';
  if (predictionMeta) predictionMeta.textContent = state.sport === 'football'
    ? 'Pre-match result, goal-total and both-teams-to-score forecasts for each canonical fixture.'
    : 'Forecasts for each player’s next one or two games.';
  document.querySelector('.prediction-sections')?.toggleAttribute('hidden', footballPredictionView);
  document.querySelector('.range-switch')?.toggleAttribute('hidden', footballPredictionView);
  document.querySelectorAll('[data-prediction-panel]').forEach(panel => {
    if (footballPredictionView) panel.hidden = true;
  });
  const footballPredictions = $('#footballPredictions');
  if (footballPredictions) footballPredictions.hidden = !footballPredictionView;
  if (state.view === 'players') { renderVs(); renderPlayers(); }
  if (state.view === 'teams') renderTeams();
  if (state.view === 'leaders') renderLeaders();
  if (state.view === 'player') renderProfile();
  if (state.view === 'compare') renderCompare();
  if (state.view === 'history') renderHistory();
  if (state.view === 'match') renderMatchCenter();
  if (state.view === 'predictions') {
    if (footballPredictionView) renderFootballPredictions();
    else {
      renderPredictionSlate();
      renderPredictionHealth();
      renderPredictionEvaluation();
      renderPredictionInjuries();
      renderPredictions();
      renderPredictionSections();
      renderPredictionStreaks();
      renderRangeSwitch();
    }
    if (typeof renderEdgeWorkbench === 'function') renderEdgeWorkbench();
  }
  if (state.view === 'health') renderDataHealth();
  if (state.view === 'today' && typeof renderToday === 'function') renderToday();
  if (state.view === 'performance' && typeof renderPerformance === 'function') renderPerformance();
  if (typeof syncWatchlistPage === 'function') syncWatchlistPage(state.view === 'watchlist');
  if (state.view === 'insights' && typeof renderAiInsights === 'function') renderAiInsights();
  MOTION?.animateCharts(document.querySelector('#view-' + state.view));
  if (state.view === 'health' && !state.health.loading && !state.health.data && !state.health.error) void loadDataHealth();
  if (state.view === 'today' && typeof loadToday === 'function') void loadToday();
  if (state.view === 'performance' && typeof loadPerformanceView === 'function') void loadPerformanceView();
  if (state.view === 'insights' && state.sport === 'basketball' && typeof loadAiInsights === 'function') {
    const targetSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    const staleSeason = state.aiInsights.season !== targetSeason;
    if (staleSeason || (!state.aiInsights.loading && !state.aiInsights.data && !state.aiInsights.error)) void loadAiInsights();
    if (state.insightsSection === 'performance' && typeof loadAiEffectiveness === 'function') {
      const staleEff = state.aiEffectiveness.season !== targetSeason;
      if (staleEff || (!state.aiEffectiveness.loading && !state.aiEffectiveness.data && !state.aiEffectiveness.error)) void loadAiEffectiveness();
    }
    if (state.insightsSection === 'postgame' && typeof loadAiPostGame === 'function') {
      const stalePg = state.aiPostGame.season !== targetSeason;
      if (stalePg || (!state.aiPostGame.loading && !state.aiPostGame.data && !state.aiPostGame.error)) void loadAiPostGame();
    }
    if (state.insightsSection === 'strategy' && typeof loadAiStrategy === 'function') {
      const staleSt = state.aiStrategy.season !== targetSeason;
      if (staleSt || (!state.aiStrategy.loading && !state.aiStrategy.data && !state.aiStrategy.error)) void loadAiStrategy();
    }
    // A deep link straight to the 3PM section has no click to trigger the load, so it loads here.
    if (state.insightsSection === 'three-pm' && typeof loadAiThreePm === 'function') {
      const threePm = state.aiThreePm || {};
      if (threePm.season !== targetSeason || (!threePm.loading && !threePm.data && !threePm.error)) void loadAiThreePm();
    }
    // The insights files arrive one by one. The workspace is the last that these two need, so nothing starts before it is in.
    if (typeof loadSpecialistChanges === 'function') {
      if (isStatSpecialist(state.insightsSection)) void ensureStatSpecialist(state.insightsSection);
      if (Object.hasOwn(PSLSpecialistModel.AGENTS, state.insightsSection) && state.specialistSection === 'changes') void loadSpecialistChanges(state.insightsSection);
    }
    if (state.insightsSection === 'pf') { const loadPf = typeof ensurePfModule === 'function' ? ensurePfModule() : Promise.resolve(); void loadPf.then(() => { const stalePf = state.aiPf.season !== targetSeason; if (stalePf || (!state.aiPf.loading && !state.aiPf.data && !state.aiPf.error)) void loadAiPf(); }); }
  }
  if (basketballPredictionView && !state.predictions.loading && !state.predictions.data && !state.predictions.error) void loadPredictions();
  if (state.view === 'predictions' && state.sport === 'football' && predictionAvailable && !state.footballPredictions.loading && !state.footballPredictions.data && !state.footballPredictions.error) footballForecasts = loadFootballPredictions();
  if (state.view === 'predictions' && predictionAvailable && typeof loadEdgeWorkbench === 'function' && !state.edgeWorkbench?.loading && !state.edgeWorkbench?.data && !state.edgeWorkbench?.error) void footballForecasts.then(() => loadEdgeWorkbench());
  if (basketballPredictionView && !state.predictionSlate.loading && !state.predictionSlate.data && !state.predictionSlate.error) void loadPredictionSlate();
  if (basketballPredictionView && !state.predictionHealth.loading && !state.predictionHealth.data && !state.predictionHealth.error) void loadPredictionHealth();
  if (basketballPredictionView && !state.predictionEvaluation.loading && !state.predictionEvaluation.data && !state.predictionEvaluation.error) void loadPredictionEvaluation();
  if (basketballPredictionView && !state.predictionInjuries.loading && !state.predictionInjuries.data && !state.predictionInjuries.error) void loadPredictionInjuries();
  if (basketballPredictionView && state.predictionSection === 'streaks' && !state.predictionStreaks.loading && !state.predictionStreaks.data && !state.predictionStreaks.error) void loadPredictionStreaks();
  } finally {
    suppressUrlSync = previousSuppression;
  }
}

function applySportData(s, raw){
  SOURCE[s] = raw;
  TEAM_LIST[s] = raw.teams;
  DATA[s] = prepareSport(raw);
  attachValues(DATA[s], s);
  TEAMS[s] = raw.teams.map(t => mkTeam(s, t));
  TEAM_NAME = Object.fromEntries([...TEAM_LIST.football, ...TEAM_LIST.basketball].map(t => [t.id, t.name]));
  ALL = [...DATA.football, ...DATA.basketball];
}

function invalidateDetailRequests(){
  state.detailRequestToken++;
  state.matchRequestToken++;
  state.detailAbortController?.abort();
  state.matchAbortController?.abort();
  state.detailAbortController = null;
  state.matchAbortController = null;
}

function resetDetailState(){
  invalidateDetailRequests();
  state.detail = {playerId:null, season:null, offset:0, data:null, loading:false, error:null};
  state.match = {gameId:null, fromPlayerId:null, data:null, loading:false, error:null, lineupPlayerId:null};
}

function resetPredictionState(){
  state.predictionSection = 'today';
  state.footballEvaluationAbortController?.abort();
  state.footballEvaluationAbortController = null;
  state.footballEvaluation = {data:null, loading:false, error:null};
  state.predictionRangeBasis = 'band50';
  state.predictionStreaksRequestToken++;
  state.predictionStreaksAbortController?.abort();
  state.predictionStreaksAbortController = null;
  state.predictionStreaks = {data:null, loading:false, error:null, scope:'player', metric:'points', mode:'strong', basis:'relative'};
  state.predictionRequestToken++;
  state.predictionAbortController?.abort();
  state.predictionAbortController = null;
  state.predictions = {data:null, loading:false, error:null};
  state.predictionLoadingMore = false;
  state.predictionLoadMoreError = null;
  state.predictionHistoryRequestToken++;
  state.predictionHistoryAbortController?.abort();
  state.predictionHistoryAbortController = null;
  state.predictionHistory = {playerId:null, season:null, data:null, loading:false, error:null};
  state.predictionHistoryMetric = 'points';
  state.predictionSlateRequestToken++;
  state.predictionSlateAbortController?.abort();
  state.predictionSlateAbortController = null;
  state.predictionSlate = {data:null, loading:false, error:null};
  state.predictionSlateDate = '';
  state.predictionHealthRequestToken++;
  state.predictionHealthAbortController?.abort();
  state.predictionHealthAbortController = null;
  state.predictionHealth = {data:null, loading:false, error:null};
  state.predictionSort = {key:'scheduledAt', dir:1};
  state.predictionDensity = 'comfortable';
  state.predictionEvaluationRequestToken++;
  state.predictionEvaluationAbortController?.abort();
  state.predictionEvaluationAbortController = null;
  state.predictionEvaluation = {data:null, loading:false, error:null};
  state.predictionLedger = {data:null, loading:false, error:null};
  state.predictionTicketPlanRequestToken++;
  state.predictionTicketPlanAbortController?.abort();
  state.predictionTicketPlanAbortController = null;
  state.predictionTicketPlan = {data:null, loading:false, error:null};
  state.predictionTicketExportRequestToken++;
  state.predictionTicketExportAbortController?.abort();
  state.predictionTicketExportAbortController = null;
  state.predictionTicketExport = {data:null, loading:false, error:null};
  state.predictionReadiness = {data:null, loading:false, error:null};
  state.predictionEvaluationFilters = {playerId:'ALL', from:'', to:'', modelVersion:'ALL', confidenceBand:'ALL', status:'all'};
}

function resetPredictionFilters(){
  state.predictionFilters = {q:'', fixture:'ALL', team:'ALL', date:'ALL', status:'ALL', minMinutes:0};
  state.predictionPage = 0;
}

function resetSportView(s){
  state.q = ''; state.pos = 'ALL'; state.team = 'ALL'; state.minMin = 0; state.vs = 'ALL';
  state.grp = 'overview'; state.tgrp = 'overview';
  state.historyQ = ''; state.historyMetric = METRICS[s][0].key; state.historySelected[s] = [];
  state.sort = {key: s === 'football' ? 'g' : 'ppg', dir: -1};
  state.tsort = {key: s === 'football' ? 't_g' : 't_ppg', dir: -1};
  state.lstat = LEADERS[s][0].id; state.lbasis = 'game'; state.lrookie = 'ALL';
  if (s === 'basketball') {
    BASKETBALL_MATCH.query = state.basketballQuery = '';
    BASKETBALL_MATCH.date = state.basketballDate = 'ALL';
  }
  state.selected = DATA[s][0]?.id || null;
  state.teamSel = TEAMS[s][0]?.id || null;
  state.compare = [];
  resetDetailState();
  resetPredictionState();
  resetPredictionFilters();
}

async function setDataset(id, {historyMode = 'push'} = {}){
  const s = state.sport;
  const option = datasetOptions(s).find(o => o.id === id);
  if (!option || id === state.dataset[s]) return;
  const previous = state.dataset[s];
  $('#dataset').disabled = true;
  $('#datasetMeta').textContent = 'Loading dataset…';
  try {
    const raw = id === 'live' ? LIVE_SOURCE[s] : id === 'scope' ? state.scopedDataset[s]?.data : await loadHistoryDataset(Number(id.slice('history:'.length)));
    applySportData(s, raw);
    state.dataset[s] = id;
    if (id === 'live' || id.startsWith('history:')) { state.scopedDataset[s] = null; state.competition = null; state.season = null; }
    resetSportView(s);
    renderFooter();
    renderControls();
    renderAll({syncUrl:false});
    syncViewUrl({mode:historyMode});
  } catch (err) {
    state.dataset[s] = previous;
    renderDatasetPicker();
    $('#datasetMeta').textContent = `Could not load dataset: ${err.message}`;
  }
}

function setSport(s, {historyMode = 'push'} = {}){
  if (s === state.sport) return;
  if (!sportLoaded(s)) {
    // The non-URL sport loads after first paint. Switch once it arrives.
    $('#datasetMeta').textContent = `Loading ${SPORT_NAME[s]}`;
    void ensureSportLoaded(s).then(() => setSport(s, {historyMode})).catch(error => {
      $('#datasetMeta').textContent = `Could not load ${SPORT_NAME[s]}: ${error.message}`;
    });
    return;
  }
  state.sport = s;
  FOOTBALL.matchId = null;
  state.pos = 'ALL'; state.team = 'ALL'; state.q = ''; state.minMin = 0;
  state.grp = 'overview';
  state.sort = {key: s === 'football' ? 'g' : 'ppg', dir: -1};
  state.tgrp = 'overview';
  state.tsort = {key: s === 'football' ? 't_g' : 't_ppg', dir: -1};
  state.teamSel = TEAMS[s][0].id;
  state.lstat = LEADERS[s][0].id;
  state.lbasis = 'game';
  state.lrookie = 'ALL';
  if (s === 'basketball') {
    BASKETBALL_MATCH.query = state.basketballQuery = '';
    BASKETBALL_MATCH.date = state.basketballDate = 'ALL';
  }
  state.selected = DATA[s][0].id;
  state.vs = 'ALL';
  state.compare = [];
  resetDetailState();
  resetPredictionState();
  renderDatasetPicker();
  renderControls();
  renderAll({syncUrl:false});
  syncViewUrl({mode:historyMode});
}

function sortBy(k){
  if (state.sort.key === k) state.sort.dir *= -1;
  else state.sort = {key: k, dir: ['name','team','pos','age'].includes(k) ? 1 : -1};
}

function sortTBy(k){
  if (state.tsort.key === k) state.tsort.dir *= -1;
  else state.tsort = {key: k, dir: ['name','size'].includes(k) ? 1 : -1};
}

function toggleCmp(id){
  const i = state.compare.indexOf(id);
  if (i >= 0) state.compare.splice(i, 1);
  else if (state.compare.length < 3) state.compare.push(id);
}

function resetFilters(){
  state.q = ''; state.pos = 'ALL'; state.team = 'ALL'; state.minMin = 0; state.vs = 'ALL';
  renderControls();
}

// Keep high-frequency input work off the current frame. The state changes
// immediately so a later click always sees the latest value; only the DOM
// rebuild waits for the user to pause typing and the next paint opportunity.
const framePlayers = INTERACTIONS.frame(() => renderPlayers());
const frameHistory = INTERACTIONS.frame(() => renderHistory());
const frameFootballMatchCenter = INTERACTIONS.frame(() => renderFootballMatchCenter());
const frameBasketballMatchCenter = INTERACTIONS.frame(() => renderBasketballMatchCenter());
const framePredictions = INTERACTIONS.frame(() => renderPredictions());
const settlePlayersSearch = INTERACTIONS.debounce(() => framePlayers(), 140);
const settleHistorySearch = INTERACTIONS.debounce(() => frameHistory(), 140);
const settleFootballSearch = INTERACTIONS.debounce(() => frameFootballMatchCenter(), 140);
const settlePredictionSearch = INTERACTIONS.debounce(() => framePredictions(), 140);

async function showView(view, {scrollTop = false} = {}){
  if (view !== state.view) window.PSLShell?.dismissPlayer();
  try {
    await prepareViewModules(view);
    return INTERACTIONS.transition(() => {
      if (state.sport === 'football' && view !== 'match') FOOTBALL.matchId = null;
      state.view = view;
      renderAll({syncUrl:false});
      syncViewUrl({mode:'push'});
      MOTION?.animateView(document.querySelector(`#view-${view}`), {delay: 0.02});
      if (scrollTop) window.scrollTo({top:0});
    });
  } catch (error) {
    $('#datasetMeta').textContent = `Could not open this view: ${error.message}`;
    return null;
  }
}

document.addEventListener('click', e => {
  if (!DATA) return;
  const t = e.target.closest('button, input[type="checkbox"]');
  if (!t) return;
  if (!t.disabled) MOTION?.animateControl(t.matches('input[type="checkbox"]') ? (t.closest('label') || t) : t);
  const d = t.dataset;
  if (d.sport) { window.PSLShell?.dismissPlayer(); setSport(d.sport); return; }
  if (d.tabGo) { showView(d.tabGo, {scrollTop:true}); return; }
  if (d.openGame) { state.match = {gameId:d.openGame, fromPlayerId:state.selected, data:null, loading:false, error:null, lineupPlayerId:null}; showView('match', {scrollTop:true}); return; }
  if (d.streakTeam) { state.teamSel = d.streakTeam; showView('teams', {scrollTop:true}); return; }
  if (d.blineupPlayer) {
    state.match.lineupPlayerId = state.match.lineupPlayerId === d.blineupPlayer ? null : d.blineupPlayer;
    renderMatchCenter();
    requestAnimationFrame(() => document.querySelector('#basketball-lineup-inspector')?.focus());
    return;
  }
  if (d.blineupClose !== undefined) {
    state.match.lineupPlayerId = null;
    renderMatchCenter();
    document.querySelector(`[data-blineup-player="${CSS.escape(d.blineupClose)}"]`)?.focus();
    return;
  }
  if (d.lineupLayoutToggle !== undefined) {
    const court = document.querySelector('.basketball-court[data-layout="horizontal"]');
    if (court) {
      const compact = !court.classList.contains('is-compact');
      court.classList.toggle('is-compact', compact);
      t.setAttribute('aria-pressed', String(compact));
      t.textContent = compact ? 'Full-size court' : 'Compact court';
    }
    return;
  }
  if (d.bmatch) {
    state.match = {gameId:d.bmatch, fromPlayerId:null, data:null, loading:false, error:null, lineupPlayerId:null};
    renderAll({syncUrl:false});
    syncViewUrl({mode:'push'});
    window.scrollTo({top:0});
    return;
  }
  if (d.bmatchBack !== undefined) {
    state.match = {gameId:null, fromPlayerId:null, data:null, loading:false, error:null, lineupPlayerId:null};
    renderAll({syncUrl:false});
    syncViewUrl({mode:'push'});
    window.scrollTo({top:0});
    return;
  }
  if (d.bmatchRetry !== undefined) {
    const key = basketballMatchKey();
    BASKETBALL_MATCH.cache.delete(key);
    BASKETBALL_MATCH.errors.delete(key);
    renderBasketballMatchCenter();
    return;
  }
  if (d.backPlayer) { state.selected = d.backPlayer; showView('player', {scrollTop:true}); return; }
  if (d.rangeBasis !== undefined) {
    withoutUrlSync(() => {
      state.predictionRangeBasis = d.rangeBasis;
      renderRangeSwitch(); renderPredictionSlate(); renderPredictions(); renderPredictionEvaluation(); renderPredictionHistoryState();
    });
    syncViewUrl({mode:'push'});
    return;
  }
  if (d.datePick !== undefined) { pickDate(d.datePick, d.dateValue); return; }
  if (d.slateGame !== undefined) {
    state.predictionFilters = {...state.predictionFilters, fixture: d.slateGame};
    state.predictionSection = 'forecasts';
    renderAll({syncUrl:false});
    syncViewUrl({mode:'push'});
    return;
  }
  if (d.predictionSection !== undefined) {
    state.predictionSection = d.predictionSection;
    withoutUrlSync(() => renderPredictionSections());
    if (d.predictionSection === 'streaks') void loadPredictionStreaks();
    syncViewUrl({mode:'push'});
    return;
  }
  if (d.predictionsRetry !== undefined) {
    if (state.sport === 'football') void loadFootballPredictions({force:true});
    else void Promise.all([loadPredictions({force:true}), loadPredictionSlate({force:true}), loadPredictionHealth({force:true}), loadPredictionEvaluation({force:true}), loadPredictionInjuries({force:true}), loadPredictionStreaks({force:true})]);
    return;
  }
  if (d.footballPredictionsRetry !== undefined) { void loadFootballPredictions({force:true}); return; }
  if (d.predictionSlateRetry !== undefined) { void loadPredictionSlate({force:true}); return; }
  if (d.predictionStreaksRetry !== undefined) { void loadPredictionStreaks({force:true}); return; }
  if (d.predictionHealthRetry !== undefined) { void loadPredictionHealth({force:true}); return; }
  if (typeof handleAiInsightsAction === 'function' && handleAiInsightsAction(d)) return;
  if (d.predictionEvaluationRetry !== undefined) { void Promise.all([loadPredictionHealth({force:true}), loadPredictionEvaluation({force:true}), loadPredictionInjuries({force:true})]); return; }
  if (d.predictionEvaluationClear !== undefined) { state.predictionEvaluationFilters = {playerId:'ALL', from:'', to:'', modelVersion:'ALL', confidenceBand:'ALL', status:'all'}; void loadPredictionEvaluation({force:true}); return; }
  if (d.ticketPlanRefresh !== undefined) { void loadPredictionTicketPlan({force:true}); return; }
  if (d.ticketExportRefresh !== undefined) { void loadPredictionTicketExport({force:true}); return; }
  if (d.ticketCopy !== undefined) { void navigator.clipboard?.writeText(String(d.ticketCopy)); return; }
  if (d.predictionDetail !== undefined) {
    const panel = document.querySelector(`[data-prediction-detail-panel="${CSS.escape(d.predictionDetail)}"]`);
    if (panel) {
      t.setAttribute('aria-expanded', String(panel.hidden));
      void loadPredictionDetail(d.predictionDetail, panel);
    }
    return;
  }
  if (d.predictionDensity !== undefined) {
    state.predictionDensity = state.predictionDensity === 'compact' ? 'comfortable' : 'compact';
    renderPredictions();
    return;
  }
  if (d.predictionClear !== undefined) { resetPredictionFilters(); renderPredictions(); syncViewUrl(); return; }
  if (d.predSort !== undefined) { sortPredictionsBy(d.predSort); state.predictionPage = 0; renderPredictions(); syncViewUrl(); return; }
  if (d.predLoadMore !== undefined) { void loadMorePredictions(); return; }
  if (d.predPage !== undefined) {
    const direction = Number(d.predPage) || 0;
    const data = state.predictions.data;
    const loaded = data?.predictions || [];
    const visible = sortPredictionRows(filteredPredictions(loaded), state.predictionSort);
    const pageCount = Math.max(1, Math.ceil(visible.length / 50));
    const atLoadedEnd = direction > 0 && state.predictionPage >= pageCount - 1;
    if (atLoadedEnd && data?.pagination?.hasMore) {
      void loadMorePredictions({advance:true});
      return;
    }
    state.predictionPage = Math.max(0, Math.min(pageCount - 1, (Number(state.predictionPage) || 0) + direction));
    renderPredictions();
    return;
  }
  if (d.predictionHistoryRetry !== undefined) {
    const playerId = d.predictionHistoryRetry || state.selected;
    void loadPredictionHistory(playerId, state.predictionHistory.season || seasonFor('basketball'), {force:true});
    return;
  }
  if (d.healthRetry !== undefined) { void loadDataHealth({force:true}); return; }
  if (d.detailRetry) { const season = state.detail.season || seasonFor('basketball'); const offset = Number(d.detailOffset || 0); void loadPlayerGameLog(d.detailRetry, season, {force:true, offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0}); return; }
  if (d.detailPage) { const offset = Number(d.detailPage); if (Number.isSafeInteger(offset) && offset >= 0) void loadPlayerGameLog(state.detail.playerId, state.detail.season || seasonFor('basketball'), {offset}); return; }
  if (d.matchRetry) { void loadGameCenter(d.matchRetry, state.match.fromPlayerId); return; }
  if (d.fmatch) {
    FOOTBALL.matchId = d.fmatch;
    state.match = {gameId:d.fmatch, fromPlayerId:null, data:null, loading:false, error:null, lineupPlayerId:null};
    renderAll({syncUrl:false});
    syncViewUrl({mode:'push'});
    window.scrollTo({top:0});
    return;
  }
  if (d.fmatchBack !== undefined) {
    FOOTBALL.matchId = null;
    state.match = {gameId:null, fromPlayerId:null, data:null, loading:false, error:null, lineupPlayerId:null};
    renderAll({syncUrl:false});
    syncViewUrl({mode:'push'});
    window.scrollTo({top:0});
    return;
  }
  if (d.pos !== undefined) { state.pos = d.pos; renderControls(); renderPlayers(); syncViewUrl(); return; }
  if (d.grp) { state.grp = d.grp; renderPlayers(); syncViewUrl(); return; }
  if (d.k !== undefined) { sortBy(d.k); renderPlayers(); syncViewUrl(); return; }
  if (d.open) { if (window.PSLShell?.canOpenPlayer()) { void window.PSLShell.openPlayer(d.open, {trigger: t}); return; } state.selected = d.open; showView('player', {scrollTop:true}); return; }
  if (d.vsgo) { state.vs = d.vsgo; showView('players', {scrollTop:true}); return; }
  if (d.cmp) {
    toggleCmp(d.cmp);
    renderAll();
    MOTION?.animateControl(document.querySelector(`input[data-cmp="${d.cmp}"]`)?.closest('label') || document.querySelector(`input[data-cmp="${d.cmp}"]`));
    return;
  }
  if (d.pool) { state.pool = d.pool; renderAll(); return; }
  if (d.clearCmp !== undefined) { state.compare = []; renderAll(); return; }
  if (d.clear !== undefined) { resetFilters(); renderAll(); return; }
  if (d.tgrp) { state.tgrp = d.tgrp; renderTeams(); syncViewUrl(); return; }
  if (d.tk !== undefined) { sortTBy(d.tk); renderTeams(); syncViewUrl(); return; }
  if (d.team) { state.teamSel = d.team; renderTeams(); syncViewUrl(); return; }
  if (d.lstat) { state.lstat = d.lstat; renderLeaders(); syncViewUrl(); return; }
  if (d.lbasis) { state.lbasis = d.lbasis; renderLeaders(); syncViewUrl(); return; }
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || state.sport !== 'basketball' || state.view !== 'match' || !state.match.gameId || !state.match.lineupPlayerId) return;
  state.match.lineupPlayerId = null;
  renderMatchCenter();
});

document.addEventListener('input', e => {
  if (!DATA) return;
  if (e.target.id === 'q') { state.q = e.target.value; settlePlayersSearch(); syncViewUrl(); }
  if (e.target.id === 'historyQ') { state.historyQ = e.target.value; settleHistorySearch(); syncViewUrl(); }
  if (e.target.id === 'fmQ') { FOOTBALL.query = state.footballQuery = e.target.value; settleFootballSearch(); syncViewUrl(); }
  if (e.target.id === 'bmQ') { BASKETBALL_MATCH.query = state.basketballQuery = e.target.value; frameBasketballMatchCenter(); syncViewUrl(); }
  if (e.target.id === 'predictionQ') { state.predictionFilters.q = e.target.value; state.predictionPage = 0; settlePredictionSearch(); syncViewUrl(); }
  if (e.target.id === 'minMin') {
    state.minMin = Number(e.target.value);
    $('#minMinOut').textContent = state.minMin.toLocaleString('en-GB');
    framePlayers();
    syncViewUrl();
  }
  if (e.target.id === 'predictionMinMinutes') {
    state.predictionFilters.minMinutes = Number(e.target.value) || 0;
    state.predictionPage = 0;
    framePredictions();
    syncViewUrl();
  }
});

document.addEventListener('psl-range-change', e => {
  if (!DATA || e.target.id !== 'predictionEvalDateRange') return;
  state.predictionEvaluationFilters.from = e.detail?.from || '';
  state.predictionEvaluationFilters.to = e.detail?.to || '';
  void loadPredictionEvaluation({force:true});
});

document.addEventListener('change', e => {
  if (!DATA) return;
  if (e.target.matches('select, input[type="range"], input[type="checkbox"]')) {
    const control = e.target.closest('label,.history-pick,.switch') || e.target;
    if (!e.target.disabled) MOTION?.animateControl(control);
  }
  if (e.target.id === 'dataset') { void setDataset(e.target.value); return; }
  if (e.target.id === 'lrookie') { state.lrookie = e.target.value === 'rookies' ? 'rookies' : 'ALL'; renderLeaders(); syncViewUrl(); return; }
  if (e.target.id === 'fmDataset') {
    FOOTBALL.date = state.footballDate = 'ALL';
    FOOTBALL.datasetId = Number(e.target.value);
    state.footballDatasetId = FOOTBALL.datasetId;
    FOOTBALL.matchId = null;
    state.match = {gameId:null, fromPlayerId:null, data:null, loading:false, error:null, lineupPlayerId:null};
    renderAll({syncUrl:false});
    syncViewUrl({mode:'push'});
    return;
  }
  if (e.target.id === 'historyMetric') { state.historyMetric = e.target.value; renderHistory(); syncViewUrl(); return; }
  if (e.target.dataset.historyId) {
    const s = state.sport;
    state.historySelected[s] = [...document.querySelectorAll('input[data-history-id]:checked')].map(input => Number(input.dataset.historyId));
    HISTORY_DATA[s] = null;
    HISTORY_KEY[s] = '';
    HISTORY_ERROR[s] = '';
    renderAll();
    return;
  }
  if (e.target.id === 'team') { state.team = e.target.value; renderPlayers(); syncViewUrl(); }
  if (e.target.id === 'adv') { state.adv = e.target.checked; renderAll(); }
  if (e.target.classList.contains('vsSel')) { state.vs = e.target.value; renderAll(); }
  if (e.target.id === 'predictionFixture') { state.predictionFilters.fixture = e.target.value; state.predictionPage = 0; renderPredictions(); syncViewUrl(); }
  if (e.target.id === 'predictionTeam') { state.predictionFilters.team = e.target.value; state.predictionPage = 0; renderPredictions(); syncViewUrl(); }
  if (e.target.id === 'predictionStatus') { state.predictionFilters.status = e.target.value; state.predictionPage = 0; renderPredictions(); syncViewUrl(); }
  if (e.target.id === 'predictionSlateDate') { state.predictionSlateDate = e.target.value; syncViewUrl({mode:'push'}); void loadPredictionSlate({force:true}); }
  if (e.target.dataset.streakFilter) {
    const key = e.target.dataset.streakFilter;
    if (key === 'scope' || key === 'metric' || key === 'mode' || key === 'basis') {
      state.predictionStreaks[key] = e.target.value;
      if (key === 'scope' && e.target.value === 'team') state.predictionStreaks.basis = 'canonical';
      syncViewUrl({mode:'push'});
      void loadPredictionStreaks({force:true});
    }
  }
  if (e.target.id === 'predictionHistoryMetric') { state.predictionHistoryMetric = e.target.value; renderPredictionHistoryState(); }
  const evaluationFilterIds = {predictionEvalPlayer:'playerId', predictionEvalModel:'modelVersion', predictionEvalConfidence:'confidenceBand', predictionEvalStatus:'status', predictionEvalFrom:'from', predictionEvalTo:'to'};
  if (evaluationFilterIds[e.target.id]) {
    state.predictionEvaluationFilters[evaluationFilterIds[e.target.id]] = e.target.value;
    void loadPredictionEvaluation({force:true});
  }
});

/* ---- Start ---- */

