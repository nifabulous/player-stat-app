'use strict';

// Live football player prop projection and sportsbook quote evaluator.
// Combines point-in-time `football_player_lines`, confirmed lineups, availability snapshots,
// and latest pre-cutoff `football_market_quotes` (`entity_type = 'player'`).

const {normalizeText, significantTokens, teamKey, competitionId} = require('./football-normalize');
const {getConfirmedFootballLineup, normalizedStatus, chanceOfPlaying} = require('./football-availability');
const {poissonProbabilityAtLeast, negativeBinomialProbabilityAtLeast, round, clamp} = require('./prediction-core');

// A rate function returns null when the provider did not report the stat for that appearance. Null is
// "unknown", never zero: such rows contribute neither events nor minutes of exposure.
const reported = value => value === null || value === undefined ? null : Number(value);
const sumReported = (...values) => values.some(v => reported(v) === null) ? null : values.reduce((s, v) => s + Number(v), 0);
const blendWithExpected = (observed, expected) => {
  const empirical = reported(observed);
  if (empirical === null) return null;
  return reported(expected) === null ? empirical : 0.6 * empirical + 0.4 * Number(expected);
};

const PROP_MARKET_SPECS = Object.freeze({
  player_goals: {
    distribution: 'poisson', priorPer90: 0.14, priorMinutes: 360,
    rate: row => blendWithExpected(row.goals, row.xg),
  },
  player_assists: {
    distribution: 'poisson', priorPer90: 0.11, priorMinutes: 360,
    rate: row => blendWithExpected(row.assists, row.xa),
  },
  player_score_or_assist: {
    distribution: 'poisson', priorPer90: 0.24, priorMinutes: 360,
    rate: row => blendWithExpected(sumReported(row.goals, row.assists), sumReported(row.xg, row.xa)),
  },
  player_shots: {distribution: 'negbin', priorPer90: 1.4, priorMinutes: 270, rate: row => reported(row.shots)},
  player_shots_on_goal: {distribution: 'negbin', priorPer90: 0.48, priorMinutes: 270, rate: row => reported(row.shots_on_target)},
  // Both card columns must be reported. The Flashscore feed lists every card type with an explicit "0" for each
  // player (test/fixtures/flashscore-card-entries.json), so a NULL column means no card coverage for that match,
  // not "no card". Only 420 of 658,136 appearances are incomplete, all statsbomb (checked 2026-12-18).
  player_carded: {distribution: 'poisson', priorPer90: 0.17, priorMinutes: 360, rate: row => sumReported(row.yellow_cards, row.red_cards)},
  player_fouls: {distribution: 'negbin', priorPer90: 1.05, priorMinutes: 270, rate: row => reported(row.fouls)},
  player_passes: {distribution: 'negbin', priorPer90: 42, priorMinutes: 180, rate: row => reported(row.passes)},
  player_tackles: {distribution: 'negbin', priorPer90: 1.6, priorMinutes: 270, rate: row => reported(row.tackles)},
});

// Kickoff as a comparable UTC timestamp, used for filtering, ordering and MAX. A kickoff with an offset is converted
// to UTC. Rows written before kickoffs were normalized can hold a bare time such as "20:00"; those fall back to the
// end of the match date.
const KICKOFF_OR_END_OF_DAY = `CASE WHEN m.kickoff_time GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'
    THEN COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', m.kickoff_time), m.match_date || 'T23:59:59.000Z')
    ELSE m.match_date || 'T23:59:59.000Z' END`;

