'use strict';

// Splits NCAA canonical teams that hold Flashscore team IDs of different schools.
// The stored game payloads name the school behind each ID, so they decide where
// every alias and game side belongs. Anything the payloads cannot decide is a
// blocker, and a blocked plan writes nothing.

const crypto = require('node:crypto');
const {normalizeTeamName} = require('./team-matching');

const LEAGUE = "NCAA Division I Men's Basketball";
const PROVIDER = 'flashscore-web';
const TEAM_ID_PREFIX = 'flashscore-basketball-ncaa-d1-men-team-';

// Player and market rows cannot be re-assigned from a game payload.
const TEAM_REFERENCES = [
  ['player_game_lines', 'team_id'],
  ['player_aliases', 'canonical_team_id'],
  ['player_injury_reports', 'canonical_team_id'],
  ['players', 'team_id'],
  ['market_lines', 'team_id'],
  ['team_logos', 'team_id'],
  ['basketball_club_teams', 'canonical_team_id'],
  ['basketball_competition_memberships', 'canonical_team_id'],
];

const schoolKey = name => normalizeTeamName(name);

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

// One pass over the league's payloads: which names each provider team ID carries,
// and which provider team ID sits on each side of each game.
function readPayloads(db) {
  const rows = db.prepare(`SELECT s.game_id AS gameId, s.payload_json AS payload FROM game_sources s
    JOIN games g ON g.id = s.game_id
    WHERE s.provider = ? AND g.sport = 'basketball' AND g.league = ?`).all(PROVIDER, LEAGUE);
  const names = new Map();
  const sides = new Map();
  for (const row of rows) {
    const teams = JSON.parse(row.payload)?.teams;
    if (!Array.isArray(teams) || teams.length !== 2 || teams.some(team => !team?.id || !team?.name)) continue;
    const ids = teams.map(team => `${TEAM_ID_PREFIX}${team.id}`);
    ids.forEach((id, index) => {
      if (!names.has(id)) names.set(id, new Set());
      names.get(id).add(teams[index].name);
    });
    sides.set(row.gameId, ids);
  }
  return {names, sides};
}

