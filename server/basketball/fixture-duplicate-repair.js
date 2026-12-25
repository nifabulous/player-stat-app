'use strict';

// Joins the two rows one fixture got when SportyBet or the EuroLeague API used a club name or club
// id that the results source did not. The results row stays, gets the reviewed club, and receives
// the duplicate's sources, prices and availability evidence. The duplicate becomes cancelled, which
// settlement voids. Model outputs stay on the cancelled row. Nothing is deleted.

const {REVIEWED_TEAM_NAMES, reviewedTeamName} = require('./reviewed-team-names');
const {resolveSportyBetCompetition} = require('./sportybet-fixtures');
const {normalizeTeamName, schoolMatchOptions, teamNamesMatch} = require('./team-matching');

const RESULTS_SOURCES = new Set(['flashscore-web', 'espn-schedule', 'api-nba']);
const MATCH_WINDOW_MS = 6 * 60 * 60 * 1000;
const MOVED_TABLES = ['player_availability_evidence', 'basketball_period_scores'];

function findDuplicateTeams(db) {
  const teamsIn = db.prepare("SELECT id, name FROM canonical_teams WHERE sport = 'basketball' AND league = ?");
  return Object.entries(REVIEWED_TEAM_NAMES).flatMap(([league, pairs]) => {
    const teams = teamsIn.all(league);
    return pairs.flatMap(([other, used]) => {
      const target = teams.find(team => team.name.toLowerCase() === used.toLowerCase());
      if (!target) return [];
      return teams.filter(team => team.id !== target.id && normalizeTeamName(team.name) === normalizeTeamName(other))
        .map(team => ({league, fromId: team.id, fromName: team.name, toId: target.id, toName: target.name}));
    });
  });
}

function loadGames(db) {
  return db.prepare(`SELECT g.id, g.league, g.season, g.status, g.scheduled_at AS scheduledAt, g.selected_source AS selectedSource,
      g.home_team_id AS homeId, g.away_team_id AS awayId, h.name AS homeName, a.name AS awayName
    FROM games g JOIN canonical_teams h ON h.id = g.home_team_id JOIN canonical_teams a ON a.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.status <> 'cancelled' ORDER BY g.scheduled_at, g.id`).all();
}

function sameClubs(left, right) {
  const options = schoolMatchOptions(left.league);
  return ['homeName', 'awayName'].every(side => teamNamesMatch(
    reviewedTeamName(left.league, left[side]), reviewedTeamName(right.league, right[side]), options));
}

// Labels that the old league hints filed under a top division.
const SECOND_DIVISION_LABELS = /\blnb\s*elite\s*2\b/i;

// SportyBet's own tournament label names a second division or another configured competition.
// A label nobody recognizes proves nothing, so those games stay.
function isMisfiled(game, sources) {
  if (!sources.length || sources.some(source => source.provider !== 'sportybet')) return false;
  const labels = sources.map(source => JSON.parse(source.payload)?.tournamentName).filter(Boolean);
  return labels.length > 0 && labels.every(label => {
    const league = resolveSportyBetCompetition(label)?.league;
    return SECOND_DIVISION_LABELS.test(label) || Boolean(league && league !== game.league);
  });
}

const label = game => `${game.homeName} v ${game.awayName}`;
const describe = game => ({gameId: game.id, league: game.league, scheduledAt: game.scheduledAt, fixture: label(game)});

