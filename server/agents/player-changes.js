'use strict';

/* Read-only state, history and dated changes for chosen NBA players. Every change comes from two stored records:
   two completed runs of the same specialist version, or two injury snapshots. Nothing is inferred and nothing is
   written.
   This describes the present. It is not an "as of" query and must not feed an evaluation: games and player lines are
   overwritten in place, so a team or a next game cannot be rebuilt for an earlier time. `now` is the clock, passed in
   so that tests can set it. Plan: docs/superpowers/plans/2026-12-24-ui-07-watchlist.md */
const {AGENTS, completedRuns, diffProjections, snapshot} = require('./specialist-changes');

// The watchlist shows these two. The six stat specialists are read on the Specialists page only.
const WATCHED_AGENTS = Object.freeze(['three-pm', 'pf']);
const MAX_PLAYERS = 60;
const MAX_DAYS = 30;
const DEFAULT_DAYS = 7;
const MAX_RUNS = 48; // Per specialist. A week holds about 20.
const RUNS_CACHED = 100;
const GAMES_PER_SPECIALIST = 3;
const CHANGES_PER_PLAYER = 40;
const DAY_MS = 86_400_000;

function readPlayerIds(text) {
  const ids = [...new Set(String(text || '').split(',').map(id => id.trim()).filter(Boolean))];
  if (!ids.length) return {error: 'players must list at least one player id'};
  if (ids.length > MAX_PLAYERS) return {error: `players must list at most ${MAX_PLAYERS} player ids`};
  if (!ids.every(id => /^[A-Za-z0-9._:-]{1,200}$/.test(id))) return {error: 'players contains an invalid player id'};
  return {ids};
}

/* ---- Specialist runs ---- */

// A completed run never changes, so its projections are parsed once. Only the fields a comparison reads are kept.
const runCache = new WeakMap();
const KEPT_FIELDS = ['gameId', 'playerId', 'playerName', 'matchup', 'scheduledAt', 'expectedMinutes', 'expectedTpm', 'p1Plus', 'p2Plus', 'p3Plus', 'p4Plus',
  'expectedPersonalFouls', 'probabilities', 'injuryStatus'];

function runPlayers(db, runId) {
  if (!runCache.has(db)) runCache.set(db, new Map());
  const cache = runCache.get(db);
  let players = cache.get(runId);
  if (!players) {
    players = new Map();
    let projections = [];
    try {
      const parsed = JSON.parse(db.prepare('SELECT result_json AS json FROM agent_runs WHERE id = ?').get(runId)?.json || '{}');
      if (Array.isArray(parsed.projections)) projections = parsed.projections;
    } catch (error) { /* an unreadable run has no projections to compare */ }
    for (const row of projections) {
      if (!row?.playerId) continue;
      const kept = Object.fromEntries(KEPT_FIELDS.filter(field => row[field] !== undefined).map(field => [field, row[field]]));
      if (!players.has(row.playerId)) players.set(row.playerId, []);
      players.get(row.playerId).push(kept);
    }
  }
  cache.delete(runId);
  cache.set(runId, players);
  while (cache.size > RUNS_CACHED) cache.delete(cache.keys().next().value);
  return players;
}

// Runs over the whole slate, in the order they finished: every run since `fromMs`, and the one before it to compare
// with. A run limited to one game says nothing about the other games. `complete` is false when there were too many to read.
function slateRuns(db, agentName, season, nowMs, fromMs) {
  const stored = completedRuns(db, {agentName, season, limit: MAX_RUNS + 1, slateOnly: true, byFinish: true, completedBy: new Date(nowMs).toISOString()});
  const before = stored.findIndex(run => Date.parse(run.completedAt) < fromMs);
  const wanted = before === -1 ? stored : stored.slice(0, before + 1);
  const runs = wanted.slice(0, MAX_RUNS).reverse().map(run => ({...run, players: runPlayers(db, run.id)}));
  return {runs, complete: wanted.length <= MAX_RUNS};
}

// The player's forecasts in each run, oldest run first. A run that finished after tip-off is not a forecast of that game.
// Some fixtures are stored twice under two ids, and a player has one game per tip-off, so the first id seen stands for both.
function playerForecasts(runs, playerId) {
  const idAt = new Map();
  return runs.map(run => {
    const byTipOff = new Map();
    for (const row of run.players.get(playerId) || []) {
      const tipOff = Date.parse(row.scheduledAt);
      if (!(Date.parse(run.completedAt) < tipOff) || (byTipOff.has(tipOff) && row.gameId !== idAt.get(tipOff))) continue;
      if (!idAt.has(tipOff)) idAt.set(tipOff, row.gameId);
      byTipOff.set(tipOff, {...row, gameId: idAt.get(tipOff)});
    }
    return {...run, rows: [...byTipOff.values()]};
  });
}