// Timestamps are compared to the millisecond; datetime() would truncate to whole seconds.
const MS = expression => `strftime('%Y-%m-%d %H:%M:%f', ${expression})`;
// A player line is available at a cutoff only when the latest successful import of its source, competition and
// season is at or before it, the link from the line's source player id to our player was made by then, and any
// recorded result observation is too. Imports rewrite a source's lines and there is no per-record timestamp, so
// this fails closed: it can understate old-cutoff history, never leak.
// Uses aliases l (player line) and m (match) and three cutoff placeholders: import, identity link, result.
const LINE_AVAILABLE = `${MS(`(SELECT MAX(r.finished_at) FROM football_import_runs r
        JOIN football_seasons rs ON rs.id = m.season_id
        WHERE r.status = 'succeeded' AND r.source = l.source AND r.competition_id = rs.competition_id
          AND r.season_label = rs.label)`)} <= ${MS('?')}
      AND ${MS(`(SELECT MIN(pl.linked_at) FROM football_source_ids pl
        WHERE pl.kind = 'player' AND pl.source = l.source AND pl.source_id = l.source_player_id
          AND pl.entity_id = l.player_id)`)} <= ${MS('?')}
      AND (m.result_observed_at IS NULL OR ${MS('m.result_observed_at')} <= ${MS('?')})`;

const SUPPORTED_PROP_MARKETS = Object.freeze(Object.keys(PROP_MARKET_SPECS));

function matchTimestamp(row) {
  if (row.kickoff_time) return row.kickoff_time;
  return row.match_date ? `${row.match_date}T23:59:59.000Z` : '';
}

function foldSpecialLatin(text) {
  return String(text || '')
    .replace(/[øØ]/g, 'o')
    .replace(/[łŁ]/g, 'l')
    .replace(/[đĐ]/g, 'd')
    .replace(/[ı]/g, 'i')
    .replace(/[İ]/g, 'I')
    .replace(/[ß]/g, 'ss')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[œŒ]/g, 'oe');
}

function canonicalizeQuotePlayerName(raw) {
  let text = String(raw || '').trim();
  text = text.replace(/\s+(?:\d+\+|(?:Over|Under)\s+\d+(?:\.\d+)?)\s*$/i, '').trim();
  const teamMatch = text.match(/\(([^)]+)\)\s*$/);
  const teamHint = teamMatch ? teamKey(teamMatch[1]) : '';
  if (teamMatch) text = text.slice(0, teamMatch.index).trim();
  if (text.includes(',')) {
    const idx = text.indexOf(',');
    const last = text.slice(0, idx).trim();
    const first = text.slice(idx + 1).trim();
    if (first && last) text = `${first} ${last}`;
  }
  const folded = foldSpecialLatin(text);
  return {
    cleaned: folded,
    normalized: normalizeText(folded),
    tokens: significantTokens(folded),
    teamHint,
  };
}

function parseQuoteProp(quote) {
  const selection = String(quote.selection || '').trim();
  const plusMatch = selection.match(/(\d+)\+\s*$/);
  if (plusMatch) {
    return {side: 'over', threshold: Math.max(1, Number(plusMatch[1]))};
  }
  const ouMatch = selection.match(/\b(Over|Under)\s+(\d+(?:\.\d+)?)\s*$/i);
  if (ouMatch) {
    const side = ouMatch[1].toLowerCase();
    const num = Number(ouMatch[2]);
    return {
      side,
      threshold: side === 'over' ? Math.floor(num) + 1 : Math.floor(num),
    };
  }
  if (quote.line !== null && quote.line !== undefined && Number.isFinite(Number(quote.line))) {
    const num = Number(quote.line);
    return {
      side: 'over',
      threshold: Number.isInteger(num) ? Math.max(1, num) : Math.floor(num) + 1,
    };
  }
  return {side: 'over', threshold: 1};
}

function recentHistoryFloorDate(cutoffAt, days = 730) {
  const ms = Date.parse(cutoffAt || '');
  const base = Number.isFinite(ms) ? ms : Date.now();
  return new Date(base - days * 86_400_000).toISOString().slice(0, 10);
}

const RECENCY_GAP_MS = 30 * 86_400_000;

