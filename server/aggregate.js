'use strict';
// Turns per-match player lines from a provider into the rows the database stores: one split per player per opponent,
// each team's matches played, each player's latest team and most common position, and the last five match ratings.
const {keysFor, BASKETBALL_OPTIONAL_KEYS} = require('./keys');
const {sumCounts} = require('./dataset');

const FORM_LENGTH = 5;

// 2026 becomes "2026/27". Labels that are not a year are kept as they are.
function seasonLabel(season) {
  const s = String(season);
  if (!/^\d{4}$/.test(s)) return s;
  const y = Number(s);
  return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
}

function mostCommon(counts) {
  let best = null;
  let bestN = -1;
  for (const [value, n] of counts) {
    if (value === null || value === undefined || value === '') continue;
    if (n > bestN) { best = value; bestN = n; }
  }
  return best;
}

function finitePoints(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function optionalCounts(list, keys) {
  const present = keys.filter(key => list.some(counts => counts && counts[key] !== null && counts[key] !== undefined));
  return present.length ? sumCounts(list, present) : {};
}

// matches: [{id, date, teams: [teamIdA, teamIdB], lines: [{playerId, name, teamId, pos, rating, points, counts}]}]
// teams: [{id, name}]. Matches with a team outside this list, or with no lines, are left out.
function buildLiveDataset({sport, source, season, teams, matches, ages = {}, finishedMatches = 0, syncedAt}) {
  const keys = keysFor(sport);
  const known = new Set(teams.map(t => t.id));
  const usable = matches
    .filter(m => m.teams.length === 2 && m.teams.every(id => known.has(id)) && m.lines.length > 0)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));

  const games = new Map(teams.map(t => [t.id, 0]));
  for (const m of usable) for (const id of m.teams) games.set(id, games.get(id) + 1);

  const splitLists = new Map();
  const players = new Map();
  for (const m of usable) {
    for (const line of m.lines) {
      if (!m.teams.includes(line.teamId)) continue;
      const opponentId = m.teams.find(id => id !== line.teamId);
      const k = `${line.playerId}|${opponentId}`;
      if (!splitLists.has(k)) splitLists.set(k, {
        playerId: line.playerId,
        opponentId,
        list: [],
        points: [],
        pointsComplete: true,
      });
      const split = splitLists.get(k);
      split.list.push(line.counts);
      const points = finitePoints(line.points);
      if (points === null) split.pointsComplete = false;
      else split.points.push(points);

      if (!players.has(line.playerId)) players.set(line.playerId, {
        name: line.name,
        teamId: line.teamId,
        pos: new Map(),
        ratings: [],
        points: [],
        pointsComplete: true,
      });
      const p = players.get(line.playerId);
      p.name = line.name;
      p.teamId = line.teamId;          // matches are in date order, so this ends on the latest team
      p.pos.set(line.pos, (p.pos.get(line.pos) || 0) + 1);
      if (line.rating !== null && line.rating !== undefined) p.ratings.push(line.rating);
      if (points === null) p.pointsComplete = false;
      else p.points.push(points);
    }
  }

  return {
    source,
    season: seasonLabel(season),
    syncedAt,
    coverage: {matches: usable.length, finished: Math.max(finishedMatches, usable.length)},
    teams: teams.map((t, idx) => ({id: t.id, idx, name: t.name, games: games.get(t.id), ...(t.logoUrl ? {logoUrl: t.logoUrl} : {})})),
    players: [...players.entries()].map(([id, p]) => ({
      id,
      name: p.name,
      teamId: p.teamId,
      pos: mostCommon(p.pos),
      age: ages[id] ?? null,
      form: p.ratings.length >= FORM_LENGTH ? p.ratings.slice(-FORM_LENGTH) : null,
      trend: null,
      trendName: null,
      ...(p.pointsComplete && p.points.length > 0
        ? {points: p.points.reduce((sum, value) => sum + value, 0)}
        : {}),
    })),
    splits: [...splitLists.values()].map(s => ({
      playerId: s.playerId,
      opponentId: s.opponentId,
      counts: {
        ...sumCounts(s.list, keys),
        ...(sport === 'basketball' ? optionalCounts(s.list, BASKETBALL_OPTIONAL_KEYS) : {}),
      },
      ...(s.pointsComplete && s.points.length > 0
        ? {points: s.points.reduce((sum, value) => sum + value, 0)}
        : {}),
    })),
  };
}

module.exports = {buildLiveDataset, seasonLabel, mostCommon, FORM_LENGTH};