function gameHistory(agent, runs) {
  const games = new Map();
  for (const run of runs) {
    for (const row of run.rows) {
      const point = snapshot(row, AGENTS[agent]);
      const game = games.get(row.gameId) || {gameId: row.gameId, points: []};
      Object.assign(game, {matchup: point.matchup, scheduledAt: point.scheduledAt});
      game.points.push({runId: run.id, at: run.completedAt, agentVersion: run.agentVersion, minutes: point.minutes, expected: point.expected, probabilities: point.probabilities});
      games.set(row.gameId, game);
    }
  }
  return [...games.values()].sort((a, b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt)).slice(0, GAMES_PER_SPECIALIST);
}

function projectionChanges(agent, runs, playerId) {
  const changes = [];
  const previous = new Map(); // The last run of each version, so a version that comes back is compared with itself.
  for (const after of runs) {
    const before = previous.get(after.agentVersion);
    previous.set(after.agentVersion, after);
    if (!before) continue;
    const diff = diffProjections(before.rows, after.rows, agent);
    const common = row => ({id: `${agent}:${after.id}:${row.gameId}:${playerId}`, at: after.completedAt, agent, gameId: row.gameId, matchup: row.matchup, scheduledAt: row.scheduledAt});
    for (const row of diff.changed) {
      const moved = row.moved.filter(field => field !== 'availability'); // Injury snapshots report availability, sooner and with a source.
      if (moved.length) changes.push({...common(row), kind: 'projection', moved, minutes: row.minutes, expected: row.expected, probabilities: row.probabilities});
    }
    for (const row of diff.removed) {
      if (Date.parse(row.scheduledAt) > Date.parse(after.completedAt)) changes.push({...common(row), kind: 'removed'});
    }
  }
  return changes;
}

/* ---- Injury snapshots ---- */

// Each player's snapshots collapse into spans of one status. Snapshots are only ever added, so the newest row id says
// whether the stored spans are current. Spans that leave out a later snapshot are never stored, and stored spans are
// not used for a cutoff before their last snapshot.
const injuryCache = new WeakMap();

function injurySpans(db, season, nowMs) {
  const newestId = db.prepare('SELECT MAX(id) AS id FROM player_injury_reports').get().id;
  const known = injuryCache.get(db);
  if (known && known.season === season && known.newestId === newestId && (known.snapshots.at(-1) ?? 0) <= nowMs) return known;
  let complete = true;
  const players = new Map();
  const teams = new Map();
  const snapshots = []; // Instants, oldest first.
  // A report lists every injured player, so a player missing from the next snapshot is no longer listed. The import
  // writes a cleared row for most of them, and the snapshots themselves show the rest.
  const endUnlisted = (spans, upTo) => {
    const span = spans.at(-1);
    if (!span || span.status === null || span.seen >= upTo) return;
    spans.push({status: null, cleared: true, source: span.source, from: snapshots[span.seen + 1], seen: upTo});
  };
  // A cleared row sorts before a real status from the same snapshot, so that the real status wins.
  const rows = db.prepare(`SELECT canonical_player_id AS playerId, canonical_team_id AS teamId, observed_at AS observedAt, reported_status AS status, short_comment AS comment, provider AS source,
      CASE WHEN reported_status = 'unknown' THEN json_extract(payload_json, '$.cleared') END AS cleared
    FROM player_injury_reports WHERE sport = 'basketball' AND league = 'NBA' AND season = ?
    ORDER BY observed_at, cleared DESC, id`);
  for (const row of rows.iterate(season)) {
    const at = Date.parse(row.observedAt);
    if (!Number.isFinite(at)) continue;
    if (at > nowMs) { complete = false; continue; }
    if (snapshots.at(-1) !== at) snapshots.push(at);
    const index = snapshots.length - 1;
    if (!row.playerId) continue;
    if (row.teamId && !row.cleared) teams.set(row.playerId, {teamId: row.teamId, at});
    if (!players.has(row.playerId)) players.set(row.playerId, []);
    const spans = players.get(row.playerId);
    if (spans.at(-1)?.cleared && spans.at(-1).from === at) spans.pop();
    endUnlisted(spans, index - 1);
    const span = spans.at(-1);
    const status = row.cleared ? null : row.status;
    if (span && span.status === status) Object.assign(span, {seen: index, comment: row.comment});
    else spans.push({status, comment: row.comment, firstComment: row.cleared ? null : row.comment, cleared: Boolean(row.cleared), source: row.source, from: at, seen: index});
  }
  for (const spans of players.values()) endUnlisted(spans, snapshots.length - 1);
  const value = {season, newestId, players, teams, snapshots};
  if (complete) injuryCache.set(db, value);
  return value;
}

