#!/usr/bin/env node
'use strict';

// Import a user-downloaded football-data.co.uk CSV drop. There is intentionally no download path:
// the site changes its files and bookmaker columns, so the local file remains the auditable input.

const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');
const {importSourceSeason, transaction} = require('./football-import');
const {COMPETITIONS, competitionId: lookupCompetitionId, normalizeSeason, teamKey} = require('./football-normalize');
const {loadDotEnv} = require('./env');

const SOURCE = 'football-data.co.uk';
const COMPETITION_CODES = Object.freeze({
  E0: 'Premier League', D1: 'Bundesliga', I1: 'Serie A', SP1: 'La Liga', F1: 'Ligue 1',
  N1: 'Eredivisie', P1: 'Primeira Liga', B1: 'Belgian Pro League', SC0: 'Scottish Premiership',
  T1: 'Turkish Super Lig', SA: 'Saudi Pro League', MEX: 'Liga MX',
});

function parseArgs(argv = []) {
  const options = {dir: path.join(__dirname, '..', 'data', 'football-data'), competition: null, season: null, fromSeason: 2020, dryRun: false};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dir') options.dir = path.resolve(argv[++index] || '');
    else if (arg.startsWith('--dir=')) options.dir = path.resolve(arg.slice(6));
    else if (arg === '--competition') options.competition = argv[++index] || null;
    else if (arg.startsWith('--competition=')) options.competition = arg.slice(14);
    else if (arg === '--season') options.season = argv[++index] || null;
    else if (arg.startsWith('--season=')) options.season = arg.slice(9);
    else if (arg === '--from-season') options.fromSeason = Number(argv[++index]);
    else if (arg.startsWith('--from-season=')) options.fromSeason = Number(arg.slice(14));
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown option "${arg}"`);
  }
  if (!Number.isInteger(options.fromSeason) || options.fromSeason < 1900 || options.fromSeason > 2100) throw new Error('--from-season must be a year between 1900 and 2100');
  return options;
}

function csvFields(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) { fields.push(field); field = ''; }
    else field += char;
  }
  if (quoted) throw new Error('unterminated football-data CSV quote');
  fields.push(field);
  return fields;
}

function parseFootballDataCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return [];
  const headers = csvFields(lines[0]).map(header => header.trim());
  return lines.slice(1).map(line => {
    const values = csvFields(line);
    return Object.fromEntries(headers.map((header, index) => [header, String(values[index] ?? '').trim()]));
  });
}

function seasonLabel(value) {
  const text = String(value ?? '').trim();
  const split = text.match(/^(\d{2})(\d{2})$/);
  if (split) {
    const start = Number(split[1]) + (Number(split[1]) >= 90 ? 1900 : 2000);
    const end = Number(split[2]) + (Number(split[2]) >= 90 ? 1900 : 2000);
    if (end === start + 1) return `${start}/${String(end % 100).padStart(2, '0')}`;
  }
  return normalizeSeason({source: SOURCE, competitionId: lookupCompetitionId('Premier League'), label: text}).label;
}

function number(value, fallback = null) {
  const parsed = Number(String(value ?? '').trim());
  return String(value ?? '').trim() !== '' && Number.isFinite(parsed) ? parsed : fallback;
}

function integer(value, fallback = null) {
  const parsed = number(value, fallback);
  return parsed === null ? null : Math.trunc(parsed);
}

function dateValue(value) {
  const text = String(value ?? '').trim();
  let match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (match) return `${match[3]}-${String(match[2]).padStart(2, '0')}-${String(match[1]).padStart(2, '0')}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return null;
}

function competitionForCode(code) {
  const name = COMPETITION_CODES[String(code || '').toUpperCase()];
  if (!name || !COMPETITIONS[lookupCompetitionId(name)]) throw new Error(`unsupported football-data competition code "${code}"`);
  return name;
}

function listCsvFiles(dir) {
  if (!fs.existsSync(dir)) throw new Error(`football-data directory does not exist: ${dir}`);
  const files = [];
  const visit = current => {
    for (const entry of fs.readdirSync(current, {withFileTypes: true})) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.csv')) files.push(target);
    }
  };
  visit(dir);
  return files.sort();
}

function seasonHintForFile(dir, file, options) {
  if (options.season) return options.season;
  const relative = path.relative(dir, file).split(path.sep);
  if (relative[0] === 'mmz4281' && relative[1]) return relative[1];
  throw new Error(`cannot infer a football-data season from ${file}; pass --season`);
}

