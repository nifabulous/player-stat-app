'use strict';
// Loads the built-in fictional league into the database. Run with `npm run seed`.
const path = require('node:path');
const {openDb, replaceSport} = require('./db');
const {buildSample, FB_TEAMS, BB_TEAMS, FB_GAMES, BB_GAMES} = require('./sample/generate');
const {keysFor, SPORTS} = require('./keys');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

// Converts the generator's output for one sport into the rows the database stores.
function sampleFor(sport, sample = buildSample()) {
  const names = sport === 'football' ? FB_TEAMS : BB_TEAMS;
  const prefix = sport === 'football' ? 'fbt-' : 'bbt-';
  const games = sport === 'football' ? FB_GAMES : BB_GAMES;
  const teams = names.map((name, idx) => ({id: prefix + idx, idx, name, games}));
  const teamId = name => teams.find(t => t.name === name).id;
  const keys = keysFor(sport);
  const mine = sample.players.filter(p => p.sport === sport);
  return {
    source: 'sample',
    season: '2025/26',
    syncedAt: new Date().toISOString(),
    teams,
    players: mine.map(p => ({
      id: p.id, name: p.name, teamId: teamId(p.team), pos: p.pos, age: p.age,
      form: p.form, trend: p.trend, trendName: p.trendName,
    })),
    splits: mine.flatMap(p => Object.entries(p.vs).map(([opponentId, v]) => ({
      playerId: p.id,
      opponentId,
      counts: Object.fromEntries(keys.map(k => [k, v[k]])),
    }))),
  };
}

function seedSample(db, sport) {
  return replaceSport(db, sport, sampleFor(sport));
}

if (require.main === module) {
  const file = process.env.PSL_DB || DEFAULT_DB;
  const db = openDb(file);
  const sample = buildSample();
  for (const sport of SPORTS) {
    const r = replaceSport(db, sport, sampleFor(sport, sample));
    console.log(`${sport}: ${r.teams} teams, ${r.players} players, ${r.splits} opponent splits (sample data)`);
  }
  console.log(`Database written to ${file}`);
}

module.exports = {sampleFor, seedSample};