function availabilityOf({players, snapshots}, playerId) {
  const spans = players.get(playerId) || [];
  const iso = ms => new Date(ms).toISOString();
  const changes = spans.flatMap((span, i) => {
    const from = i ? spans[i - 1].status : null;
    // Nothing is stored before the first snapshot of the season, so a player listed in it did not change then.
    if (!i && (span.from === snapshots[0] || span.status === null)) return [];
    if (from === 'available' && span.status === null) return []; // Available before, and still not injured.
    return [{id: `injury:${span.from}:${playerId}`, at: iso(span.from), kind: 'availability', from, to: span.status, comment: span.firstComment ?? null}]; // What the report said then, not since.
  });
  const current = spans.at(-1);
  return {changes, current: current?.status ? {status: current.status, comment: current.comment, source: current.source, observedAt: iso(snapshots.at(-1))} : null};
}

/* ---- Players ---- */

// The team in the player's latest game, the same rule the specialists use, because no roster feed is stored. A later
// injury report names the current team, so it wins. A healthy player who was traded shows the old team until they play.
function playerTeam(db, playerId, season, nowMs, reported) {
  const played = db.prepare(`SELECT t.id, t.name, g.scheduled_at AS playedAt FROM player_game_lines l
    JOIN games g ON g.id = l.game_id JOIN canonical_teams t ON t.id = l.team_id
    WHERE l.player_id = ? AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND l.team_id IN (g.home_team_id, g.away_team_id)
      AND julianday(g.scheduled_at) <= julianday(?)
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT 1`).get(playerId, season, new Date(nowMs).toISOString()) || null;
  if (!reported || (played && Date.parse(played.playedAt) >= reported.at)) return played;
  return db.prepare('SELECT id, name FROM canonical_teams WHERE id = ?').get(reported.teamId) || played;
}

function nextGame(db, teamId, season, nowMs) {
  if (!teamId) return null;
  // Stored times mix two ISO spellings, so the exact comparison is made on parsed instants.
  const rows = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt, g.status, g.home_team_id AS homeId, home.name AS homeName, away.name AS awayName
    FROM games g JOIN canonical_teams home ON home.id = g.home_team_id JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND ? IN (g.home_team_id, g.away_team_id)
      AND (g.status = 'live' OR (g.status = 'scheduled' AND g.scheduled_at >= ?))`).all(season, teamId, new Date(nowMs - DAY_MS).toISOString());
  const row = rows.filter(game => game.status === 'live' || Date.parse(game.scheduledAt) >= nowMs)
    .sort((a, b) => (b.status === 'live') - (a.status === 'live') || Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
  if (!row) return null;
  const home = row.homeId === teamId;
  return {gameId: row.gameId, scheduledAt: row.scheduledAt, status: row.status, opponent: home ? row.awayName : row.homeName, home};
}

function getPlayerChanges(db, {playerIds, season = '2026/27', now = new Date().toISOString(), days = DEFAULT_DAYS}) {
  const nowMs = Date.parse(now);
  const fromMs = nowMs - days * DAY_MS;
  const agents = WATCHED_AGENTS;
  const history = Object.fromEntries(agents.map(agent => [agent, slateRuns(db, AGENTS[agent].agentName, season, nowMs, fromMs)]));
  const injuries = injurySpans(db, season, nowMs);
  const findPlayer = db.prepare("SELECT id, COALESCE(preferred_name, display_name) AS name FROM canonical_players WHERE id = ? AND sport = 'basketball'");
  const missing = [];
  const players = [];
  for (const playerId of playerIds) {
    const player = findPlayer.get(playerId);
    if (!player) { missing.push(playerId); continue; }
    const team = playerTeam(db, playerId, season, nowMs, injuries.teams.get(playerId));
    const availability = availabilityOf(injuries, playerId);
    const forecasts = Object.fromEntries(agents.map(agent => [agent, playerForecasts(history[agent].runs, playerId)]));
    const changes = [...availability.changes, ...agents.flatMap(agent => projectionChanges(agent, forecasts[agent], playerId))]
      .filter(change => Date.parse(change.at) >= fromMs)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
    players.push({
      playerId, name: player.name, team: team?.name || null, availability: availability.current, nextGame: nextGame(db, team?.id, season, nowMs),
      games: Object.fromEntries(agents.map(agent => [agent, gameHistory(agent, forecasts[agent])])),
      changes: changes.slice(0, CHANGES_PER_PLAYER), changesOmitted: Math.max(0, changes.length - CHANGES_PER_PLAYER),
    });
  }
  const checkedAt = injuries.snapshots.at(-1);
  return {
    season, generatedAt: new Date(nowMs).toISOString(), days, injuriesCheckedAt: checkedAt ? new Date(checkedAt).toISOString() : null,
    specialists: Object.fromEntries(agents.map(agent => {
      const {runs, complete} = history[agent];
      const latest = runs.at(-1);
      // When complete is false, changes before comparedFrom are not in the answer.
      return [agent, latest ? {completedAt: latest.completedAt, agentVersion: latest.agentVersion, comparedFrom: runs[0].completedAt, complete} : null];
    })),
    players, missing,
  };
}

module.exports = {DEFAULT_DAYS, MAX_DAYS, MAX_PLAYERS, getPlayerChanges, readPlayerIds};