function sourceTeamId(code, name) {
  return `fd-${code}-${teamKey(name).replace(/ /g, '-')}`;
}

function matchFromRow(row, {code, season, index}) {
  const date = dateValue(row.Date);
  if (!date || !row.HomeTeam || !row.AwayTeam) return null;
  const homeScore = integer(row.FTHG);
  const awayScore = integer(row.FTAG);
  const sourceMatchId = `fd-${code}-${season}-${index}`;
  return {
    sourceMatchId, date, status: homeScore === null || awayScore === null ? 'scheduled' : 'finished',
    home: {sourceTeamId: sourceTeamId(code, row.HomeTeam), name: row.HomeTeam, score: homeScore},
    away: {sourceTeamId: sourceTeamId(code, row.AwayTeam), name: row.AwayTeam, score: awayScore},
    sourceUrl: null, row,
  };
}

function numeric(value) {
  return number(value);
}

function statsForMatch(match) {
  const row = match.row;
  return {
    home: {shots: integer(row.HS), shotsOnTarget: integer(row.HST), corners: integer(row.HC), fouls: integer(row.HF), yellowCards: integer(row.HY), redCards: integer(row.HR), xg: numeric(row.HxG)},
    away: {shots: integer(row.AS), shotsOnTarget: integer(row.AST), corners: integer(row.AC), fouls: integer(row.AF), yellowCards: integer(row.AY), redCards: integer(row.AR), xg: numeric(row.AxG)},
  };
}

function oddsForMatch(match) {
  const row = match.row;
  const keys = Object.keys(row);
  const codes = new Set();
  for (const key of keys) {
    const match1x2 = key.match(/^(.+)(H|D|A)$/);
    if (match1x2 && keys.includes(`${match1x2[1]}H`) && keys.includes(`${match1x2[1]}D`) && keys.includes(`${match1x2[1]}A`)) codes.add(match1x2[1]);
  }
  const odds = [];
  for (const bookmaker of codes) {
    const home = numeric(row[`${bookmaker}H`]);
    const draw = numeric(row[`${bookmaker}D`]);
    const away = numeric(row[`${bookmaker}A`]);
    if (home !== null && draw !== null && away !== null) odds.push({bookmaker, market: '1x2', line: null, priceHome: home, priceDraw: draw, priceAway: away, priceOver: null, priceUnder: null});
  }
  for (const key of keys) {
    const matchOu = key.match(/^(.+)([<>])2\.5$/);
    if (!matchOu) continue;
    const bookmaker = matchOu[1];
    if (odds.some(item => item.bookmaker === bookmaker && item.market === 'ou25')) continue;
    const over = numeric(row[`${bookmaker}>2.5`]);
    const under = numeric(row[`${bookmaker}<2.5`]);
    if (over !== null && under !== null) odds.push({bookmaker, market: 'ou25', line: 2.5, priceHome: null, priceDraw: null, priceAway: null, priceOver: over, priceUnder: under});
  }
  for (const key of keys) {
    const matchAh = key.match(/^(.+)AHh$/);
    if (!matchAh) continue;
    const bookmaker = matchAh[1];
    const line = numeric(row[key]);
    const home = numeric(row[`${bookmaker}AHH`]);
    const away = numeric(row[`${bookmaker}AHA`]);
    if (line !== null && home !== null && away !== null) odds.push({bookmaker, market: 'ah', line, priceHome: home, priceDraw: null, priceAway: away, priceOver: null, priceUnder: null});
  }
  return odds;
}

function loadGroups(dir, options) {
  const selected = options.competition ? new Set(options.competition.split(',').map(item => item.trim().toUpperCase()).filter(Boolean)) : null;
  const groups = new Map();
  for (const file of listCsvFiles(dir)) {
    const code = path.basename(file, '.csv').toUpperCase();
    if (selected && !selected.has(code)) continue;
    const competition = competitionForCode(code);
    const season = seasonLabel(seasonHintForFile(dir, file, options));
    const startYear = Number(season.slice(0, 4));
    if (startYear < options.fromSeason) continue;
    const key = `${competition}|${season}`;
    if (!groups.has(key)) groups.set(key, {competition, season, rows: []});
    const rows = parseFootballDataCsv(fs.readFileSync(file, 'utf8'));
    rows.forEach((row, index) => {
      const match = matchFromRow(row, {code, season, index});
      if (match) groups.get(key).rows.push(match);
    });
  }
  return [...groups.values()];
}

