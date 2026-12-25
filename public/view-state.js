'use strict';

const VIEWS = new Set(['players', 'teams', 'leaders', 'player', 'compare', 'history', 'match', 'predictions', 'health', 'insights', 'today', 'performance', 'watchlist']);
const SPORTS = new Set(['football', 'basketball']);
const PREDICTION_SORT_KEYS = new Set(['scheduledAt', 'playerName', 'matchup', 'minutes', 'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks',
  'pointsRebounds', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls', 'confidence']);
// Shared classic-script scope: keep this name distinct from index.html's PREDICTION_SECTIONS.
const PREDICTION_SECTION_IDS = new Set(['today', 'forecasts', 'accuracy', 'health', 'streaks']);
const SPECIALIST_AGENT_IDS = new Set(['three-pm', 'points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers', 'pf']);
const INSIGHTS_SECTION_IDS = new Set(['overview', 'activity', 'research', 'predictions', 'performance', 'postgame', 'strategy', 'analyst', ...SPECIALIST_AGENT_IDS]);
const TODAY_WINDOW_IDS = new Set(['yesterday', 'tonight', 'tomorrow', 'custom']);
const SPECIALIST_SECTION_IDS = new Set(['overview', 'projections', 'changes', 'market', 'performance', 'model']);
const PREDICTION_RANGE_IDS = new Set(['band50', 'middle', 'band80']);
// Performance filters. Each is written as `r` plus its name, so none collides with another view's keys.
const PERF_PATTERNS = {from: /^\d{4}-\d{2}-\d{2}$/, to: /^\d{4}-\d{2}-\d{2}$/, day: /^\d{4}-\d{2}-\d{2}$/, market: /^[A-Za-z0-9]{1,40}$/,
  side: /^(over|under)$/, provider: /^[A-Za-z0-9-]{1,40}$/, model: /^\d{1,4}$/, price: /^(not-standalone|sgm|unspecified|standalone)$/, band: /^0(\.[0-9])?$/};
// The specialist table's filter, search and sort. The workspace checks the names against its own lists.
const SPEC_PATTERNS = {filter: ['sfil', /^[a-z]{1,12}$/], query: ['sq', /^[^]{1,200}$/], sort: ['ssort', /^[a-z0-9]{1,12}$/], dir: ['sdir', /^(asc|desc)$/]};
const PERF_DATE_KEYS = new Set(['from', 'to', 'day']);
const PREDICTION_STREAK_SCOPES = new Set(['player', 'team']);
const PREDICTION_STREAK_METRICS = new Set(['points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls']);
const PREDICTION_STREAK_MODES = new Set(['perfect', 'strong', 'all']);
const PREDICTION_STREAK_BASES = new Set(['relative', 'canonical']);
const HISTORY_DEFAULT_METRIC = {football: 'g', basketball: 'mpg'};
const MANAGED_KEYS = [
  'sport', 'view', 'dataset', 'competition', 'season', 'player', 'game',
  'fmd', 'q', 'pos', 'pt', 'mm', 'vs', 'grp', 'sort', 'dir',
  'tgrp', 'tteam', 'tsort', 'tdir', 'lstat', 'lbasis', 'lrookie', 'lvs',
  'hq', 'hmetric', 'hids', 'fmq', 'fmdate', 'bmq', 'bmdate',
  'twin', 'tdate', 'ssec', 'sfil', 'sq', 'ssort', 'sdir', 'drawer', 'rfrom', 'rto', 'rday', 'rmarket', 'rside', 'rprovider', 'rmodel', 'rprice', 'rband', 'pq', 'fixture', 'team', 'date', 'sdate', 'status', 'pmin', 'psort', 'pdir', 'psec', 'isec', 'rng', 'stscope', 'stmetric', 'stmode',
];

// A date that matches YYYY-MM-DD but does not exist (2026-02-31, month 13) is rejected rather than kept in state.
function validCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function safeId(value) {
  const text = String(value ?? '');
  return /^[A-Za-z0-9._:-]{1,200}$/.test(text) ? text : null;
}

function validDataset(value) {
  return value === 'live' || /^history:\d+$/.test(String(value || '')) ? String(value) : null;
}

function parseViewState(search = '') {
  const params = new URLSearchParams(typeof search === 'string' ? search : search?.search || '');
  const result = {};
  const sport = params.get('sport');
  const view = params.get('view');
  const dataset = params.get('dataset');
  const competition = safeId(params.get('competition'));
  const season = params.get('season');
  const selected = safeId(params.get('player'));
  const gameId = safeId(params.get('game'));
  const footballDataset = params.get('fmd');
  if (SPORTS.has(sport)) result.sport = sport;
  if (VIEWS.has(view)) result.view = view;
  if (validDataset(dataset)) result.dataset = dataset;
  if (competition) result.competition = competition;
  if (/^\d{4}(?:\/\d{2})?$/.test(season || '')) result.season = season;
  if (selected) result.selected = selected;
  if (gameId) result.gameId = gameId;
  if (/^\d+$/.test(footballDataset || '')) {
    const value = Number(footballDataset);
    if (Number.isSafeInteger(value) && value > 0) result.footballDatasetId = value;
  }

  const playerFilters = {};
  const playerQ = params.get('q');
  const playerPos = params.get('pos');
  const playerTeam = params.get('pt');
  const playerMinutes = params.get('mm');
  const playerAgainst = safeId(params.get('vs'));
  const playerGroup = safeId(params.get('grp'));
  const playerSort = safeId(params.get('sort'));
  const playerDirection = params.get('dir');
  if (playerQ) playerFilters.q = playerQ.slice(0, 200);
  if (playerPos) playerFilters.pos = playerPos.slice(0, 20);
  if (playerTeam) playerFilters.team = playerTeam.slice(0, 200);
  if (/^\d+$/.test(playerMinutes || '')) {
    const value = Number(playerMinutes);
    if (Number.isSafeInteger(value) && value >= 0 && value <= 3000) playerFilters.minMinutes = value;
  }
  if (playerAgainst) playerFilters.against = playerAgainst;
  if (playerGroup) playerFilters.group = playerGroup;
  if (playerSort) playerFilters.sort = {key: playerSort, dir: playerDirection === 'desc' ? -1 : 1};
  if (Object.keys(playerFilters).length) result.playerFilters = playerFilters;

  const teamFilters = {};
  const teamGroup = safeId(params.get('tgrp'));
  const teamId = safeId(params.get('tteam'));
  const teamSort = safeId(params.get('tsort'));
  if (teamGroup) teamFilters.group = teamGroup;
  if (teamId) teamFilters.team = teamId;
  if (teamSort) teamFilters.sort = {key: teamSort, dir: params.get('tdir') === 'desc' ? -1 : 1};
  if (Object.keys(teamFilters).length) result.teamFilters = teamFilters;

  const leaderFilters = {};
  const leaderStat = safeId(params.get('lstat'));
  const leaderBasis = params.get('lbasis');
  const leaderRookie = params.get('lrookie');
  const leaderAgainst = safeId(params.get('lvs'));
  if (leaderStat) leaderFilters.stat = leaderStat;
  if (leaderBasis === 'game' || leaderBasis === 'total') leaderFilters.basis = leaderBasis;
  if (leaderRookie === 'rookies') leaderFilters.rookie = 'rookies';
  if (leaderAgainst) leaderFilters.against = leaderAgainst;
  if (Object.keys(leaderFilters).length) result.leaderFilters = leaderFilters;

  const historyFilters = {};
  const historyQ = params.get('hq');
  const historyMetric = safeId(params.get('hmetric'));
  const historyIds = (params.get('hids') || '').split(',').map(value => Number(value)).filter(value => Number.isSafeInteger(value) && value > 0).slice(0, 6);
  if (historyQ) historyFilters.q = historyQ.slice(0, 200);
  if (historyMetric) historyFilters.metric = historyMetric;
  if (historyIds.length) historyFilters.ids = historyIds;
  if (Object.keys(historyFilters).length) result.historyFilters = historyFilters;

  const footballMatchFilters = {};
  const footballQuery = params.get('fmq');
  const footballDate = params.get('fmdate');
  if (footballQuery) footballMatchFilters.query = footballQuery.slice(0, 200);
  if (/^\d{4}-\d{2}-\d{2}$/.test(footballDate || '')) footballMatchFilters.date = footballDate;
  if (Object.keys(footballMatchFilters).length) result.footballMatchFilters = footballMatchFilters;

  const basketballMatchFilters = {};
  const basketballQuery = params.get('bmq');
  const basketballDate = params.get('bmdate');
  if (basketballQuery) basketballMatchFilters.query = basketballQuery.slice(0, 200);
  if (/^\d{4}-\d{2}-\d{2}$/.test(basketballDate || '')) basketballMatchFilters.date = basketballDate;
  if (Object.keys(basketballMatchFilters).length) result.basketballMatchFilters = basketballMatchFilters;

  const predictionFilters = {};
  const q = params.get('pq');
  const fixture = safeId(params.get('fixture'));
  const team = safeId(params.get('team'));
  const date = params.get('date');
  const status = params.get('status');
  const slateDate = params.get('sdate');
  const minMinutes = params.get('pmin');
  if (q) predictionFilters.q = q.slice(0, 200);
  if (fixture) predictionFilters.fixture = fixture;
  if (team) predictionFilters.team = team;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) predictionFilters.date = date;
  if (status === 'pending' || status === 'settled') predictionFilters.status = status;
  if (/^\d+$/.test(minMinutes || '')) {
    const value = Number(minMinutes);
    if (Number.isSafeInteger(value) && value >= 0 && value <= 48) predictionFilters.minMinutes = value;
  }
  if (Object.keys(predictionFilters).length) result.predictionFilters = predictionFilters;
  if (/^\d{4}-\d{2}-\d{2}$/.test(slateDate || '')) result.predictionSlateDate = slateDate;
  const section = params.get('psec');
  if (PREDICTION_SECTION_IDS.has(section)) result.predictionSection = section;
  const range = params.get('rng');
  if (PREDICTION_RANGE_IDS.has(range)) result.predictionRangeBasis = range;
  const perfFilters = {};
  for (const [name, pattern] of Object.entries(PERF_PATTERNS)) {
    const value = params.get(`r${name}`) || '';
    if (pattern.test(value) && (!PERF_DATE_KEYS.has(name) || validCalendarDate(value))) perfFilters[name] = value;
  }
  if (Object.keys(perfFilters).length) result.perfFilters = perfFilters;
  const drawerPlayer = safeId(params.get('drawer'));
  if (drawerPlayer) result.drawerPlayer = drawerPlayer;
  const todayWindow = params.get('twin');
  const todayDate = params.get('tdate');
  if (TODAY_WINDOW_IDS.has(todayWindow)) result.todayWindow = todayWindow;
  if (validCalendarDate(todayDate)) result.todayDate = todayDate;
  const specialistSection = params.get('ssec');
  if (SPECIALIST_SECTION_IDS.has(specialistSection)) result.specialistSection = specialistSection;
  const specFilters = {};
  for (const [name, [key, pattern]] of Object.entries(SPEC_PATTERNS)) if (pattern.test(params.get(key) || '')) specFilters[name] = params.get(key);
  if (Object.keys(specFilters).length) result.specFilters = specFilters;
  const insightsSection = params.get('isec');
  if (INSIGHTS_SECTION_IDS.has(insightsSection)) result.insightsSection = insightsSection;
  const streakScope = params.get('stscope');
  const streakMetric = params.get('stmetric');
  const streakMode = params.get('stmode');
  const streakBasis = params.get('stbasis');
  const predictionStreaks = {};
  if (PREDICTION_STREAK_SCOPES.has(streakScope)) predictionStreaks.scope = streakScope;
  if (PREDICTION_STREAK_METRICS.has(streakMetric)) predictionStreaks.metric = streakMetric;
  if (PREDICTION_STREAK_MODES.has(streakMode)) predictionStreaks.mode = streakMode;
  if (PREDICTION_STREAK_BASES.has(streakBasis)) predictionStreaks.basis = streakBasis;
  if (Object.keys(predictionStreaks).length) result.predictionStreaks = predictionStreaks;

  const sortKey = params.get('psort');
  const direction = params.get('pdir');
  if (PREDICTION_SORT_KEYS.has(sortKey)) {
    result.predictionSort = {key: sortKey, dir: direction === 'desc' ? -1 : 1};
  }
  return result;
}

function setIfPresent(params, key, value) {
  if (value !== null && value !== undefined && value !== '') params.set(key, String(value));
}

function serializeViewState(state = {}, search = '') {
  const params = new URLSearchParams(typeof search === 'string' ? search : search?.search || '');
  MANAGED_KEYS.forEach(key => params.delete(key));
  if (SPORTS.has(state.sport)) setIfPresent(params, 'sport', state.sport);
  if (VIEWS.has(state.view)) setIfPresent(params, 'view', state.view);
  const dataset = typeof state.dataset === 'string' ? state.dataset : state.dataset?.[state.sport];
  if (validDataset(dataset)) setIfPresent(params, 'dataset', dataset);
  if (safeId(state.competition)) setIfPresent(params, 'competition', safeId(state.competition));
  if (/^\d{4}(?:\/\d{2})?$/.test(state.season || '')) setIfPresent(params, 'season', state.season);
  const selected = safeId(state.selected);
  if (selected) setIfPresent(params, 'player', selected);
  const gameId = state.view === 'match' ? safeId(state.match?.gameId) : null;
  if (gameId) setIfPresent(params, 'game', gameId);
  if (state.view === 'match' && state.sport === 'football' && Number.isSafeInteger(Number(state.footballDatasetId)) && Number(state.footballDatasetId) > 0) {
    setIfPresent(params, 'fmd', Number(state.footballDatasetId));
  }

  if (state.view === 'players' || state.view === 'player') {
    if (state.q) setIfPresent(params, 'q', String(state.q).slice(0, 200));
    if (state.pos && state.pos !== 'ALL') setIfPresent(params, 'pos', safeId(state.pos));
    if (state.team && state.team !== 'ALL') setIfPresent(params, 'pt', String(state.team).slice(0, 200));
    if (Number.isSafeInteger(Number(state.minMin)) && Number(state.minMin) > 0 && Number(state.minMin) <= 3000) {
      setIfPresent(params, 'mm', Number(state.minMin));
    }
    if (state.vs && state.vs !== 'ALL') setIfPresent(params, 'vs', safeId(state.vs));
    if (state.grp && state.grp !== 'overview') setIfPresent(params, 'grp', safeId(state.grp));
    if (state.sort?.key && safeId(state.sort.key) && state.sort.key !== (state.sport === 'football' ? 'g' : 'ppg')) {
      setIfPresent(params, 'sort', safeId(state.sort.key));
      setIfPresent(params, 'dir', state.sort.dir === -1 ? 'desc' : 'asc');
    }
  }
  if (state.view === 'teams') {
    if (state.tgrp && state.tgrp !== 'overview') setIfPresent(params, 'tgrp', safeId(state.tgrp));
    if (safeId(state.teamSel)) setIfPresent(params, 'tteam', safeId(state.teamSel));
    if (state.tsort?.key && safeId(state.tsort.key) && state.tsort.key !== (state.sport === 'football' ? 't_g' : 't_ppg')) {
      setIfPresent(params, 'tsort', safeId(state.tsort.key));
      setIfPresent(params, 'tdir', state.tsort.dir === -1 ? 'desc' : 'asc');
    }
  }
  if (state.view === 'leaders') {
    if (safeId(state.lstat) && state.lstat !== (state.sport === 'football' ? 'g' : 'pts')) setIfPresent(params, 'lstat', safeId(state.lstat));
    if (state.lbasis === 'total') setIfPresent(params, 'lbasis', state.lbasis);
    if (state.sport === 'basketball' && state.lrookie === 'rookies') setIfPresent(params, 'lrookie', state.lrookie);
    if (state.vs && state.vs !== 'ALL') setIfPresent(params, 'lvs', safeId(state.vs));
  }
  if (state.view === 'history') {
    if (state.historyQ) setIfPresent(params, 'hq', String(state.historyQ).slice(0, 200));
    if (safeId(state.historyMetric) && state.historyMetric !== HISTORY_DEFAULT_METRIC[state.sport]) setIfPresent(params, 'hmetric', safeId(state.historyMetric));
    const ids = Array.isArray(state.historySelected?.[state.sport]) ? state.historySelected[state.sport].filter(value => Number.isSafeInteger(Number(value)) && Number(value) > 0).slice(0, 6) : [];
    if (ids.length) setIfPresent(params, 'hids', ids.join(','));
  }
  if (state.view === 'match' && state.sport === 'football') {
    if (state.footballQuery) setIfPresent(params, 'fmq', String(state.footballQuery).slice(0, 200));
    if (/^\d{4}-\d{2}-\d{2}$/.test(state.footballDate || '')) setIfPresent(params, 'fmdate', state.footballDate);
  }
  if (state.view === 'match' && state.sport === 'basketball') {
    if (state.basketballQuery) setIfPresent(params, 'bmq', String(state.basketballQuery).slice(0, 200));
    if (/^\d{4}-\d{2}-\d{2}$/.test(state.basketballDate || '')) setIfPresent(params, 'bmdate', state.basketballDate);
  }

  if (state.view === 'predictions' && state.predictionFilters) {
    const filters = state.predictionFilters;
    if (filters.q) setIfPresent(params, 'pq', String(filters.q).slice(0, 200));
    if (filters.fixture && filters.fixture !== 'ALL') setIfPresent(params, 'fixture', safeId(filters.fixture));
    if (filters.team && filters.team !== 'ALL') setIfPresent(params, 'team', safeId(filters.team));
    if (/^\d{4}-\d{2}-\d{2}$/.test(filters.date || '') && filters.date !== 'ALL') setIfPresent(params, 'date', filters.date);
    if (/^\d{4}-\d{2}-\d{2}$/.test(state.predictionSlateDate || '')) setIfPresent(params, 'sdate', state.predictionSlateDate);
    if (filters.status === 'pending' || filters.status === 'settled') setIfPresent(params, 'status', filters.status);
    if (Number.isSafeInteger(Number(filters.minMinutes)) && Number(filters.minMinutes) > 0 && Number(filters.minMinutes) <= 48) {
      setIfPresent(params, 'pmin', Number(filters.minMinutes));
    }
    const sort = state.predictionSort;
    if (sort && PREDICTION_SORT_KEYS.has(sort.key) && sort.key !== 'scheduledAt') {
      setIfPresent(params, 'psort', sort.key);
      setIfPresent(params, 'pdir', sort.dir === -1 ? 'desc' : 'asc');
    }
  }
  if (state.view === 'predictions' && state.predictionStreaks) {
    const streaks = state.predictionStreaks;
    if (PREDICTION_STREAK_SCOPES.has(streaks.scope) && streaks.scope !== 'player') setIfPresent(params, 'stscope', streaks.scope);
    if (PREDICTION_STREAK_METRICS.has(streaks.metric) && streaks.metric !== 'points') setIfPresent(params, 'stmetric', streaks.metric);
    if (PREDICTION_STREAK_MODES.has(streaks.mode) && streaks.mode !== 'strong') setIfPresent(params, 'stmode', streaks.mode);
    if (PREDICTION_STREAK_BASES.has(streaks.basis) && streaks.basis !== 'relative') setIfPresent(params, 'stbasis', streaks.basis);
  }
  // The default section is left out of the URL, so the plain predictions link stays short.
  if (state.view === 'predictions' && PREDICTION_SECTION_IDS.has(state.predictionSection) && state.predictionSection !== 'today') {
    setIfPresent(params, 'psec', state.predictionSection);
  }
  // The 50% range is the default, so it stays out of the URL.
  if (state.view === 'predictions' && PREDICTION_RANGE_IDS.has(state.predictionRangeBasis) && state.predictionRangeBasis !== 'band50') {
    setIfPresent(params, 'rng', state.predictionRangeBasis);
  }
  if (state.view === 'performance') {
    for (const [name, pattern] of Object.entries(PERF_PATTERNS)) {
      const value = String(state.perfFilters?.[name] ?? '');
      if (pattern.test(value)) setIfPresent(params, `r${name}`, value);
    }
  }
  // The player drawer is a panel over any view, so its id is written whatever the view.
  if (safeId(state.drawerPlayer)) setIfPresent(params, 'drawer', safeId(state.drawerPlayer));
  // The Today window is only written for the Today view. The default window (today) stays out of the URL.
  if (state.view === 'today' && TODAY_WINDOW_IDS.has(state.todayWindow)) {
    setIfPresent(params, 'twin', state.todayWindow);
    if (state.todayWindow === 'custom' && validCalendarDate(state.todayDate)) setIfPresent(params, 'tdate', state.todayDate);
  }
  // The workspace section is written only for the specialists. Projections is the default and stays out of the URL.
  if (state.view === 'insights' && SPECIALIST_AGENT_IDS.has(state.insightsSection) && SPECIALIST_SECTION_IDS.has(state.specialistSection) && state.specialistSection !== 'projections') {
    setIfPresent(params, 'ssec', state.specialistSection);
  }
  if (state.view === 'insights' && SPECIALIST_AGENT_IDS.has(state.insightsSection) && (state.specialistSection || 'projections') === 'projections') {
    for (const [name, [key, pattern]] of Object.entries(SPEC_PATTERNS)) {
      const value = String(state.specFilters?.[name] ?? '').slice(0, 200);
      if (pattern.test(value)) setIfPresent(params, key, value);
    }
  }
  if (state.view === 'insights' && INSIGHTS_SECTION_IDS.has(state.insightsSection) && state.insightsSection !== 'overview') {
    setIfPresent(params, 'isec', state.insightsSection);
  }
  return params.toString();
}

function buildViewUrl({pathname = '/', search = '', hash = ''} = {}, state = {}) {
  const query = serializeViewState(state, search);
  return `${pathname || '/'}${query ? `?${query}` : ''}${hash || ''}`;
}

const api = {buildViewUrl, parseViewState, serializeViewState};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else if (typeof window !== 'undefined') window.PlayerStatViewState = api;
