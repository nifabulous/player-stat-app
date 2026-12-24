'use strict';

/* Pure model for the specialist workspace: reason text, row normalisation for the 3PM and Personal Fouls
   specialists, filters, search, sorting and column preferences. No DOM and no fetching.
   Plan: docs/superpowers/plans/2026-12-20-ui-04-specialists.md */
(function exposeSpecialistModel(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLSpecialistModel = api;
})(typeof window === 'object' ? window : null, function factory() {
  const REASON_TEXT = Object.freeze({
    OPPONENT_3PA_ALLOWANCE: 'Opponent allows more three-point attempts',
    INJURY_QUESTIONABLE: 'Questionable for this game',
    INJURY_OUT: 'Ruled out for this game',
    TEAMMATE_OUT_CONTEXT: 'A teammate is out, which can change this role',
    TEAMMATE_ABSENCE_MEASURED: 'Measurable change when a teammate is absent',
    BUY_LOW_COLD_STREAK: 'Recent shooting below historical average',
    HOT_STREAK_REGRESSION_RISK: 'Recent shooting above average, likely to cool',
    VOLUME_SURGE: 'Recent shooting attempts have increased',
    LOW_VOLUME: 'Few three-point attempts expected',
    LOW_SAMPLE_SIZE: 'Limited playing history',
    MINUTES_INCREASE: 'Minutes expected to rise',
    MINUTES_REDUCTION: 'Minutes expected to fall',
    DEFENSIVE_ROLE_CHANGE: 'Defensive role has changed',
    FOUL_TROUBLE_RISK: 'At risk of early foul trouble',
    HIGH_CONTACT_MATCHUP: 'High contact matchup',
    HIGH_FOUL_DRAW_OPPONENT: 'Opponent draws many fouls',
    LOW_FOUL_DRAW_OPPONENT: 'Opponent draws few fouls',
    HIGH_FOUL_RATE: 'Commits fouls at a high rate',
    LOW_FOUL_RATE: 'Commits fouls at a low rate',
    MISSING_PF_HISTORY: 'No foul history on record',
    RECENT_FOUL_DECLINE: 'Fouling less in recent games',
    RECENT_FOUL_SPIKE: 'Fouling more in recent games',
  });

  const AGENTS = Object.freeze({
    'three-pm': Object.freeze({
      key: 'three-pm', label: '3PM', thresholds: Object.freeze([1, 2, 3, 4]), defaultThreshold: 2, expectedLabel: 'Exp 3PM', volumeLabel: 'Proj 3PA', hidden: ['time', 'rate', 'all-thresholds', 'last5', 'l5rate'],
      filters: Object.freeze([{id: 'all', label: 'All players'}, {id: 'top', label: 'Top shooters'}, {id: 'concern', label: 'Injury concerns'}, {id: 'excluded', label: 'Excluded'}, {id: 'hot', label: 'Hot streaks'}, {id: 'watch', label: 'Watchlist'}]),
    }),
    pf: Object.freeze({
      key: 'pf', label: 'Personal Fouls', thresholds: Object.freeze([1, 2, 3, 4, 5, 6]), defaultThreshold: 4, expectedLabel: 'Exp PF', volumeLabel: 'PF per 36', hidden: ['time', 'all-thresholds', 'last5'],
      filters: Object.freeze([{id: 'all', label: 'All players'}, {id: 'top', label: 'High foul signals'}, {id: 'low', label: 'Low foul signals'}, {id: 'concern', label: 'Injury concerns'}, {id: 'excluded', label: 'Excluded'}, {id: 'watch', label: 'Watchlist'}]),
    }),
  });

  const DENSITIES = ['comfortable', 'compact'];
  const COLUMN_IDS = ['player', 'opponent', 'time', 'minutes', 'volume', 'rate', 'l5rate', 'expected', 'threshold', 'all-thresholds', 'last5'];

  const number = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
  const pct = value => (number(value) === null ? 'n/a' : `${(number(value) * 100).toFixed(1)}%`);
  const num = (value, digits = 2) => (number(value) === null ? 'n/a' : number(value).toFixed(digits));

  function humanize(code) {
    const text = String(code || '').toLowerCase().replaceAll('_', ' ').trim();
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'n/a';
  }
  const reasonText = code => REASON_TEXT[code] || humanize(code);

  const STATUS_BADGES = {out: {label: 'Out', tone: 'bad'}, questionable: {label: 'Questionable', tone: 'caution'}, doubtful: {label: 'Doubtful', tone: 'caution'}, 'day-to-day': {label: 'Day to day', tone: 'caution'}};
  function availabilityBadge(status) {
    if (!status || status === 'available') return null;
    return STATUS_BADGES[status] || {label: humanize(status), tone: 'caution'};
  }

  const heatStep = value => (number(value) === null ? -1 : Math.max(0, Math.min(5, Math.floor(number(value) * 6))));

  function nickname(teamName) {
    const words = String(teamName || '').trim().split(/\s+/).filter(Boolean);
    return words.length ? words[words.length - 1] : 'n/a';
  }

  const keyOf = item => `${item?.gameId || ''}:${item?.playerId || ''}`;
  const keySet = list => new Set((Array.isArray(list) ? list : []).map(keyOf));

  // Projections are the main list. Entries that appear only in a side list (candidates, warnings, exclusions) are merged in by
  // player and game, so a filter can never lose a player the old stacked tables would have shown.
  function sourceRows(agentKey, result) {
    const lists = agentKey === 'pf' ? [result.highFoulCandidates, result.lowFoulCandidates, result.injuryExcluded] : [result.overCandidates, result.avoidHotStreaks, result.injuryExcluded];
    const merged = new Map((Array.isArray(result.projections) ? result.projections : []).map(item => [keyOf(item), item]));
    for (const item of lists.flatMap(list => (Array.isArray(list) ? list : []))) if (!merged.has(keyOf(item))) merged.set(keyOf(item), item);
    return [...merged.values()];
  }

  function probsOf(agentKey, item) {
    const out = {};
    for (const threshold of AGENTS[agentKey].thresholds) {
      const value = agentKey === 'pf' ? item.probabilities?.[`p${threshold}Plus`] : item[`p${threshold}Plus`];
      out[threshold] = number(value);
    }
    return out;
  }

  // `watched` holds the ids of the players the user follows.
  function normalizeRows(agentKey, result = {}, watched = new Set()) {
    const agent = AGENTS[agentKey];
    if (!agent) throw new Error(`unknown specialist: ${agentKey}`);
    const top = keySet(agentKey === 'pf' ? result.highFoulCandidates : result.overCandidates);
    const hot = keySet(result.avoidHotStreaks);
    const low = keySet(result.lowFoulCandidates);
    const excluded = keySet(result.injuryExcluded);
    return sourceRows(agentKey, result).map(item => {
      const key = keyOf(item);
      // The normalised status wins; the provider's reported status stands in when it is missing.
      const status = item.injuryStatus || (item.injuryReport?.reportedStatus ? String(item.injuryReport.reportedStatus).toLowerCase() : null);
      const codes = Array.isArray(item.reasonCodes) ? item.reasonCodes : [];
      const report = item.injuryReport || null;
      const isOut = status === 'out' || codes.includes('INJURY_OUT');
      return {
        key, playerId: item.playerId, playerName: item.playerName || item.playerId, position: item.position || null,
        teamName: item.teamName || null, opponentName: item.opponentName || null, matchup: item.matchup || null, scheduledAt: item.scheduledAt || null,
        minutes: number(item.expectedMinutes),
        volume: number(agentKey === 'pf' ? item.foulsPer36 : item.expectedTpa),
        rate: agentKey === 'pf' ? null : number(item.expectedTpp),
        expected: number(agentKey === 'pf' ? item.expectedPersonalFouls : item.expectedTpm),
        probs: probsOf(agentKey, item),
        status,
        report: report ? {status: report.reportedStatus || null, comment: report.shortComment || null, source: report.source || null, observedAt: report.observedAt || null} : null,
        reasonCodes: codes,
        reasons: codes.map(code => ({code, text: reasonText(code)})),
        last5: Array.isArray(item.l5TpmGames) ? item.l5TpmGames : (Array.isArray(item.lastFiveFouls) ? item.lastFiveFouls : []),
        l5: {attempts: number(item.l5Tpa), made: number(item.l5Tpm), rate: number(item.l5Tpp)},
        beneficiaryOf: Array.isArray(item.beneficiaryOf) ? item.beneficiaryOf : [],
        diagnostics: {games: number(item.games), conditionalMinutes: number(item.conditionalMinutes), recentAppearanceRate: number(item.recentAppearanceRate), participationProb: number(item.participationProb), rotationRole: item.rotationRole || null, opponentFactor: number(item.opponentFactor)},
        flags: {top: top.has(key), hot: hot.has(key), low: low.has(key), excluded: isOut || excluded.has(key), concern: Boolean(status) && status !== 'available' && !isOut, watch: watched.has(item.playerId)},
      };
    });
  }

  const filtersFor = agentKey => AGENTS[agentKey].filters;
  const thresholdsFor = agentKey => AGENTS[agentKey].thresholds;
  const defaultHidden = agentKey => [...AGENTS[agentKey].hidden];

  function filterCounts(agentKey, rows) {
    return Object.fromEntries(filtersFor(agentKey).map(filter => [filter.id, filter.id === 'all' ? rows.length : rows.filter(row => row.flags[filter.id]).length]));
  }

  function haystack(row) {
    const badge = availabilityBadge(row.status);
    return [row.playerName, row.playerId, row.teamName, row.opponentName, row.matchup, badge?.label, row.report?.comment, row.report?.status,
      ...row.reasons.map(reason => reason.text), ...row.reasonCodes.map(code => code.replaceAll('_', ' ')), ...row.beneficiaryOf]
      .filter(Boolean).join(' ').toLowerCase();
  }

  function sortValue(row, sort) {
    if (sort === 'player') return String(row.playerName || '').toLowerCase();
    if (sort === 'opponent') return String(row.opponentName || '').toLowerCase();
    if (sort === 'time') return Date.parse(row.scheduledAt) || null;
    if (/^p\d$/.test(sort)) return row.probs[Number(sort.slice(1))] ?? null;
    if (sort === 'l5rate') return row.l5.rate;
    return number(row[sort]);
  }

  function applyView(rows, {filter = 'all', query = '', sort = 'expected', dir = 'desc'} = {}) {
    const needle = String(query || '').trim().toLowerCase();
    const filtered = rows.filter(row => (filter === 'all' || !Object.prototype.hasOwnProperty.call(row.flags, filter) || row.flags[filter]) && (!needle || haystack(row).includes(needle)));
    const direction = dir === 'asc' ? 1 : -1;
    return filtered.slice().sort((a, b) => {
      const x = sortValue(a, sort);
      const y = sortValue(b, sort);
      const xMissing = x === null || x === undefined;
      const yMissing = y === null || y === undefined;
      if (xMissing !== yMissing) return xMissing ? 1 : -1;
      if (!xMissing && x !== y) return (x > y ? 1 : -1) * direction;
      return String(a.playerName).localeCompare(String(b.playerName));
    });
  }

  const SORT_KEYS = ['player', 'opponent', 'time', 'minutes', 'volume', 'rate', 'l5rate', 'expected'];
  const DEFAULT_VIEW = Object.freeze({filter: 'all', query: '', sort: 'expected', dir: 'desc'});

  // The filter, search and sort as the URL holds them: names this specialist does not have fall back to the default.
  function normalizeView(agentKey, raw = {}) {
    const agent = AGENTS[agentKey];
    const threshold = /^p(\d)$/.exec(raw.sort || '');
    const sortable = SORT_KEYS.includes(raw.sort) || (threshold && agent.thresholds.includes(Number(threshold[1])));
    return {
      filter: agent.filters.some(filter => filter.id === raw.filter) ? raw.filter : DEFAULT_VIEW.filter,
      query: String(raw.query || '').slice(0, 200),
      sort: sortable ? raw.sort : DEFAULT_VIEW.sort,
      dir: raw.dir === 'asc' ? 'asc' : 'desc',
    };
  }

  // Only what differs from the default is written, so the plain link stays short.
  const viewDifferences = view => Object.fromEntries(Object.keys(DEFAULT_VIEW).filter(key => view[key] !== DEFAULT_VIEW[key]).map(key => [key, view[key]]));

  function normalizePrefs(agentKey, raw) {
    const agent = AGENTS[agentKey];
    const source = raw && typeof raw === 'object' ? raw : {};
    const hidden = Array.isArray(source.hidden) ? [...new Set(source.hidden.filter(id => COLUMN_IDS.includes(id) && id !== 'player'))] : defaultHidden(agentKey);
    return {
      density: DENSITIES.includes(source.density) ? source.density : 'comfortable',
      threshold: agent.thresholds.includes(source.threshold) ? source.threshold : agent.defaultThreshold,
      hidden,
    };
  }

  function columnsFor(agentKey, prefs) {
    const agent = AGENTS[agentKey];
    const hidden = new Set(prefs.hidden);
    const show = id => !hidden.has(id);
    const columns = [{id: 'player', label: 'Player', sortKey: 'player', numeric: false, pinned: true}];
    if (show('opponent')) columns.push({id: 'opponent', label: 'Opponent', sortKey: 'opponent', numeric: false});
    if (show('time')) columns.push({id: 'time', label: 'Tip-off', sortKey: 'time', numeric: true});
    if (show('minutes')) columns.push({id: 'minutes', label: 'Min', sortKey: 'minutes', numeric: true});
    if (show('volume')) columns.push({id: 'volume', label: agent.volumeLabel, sortKey: 'volume', numeric: true});
    if (show('rate') && agentKey !== 'pf') columns.push({id: 'rate', label: 'Shrunk 3P%', sortKey: 'rate', numeric: true});
    if (show('l5rate') && agentKey !== 'pf') columns.push({id: 'l5rate', label: 'Last 5 3P%', sortKey: 'l5rate', numeric: true});
    if (show('expected')) columns.push({id: 'expected', label: agent.expectedLabel, sortKey: 'expected', numeric: true});
    if (show('all-thresholds')) for (const threshold of agent.thresholds) columns.push({id: `p${threshold}`, label: `${threshold}+`, sortKey: `p${threshold}`, numeric: true, probability: threshold});
    else if (show('threshold')) columns.push({id: 'threshold', label: `${prefs.threshold}+`, sortKey: `p${prefs.threshold}`, numeric: true, probability: prefs.threshold});
    if (show('last5')) columns.push({id: 'last5', label: 'Last 5 games', sortKey: null, numeric: false});
    return columns;
  }

  const OPTIONAL_COLUMNS = Object.freeze([
    {id: 'opponent', label: 'Opponent'}, {id: 'time', label: 'Tip-off'}, {id: 'minutes', label: 'Minutes'}, {id: 'volume', label: 'Volume'},
    {id: 'rate', label: 'Shrunk 3P%', agents: ['three-pm']}, {id: 'l5rate', label: 'Last 5 3P%', agents: ['three-pm']}, {id: 'expected', label: 'Expected'}, {id: 'threshold', label: 'Selected threshold'},
    {id: 'all-thresholds', label: 'All thresholds'}, {id: 'last5', label: 'Last 5 games'},
  ]);
  const optionalColumns = agentKey => OPTIONAL_COLUMNS.filter(column => !column.agents || column.agents.includes(agentKey));

  function ageText(iso, nowMs) {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return 'n/a';
    const minutes = Math.max(0, Math.floor((nowMs - time) / 60000));
    return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
  }

  // Africa/Lagos is UTC+1 all year.
  function timeWat(iso) {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return 'n/a';
    const shifted = new Date(time + 3600000);
    return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
  }

  return {AGENTS, REASON_TEXT, timeWat, reasonText, availabilityBadge, heatStep, nickname, pct, num, normalizeRows, filtersFor, thresholdsFor, defaultHidden, filterCounts, applyView, normalizeView, viewDifferences, normalizePrefs, columnsFor, optionalColumns, ageText};
});
