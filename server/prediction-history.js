'use strict';

const {normalizePersonName} = require('./identity');
const {nameKey} = require('./player-names');

const PRIOR_STATS = ['points', 'rebounds', 'assists', 'threes'];

function previousSeasonLabel(season) {
  const match = /^(\d{4})\/(\d{2})$/.exec(String(season || ''));
  if (!match) return null;
  const start = Number(match[1]) - 1;
  const end = String((Number(match[2]) + 99) % 100).padStart(2, '0');
  return `${start}/${end}`;
}

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value, digits = 6) {
  if (!Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function countValue(counts, key) {
  return finite(counts?.[key]);
}

function pointsForLine(line) {
  const direct = finite(line.points);
  if (direct !== null) return direct;
  const fgm = countValue(line.counts, 'fgm');
  const tpm = countValue(line.counts, 'tpm');
  const ftm = countValue(line.counts, 'ftm');
  if ([fgm, tpm, ftm].every(value => value !== null)) return 2 * (fgm - tpm) + 3 * tpm + ftm;
  return null;
}

function lineStats(line) {
  return {
    points: pointsForLine(line),
    rebounds: countValue(line.counts, 'reb'),
    assists: countValue(line.counts, 'ast'),
    threes: countValue(line.counts, 'tpm'),
  };
}

function emptyAccumulator(playerName) {
  return {
    playerName,
    games: 0,
    minutes: 0,
    totals: Object.fromEntries(PRIOR_STATS.map(key => [key, 0])),
    counts: Object.fromEntries(PRIOR_STATS.map(key => [key, 0])),
    teamNames: new Set(),
    byOpponent: new Map(),
  };
}

function addLine(accumulator, line, teamName, opponentName, gameId) {
  const minutes = countValue(line.counts, 'min');
  if (minutes === null || minutes <= 0) return;
  accumulator.games += 1;
  accumulator.minutes += minutes;
  if (teamName) accumulator.teamNames.add(normalizePersonName(teamName));
  const stats = lineStats(line);
  for (const key of PRIOR_STATS) {
    if (stats[key] === null) continue;
    accumulator.totals[key] += stats[key];
    accumulator.counts[key] += 1;
  }
  if (!opponentName) return;
  const opponentKey = normalizePersonName(opponentName);
  const opponent = accumulator.byOpponent.get(opponentKey) || {
    games: 0,
    minutes: 0,
    totals: Object.fromEntries(PRIOR_STATS.map(key => [key, 0])),
    counts: Object.fromEntries(PRIOR_STATS.map(key => [key, 0])),
  };
  opponent.games += 1;
  opponent.minutes += minutes;
  for (const key of PRIOR_STATS) {
    if (stats[key] === null) continue;
    opponent.totals[key] += stats[key];
    opponent.counts[key] += 1;
  }
  accumulator.byOpponent.set(opponentKey, opponent);
  void gameId;
}

function summarize(accumulator, teamName = null) {
  if (!accumulator || accumulator.games === 0 || accumulator.minutes <= 0) return null;
  const rates = {};
  const perGame = {};
  for (const key of PRIOR_STATS) {
    rates[key] = round(accumulator.totals[key] / accumulator.minutes);
    perGame[key] = round(accumulator.totals[key] / accumulator.games);
  }
  const teamMatched = teamName
    ? (accumulator.teamNames || new Set()).has(normalizePersonName(teamName))
    : false;
  return {
    playerName: accumulator.playerName,
    games: accumulator.games,
    minutesPerGame: round(accumulator.minutes / accumulator.games),
    rates,
    perGame,
    teamNames: [...(accumulator.teamNames || new Set())].sort(),
    teamMatched,
    byOpponent: accumulator.byOpponent
      ? [...accumulator.byOpponent.entries()].map(([opponent, value]) => [opponent, summarize(value)])
      : [],
  };
}

function loadHistoricalPriors(db, {season = '2025/26', source = 'hoopR-nba-stats'} = {}) {
  const row = db.prepare(`SELECT data FROM historical_datasets
    WHERE sport = 'basketball' AND source = ? AND season = ?
    ORDER BY imported_at DESC, id DESC LIMIT 1`).get(source, season);
  const snapshot = row ? JSON.parse(row.data) : null;
  const matches = snapshot?.matches;
  const datasetTeams = snapshot?.dataset?.teams || [];
  if (!Array.isArray(matches) || matches.length === 0) return {season, source, players: new Map()};
  const teamNames = new Map(datasetTeams.map(team => [team.id, team.name]));
  const accumulators = new Map();
  for (const match of matches) {
    const matchTeams = Array.isArray(match.teams) ? match.teams : [];
    for (const line of Array.isArray(match.lines) ? match.lines : []) {
      const key = nameKey(line.name);
      if (!key) continue;
      const accumulator = accumulators.get(key) || emptyAccumulator(line.name);
      const teamName = teamNames.get(line.teamId) || line.teamId || null;
      const opponentId = matchTeams.find(teamId => teamId !== line.teamId);
      const opponentName = teamNames.get(opponentId) || opponentId || null;
      addLine(accumulator, line, teamName, opponentName, match.id);
      accumulators.set(key, accumulator);
    }
  }
  const players = new Map();
  for (const [key, accumulator] of accumulators) {
    const summary = summarize(accumulator);
    if (summary) players.set(key, summary);
  }
  return {season, source, players};
}

// Looks a player up under every name they are known by (display name plus provider aliases).
// Two different prior players matching one current player is ambiguous: prefer the one that
// played for the same team, otherwise return no prior rather than borrow someone else's season.
function lookupHistoricalPrior(priors, {playerName, teamName = null, nameKeys = []} = {}) {
  const keys = [...new Set([nameKey(playerName), ...nameKeys].filter(Boolean))];
  const matches = [...new Set(keys.map(key => priors?.players?.get(key)).filter(Boolean))]
    .map(prior => ({...prior, teamMatched: teamName ? prior.teamNames.includes(normalizePersonName(teamName)) : false}));
  if (matches.length <= 1) return matches[0] || null;
  const sameTeam = matches.filter(prior => prior.teamMatched);
  return sameTeam.length === 1 ? sameTeam[0] : null;
}

module.exports = {loadHistoricalPriors, lookupHistoricalPrior, pointsForLine, previousSeasonLabel};
