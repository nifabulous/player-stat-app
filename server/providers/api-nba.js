'use strict';
// API-NBA (v2, through api-sports.io). Endpoints used:
//   /teams?league                        team list (NBA franchises only)
//   /games?league&season                 game list with status
//   /players/statistics?game             player lines for both teams in one game
// The field names follow the provider's documentation. They have not yet been checked against a live key.
const {BudgetError, toCount} = require('./http');

function optionalCount(...values) {
  const value = values.find(item => item !== null && item !== undefined && item !== '');
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

const ids = {team: raw => `bbt-${raw}`, player: raw => `bb-${raw}`};
// Provider positions mapped onto the five positions the page uses. Combined positions take the first letter's role.
const POS = {PG: 'PG', G: 'PG', SG: 'SG', 'G-F': 'SG', 'F-G': 'SF', SF: 'SF', F: 'SF', 'F-C': 'PF', PF: 'PF', 'C-F': 'PF', C: 'C'};

function nbaPos(raw) {
  return POS[String(raw || '').trim().toUpperCase()] || null;
}

// Accepts "32:15" (minutes:seconds) or a plain number. Returns whole minutes, rounded.
function parseMinutes(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : 0;
  const text = String(raw || '').trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text));
  const m = /^(\d+):(\d{1,2})$/.exec(text);
  return m ? Math.round(Number(m[1]) + Number(m[2]) / 60) : 0;
}

function isFinished(game) {
  return game.status && (game.status.short === 3 || /finished/i.test(game.status.long || ''));
}

// Counts for one player in one game. Keep the provider's points total too:
// some feeds have internally inconsistent component columns, while PTS is the
// authoritative box-score value.
function nbaCounts(line, minutes) {
  return {
    gp: 1,
    min: minutes,
    fga: toCount(line.fga),
    fgm: toCount(line.fgm),
    tpa: toCount(line.tpa),
    tpm: toCount(line.tpm),
    fta: toCount(line.fta),
    ftm: toCount(line.ftm),
    reb: toCount(line.totReb),
    ast: toCount(line.assists),
    stl: toCount(line.steals),
    blk: toCount(line.blocks),
    tov: toCount(line.turnovers),
    pf: optionalCount(line.pFouls, line.personalFouls, line.fouls),
    q1pts: optionalCount(line.q1Points, line.firstQuarterPoints, line.period1Points),
  };
}

// Lines for one game: one entry per player who played.
function normGameStats(response) {
  const lines = [];
  for (const line of response || []) {
    const minutes = parseMinutes(line.min);
    if (minutes <= 0) continue;
    lines.push({
      playerId: ids.player(line.player.id),
      name: `${line.player.firstname || ''} ${line.player.lastname || ''}`.trim(),
      teamId: ids.team(line.team.id),
      pos: nbaPos(line.pos),
      rating: null,
      points: line.points === null || line.points === undefined ? null : toCount(line.points),
      counts: nbaCounts(line, minutes),
    });
  }
  return lines;
}

function normTeams(response) {
  return (response || [])
    .filter(t => t.nbaFranchise !== false)   // All-Star and other non-franchise entries are left out
    .map(t => ({id: ids.team(t.id), apiId: t.id, name: t.name}));
}

function normGame(g) {
  return {
    id: g.id,
    date: g.date && g.date.start,
    finished: isFinished(g),
    teams: [ids.team(g.teams.visitors.id), ids.team(g.teams.home.id)],
  };
}

// Fetches what it can within the daily budget. A budget stop keeps the games fetched so far.
async function fetchSeason({client, league, season}) {
  const out = {season: String(season), teams: [], ages: {}, matches: [], finishedMatches: 0, stopped: false};
  try {
    out.teams = normTeams((await client.get('/teams', {league}, {ttlHours: Infinity})).response);
    const games = (await client.get('/games', {league, season}, {ttlHours: 6})).response.map(normGame);
    const finished = games.filter(g => g.finished);
    out.finishedMatches = finished.length;
    for (const g of finished) {
      const body = await client.get('/players/statistics', {game: g.id});
      out.matches.push({id: g.id, date: g.date, teams: g.teams, lines: normGameStats(body.response)});
    }
  } catch (err) {
    if (!(err instanceof BudgetError)) throw err;
    out.stopped = true;
  }
  return out;
}

module.exports = {fetchSeason, nbaCounts, nbaPos, parseMinutes, normGameStats, normTeams, normGame, isFinished};
