'use strict';

// Canonical StatsBomb re-import. The existing history importer remains available for blob compatibility;
// this command writes the same public open-data response through football-linking.js instead.

const path = require('node:path');
const {openDb} = require('./db');
const {fetchStatsBombDataset} = require('./providers/statsbomb');
const {importSourceSeason} = require('./football-import');
const {loadDotEnv} = require('./env');

function statValue(counts, key, divisor = 1) {
  const value = counts?.[key];
  return value === null || value === undefined ? null : Number(value) * divisor;
}

function canonicalInput(data) {
  return {
    source: 'statsbomb', competition: data.competition, seasonLabel: data.season,
    matches: data.matches.map(match => {
      const [homeTeamId, awayTeamId] = match.teams;
      const teams = new Map((data.teams || []).map(team => [team.id, team.name]));
      const sourceTeamName = teamId => teams.get(teamId) || teamId;
      const lines = (match.lines || []).map(line => ({
        sourcePlayerId: line.playerId, sourceTeamId: line.teamId, name: line.name, position: line.pos,
        minutes: line.counts.min, stats: {
          goals: statValue(line.counts, 'g'), own_goals: null, assists: statValue(line.counts, 'a'),
          shots: statValue(line.counts, 'sh'), shots_on_target: statValue(line.counts, 'sot'), shots_outside_box: null,
          key_passes: statValue(line.counts, 'kp'), passes: statValue(line.counts, 'pa'), passes_completed: statValue(line.counts, 'pcomp'),
          tackles: statValue(line.counts, 'tk'), interceptions: statValue(line.counts, 'ic'), aerials_attempted: null, aerials_won: null,
          fouls: statValue(line.counts, 'fo'), offsides: statValue(line.counts, 'off'), yellow_cards: statValue(line.counts, 'yc'),
          red_cards: statValue(line.counts, 'rc'), xg: statValue(line.counts, 'xgT', 0.1), xa: null,
          shots_on_target_faced: null, xgot_faced: null, saves: statValue(line.counts, 'sv'), rating: null,
        },
      }));
      const lineups = (match.lineups || []).map(line => ({
        sourcePlayerId: line.sourcePlayerId, sourceTeamId: line.sourceTeamId, name: line.name, role: line.role,
      }));
      return {
        sourceMatchId: match.id, date: match.date, status: match.status || 'finished', sourceUrl: null,
        home: {sourceTeamId: homeTeamId, name: sourceTeamName(homeTeamId), score: match.score?.home},
        away: {sourceTeamId: awayTeamId, name: sourceTeamName(awayTeamId), score: match.score?.away},
        lines, lineups,
      };
    }),
  };
}

async function importStatsBombCanonical(db, {competitionId, seasonId, fetchImpl = globalThis.fetch, concurrency = 1, now} = {}) {
  const normalized = await fetchStatsBombDataset({competitionId, seasonId, fetchImpl, concurrency});
  const input = canonicalInput(normalized);
  const result = importSourceSeason(db, {
    ...input,
    // International competitions have no country constraint. Exact global team-name matches
    // are recorded as competition-scoped aliases; ambiguous names remain held for review.
    allowExactCountrylessAliases: true,
  }, {now});
  return {...result, source: 'statsbomb'};
}

async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  if (argv.length < 2 || argv.length > 3) throw new Error('usage: npm run import-statsbomb-canonical -- competitionId seasonId [concurrency]');
  const competitionId = Number(argv[0]);
  const seasonId = Number(argv[1]);
  const concurrency = argv[2] === undefined ? 1 : Number(argv[2]);
  if (!Number.isInteger(competitionId) || competitionId < 1) throw new Error('competitionId must be a positive integer');
  if (!Number.isInteger(seasonId) || seasonId < 1) throw new Error('seasonId must be a positive integer');
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('concurrency must be a positive integer');
  const database = env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(database);
  try {
    const result = await importStatsBombCanonical(db, {competitionId, seasonId, concurrency});
    log(JSON.stringify({database, ...result}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`StatsBomb canonical import failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {canonicalInput, importStatsBombCanonical, main};