function indexSquadPlayers(db, {matchId = null, homeTeamId, awayTeamId, cutoffAt}) {
  const floorDate = recentHistoryFloorDate(cutoffAt, 730);
  const rows = db.prepare(`SELECT p.id AS playerId, p.display_name AS displayName, l.team_id AS teamId,
      COUNT(DISTINCT l.match_id) AS teamGames,
      MAX(${KICKOFF_OR_END_OF_DAY}) AS lastPlayedAt,
      0 AS inLineup
    FROM football_player_lines l
    JOIN football_players p ON p.id = l.player_id
    JOIN football_matches m ON m.id = l.match_id
    WHERE l.team_id IN (?, ?)
      AND m.status = 'finished'
      AND ${LINE_AVAILABLE}
      AND (m.lineups_observed_at IS NULL OR ${MS('m.lineups_observed_at')} <= ${MS('?')})
      AND m.match_date >= ?
      AND ${MS(KICKOFF_OR_END_OF_DAY)} < ${MS('?')}
    GROUP BY p.id, l.team_id`).all(homeTeamId, awayTeamId, cutoffAt, cutoffAt, cutoffAt, cutoffAt, floorDate, cutoffAt);
  const lineupRows = matchId
    ? db.prepare(`SELECT DISTINCT p.id AS playerId, p.display_name AS displayName, lu.team_id AS teamId,
          0 AS teamGames, m.lineups_observed_at AS lastPlayedAt,
          1 AS inLineup
        FROM football_lineups lu
        JOIN football_players p ON p.id = lu.player_id
        JOIN football_matches m ON m.id = lu.match_id
        WHERE lu.match_id = ?
          AND m.lineups_source = lu.source
          AND m.lineups_observed_at IS NOT NULL
          AND ${MS('m.lineups_observed_at')} <= ${MS('?')}`).all(matchId, cutoffAt)
    : [];

  const byId = new Map();
  for (const row of [...rows, ...lineupRows]) {
    const folded = foldSpecialLatin(row.displayName);
    const tokens = significantTokens(folded);
    const entry = byId.get(row.playerId) || {
      playerId: row.playerId,
      displayName: row.displayName,
      foldedName: folded,
      normalized: normalizeText(folded),
      tokens,
      sortedTokenKey: [...new Set(tokens)].sort().join(' '),
      teamIds: new Set(),
      teamStats: new Map(),
      lastPlayedAt: '',
      maxTeamGames: 0,
      inLineup: false,
    };
    entry.teamIds.add(row.teamId);
    const prev = entry.teamStats.get(row.teamId) || {teamGames: 0, lastPlayedAt: '', inLineup: false};
    const mergedTeam = {
      teamGames: Math.max(prev.teamGames, Number(row.teamGames || 0)),
      lastPlayedAt: row.lastPlayedAt && row.lastPlayedAt > prev.lastPlayedAt ? row.lastPlayedAt : prev.lastPlayedAt,
      inLineup: prev.inLineup || Boolean(row.inLineup),
    };
    entry.teamStats.set(row.teamId, mergedTeam);
    if (mergedTeam.lastPlayedAt > entry.lastPlayedAt) entry.lastPlayedAt = mergedTeam.lastPlayedAt;
    if (mergedTeam.teamGames > entry.maxTeamGames) entry.maxTeamGames = mergedTeam.teamGames;
    if (mergedTeam.inLineup) entry.inLineup = true;
    byId.set(row.playerId, entry);
  }
  return [...byId.values()];
}

function candidateTeamStats(candidate, preferredTeamId) {
  if (preferredTeamId && candidate.teamStats?.has(preferredTeamId)) {
    return candidate.teamStats.get(preferredTeamId);
  }
  return {
    teamGames: candidate.maxTeamGames || 0,
    lastPlayedAt: candidate.lastPlayedAt || '',
    inLineup: Boolean(candidate.inLineup),
  };
}

