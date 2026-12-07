'use strict';
const {keysFor, BASKETBALL_OPTIONAL_KEYS} = require('./keys');

// Adds the counts of several splits. A null in any split means the provider did not report that stat,
// so the season total is null too rather than a misleading partial sum.
function sumCounts(list, keys) {
  const out = {};
  for (const k of keys) {
    if (list.length === 0) out[k] = 0;
    else if (list.some(c => c[k] === null || c[k] === undefined)) out[k] = null;
    else out[k] = list.reduce((s, c) => s + c[k], 0);
  }
  return out;
}

function pick(counts, keys) {
  const out = {};
  for (const k of keys) out[k] = counts[k] === undefined ? null : counts[k];
  return out;
}

function optionalCounts(list, keys) {
  const present = keys.filter(key => list.some(counts => counts && counts[key] !== null && counts[key] !== undefined));
  return present.length ? sumCounts(list, present) : {};
}

// Turns stored rows into the payload the page reads: season totals plus one split per opponent.
function toDataset(raw, {rookieByPlayerId = null} = {}) {
  const keys = keysFor(raw.sport);
  const teamName = Object.fromEntries(raw.teams.map(t => [t.id, t.name]));
  const splitsByPlayer = new Map();
  for (const s of raw.splits) {
    if (!splitsByPlayer.has(s.playerId)) splitsByPlayer.set(s.playerId, {});
    const split = {
      ...pick(s.counts, keys),
      ...(raw.sport === 'basketball' ? optionalCounts([s.counts], BASKETBALL_OPTIONAL_KEYS) : {}),
    };
    if (typeof s.points === 'number' && Number.isFinite(s.points)) split.points = s.points;
    splitsByPlayer.get(s.playerId)[s.opponentId] = split;
  }
  const players = raw.players.map(p => {
    const vs = splitsByPlayer.get(p.id) || {};
    const player = {
      id: p.id,
      name: p.name,
      teamId: p.teamId,
      team: teamName[p.teamId],
      pos: p.pos,
      age: p.age,
      form: p.form,
      trend: p.trend,
      trendName: p.trendName,
      counts: {
        ...sumCounts(Object.values(vs), keys),
        ...(raw.sport === 'basketball' ? optionalCounts(Object.values(vs), BASKETBALL_OPTIONAL_KEYS) : {}),
      },
      vs,
    };
    const rookie = rookieByPlayerId?.get?.(p.id) || rookieByPlayerId?.[p.id];
    if (rookie && typeof rookie === 'object') {
      player.rookie = rookie.rookie ?? null;
      player.rookieSource = rookie.rookieSource || null;
    }
    if (typeof p.points === 'number' && Number.isFinite(p.points)) player.points = p.points;
    return player;
  });
  return {
    sport: raw.sport,
    source: raw.meta.source || null,
    season: raw.meta.season || null,
    syncedAt: raw.meta.syncedAt || null,
    coverage: raw.meta.coverage ? JSON.parse(raw.meta.coverage) : null,
    teams: raw.teams.map(t => ({id: t.id, name: t.name, games: t.games, ...(t.logoUrl ? {logoUrl: t.logoUrl} : {})})),
    players,
  };
}

module.exports = {toDataset, sumCounts};
