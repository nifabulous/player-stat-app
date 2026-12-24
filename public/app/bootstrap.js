async function loadSport(s){
  const r = await fetch(`/api/dataset?sport=${s}`);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error || `request failed (${r.status})`);
  return body;
}

const SPORT_REQUESTS = {};

function sportLoaded(s){
  return Boolean(LIVE_SOURCE && LIVE_SOURCE[s]);
}

// Loads one sport's live payload once. A sport whose historical dataset is already
// selected keeps it; live data only fills an empty slot.
function ensureSportLoaded(s){
  if (sportLoaded(s)) return Promise.resolve();
  if (!SPORT_REQUESTS[s]) {
    SPORT_REQUESTS[s] = loadSport(s).then(raw => {
      LIVE_SOURCE[s] = raw;
      if (!SOURCE[s]) applySportData(s, raw);
    }).catch(error => {
      delete SPORT_REQUESTS[s];
      throw error;
    });
  }
  return SPORT_REQUESTS[s];
}

function sportForView(parsed){
  const view = parsed.view || 'players';
  if (view === 'watchlist' || view === 'performance' || view === 'predictions' || view === 'today') return parsed.sport || 'basketball';
  return view === 'match' && parsed.sport !== 'football' ? 'basketball' : (parsed.sport || 'football');
}

function initialSportFromUrl(){
  return URL_STATE_API?.parseViewState ? sportForView(URL_STATE_API.parseViewState(window.location.search)) : 'football';
}

async function loadHistory(){
  const r = await fetch('/api/history');
  const body = await r.json();
  if (!r.ok) throw new Error(body.error || `request failed (${r.status})`);
  return body.datasets || [];
}

async function loadHistoryDataset(id){
  const r = await fetch(`/api/history?id=${encodeURIComponent(id)}`);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error || `request failed (${r.status})`);
  return body.data.dataset;
}

async function prepareViewModules(view){
  await window.PSLModuleLoader.loadForView(view);
  if (view === 'match' || view === 'predictions') await loadFootballMatchDatasets();
}

/* The page is a single document, so the URL is its durable navigation state.
   This keeps refresh, bookmarks, and browser back/forward aligned with the
   in-memory view without forcing a full page navigation. */