function pickBestMatchedPlayer(candidates, preferredTeamId, parsedNormalized) {
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];
  // Active Last-First player rows (Flashscore) must win over stale First-Last duplicates (fbref).
  return [...candidates].sort((a, b) => {
    const aStats = candidateTeamStats(a, preferredTeamId);
    const bStats = candidateTeamStats(b, preferredTeamId);
    if (aStats.inLineup !== bStats.inLineup) return bStats.inLineup ? 1 : -1;
    const aMs = Date.parse(aStats.lastPlayedAt || '') || 0;
    const bMs = Date.parse(bStats.lastPlayedAt || '') || 0;
    if (Math.abs(bMs - aMs) > RECENCY_GAP_MS) return bMs - aMs;
    if (bStats.teamGames !== aStats.teamGames) return bStats.teamGames - aStats.teamGames;
    const aExact = a.normalized === parsedNormalized ? 1 : 0;
    const bExact = b.normalized === parsedNormalized ? 1 : 0;
    if (bExact !== aExact) return bExact - aExact;
    return bMs - aMs;
  })[0];
}

function matchQuotePlayer(quote, squad, teamNames) {
  const parsed = canonicalizeQuotePlayerName(quote.entityName || quote.selection);
  if (!parsed.normalized) return null;

  let preferredTeamId = null;
  if (parsed.teamHint) {
    if (teamNames.homeKey.includes(parsed.teamHint) || parsed.teamHint.includes(teamNames.homeKey)) preferredTeamId = teamNames.homeTeamId;
    else if (teamNames.awayKey.includes(parsed.teamHint) || parsed.teamHint.includes(teamNames.awayKey)) preferredTeamId = teamNames.awayTeamId;
  }

  const scoped = preferredTeamId ? squad.filter(p => p.teamIds.has(preferredTeamId)) : squad;
  const pool = scoped.length ? scoped : squad;

  const parsedTokenKey = [...new Set(parsed.tokens)].sort().join(' ');
  const strongMatches = pool.filter(p =>
    p.normalized === parsed.normalized || (parsedTokenKey && p.sortedTokenKey === parsedTokenKey));
  if (strongMatches.length) {
    return pickBestMatchedPlayer(strongMatches, preferredTeamId, parsed.normalized);
  }

  if (parsed.tokens.length >= 2) {
    const firstInitial = parsed.tokens[0][0];
    const lastToken = parsed.tokens[parsed.tokens.length - 1];
    const fuzzy = pool.filter(p => p.tokens.length >= 2
      && p.tokens[0][0] === firstInitial
      && p.tokens[p.tokens.length - 1] === lastToken);
    if (fuzzy.length === 1) return fuzzy[0];
  }
  return null;
}

function latestPreCutoffPlayerQuotes(db, {matchId, market, cutoffAt}) {
  const marketClause = market ? ' AND market = ?' : '';
  const params = [matchId, ...SUPPORTED_PROP_MARKETS, cutoffAt, ...(market ? [market] : [])];
  const rows = db.prepare(`SELECT id, match_id AS matchId, bookmaker, market, line, selection,
      odds, entity_key AS entityKey, entity_name AS entityName, captured_at AS capturedAt
    FROM football_market_quotes
    WHERE match_id = ?
      AND entity_type = 'player'
      AND market IN (${SUPPORTED_PROP_MARKETS.map(() => '?').join(',')})
      AND odds > 1.01
      AND captured_at <= ?${marketClause}
    ORDER BY captured_at DESC, id DESC`).all(...params);

  const latest = new Map();
  for (const row of rows) {
    const prop = parseQuoteProp(row);
    const key = [row.matchId, row.market, row.entityKey || normalizeText(row.entityName || row.selection), row.bookmaker, prop.side, prop.threshold].join('|');
    if (!latest.has(key)) latest.set(key, {...row, ...prop});
  }
  return [...latest.values()];
}

// The same person exists once per provider (an FBref id and a Transfermarkt id, for example) and the importers
// never merge them, so history keyed by one id misses the other provider's matches. Players sharing a name and a
// birth date are treated as one person for history. Matches stay single-counted because only the match's
// selected lines source is read.
function aliasPlayerIds(db, playerIds, cutoffAt) {
  const aliases = new Map(playerIds.map(id => [id, new Set([id])]));
  // An alias counts only once its identity existed in this system: its earliest source link is at or before the cutoff.
  const rows = db.prepare(`SELECT p.id AS id, q.id AS aliasId FROM football_players p
    JOIN football_players q ON q.birth_date = p.birth_date AND lower(q.display_name) = lower(p.display_name)
    WHERE p.birth_date IS NOT NULL AND p.id IN (${playerIds.map(() => '?').join(', ')})
      AND (q.id = p.id OR ${MS(`(SELECT MIN(si.linked_at) FROM football_source_ids si WHERE si.kind = 'player' AND si.entity_id = q.id)`)} <= ${MS('?')})`)
    .all(...playerIds, cutoffAt);
  for (const row of rows) aliases.get(row.id).add(row.aliasId);
  return aliases;
}