function planFixtureDuplicateRepair(db, {now = new Date().toISOString()} = {}) {
  const teams = findDuplicateTeams(db);
  const replacement = new Map(teams.map(team => [team.fromId, team.toId]));
  const games = loadGames(db);
  const bySlot = Map.groupBy(games, game => `${game.league}|${game.season}`);
  const sourcesOf = db.prepare('SELECT provider, payload_json AS payload FROM game_sources WHERE game_id = ?');
  const linesUnder = db.prepare('SELECT COUNT(*) AS n FROM player_game_lines WHERE game_id = ? AND team_id IN (?, ?)');
  const priceRows = db.prepare('SELECT COUNT(*) AS n FROM market_lines WHERE game_id = ?');

  const plan = {teams, merges: [], misfiled: [], retargets: [], ambiguous: [], unmatched: [], blockers: []};
  const retargeted = new Map();
  // Returns false when player lines already sit under a club that would be replaced.
  const retarget = game => {
    const homeId = replacement.get(game.homeId) || game.homeId;
    const awayId = replacement.get(game.awayId) || game.awayId;
    if (homeId === game.homeId && awayId === game.awayId) return true;
    const replaced = [game.homeId, game.awayId].filter(id => replacement.has(id));
    if (linesUnder.get(game.id, replaced[0], replaced[1] || replaced[0]).n) {
      plan.blockers.push({...describe(game), reason: 'player lines are stored under the duplicate club'});
      return false;
    }
    retargeted.set(game.id, {gameId: game.id, fixture: label(game), homeId, awayId, fromHomeId: game.homeId, fromAwayId: game.awayId});
    return true;
  };

  for (const stub of games) {
    if (stub.status !== 'scheduled' || RESULTS_SOURCES.has(stub.selectedSource)) continue;
    const sources = sourcesOf.all(stub.id);
    if (isMisfiled(stub, sources)) {
      plan.misfiled.push({...describe(stub), homeId: stub.homeId, awayId: stub.awayId});
      continue;
    }
    const twins = bySlot.get(`${stub.league}|${stub.season}`).filter(game => game.id !== stub.id
      && RESULTS_SOURCES.has(game.selectedSource)
      && Math.abs(Date.parse(game.scheduledAt) - Date.parse(stub.scheduledAt)) <= MATCH_WINDOW_MS
      && sameClubs(stub, game));
    if (twins.length > 1) plan.ambiguous.push({...describe(stub), candidates: twins.map(describe)});
    else if (!twins.length) {
      if (Date.parse(stub.scheduledAt) < Date.parse(now)) plan.unmatched.push(describe(stub));
    } else if (retarget(twins[0])) {
      const [twin] = twins;
      plan.merges.push({
        stubId: stub.id, twinId: twin.id, league: stub.league, scheduledAt: stub.scheduledAt,
        duplicate: label(stub), keeps: label(twin), keptStatus: twin.status,
        stubHomeId: stub.homeId, stubAwayId: stub.awayId,
        twinHomeId: replacement.get(twin.homeId) || twin.homeId, twinAwayId: replacement.get(twin.awayId) || twin.awayId,
        marketLines: priceRows.get(stub.id).n,
      });
    }
  }

  const cancelled = new Set([...plan.merges.map(merge => merge.stubId), ...plan.misfiled.map(item => item.gameId)]);
  for (const game of games) {
    if (game.status === 'scheduled' && !cancelled.has(game.id) && !retargeted.has(game.id)) retarget(game);
  }
  plan.retargets = [...retargeted.values()];

  const aliasCount = db.prepare('SELECT COUNT(*) AS n FROM team_aliases WHERE canonical_team_id = ?');
  plan.teams = teams.map(team => ({...team, aliases: aliasCount.get(team.fromId).n}));
  plan.summary = {
    merged: plan.merges.length,
    cancelledMisfiled: plan.misfiled.length,
    retargeted: plan.retargets.length,
    aliasesMoved: plan.teams.reduce((sum, team) => sum + team.aliases, 0),
    marketLinesMoved: plan.merges.reduce((sum, merge) => sum + merge.marketLines, 0),
    ambiguous: plan.ambiguous.length,
    unmatched: plan.unmatched.length,
    blockers: plan.blockers.length,
  };
  return plan;
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function applyFixtureDuplicateRepair(db, {now = new Date().toISOString()} = {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    // Plan inside the write lock so an import cannot change rows between the two.
    const plan = planFixtureDuplicateRepair(db, {now});
    const setTeams = db.prepare('UPDATE games SET home_team_id = ?, away_team_id = ?, updated_at = ? WHERE id = ?');
    const cancel = db.prepare("UPDATE games SET status = 'cancelled', updated_at = ? WHERE id = ?");
    // OR IGNORE: a row that the kept game already has stays on the cancelled one.
    const movePrices = db.prepare(`UPDATE OR IGNORE market_lines SET game_id = ?,
      team_id = CASE team_id WHEN ? THEN ? WHEN ? THEN ? ELSE team_id END WHERE game_id = ?`);
    const moveSources = db.prepare('UPDATE game_sources SET game_id = ? WHERE game_id = ?');
    const moveRows = MOVED_TABLES.filter(table => hasTable(db, table))
      .map(table => db.prepare(`UPDATE OR IGNORE ${table} SET game_id = ? WHERE game_id = ?`));

    for (const item of plan.retargets) {
      setTeams.run(item.homeId, item.awayId, now, item.gameId);
      movePrices.run(item.gameId, item.fromHomeId, item.homeId, item.fromAwayId, item.awayId, item.gameId);
    }
    for (const merge of plan.merges) {
      movePrices.run(merge.twinId, merge.stubHomeId, merge.twinHomeId, merge.stubAwayId, merge.twinAwayId, merge.stubId);
      moveSources.run(merge.twinId, merge.stubId);
      for (const move of moveRows) move.run(merge.twinId, merge.stubId);
      cancel.run(now, merge.stubId);
    }
    for (const item of plan.misfiled) cancel.run(now, item.gameId);

    const moveAliases = db.prepare('UPDATE team_aliases SET canonical_team_id = ? WHERE canonical_team_id = ?');
    for (const team of plan.teams) moveAliases.run(team.toId, team.fromId);
    // Hide a club from team lists only when every game it had is now cancelled.
    const retire = db.prepare(`UPDATE canonical_teams SET active = 0 WHERE id = ?
      AND NOT EXISTS (SELECT 1 FROM games WHERE home_team_id = canonical_teams.id AND status <> 'cancelled')
      AND NOT EXISTS (SELECT 1 FROM games WHERE away_team_id = canonical_teams.id AND status <> 'cancelled')`);
    for (const id of new Set([...plan.teams.map(team => team.fromId), ...plan.misfiled.flatMap(item => [item.homeId, item.awayId])])) retire.run(id);
    db.exec('COMMIT');
    return plan;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = {applyFixtureDuplicateRepair, planFixtureDuplicateRepair};