async function applyUrlViewState({normalizeUrl = true} = {}){
  const restoreToken = ++urlRestoreToken;
  if (!URL_STATE_API?.parseViewState || !DATA) return false;
  const parsed = URL_STATE_API.parseViewState(window.location.search);
  // A basketball link with no view lands on Today. Football and bare links keep the Players default.
  const requestedView = parsed.view || (parsed.sport === 'basketball' ? 'today' : 'players');
  await prepareViewModules(requestedView);
  const targetSport = sportForView(parsed);
  await ensureSportLoaded(targetSport);
  if (restoreToken !== urlRestoreToken) return false;
  if (targetSport === 'football') await loadFootballMatchDatasets();
  const options = datasetOptions(targetSport);
  const requestedDataset = parsed.dataset && options.some(option => option.id === parsed.dataset)
    ? parsed.dataset
    : 'live';

  if (targetSport === 'football' && parsed.footballDatasetId && FOOTBALL.datasets.some(dataset => dataset.id === parsed.footballDatasetId)) {
    FOOTBALL.datasetId = parsed.footballDatasetId;
  }
  state.footballDatasetId = FOOTBALL.datasetId;

  state.sport = targetSport;
  const preserveDataset = parsed.dataset === 'live' || String(parsed.dataset || '').startsWith('history:');
  state.competition = preserveDataset ? null : parsed.competition || null;
  state.season = preserveDataset ? null : parsed.season || null;
  if (!preserveDataset && (parsed.competition || parsed.season) && window.PSLCompetitionManager?.load) {
    await window.PSLCompetitionManager.load(targetSport, {applyScope: true});
  }
  if (state.dataset[targetSport] !== requestedDataset) {
    const raw = requestedDataset === 'live'
      ? LIVE_SOURCE[targetSport]
      : await loadHistoryDataset(Number(requestedDataset.slice('history:'.length)));
    if (restoreToken !== urlRestoreToken) return false;
    applySportData(targetSport, raw);
    state.dataset[targetSport] = requestedDataset;
  }
  resetSportView(targetSport);

  state.historyQ = '';
  state.historyMetric = METRICS[targetSport][0].key;
  state.historySelected[targetSport] = [];
  if (targetSport === 'football') {
    FOOTBALL.query = '';
    FOOTBALL.date = 'ALL';
    state.footballQuery = '';
    state.footballDate = 'ALL';
  }

  if (parsed.playerFilters) {
    const filters = parsed.playerFilters;
    const positions = new Set(['ALL', ...(targetSport === 'football' ? FB_POS : BB_POS)]);
    const teams = new Set(TEAM_LIST[targetSport].map(team => team.name));
    const opponents = new Set(TEAM_LIST[targetSport].map(team => team.id));
    const groups = new Set(GROUPS[targetSport].map(group => group.id));
    const sortKeys = new Set(['name', 'team', 'pos', 'age', ...METRICS[targetSport].map(metric => metric.key)]);
    if (filters.q) state.q = filters.q;
    if (positions.has(filters.pos)) state.pos = filters.pos;
    if (teams.has(filters.team)) state.team = filters.team;
    if (Number.isSafeInteger(filters.minMinutes) && filters.minMinutes >= 0 && filters.minMinutes <= 3000) state.minMin = filters.minMinutes;
    if (opponents.has(filters.against)) state.vs = filters.against;
    if (groups.has(filters.group)) state.grp = filters.group;
    if (filters.sort && sortKeys.has(filters.sort.key)) state.sort = {key:filters.sort.key, dir:filters.sort.dir === -1 ? -1 : 1};
  }

  if (parsed.teamFilters) {
    const filters = parsed.teamFilters;
    const groups = new Set(TGROUPS[targetSport].map(group => group.id));
    const teams = new Set(TEAM_LIST[targetSport].map(team => team.id));
    const sortKeys = new Set(['name', 'size', ...Object.keys(TM[targetSport])]);
    if (groups.has(filters.group)) state.tgrp = filters.group;
    if (teams.has(filters.team)) state.teamSel = filters.team;
    if (filters.sort && sortKeys.has(filters.sort.key)) state.tsort = {key:filters.sort.key, dir:filters.sort.dir === -1 ? -1 : 1};
  }

  if (parsed.leaderFilters) {
    const filters = parsed.leaderFilters;
    const stats = new Set(LEADERS[targetSport].map(leader => leader.id));
    const opponents = new Set(TEAM_LIST[targetSport].map(team => team.id));
    if (stats.has(filters.stat)) state.lstat = filters.stat;
    if (filters.basis === 'game' || filters.basis === 'total') state.lbasis = filters.basis;
    if (targetSport === 'basketball' && filters.rookie === 'rookies') state.lrookie = 'rookies';
    if (opponents.has(filters.against)) state.vs = filters.against;
  }

  if (parsed.historyFilters) {
    const filters = parsed.historyFilters;
    const metricKeys = new Set(METRICS[targetSport].map(metric => metric.key));
    const availableHistory = new Set(HISTORY.filter(dataset => dataset.sport === targetSport).map(dataset => dataset.id));
    if (filters.q) state.historyQ = filters.q;
    if (metricKeys.has(filters.metric)) state.historyMetric = filters.metric;
    if (Array.isArray(filters.ids)) state.historySelected[targetSport] = filters.ids.filter(id => availableHistory.has(id)).slice(0, 6);
  }

  if (targetSport === 'football' && parsed.footballMatchFilters) {
    const filters = parsed.footballMatchFilters;
    if (filters.query) FOOTBALL.query = state.footballQuery = filters.query;
    if (filters.date) FOOTBALL.date = state.footballDate = filters.date;
  }
  if (targetSport === 'basketball' && parsed.basketballMatchFilters) {
    const filters = parsed.basketballMatchFilters;
    if (filters.query) BASKETBALL_MATCH.query = state.basketballQuery = filters.query;
    if (filters.date) BASKETBALL_MATCH.date = state.basketballDate = filters.date;
  }

  const selectedExists = parsed.selected && DATA[targetSport].some(player => player.id === parsed.selected);
  if (selectedExists) state.selected = parsed.selected;

  let view = requestedView;
  if (view === 'player' && !selectedExists) view = 'players';
  if (view === 'predictions' && ((targetSport === 'basketball' && state.dataset.basketball !== 'live')
    || (targetSport === 'football' && state.dataset.football !== 'live'))) view = 'players';
  if (view === 'match' && targetSport === 'football' && !FOOTBALL.datasets.length) view = 'players';
  state.view = view;

  if (parsed.predictionFilters) {
    state.predictionFilters = {...state.predictionFilters, ...parsed.predictionFilters};
  }
  if (parsed.predictionSort) {
    state.predictionSort = {...state.predictionSort, ...parsed.predictionSort};
  }
  if (parsed.predictionSection) state.predictionSection = parsed.predictionSection;
  state.insightsSection = parsed.insightsSection || 'overview';
  state.specialistSection = parsed.specialistSection || 'projections';
  state.todayWindow = parsed.todayWindow || 'today';
  state.todayDate = parsed.todayDate || '';
  state.perfFilters = parsed.perfFilters || {};
  state.specFilters = parsed.specFilters || {};
  state.drawerPlayer = parsed.drawerPlayer || null;
  if (parsed.predictionRangeBasis) state.predictionRangeBasis = parsed.predictionRangeBasis;
  if (parsed.predictionStreaks) state.predictionStreaks = {...state.predictionStreaks, ...parsed.predictionStreaks};
  if (parsed.predictionSlateDate) {
    state.predictionSlateDate = parsed.predictionSlateDate;
  }
  if (state.view === 'match') {
    state.match = {gameId:parsed.gameId, fromPlayerId:state.selected, data:null, loading:false, error:null};
    if (targetSport === 'football') FOOTBALL.matchId = parsed.gameId || null;
  } else if (targetSport === 'football') {
    FOOTBALL.matchId = null;
  }
  // Initial loads should canonicalize the URL, but Back/Forward restores must
  // not rewrite the history entry the browser just selected.
  if (normalizeUrl) syncViewUrl();
  return true;
}