function batchPlayerHistoryBefore(db, playerIds, cutoffAt) {
  const byPlayer = new Map(playerIds.map(id => [id, []]));
  if (!playerIds.length) return byPlayer;
  const aliases = aliasPlayerIds(db, playerIds, cutoffAt);
  const queryIds = [...new Set([...aliases.values()].flatMap(set => [...set]))];
  const floorDate = recentHistoryFloorDate(cutoffAt, 730);
  const rows = db.prepare(`SELECT l.player_id AS playerId, l.position, l.minutes, l.goals, l.assists, l.shots,
      l.shots_on_target, l.yellow_cards, l.red_cards, l.fouls, l.passes, l.tackles, l.xg, l.xa,
      ${KICKOFF_OR_END_OF_DAY} AS playedAt, m.id AS matchId
    FROM football_player_lines l
    JOIN football_matches m ON m.id = l.match_id
    WHERE l.player_id IN (${queryIds.map(() => '?').join(', ')})
      AND m.status = 'finished'
      AND ${LINE_AVAILABLE}
      AND l.source = COALESCE(m.lines_source, (SELECT MIN(x.source) FROM football_player_lines x WHERE x.match_id = l.match_id))
      AND m.match_date >= ?
      AND ${MS(KICKOFF_OR_END_OF_DAY)} < ${MS('?')}
      AND l.minutes > 0
    ORDER BY playedAt DESC, m.id DESC`).all(...queryIds, cutoffAt, cutoffAt, cutoffAt, floorDate, cutoffAt);
  const rowsByAlias = new Map();
  for (const row of rows) {
    if (!rowsByAlias.has(row.playerId)) rowsByAlias.set(row.playerId, []);
    rowsByAlias.get(row.playerId).push(row);
  }
  for (const [playerId, ids] of aliases) {
    const merged = [...ids].flatMap(id => rowsByAlias.get(id) || [])
      .sort((a, b) => (a.playedAt < b.playedAt ? 1 : a.playedAt > b.playedAt ? -1 : a.matchId < b.matchId ? 1 : -1));
    byPlayer.set(playerId, merged.slice(0, 20));
  }
  return byPlayer;
}

function batchAvailabilityBefore(db, playerIds, cutoffAt) {
  const byPlayer = new Map();
  if (!playerIds.length) return byPlayer;
  const rows = db.prepare(`SELECT player_id AS playerId, status,
      chance_of_playing_next_round AS chanceOfPlayingNextRound,
      chance_of_playing_this_round AS chanceOfPlayingThisRound,
      captured_at AS capturedAt, source_player_id AS sourcePlayerId
    FROM football_player_status_snapshots
    WHERE player_id IN (${playerIds.map(() => '?').join(', ')}) AND captured_at <= ?
    ORDER BY captured_at DESC, source_player_id DESC`).all(...playerIds, cutoffAt);
  for (const row of rows) {
    if (!byPlayer.has(row.playerId)) byPlayer.set(row.playerId, row);
  }
  return byPlayer;
}

