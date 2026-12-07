'use strict';

const {fetchWithTimeout} = require('./fetch-utils');
const {HistoryImportError} = require('../history');

const RAW_ROOT = 'https://raw.githubusercontent.com/hudl/open-data/master/data';
const SHOTS_ON_TARGET = new Set(['Goal', 'Saved']);

function statsBombUrl(kind, competitionId, seasonId, matchId) {
  if (kind === 'matches') return `${RAW_ROOT}/matches/${competitionId}/${seasonId}.json`;
  if (kind === 'lineups' || kind === 'events') {
    if (matchId === undefined || matchId === null) throw new HistoryImportError(`${kind} URL needs a match id`);
    return `${RAW_ROOT}/${kind}/${matchId}.json`;
  }
  throw new HistoryImportError(`unknown StatsBomb file kind: ${kind}`);
}

function statsBombPosition(raw) {
  const position = String(raw || '').toLowerCase();
  if (position.includes('goalkeeper')) return 'GK';
  if (position.includes('back') || position.includes('defensive')) return 'DF';
  if (position.includes('midfield')) return 'MF';
  if (position.includes('wing') || position.includes('forward') || position.includes('striker')) return 'FW';
  return 'MF';
}

function clockSeconds(raw) {
  const match = /^(\d+):(\d{1,2})$/.exec(String(raw || '').trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function matchDurationSeconds(events) {
  const max = (events || []).reduce((best, event) => {
    const minute = Number(event.minute);
    const second = Number(event.second || 0);
    return Number.isFinite(minute) ? Math.max(best, minute * 60 + (Number.isFinite(second) ? second : 0)) : best;
  }, 90 * 60);
  return max + (max > 90 * 60 ? 60 : 0);
}

function playedMinutes(player, durationSeconds) {
  const positions = Array.isArray(player.positions) ? player.positions : [];
  if (positions.length === 0) return 0;
  const seconds = positions.reduce((total, position) => {
    const from = clockSeconds(position.from) ?? 0;
    const to = clockSeconds(position.to) ?? durationSeconds;
    return total + Math.max(0, to - from);
  }, 0);
  return Math.max(1, Math.round(seconds / 60));
}

function emptyStats() {
  return {
    sh: 0, sot: 0, g: 0, a: 0, kp: 0, pa: 0, pcomp: 0, tk: 0, ic: 0,
    awatt: 0, awon: 0, fo: 0, off: 0, yc: 0, rc: 0, xgT: 0, sotf: 0, sv: 0,
  };
}

function eventStats(events) {
  const byPlayer = new Map();
  const measured = new Set();
  const get = event => {
    const id = event.player && event.player.id;
    if (id === undefined || id === null) return null;
    const key = String(id);
    if (!byPlayer.has(key)) byPlayer.set(key, emptyStats());
    return byPlayer.get(key);
  };
  for (const event of events || []) {
    if (Number(event.period) === 5) continue;
    const stats = get(event);
    if (!stats) continue;
    const type = event.type && event.type.name;
    if (type === 'Pass') {
      measured.add('assists');
      measured.add('key_passes');
      measured.add('passes');
      measured.add('passes_completed');
      stats.pa++;
      const outcome = event.pass && event.pass.outcome && event.pass.outcome.name;
      if (!outcome || outcome === 'Complete') stats.pcomp++;
      if (event.pass && event.pass.shot_assist) stats.kp++;
      if (event.pass && event.pass.goal_assist) stats.a++;
    } else if (type === 'Shot') {
      measured.add('goals');
      measured.add('shots');
      measured.add('shots_on_target');
      measured.add('xg');
      const shot = event.shot || {};
      const outcome = shot.outcome && shot.outcome.name;
      stats.sh++;
      if (SHOTS_ON_TARGET.has(outcome)) stats.sot++;
      if (outcome === 'Goal') stats.g++;
      if (Number.isFinite(Number(shot.statsbomb_xg))) stats.xgT += Number(shot.statsbomb_xg) * 10;
    } else if (type === 'Duel') {
      const duel = event.duel || {};
      const duelType = String(duel.type && duel.type.name || '');
      const outcome = String(duel.outcome && duel.outcome.name || '');
      if (duelType === 'Tackle') {
        measured.add('tackles');
        stats.tk++;
      }
      // StatsBomb's open-data aerial duel labels do not provide a reliable won/attempted pair.
      // Keep both canonical aerial fields NULL rather than presenting a false zero.
    } else if (type === 'Interception') {
      measured.add('interceptions');
      stats.ic++;
    } else if (type === 'Foul Committed') {
      measured.add('fouls');
      stats.fo++;
    } else if (type === 'Offside') {
      measured.add('offsides');
      stats.off++;
    } else if (type === 'Goal Keeper') {
      const keeperType = String(event.goalkeeper && event.goalkeeper.type && event.goalkeeper.type.name || '');
      if (keeperType === 'Shot Faced') measured.add('shots_on_target_faced');
      if (keeperType === 'Shot Saved') {
        measured.add('saves');
        stats.sv++;
      }
    }
  }
  return {byPlayer, measured};
}

function cardCounts(cards) {
  let yc = 0;
  let rc = 0;
  for (const card of cards || []) {
    const type = String(card.card_type && card.card_type.name || card.card_type || '');
    if (/yellow/i.test(type)) yc++;
    if (/red|second yellow/i.test(type)) rc++;
  }
  return {yc, rc};
}

function normalizedCounts(stats, cards, position, measured) {
  const card = cardCounts(cards);
  const goalkeeper = position === 'GK';
  const field = (name, value) => measured.has(name) ? value : null;
  return {
    apps: 1,
    min: stats.min,
    sh: field('shots', stats.sh),
    sot: field('shots_on_target', stats.sot),
    sob: null,
    g: field('goals', stats.g),
    a: field('assists', stats.a),
    kp: field('key_passes', stats.kp),
    pa: field('passes', stats.pa),
    pcomp: field('passes_completed', stats.pcomp),
    tk: field('tackles', stats.tk),
    ic: field('interceptions', stats.ic),
    awatt: null,
    awon: null,
    fo: field('fouls', stats.fo),
    off: field('offsides', stats.off),
    yc: field('cards', card.yc),
    rc: field('cards', card.rc),
    xgT: field('xg', Number(stats.xgT.toFixed(6))),
    xaT: null,
    sotf: null,
    sv: goalkeeper && measured.has('saves') ? stats.sv : null,
  };
}

function parseStatsBombDataset({competitionId, seasonId, matches, lineupsByMatch = {}, eventsByMatch = {}} = {}) {
  if (!Array.isArray(matches) || matches.length === 0) throw new HistoryImportError('StatsBomb matches must be a non-empty array');
  const first = matches[0];
  const competition = first.competition && first.competition.competition_name;
  const season = first.season && first.season.season_name;
  if (!competition || !season) throw new HistoryImportError('StatsBomb matches need competition and season metadata');
  const teams = new Map();
  const normalizedMatches = [];
  for (const match of matches) {
    const matchId = String(match.match_id);
    const home = match.home_team;
    const away = match.away_team;
    if (!home || !away) throw new HistoryImportError(`StatsBomb match ${matchId} is missing a team`);
    const teamIds = [String(home.home_team_id), String(away.away_team_id)];
    const teamNames = [home.home_team_name, away.away_team_name];
    teamIds.forEach((id, index) => teams.set(`sb-team-${id}`, {id: `sb-team-${id}`, name: teamNames[index]}));
    const events = eventsByMatch[matchId] || [];
    const duration = matchDurationSeconds(events);
    const eventSummary = eventStats(events);
    const stats = eventSummary.byPlayer;
    const measured = new Set(eventSummary.measured);
    if ((lineupsByMatch[matchId] || []).some(team => (team.lineup || []).some(player => (player.cards || []).length))) measured.add('cards');
    const lines = [];
    const lineups = [];
    for (const team of lineupsByMatch[matchId] || []) {
      const teamId = `sb-team-${team.team_id}`;
      for (const player of team.lineup || []) {
        const minutes = playedMinutes(player, duration);
        const positions = player.positions || [];
        const playerId = `sb-player-${player.player_id}`;
        const firstPosition = positions[0];
        lineups.push({
          sourcePlayerId: playerId, sourceTeamId: teamId, name: player.player_nickname || player.player_name,
          role: positions.length === 0 ? 'sub_unused' : String(firstPosition?.from || '00:00') === '00:00' ? 'starter' : 'sub_used',
        });
        if (minutes <= 0) continue;
        const position = statsBombPosition(positions.at(-1) && positions.at(-1).position);
        const playerStats = stats.get(String(player.player_id)) || emptyStats();
        playerStats.min = minutes;
        lines.push({
          playerId,
          name: player.player_nickname || player.player_name,
          teamId,
          pos: position,
          rating: null,
          counts: normalizedCounts(playerStats, player.cards, position, measured),
        });
      }
    }
    normalizedMatches.push({
      id: `sb-match-${matchId}`,
      date: match.match_date,
      teams: teamIds.map(id => `sb-team-${id}`),
      lines,
      lineups,
      ...(Number.isFinite(Number(match.home_score)) && Number.isFinite(Number(match.away_score))
        ? {score: {home: Number(match.home_score), away: Number(match.away_score)}} : {}),
      status: 'finished',
    });
  }
  return {
    sport: 'football',
    source: 'statsbomb-open-data',
    competition,
    season,
    teams: [...teams.values()],
    matches: normalizedMatches,
    ages: {},
    finishedMatches: normalizedMatches.length,
  };
}

async function fetchStatsBombJson(url, fetchImpl) {
  let response;
  try {
    response = await fetchWithTimeout(fetchImpl, url, {headers: {accept: 'application/json'}});
  } catch (error) {
    throw new HistoryImportError(`StatsBomb download failed for ${url}: ${error.message}`);
  }
  if (!response || !response.ok) throw new HistoryImportError(`StatsBomb download failed for ${url}: HTTP ${response?.status ?? 'unknown'}`);
  try {
    return await response.json();
  } catch (error) {
    throw new HistoryImportError(`StatsBomb response was not valid JSON for ${url}: ${error.message}`);
  }
}

async function mapLimit(items, limit, fn) {
  const result = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      result[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, () => worker()));
  return result;
}

async function fetchStatsBombDataset({competitionId, seasonId, fetchImpl = globalThis.fetch, concurrency = 8} = {}) {
  if (!Number.isInteger(Number(competitionId)) || !Number.isInteger(Number(seasonId))) {
    throw new HistoryImportError('competitionId and seasonId must be integers');
  }
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new HistoryImportError('StatsBomb concurrency must be a positive integer');
  const matches = await fetchStatsBombJson(statsBombUrl('matches', competitionId, seasonId), fetchImpl);
  if (!Array.isArray(matches) || matches.length === 0) throw new HistoryImportError('StatsBomb matches response was empty');
  const details = await mapLimit(matches, concurrency, async match => {
    const matchId = match.match_id;
    const [lineups, events] = await Promise.all([
      fetchStatsBombJson(statsBombUrl('lineups', competitionId, seasonId, matchId), fetchImpl),
      fetchStatsBombJson(statsBombUrl('events', competitionId, seasonId, matchId), fetchImpl),
    ]);
    return {matchId: String(matchId), lineups, events};
  });
  const lineupsByMatch = Object.fromEntries(details.map(detail => [detail.matchId, detail.lineups]));
  const eventsByMatch = Object.fromEntries(details.map(detail => [detail.matchId, detail.events]));
  return parseStatsBombDataset({competitionId, seasonId, matches, lineupsByMatch, eventsByMatch});
}

module.exports = {parseStatsBombDataset, statsBombPosition, statsBombUrl, fetchStatsBombDataset};
