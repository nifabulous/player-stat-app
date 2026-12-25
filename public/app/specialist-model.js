'use strict';

/* Pure model for the specialist workspace: the settings of each specialist, reason text, row normalisation, filters, search, sorting and column preferences. No DOM and no fetching.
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
    MISSING_STAT_HISTORY: 'Some past games are missing this stat',
    HIGH_RATE: 'High per minute rate for this stat',
    LOW_RATE: 'Low per minute rate for this stat',
    FAVORABLE_OPPONENT_MATCHUP: 'This stat runs higher against this opponent',
    TOUGH_OPPONENT_MATCHUP: 'This stat runs lower against this opponent',
    RECENT_SPIKE: 'Rate is up in the last 5 games',
    RECENT_DECLINE: 'Rate is down in the last 5 games',
  });

  const number = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
  const listOf = value => (Array.isArray(value) ? value : []);

  /* Each specialist is one entry here, and the workspace, table and loaders read everything that differs from it:
     the thresholds shown, the names of its candidate lists, where a row keeps each number, the sections its report
     supports, and whether it has an accuracy record (`scored`). */
  const SECTION_LABELS = Object.freeze({overview: 'Overview', projections: 'Projections', changes: 'Changes', market: 'Market comparison', performance: 'Performance', model: 'Model information'});
  const FILTER_LABELS = Object.freeze({all: 'All players', concern: 'Injury concerns', excluded: 'Excluded', watch: 'Watchlist'});
  const filtersOf = (ids, labels) => Object.freeze(ids.map(id => Object.freeze({id, label: labels[id] || FILTER_LABELS[id]})));
  const countOf = (value, list) => value ?? listOf(list).length;
  const questionable = result => listOf(result.projections).filter(item => item.injuryStatus === 'questionable').length;

  const statAgent = (key, label, short, noun, thresholds, defaultThreshold) => Object.freeze({
    key, label, kind: 'stat', name: `${label} Specialist`, thresholds: Object.freeze(thresholds), defaultThreshold, expectedLabel: `Exp ${short}`, volumeLabel: `${short} per 36`, hidden: ['time', 'all-thresholds', 'last5'],
    formLabel: `${label} in the last 5 games`, scored: false,
    sections: Object.freeze(['overview', 'projections', 'changes', 'model']),
    filters: filtersOf(['all', 'top', 'concern', 'excluded', 'watch'], {top: 'Shortlist'}),
    lists: Object.freeze({top: 'shortlist', excluded: 'excluded'}),
    read: Object.freeze({
      expected: item => item.expectedValue,
      volume: item => (number(item.adjustedRatePerMinute) === null ? null : number(item.adjustedRatePerMinute) * 36),
      probability: (item, threshold) => item.probabilities?.[`p${threshold}Plus`],
      last5: item => item.last5?.values,
    }),
    tiles: result => [['Games covered', result.coverage?.games], ['Players projected', countOf(result.analyzed, result.projections)], ['Shortlisted', listOf(result.shortlist).length], ['Questionable', questionable(result)], ['Excluded (out)', listOf(result.excluded).length]],
    about: result => `Built from each player's own ${noun} per minute, moved toward the league average when there is little history, then adjusted for the opponent and for the minutes the team has to share.`
      + `${number(result.shortlistThreshold) === null ? '' : ` The shortlist holds players with at least a ${Math.round(number(result.shortlistMinProb) * 100)}% chance of ${result.shortlistThreshold}+.`} Research only, no bookmaker odds.`,
    reading: `A threshold such as ${defaultThreshold}+ means at least ${defaultThreshold} ${noun}. Each probability is the model's own estimate and has not been checked against results, so do not rely on it.`,
  });

  const AGENTS = Object.freeze({
    'three-pm': Object.freeze({
      key: 'three-pm', label: '3PM', name: '3PM Specialist', thresholds: Object.freeze([1, 2, 3, 4]), defaultThreshold: 2, expectedLabel: 'Exp 3PM', volumeLabel: 'Proj 3PA', hidden: ['time', 'rate', 'all-thresholds', 'last5', 'l5rate'],
      formLabel: 'Last 5 games', scored: true, shooting: true,
      sections: Object.freeze(['overview', 'projections', 'changes', 'market', 'performance', 'model']),
      filters: filtersOf(['all', 'top', 'concern', 'excluded', 'hot', 'watch'], {top: 'Top shooters', hot: 'Hot streaks'}),
      lists: Object.freeze({top: 'overCandidates', hot: 'avoidHotStreaks', excluded: 'injuryExcluded'}),
      read: Object.freeze({expected: item => item.expectedTpm, volume: item => item.expectedTpa, probability: (item, threshold) => item[`p${threshold}Plus`], last5: item => item.l5TpmGames}),
      tiles: result => [['Games covered', result.gamesCount], ['Players projected', countOf(result.analyzed, result.projections)], ['Top shooters', countOf(result.overCandidatesCount, result.overCandidates)], ['Hot-streak warnings', countOf(result.avoidHotStreaksCount, result.avoidHotStreaks)], ['Injury excluded', countOf(result.injuryExcludedCount, result.injuryExcluded)]],
      about: () => 'A forecast without odds, using two-stage Beta-Binomial and Negative Binomial maths. It separates three-point attempt volume from short-term shooting luck. Player teams come from each player\'s most recent finalized NBA game before the run cutoff.',
      reading: 'A threshold such as 3+ means at least three made threes. Each probability is the model\'s own estimate, so read it beside the Performance section before relying on it.',
    }),
    points: statAgent('points', 'Points', 'PTS', 'points', [10, 15, 20, 25, 30, 35], 20),
    rebounds: statAgent('rebounds', 'Rebounds', 'REB', 'rebounds', [4, 6, 8, 10, 12, 14], 8),
    assists: statAgent('assists', 'Assists', 'AST', 'assists', [2, 4, 6, 8, 10, 12], 6),
    steals: statAgent('steals', 'Steals', 'STL', 'steals', [1, 2, 3, 4], 2),
    blocks: statAgent('blocks', 'Blocks', 'BLK', 'blocks', [1, 2, 3, 4], 2),
    turnovers: statAgent('turnovers', 'Turnovers', 'TOV', 'turnovers', [1, 2, 3, 4, 5, 6], 3),
    pf: Object.freeze({
      key: 'pf', label: 'Personal Fouls', name: 'Personal Fouls Specialist', thresholds: Object.freeze([1, 2, 3, 4, 5, 6]), defaultThreshold: 4, expectedLabel: 'Exp PF', volumeLabel: 'PF per 36', hidden: ['time', 'all-thresholds', 'last5'],
      formLabel: 'Fouls in the last 5 games', scored: true,
      sections: Object.freeze(['overview', 'projections', 'changes', 'performance', 'model']),
      filters: filtersOf(['all', 'top', 'low', 'concern', 'excluded', 'watch'], {top: 'High foul signals', low: 'Low foul signals'}),
      lists: Object.freeze({top: 'highFoulCandidates', low: 'lowFoulCandidates', excluded: 'injuryExcluded'}),
      read: Object.freeze({expected: item => item.expectedPersonalFouls, volume: item => item.foulsPer36, probability: (item, threshold) => item.probabilities?.[`p${threshold}Plus`], last5: item => item.lastFiveFouls}),
      tiles: result => [['Games covered', result.gamesCount], ['Players projected', countOf(result.analyzed, result.projections)], ['High-foul signals', countOf(result.highFoulCandidatesCount, result.highFoulCandidates)], ['Questionable', result.questionableCount ?? questionable(result)], ['Excluded (out)', countOf(result.injuryExcludedCount, result.injuryExcluded)]],
      about: result => `Strict pre-cutoff history with minutes reconciliation, an opponent foul-drawing adjustment, a bounded six-foul distribution and descriptive signals. Minutes and fouls are conditional on playing, and questionable players are flagged.${result.coverage?.historyRows ? ` PF history coverage: ${result.coverage.foulRows || 0} of ${result.coverage.historyRows} played rows.` : ''} Research only, no bookmaker odds.`,
      reading: 'A threshold such as 4+ means at least four personal fouls. Minutes and fouls are conditional on playing, so check the availability next to each name.',
    }),
  });

  const DENSITIES = ['comfortable', 'compact'];
  const COLUMN_IDS = ['player', 'opponent', 'time', 'minutes', 'volume', 'rate', 'l5rate', 'expected', 'threshold', 'all-thresholds', 'last5'];

  const pct = value => (number(value) === null ? 'n/a' : `${(number(value) * 100).toFixed(1)}%`);
  const num = (value, digits = 2) => (number(value) === null ? 'n/a' : number(value).toFixed(digits));

  function humanize(code) {
    const text = String(code || '').toLowerCase().replaceAll('_', ' ').trim();
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'n/a';
  }
  const reasonText = code => REASON_TEXT[code] || humanize(code);

  const STATUS_BADGES = {out: {label: 'Out', tone: 'bad'}, questionable: {label: 'Questionable', tone: 'caution'}, doubtful: {label: 'Doubtful', tone: 'caution'}, 'day-to-day': {label: 'Day to day', tone: 'caution'}, unknown: {label: 'Status n/a', tone: 'caution'}};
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
  const keySet = list => new Set(listOf(list).map(keyOf));

  // Projections are the main list. Entries that appear only in a side list (candidates, warnings, exclusions) are merged in by
  // player and game, so a filter can never lose a player the old stacked tables would have shown.
  function sourceRows(agentKey, result) {
    const merged = new Map(listOf(result.projections).map(item => [keyOf(item), item]));
    for (const item of Object.values(AGENTS[agentKey].lists).flatMap(name => listOf(result[name]))) if (!merged.has(keyOf(item))) merged.set(keyOf(item), item);
    return [...merged.values()];
  }

  const probsOf = (agent, item) => Object.fromEntries(agent.thresholds.map(threshold => [threshold, number(agent.read.probability(item, threshold))]));

  // `watched` holds the ids of the players the user follows.
  function normalizeRows(agentKey, result = {}, watched = new Set()) {
    const agent = AGENTS[agentKey];
    if (!agent) throw new Error(`unknown specialist: ${agentKey}`);
    const [top, hot, low, excluded] = ['top', 'hot', 'low', 'excluded'].map(name => keySet(result[agent.lists[name]]));
    return sourceRows(agentKey, result).map(item => {
      const key = keyOf(item);
      // The normalised status wins; the provider's reported status stands in when it is missing.
      const status = item.injuryStatus || (item.injuryReport?.reportedStatus ? String(item.injuryReport.reportedStatus).toLowerCase() : null);
      const codes = Array.isArray(item.reasonCodes) ? item.reasonCodes : [];
      const report = item.injuryReport || null;
      const isOut = status === 'out' || codes.includes('INJURY_OUT');
      return {
        key, gameId: item.gameId || null, playerId: item.playerId, playerName: item.playerName || item.playerId, position: item.position || null,
        teamName: item.teamName || null, opponentName: item.opponentName || null, matchup: item.matchup || null, scheduledAt: item.scheduledAt || null,
        minutes: number(item.expectedMinutes),
        volume: number(agent.read.volume(item)),
        rate: agent.shooting ? number(item.expectedTpp) : null,
        expected: number(agent.read.expected(item)),
        probs: probsOf(agent, item),
        status,
        report: report ? {status: report.reportedStatus || null, comment: report.shortComment || null, source: report.source || null, observedAt: report.observedAt || null} : null,
        reasonCodes: codes,
        reasons: codes.map(code => ({code, text: reasonText(code)})),
        last5: listOf(agent.read.last5(item)),
        l5: {attempts: number(item.l5Tpa), made: number(item.l5Tpm), rate: number(item.l5Tpp)},
        beneficiaryOf: Array.isArray(item.beneficiaryOf) ? item.beneficiaryOf : [],
        diagnostics: {games: number(item.games), conditionalMinutes: number(item.conditionalMinutes), recentAppearanceRate: number(item.recentAppearanceRate), participationProb: number(item.participationProb), rotationRole: item.rotationRole || null, opponentFactor: number(item.opponentFactor)},
        flags: {top: top.has(key), hot: hot.has(key), low: low.has(key), excluded: isOut || excluded.has(key), concern: Boolean(status) && status !== 'available' && !isOut, watch: watched.has(item.playerId)},
      };
    });
  }

  const filtersFor = agentKey => AGENTS[agentKey].filters;
  const sectionsFor = agentKey => AGENTS[agentKey].sections.map(id => ({id, label: SECTION_LABELS[id]}));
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

  const THRESHOLD_SORT = /^p(\d{1,2})$/;

  function sortValue(row, sort) {
    if (sort === 'player') return String(row.playerName || '').toLowerCase();
    if (sort === 'opponent') return String(row.opponentName || '').toLowerCase();
    if (sort === 'time') return Date.parse(row.scheduledAt) || null;
    if (THRESHOLD_SORT.test(sort)) return row.probs[Number(sort.slice(1))] ?? null;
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
    const threshold = THRESHOLD_SORT.exec(raw.sort || '');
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
    if (show('rate') && agent.shooting) columns.push({id: 'rate', label: 'Shrunk 3P%', sortKey: 'rate', numeric: true});
    if (show('l5rate') && agent.shooting) columns.push({id: 'l5rate', label: 'Last 5 3P%', sortKey: 'l5rate', numeric: true});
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

  // The six stat specialists answer with the run and its result in one object. The page reads the shape the other two use.
  function normalizeReport(agentKey, body) {
    if (AGENTS[agentKey].kind !== 'stat' || !body) return body;
    const {runId = null, startedAt = null, completedAt = null, agentVersion = null, ...result} = body;
    return {hasRun: Boolean(runId), status: runId ? body.status : 'never-run', runId, startedAt, completedAt, agentVersion, result};
  }

  // How current a run is. It projects games that had not started, so once every one of them has, it describes the past.
  function runFreshness(report, rows, nowMs) {
    if (!report?.completedAt) return null;
    const tipOffs = new Map(rows.filter(row => Number.isFinite(Date.parse(row.scheduledAt))).map(row => [row.gameId, Date.parse(row.scheduledAt)]));
    const started = [...tipOffs.values()].filter(tipOff => tipOff <= nowMs).length;
    return {age: ageText(report.completedAt, nowMs), games: tipOffs.size, started, past: tipOffs.size > 0 && started === tipOffs.size};
  }

  // Africa/Lagos is UTC+1 all year.
  function timeWat(iso) {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return 'n/a';
    const shifted = new Date(time + 3600000);
    return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
  }

  return {AGENTS, REASON_TEXT, THRESHOLD_SORT, sectionsFor, normalizeReport, runFreshness, timeWat, reasonText, availabilityBadge, heatStep, nickname, pct, num, normalizeRows, filtersFor, thresholdsFor, defaultHidden, filterCounts, applyView, normalizeView, viewDifferences, normalizePrefs, columnsFor, optionalColumns, ageText};
});