function projectExpectedMinutes(history, {confirmedLineup, playerId, availabilityRow}) {
  if (confirmedLineup && confirmedLineup.confirmed) {
    const allLineup = [confirmedLineup.teams.home, confirmedLineup.teams.away]
      .flatMap(t => [...(t.starters || []), ...(t.subUsed || []), ...(t.subUnused || [])]);
    const entry = allLineup.find(p => p.playerId === playerId);
    if (!entry) return {expectedMinutes: 0, lineupRole: 'absent_confirmed', playProbability: 0};
    if (entry.role === 'sub_unused') return {expectedMinutes: 0, lineupRole: 'sub_unused', playProbability: 0};
    if (entry.role === 'sub_used') return {expectedMinutes: 24, lineupRole: 'sub_used', playProbability: 0.92};
    const starterMins = history.filter(r => r.lineupRole === 'starter' || Number(r.minutes) >= 60).slice(0, 10);
    const avg = starterMins.length
      ? starterMins.reduce((s, r) => s + Number(r.minutes), 0) / starterMins.length
      : 78;
    return {expectedMinutes: round(clamp(avg, 58, 92), 1), lineupRole: 'starter', playProbability: 0.99};
  }

  const availStatus = availabilityRow ? normalizedStatus(availabilityRow.status) : 'available';
  if (availStatus === 'out') return {expectedMinutes: 0, lineupRole: 'availability_out', playProbability: 0.05};
  if (!history.length) return {expectedMinutes: 0, lineupRole: 'no_history', playProbability: 0};

  const recent = history.slice(0, 8);
  let weightedMins = 0;
  let totalWeight = 0;
  for (let i = 0; i < recent.length; i++) {
    const w = Math.pow(0.85, i);
    weightedMins += Number(recent[i].minutes) * w;
    totalWeight += w;
  }
  const baseMins = totalWeight > 0 ? weightedMins / totalWeight : 0;
  const playProb = availStatus === 'questionable'
    ? clamp(chanceOfPlaying(availabilityRow) ?? 0.65, 0.25, 0.85)
    : 0.95;
  return {expectedMinutes: round(clamp(baseMins, 0, 92), 1), lineupRole: 'projected', playProbability: round(playProb, 2)};
}

function isGoalkeeperHistory(history) {
  const withPos = history.filter(r => r.position);
  if (!withPos.length) return false;
  return withPos.filter(r => /^g(?:k)?$/i.test(String(r.position).trim())).length >= withPos.length / 2;
}

function projectPropStats(history, expectedMinutes, market) {
  const spec = PROP_MARKET_SPECS[market];
  if (!spec || !history.length || expectedMinutes <= 0) return null;

  const isGk = isGoalkeeperHistory(history);
  const effectivePrior = isGk && market !== 'player_passes' ? spec.priorPer90 * 0.05 : spec.priorPer90;
  // Appearances where the provider never reported this stat are unknown, not zero-production games.
  const observed = history.filter(r => spec.rate(r) !== null);
  if (!observed.length) return null;
  const recent = observed.slice(0, 8);
  const sumStat = rows => rows.reduce((s, r) => s + spec.rate(r), 0);
  const sumMins = rows => rows.reduce((s, r) => s + Number(r.minutes || 0), 0);
  const allMins = sumMins(observed);
  const recMins = sumMins(recent);
  if (allMins <= 0) return null;

  const allPer90 = ((sumStat(observed) + (effectivePrior * spec.priorMinutes) / 90) / (allMins + spec.priorMinutes)) * 90;
  const recPer90 = recMins > 0
    ? ((sumStat(recent) + (effectivePrior * (spec.priorMinutes * 0.5)) / 90) / (recMins + spec.priorMinutes * 0.5)) * 90
    : allPer90;
  const blendedPer90 = 0.65 * recPer90 + 0.35 * allPer90;
  const mean = Math.max(0.01, blendedPer90 * (expectedMinutes / 90));

  const perGameScaled = observed.map(r => (spec.rate(r) / Math.max(1, Number(r.minutes))) * expectedMinutes);
  const avgScaled = perGameScaled.reduce((s, v) => s + v, 0) / perGameScaled.length;
  const rawVar = perGameScaled.length >= 2
    ? perGameScaled.reduce((s, v) => s + (v - avgScaled) ** 2, 0) / (perGameScaled.length - 1)
    : mean;
  const minVar = spec.distribution === 'negbin' ? mean * 1.15 : mean;
  const variance = Math.max(minVar, rawVar);

  return {per90: round(blendedPer90, 3), mean: round(mean, 4), variance: round(variance, 4), distribution: spec.distribution};
}