function planSchoolIdentityRepair(db) {
  const {names, sides} = readPayloads(db);
  const aliases = db.prepare(`SELECT a.provider, a.provider_team_id AS providerTeamId, a.season,
      t.id AS teamId, t.name AS teamName
    FROM team_aliases a JOIN canonical_teams t ON t.id = a.canonical_team_id
    WHERE t.sport = 'basketball' AND t.league = ? ORDER BY t.name, a.provider_team_id, a.season`).all(LEAGUE);
  const byTeam = new Map();
  for (const alias of aliases) {
    if (!byTeam.has(alias.teamId)) byTeam.set(alias.teamId, []);
    byTeam.get(alias.teamId).push(alias);
  }

  const leagueTeams = db.prepare("SELECT id, name FROM canonical_teams WHERE sport = 'basketball' AND league = ?").all(LEAGUE);

  const teams = [];
  const blockers = [];
  for (const [teamId, rows] of byTeam) {
    const canonicalName = rows[0].teamName;
    const flashscore = rows.filter(row => row.provider === PROVIDER);
    if (new Set(flashscore.map(row => row.providerTeamId)).size < 2) continue;
    const block = reason => blockers.push({teamId, canonicalName, reason});

    const schools = new Map();
    let unnamed = false;
    for (const alias of flashscore) {
      const seen = [...(names.get(alias.providerTeamId) || [])];
      if (new Set(seen.map(schoolKey)).size !== 1) {
        block(`${alias.providerTeamId} has ${seen.length ? `several names: ${seen.join(', ')}` : 'no game that names it'}`);
        unnamed = true;
        continue;
      }
      const key = schoolKey(seen[0]);
      if (!schools.has(key)) schools.set(key, {name: seen[0], aliases: []});
      schools.get(key).aliases.push({providerTeamId: alias.providerTeamId, season: alias.season});
    }
    if (schools.size < 2 && !unnamed) continue;

    const keeper = schools.get(schoolKey(canonicalName));
    if (!keeper) block('the team name matches none of its schools');
    for (const row of rows) {
      if (row.provider !== PROVIDER) block(`${row.provider} alias ${row.providerTeamId} names no school`);
    }
    for (const [table, column] of TEAM_REFERENCES) {
      if (!hasTable(db, table)) continue;
      const count = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(teamId).n;
      if (count) block(`${count} ${table} rows reference this team`);
    }

    const games = db.prepare(`SELECT id, home_team_id AS homeTeamId, away_team_id AS awayTeamId
      FROM games WHERE home_team_id = ? OR away_team_id = ?`).all(teamId, teamId);
    const gameSchools = [];
    for (const game of games) {
      for (const [index, side] of ['home', 'away'].entries()) {
        if (game[`${side}TeamId`] !== teamId) continue;
        const providerTeamId = sides.get(game.id)?.[index];
        const entry = [...schools].find(([, school]) => school.aliases.some(alias => alias.providerTeamId === providerTeamId));
        if (!entry) block(`game ${game.id} has no Flashscore payload that names its ${side} school`);
        else gameSchools.push({gameId: game.id, side, key: entry[0]});
      }
      if (hasTable(db, 'specialist_forecasts')
        && db.prepare('SELECT COUNT(*) AS n FROM specialist_forecasts WHERE game_id = ?').get(game.id).n) {
        block(`game ${game.id} has specialist forecasts`);
      }
    }

    const splits = [...schools].filter(([, school]) => school !== keeper).map(([key, school]) => {
      // Match the same way schools are grouped, or a punctuation variant gets a second team.
      const existing = leagueTeams.filter(team => schoolKey(team.name) === key);
      if (existing.length > 1) block(`${school.name} already has ${existing.length} teams`);
      const moves = gameSchools.filter(game => game.key === key).map(({gameId, side}) => ({gameId, side}));
      return {name: school.name, existingTeamId: existing[0]?.id || null, aliases: school.aliases, games: moves.length, moves};
    });
    teams.push({teamId, canonicalName, keeps: keeper?.name || null, splits});
  }

  const splits = teams.flatMap(team => team.splits);
  return {
    league: LEAGUE,
    summary: {
      mergedTeams: teams.length,
      newTeams: splits.filter(split => !split.existingTeamId).length,
      aliasesMoved: splits.reduce((sum, split) => sum + split.aliases.length, 0),
      gamesMoved: splits.reduce((sum, split) => sum + split.games, 0),
      blockers: blockers.length,
    },
    teams,
    blockers,
  };
}

function applySchoolIdentityRepair(db, {now = new Date().toISOString()} = {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    // Plan inside the write lock so an import cannot change rows between the two.
    const plan = planSchoolIdentityRepair(db);
    if (plan.blockers.length) {
      throw new Error(`repair blocked: ${plan.blockers.map(item => `${item.canonicalName}: ${item.reason}`).join('; ')}`);
    }
    const insertTeam = db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES (?, 'basketball', ?, ?, 1)`);
    const moveAlias = db.prepare(`UPDATE team_aliases SET canonical_team_id = ?
      WHERE provider = ? AND provider_team_id = ? AND season = ?`);
    const moveSide = {
      home: db.prepare('UPDATE games SET home_team_id = ?, updated_at = ? WHERE id = ?'),
      away: db.prepare('UPDATE games SET away_team_id = ?, updated_at = ? WHERE id = ?'),
    };
    for (const split of plan.teams.flatMap(team => team.splits)) {
      const teamId = split.existingTeamId || crypto.randomUUID();
      if (!split.existingTeamId) insertTeam.run(teamId, LEAGUE, split.name);
      for (const alias of split.aliases) moveAlias.run(teamId, PROVIDER, alias.providerTeamId, alias.season);
      for (const move of split.moves) moveSide[move.side].run(teamId, now, move.gameId);
    }
    db.exec('COMMIT');
    return plan.summary;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = {applySchoolIdentityRepair, planSchoolIdentityRepair};