// Opens or closes the player drawer to match the URL, after the page behind has been rendered.
function restoreDrawer(){
  if (state.drawerPlayer && window.PSLShell?.canOpenPlayer()) { void window.PSLShell.openPlayer(state.drawerPlayer, {push:false}); return; }
  state.drawerPlayer = null;
  window.PSLShell?.dismissPlayer();
}

function renderFooter(){
  const line = s => {
    const d = SOURCE[s];
    const historical = state.dataset[s] !== 'live';
    return d.source === 'sample'
      ? `${SPORT_NAME[s]}: fictional sample league, ${d.teams.length} teams, ${DATA[s].length} players.`
      : `${SPORT_NAME[s]}: ${d.source} ${d.season}`
        + `${d.coverage ? historical
          ? `, ${d.coverage.matches.toLocaleString('en-GB')} matches loaded`
          : `, ${d.coverage.matches.toLocaleString('en-GB')} of ${d.coverage.finished.toLocaleString('en-GB')} matches`
          : ''}`
        + `, updated ${new Date(d.syncedAt).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'})}.`;
  };
  // A sport still loading in the background is left out until it arrives.
  const loaded = ['football','basketball'].filter(s => SOURCE[s]);
  const allSample = loaded.length > 0 && loaded.every(s => SOURCE[s].source === 'sample');
  $('#foot').textContent = (allSample ? 'Sample data. Every player, team and statistic on this page is fictional and generated for demonstration. ' : '')
    + loaded.map(line).join(' ');
}

async function boot(){
  const first = initialSportFromUrl();
  const other = first === 'football' ? 'basketball' : 'football';
  LIVE_SOURCE = {football: null, basketball: null};
  SOURCE = {football: null, basketball: null};
  TEAM_LIST = {football: [], basketball: []};
  DATA = {football: [], basketball: []};
  TEAMS = {football: [], basketball: []};
  const history = loadHistory();
  await ensureSportLoaded(first);
  HISTORY = await history;
  state.compare = state.compare.filter(id => ALL.some(p => p.id === id));
  await applyUrlViewState();
  renderFooter();
  renderControls();
  renderAll();
  restoreDrawer();
  void loadPlayerPhotos();
  // The other sport is only needed after a toggle, so it loads after first paint.
  void ensureSportLoaded(other).then(() => {
    renderFooter();
    if (state.sport === other) { renderControls(); renderAll({syncUrl:false}); }
  }).catch(error => {
    $('#foot').textContent += ` ${SPORT_NAME[other]} data could not load: ${error.message}.`;
  });
}

window.addEventListener('popstate', () => {
  if (!DATA) return;
  // Back and Forward that only open or close the drawer leave the page behind untouched.
  if (window.PSLDrawer?.popstate()) return;
  void applyUrlViewState({normalizeUrl:false}).then(applied => {
    if (!applied) return;
    renderFooter();
    renderControls();
    renderAll({syncUrl:false});
    restoreDrawer();
    MOTION?.animateView(document.querySelector(`#view-${state.view}`), {delay: 0.02});
  }).catch(error => {
    $('#datasetMeta').textContent = `Could not restore this view: ${error.message}`;
  });
});

boot().catch(err => {
  $('#foot').textContent = `Could not load statistics: ${err.message}.`;
  $('#table').innerHTML = `<div class="empty">Could not load statistics. ${esc(err.message)}</div>`;
});