function thresholdProbability(proj, side, threshold) {
  if (side === 'under') {
    const overOrEqual = proj.distribution === 'negbin'
      ? negativeBinomialProbabilityAtLeast(proj.mean, proj.variance, threshold + 1)
      : poissonProbabilityAtLeast(proj.mean, threshold + 1);
    return clamp(1 - overOrEqual, 0, 1);
  }
  return proj.distribution === 'negbin'
    ? negativeBinomialProbabilityAtLeast(proj.mean, proj.variance, threshold)
    : poissonProbabilityAtLeast(proj.mean, threshold);
}

function evaluateMatchPlayerProps(db, match, {market = null, cutoffAt = new Date().toISOString()} = {}) {
  const teamNames = {
    homeTeamId: match.homeTeamId,
    awayTeamId: match.awayTeamId,
    homeKey: teamKey(match.homeTeamName),
    awayKey: teamKey(match.awayTeamName),
  };
  const quotes = latestPreCutoffPlayerQuotes(db, {matchId: match.id, market, cutoffAt});
  if (!quotes.length) return {props: [], unmatchedQuotes: 0};

  const squad = indexSquadPlayers(db, {matchId: match.id, homeTeamId: match.homeTeamId, awayTeamId: match.awayTeamId, cutoffAt});
  const confirmedLineup = getConfirmedFootballLineup(db, {matchId: match.id, cutoffAt});
  const matchedQuotes = [];
  const matchedPlayerIds = new Set();
  const resolvedPlayerByKey = new Map();
  let unmatchedQuotes = 0;

  for (const quote of quotes) {
    const cacheKey = `${quote.entityKey || ''}|${quote.entityName || quote.selection || ''}`;
    let player;
    if (resolvedPlayerByKey.has(cacheKey)) {
      player = resolvedPlayerByKey.get(cacheKey);
    } else {
      player = matchQuotePlayer(quote, squad, teamNames);
      resolvedPlayerByKey.set(cacheKey, player);
    }
    if (!player) { unmatchedQuotes++; continue; }
    matchedQuotes.push({quote, player});
    matchedPlayerIds.add(player.playerId);
  }
  const uniqueIds = [...matchedPlayerIds];
  const histories = batchPlayerHistoryBefore(db, uniqueIds, cutoffAt);
  const availabilities = batchAvailabilityBefore(db, uniqueIds, cutoffAt);

  const cache = new Map();
  const props = [];

  for (const {quote, player} of matchedQuotes) {
    let ctx = cache.get(player.playerId);
    if (!ctx) {
      const history = histories.get(player.playerId) || [];
      const availabilityRow = availabilities.get(player.playerId) || null;
      const mins = projectExpectedMinutes(history, {confirmedLineup, playerId: player.playerId, availabilityRow});
      ctx = {history, mins, byMarket: new Map()};
      cache.set(player.playerId, ctx);
    }
    if (!ctx.history.length || ctx.mins.expectedMinutes <= 0) continue;

    let proj = ctx.byMarket.get(quote.market);
    if (!proj) {
      proj = projectPropStats(ctx.history, ctx.mins.expectedMinutes, quote.market);
      ctx.byMarket.set(quote.market, proj);
    }
    if (!proj) continue;

    const rawProb = thresholdProbability(proj, quote.side, quote.threshold);
    const modelProbability = round(rawProb * ctx.mins.playProbability + (quote.side === 'under' ? (1 - ctx.mins.playProbability) : 0), 4);
    const odds = Number(quote.odds);
    const impliedProbability = round(1 / odds, 4);
    const edge = round(modelProbability - impliedProbability, 4);
    const expectedValue = round(modelProbability * odds - 1, 4);
    const recommendable = ctx.history.length >= 4
      && !isGoalkeeperHistory(ctx.history)
      && ctx.mins.expectedMinutes >= 45
      && ctx.mins.playProbability >= 0.85
      && modelProbability >= 0.18
      && odds <= 10
      && (confirmedLineup.confirmed ? ctx.mins.lineupRole === 'starter' : true);

    props.push({
      matchId: match.id,
      competition: match.competition,
      season: match.season,
      matchDate: match.matchDate,
      kickoffTime: match.kickoffTime,
      homeTeamName: match.homeTeamName,
      awayTeamName: match.awayTeamName,
      playerId: player.playerId,
      playerName: player.displayName,
      market: quote.market,
      side: quote.side,
      threshold: quote.threshold,
      selection: quote.selection,
      bookmaker: quote.bookmaker,
      odds,
      capturedAt: quote.capturedAt,
      sampleMatches: ctx.history.length,
      expectedMinutes: ctx.mins.expectedMinutes,
      lineupRole: ctx.mins.lineupRole,
      playProbability: ctx.mins.playProbability,
      per90: proj.per90,
      modelMean: proj.mean,
      distribution: proj.distribution,
      modelProbability,
      impliedProbability,
      edge,
      expectedValue,
      recommendable,
    });
  }
  return {props, unmatchedQuotes};
}

