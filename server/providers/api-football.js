'use strict';
// API-Football (v3, through api-sports.io). Endpoints used:
//   /teams?league&season                 team list
//   /players/squads?team                 ages (one request per team)
//   /fixtures?league&season              match list with status
//   /fixtures/players?fixture            player statistics for both teams in one match
// The field names follow the provider's documentation. They have not yet been checked against a live key.
const {BudgetError, toCount} = require('./http');

const FINISHED = new Set(['FT', 'AET', 'PEN']);
const ids = {team: raw => `fbt-${raw}`, player: raw => `fb-${raw}`};
const POS = {G: 'GK', GOALKEEPER: 'GK', D: 'DF', DEFENDER: 'DF', M: 'MF', MIDFIELDER: 'MF', F: 'FW', ATTACKER: 'FW', FORWARD: 'FW'};
// If the feed sends no usable position, the player is counted as a midfielder. The position only affects filters and percentiles.
const FALLBACK_POS = 'MF';

function footballPos(raw) {
  return POS[String(raw || '').trim().toUpperCase()] || null;
}

// The feed's pass accuracy is a count of accurate passes. A value above the total can only be a percentage, so convert it.
function completedPasses(total, accuracy) {
  const t = toCount(total);
  const a = toCount(accuracy);
  if (a <= t) return a;
  return Math.min(t, Math.round(t * a / 100));
}

function parseRating(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const x = Number(raw);
  return Number.isFinite(x) ? x : null;
}

// Counts for one player in one match. Stats the feed does not provide are null, never zero.
function footballCounts(s, minutes, pos) {
  const isGK = pos === 'GK';
  const v = (group, field) => toCount(s[group] && s[group][field]);
  return {
    apps: 1,
    min: minutes,
    sh: v('shots', 'total'),
    sot: v('shots', 'on'),
    sob: null,                       // shots from outside the box: not in the player feed
    g: v('goals', 'total'),
    a: v('goals', 'assists'),
    kp: v('passes', 'key'),
    pa: v('passes', 'total'),
    pcomp: completedPasses(s.passes && s.passes.total, s.passes && s.passes.accuracy),
    tk: v('tackles', 'total'),
    ic: v('tackles', 'interceptions'),
    awatt: null,                     // aerial duels: not in the player feed
    awon: null,
    fo: v('fouls', 'committed'),
    off: toCount(s.offsides),
    yc: v('cards', 'yellow'),
    rc: v('cards', 'red'),
    xgT: null,                       // expected goals: not in the player feed
    xaT: null,
    sotf: isGK ? null : 0,           // shots faced on target: not in the feed for goalkeepers; outfield players face none
    sv: isGK ? v('goals', 'saves') : 0,
  };
}

// Lines for one match: one entry per player who played (minutes above zero).
function normFixturePlayers(response) {
  const lines = [];
  for (const block of response || []) {
    const teamId = ids.team(block.team.id);
    for (const entry of block.players || []) {
      const stats = (entry.statistics || [])[0];
      if (!stats || !stats.games) continue;
      const minutes = toCount(stats.games.minutes);
      if (minutes <= 0) continue;
      const pos = footballPos(stats.games.position) || FALLBACK_POS;
      lines.push({
        playerId: ids.player(entry.player.id),
        name: entry.player.name,
        teamId,
        pos,
        rating: parseRating(stats.games.rating),
        counts: footballCounts(stats, minutes, pos),
      });
    }
  }
  return lines;
}

function normTeams(response) {
  return (response || []).map(r => ({id: ids.team(r.team.id), apiId: r.team.id, name: r.team.name}));
}

function normFixture(item) {
  return {
    id: item.fixture.id,
    date: item.fixture.date,
    status: item.fixture.status.short,
    homeId: ids.team(item.teams.home.id),
    awayId: ids.team(item.teams.away.id),
  };
}

function normSquadAges(response) {
  const ages = {};
  for (const block of response || []) {
    for (const p of block.players || []) {
      if (p.age !== null && p.age !== undefined) ages[ids.player(p.id)] = p.age;
    }
  }
  return ages;
}

async function squadAges(client, teams) {
  const ages = {};
  for (const t of teams) {
    const body = await client.get('/players/squads', {team: t.apiId}, {ttlHours: 168});
    Object.assign(ages, normSquadAges(body.response));
  }
  return ages;
}

// Fetches what it can within the daily budget. A budget stop keeps the matches fetched so far.
async function fetchSeason({client, league, season}) {
  const out = {season: String(season), teams: [], ages: {}, matches: [], finishedMatches: 0, stopped: false};
  try {
    out.teams = normTeams((await client.get('/teams', {league, season}, {ttlHours: Infinity})).response);
    out.ages = await squadAges(client, out.teams);
    const fixtures = (await client.get('/fixtures', {league, season}, {ttlHours: 6})).response.map(normFixture);
    const finished = fixtures.filter(f => FINISHED.has(f.status));
    out.finishedMatches = finished.length;
    for (const f of finished) {
      const body = await client.get('/fixtures/players', {fixture: f.id});
      out.matches.push({id: f.id, date: f.date, teams: [f.homeId, f.awayId], lines: normFixturePlayers(body.response)});
    }
  } catch (err) {
    if (!(err instanceof BudgetError)) throw err;
    out.stopped = true;
  }
  return out;
}

module.exports = {fetchSeason, footballCounts, footballPos, completedPasses, normFixturePlayers, normTeams, normFixture, normSquadAges};