function enrichGroup(db, group, matches) {
  const sourceRows = db.prepare(`SELECT source_match_id AS sourceMatchId, match_id AS matchId FROM football_source_matches
    WHERE source = ? AND season_label = ?`).all(SOURCE, group.season);
  const bySource = new Map(sourceRows.map(row => [row.sourceMatchId, row.matchId]));
  const insertStats = db.prepare(`INSERT INTO football_match_team_stats
    (match_id, team_id, source, shots, shots_on_target, corners, fouls, yellow_cards, red_cards, xg)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(match_id, team_id, source) DO UPDATE SET shots = excluded.shots, shots_on_target = excluded.shots_on_target,
      corners = excluded.corners, fouls = excluded.fouls, yellow_cards = excluded.yellow_cards, red_cards = excluded.red_cards, xg = excluded.xg`);
  const insertOdds = db.prepare(`INSERT INTO football_match_odds
    (match_id, source, bookmaker, market, snapshot, line, price_home, price_draw, price_away, price_over, price_under)
    VALUES (?, ?, ?, ?, 'close', ?, ?, ?, ?, ?, ?)
    ON CONFLICT(match_id, source, bookmaker, market, snapshot) DO UPDATE SET line = excluded.line, price_home = excluded.price_home,
      price_draw = excluded.price_draw, price_away = excluded.price_away, price_over = excluded.price_over, price_under = excluded.price_under`);
  let stats = 0; let odds = 0; const warnings = [];
  transaction(db, () => {
    for (const match of matches) {
      const matchId = bySource.get(match.sourceMatchId);
      if (!matchId) { warnings.push(`${match.sourceMatchId}: held because a team could not be linked`); continue; }
      const canonical = db.prepare('SELECT home_team_id AS homeTeamId, away_team_id AS awayTeamId FROM football_matches WHERE id = ?').get(matchId);
      if (!canonical) continue;
      const teamStats = statsForMatch(match);
      for (const [side, teamId] of [['home', canonical.homeTeamId], ['away', canonical.awayTeamId]]) {
        const value = teamStats[side];
        insertStats.run(matchId, teamId, SOURCE, value.shots, value.shotsOnTarget, value.corners, value.fouls, value.yellowCards, value.redCards, value.xg);
        stats += 1;
      }
      for (const value of oddsForMatch(match)) {
        insertOdds.run(matchId, SOURCE, value.bookmaker, value.market, value.line, value.priceHome, value.priceDraw, value.priceAway, value.priceOver, value.priceUnder);
        odds += 1;
      }
    }
  });
  return {stats, odds, warnings};
}

function importFootballDataDirectory(db, options = {}) {
  const parsed = {...parseArgs([]), ...options};
  let groups;
  try {
    groups = loadGroups(parsed.dir, parsed);
  } catch (error) {
    if (parsed.dryRun && /^football-data directory does not exist: /.test(error.message)) return {dryRun: true, groups: [], warnings: [error.message]};
    throw error;
  }
  const summaries = groups.map(group => ({competition: group.competition, season: group.season, matches: group.rows.length}));
  if (parsed.dryRun) return {dryRun: true, groups: summaries};
  const results = groups.map(group => {
    const matches = group.rows.map(match => ({...match, row: undefined}));
    const imported = importSourceSeason(db, {source: SOURCE, competition: group.competition, seasonLabel: group.season, matches});
    const enrichment = enrichGroup(db, group, group.rows);
    return {...imported, statsWritten: enrichment.stats, oddsWritten: enrichment.odds, warnings: enrichment.warnings};
  });
  return {dryRun: false, groups: summaries, results};
}

function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const options = parseArgs(argv);
  if (options.help) { log('Usage: npm run import-football-data -- --dir data/football-data [--competition E0] [--season 2526] [--from-season 2020] [--dry-run]'); return {help: true}; }
  const database = env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(database);
  try { const result = importFootballDataDirectory(db, options); log(JSON.stringify({database, ...result})); return result; }
  finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { console.error(`football-data import failed: ${error.message}`); process.exitCode = 1; }
}

module.exports = {COMPETITION_CODES, parseArgs, parseFootballDataCsv, seasonLabel, statsForMatch, oddsForMatch, importFootballDataDirectory, main};