function listFootballPlayerProps(db, {
  matchId = null,
  competition = null,
  season = null,
  market = null,
  minEdge = -1,
  recommendationMinEdge = 0.03,
  limit = 100,
  cutoffAt = new Date().toISOString(),
} = {}) {
  const filters = [];
  const params = [cutoffAt];
  if (matchId) { filters.push('m.id = ?'); params.push(matchId); }
  else { filters.push(`m.status = 'scheduled'`); }
  if (competition) { filters.push('c.id = ?'); params.push(competitionId(competition)); }
  if (season) { filters.push('s.label = ?'); params.push(season); }
  const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : '';

  const matches = db.prepare(`SELECT m.id, m.match_date AS matchDate, m.kickoff_time AS kickoffTime, m.status,
      m.home_team_id AS homeTeamId, ht.name AS homeTeamName,
      m.away_team_id AS awayTeamId, at.name AS awayTeamName,
      c.name AS competition, s.label AS season
    FROM (SELECT DISTINCT match_id FROM football_market_quotes WHERE entity_type = 'player' AND captured_at <= ?) qm
    JOIN football_matches m ON m.id = qm.match_id
    JOIN football_seasons s ON s.id = m.season_id
    JOIN football_competitions c ON c.id = s.competition_id
    JOIN football_teams ht ON ht.id = m.home_team_id
    JOIN football_teams at ON at.id = m.away_team_id
    ${whereClause}
    ORDER BY ${KICKOFF_OR_END_OF_DAY} ASC
    LIMIT 100`).all(...params);

  const allProps = [];
  let unmatchedQuotes = 0;
  for (const match of matches) {
    const matchCutoff = match.kickoffTime && match.kickoffTime < cutoffAt ? match.kickoffTime : cutoffAt;
    const result = evaluateMatchPlayerProps(db, match, {market, cutoffAt: matchCutoff});
    allProps.push(...result.props);
    unmatchedQuotes += result.unmatchedQuotes;
  }

  const filtered = allProps
    .filter(p => p.edge >= minEdge)
    .sort((a, b) => b.expectedValue - a.expectedValue || b.edge - a.edge);
  const recommendations = allProps
    .filter(p => p.recommendable && p.edge >= recommendationMinEdge && p.expectedValue > 0)
    .sort((a, b) => b.expectedValue - a.expectedValue || b.edge - a.edge)
    .slice(0, limit);

  return {
    generatedAt: new Date().toISOString(),
    cutoffAt,
    matchesEvaluated: matches.length,
    matchedProps: allProps.length,
    unmatchedQuotes,
    props: filtered.slice(0, limit),
    recommendations,
  };
}

module.exports = {
  PROP_MARKET_SPECS,
  SUPPORTED_PROP_MARKETS,
  canonicalizeQuotePlayerName,
  parseQuoteProp,
  matchQuotePlayer,
  listFootballPlayerProps,
  projectPropStats,
  batchPlayerHistoryBefore,
  indexSquadPlayers,
};
