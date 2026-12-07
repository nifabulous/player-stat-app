'use strict';

// Imports the frozen FBref parquet release after it has been exported to per-season CSVs. The
// exporter keeps parquet as the durable raw source; this reader only needs the standard-library CSV
// parser and writes through the canonical football importer.

const fs = require('node:fs/promises');
const path = require('node:path');
const {openDb} = require('./db');
const {parseCsv, fbrefPosition, filterPannadataMatches} = require('./providers/fbref');
const {
  competitionId, normalizeSeason, birthDateFromAge, ageDaysFromAge, fbrefPlayerKey,
} = require('./football-normalize');
const {importSourceSeason} = require('./football-import');

const STAT_FILES = Object.freeze(['summary', 'passing', 'defense', 'misc', 'keeper']);
const STAT_FIELDS = Object.freeze([
  'MatchURL', 'match_url', 'Player', 'player', 'Team', 'team', 'Pos', 'pos', 'Age', 'age', 'Min', 'min',
  'Gls', 'gls', 'Ast', 'ast', 'Sh', 'sh', 'SoT', 'so_t', 'Og', 'og', 'Own_Goals',
  'CrdY', 'crd_y', 'CrdR', 'crd_r', 'xG_Expected', 'x_g', 'xG', 'xA', 'x_a', 'xAG', 'xAG_Expected',
  'Cmp_Total', 'cmp', 'Att_Total', 'att', 'Cmp_Passes', 'Att_Passes', 'KP', 'kp',
  'Tkl_Tackles', 'Tkl', 'tkl', 'Int', 'int', 'Fls', 'fls', 'Off', 'off',
  'Won_Aerial_Duels', 'won', 'Lost_Aerial_Duels', 'lost', 'SoTA_Shot_Stopping', 'so_ta',
  'Saves_Shot_Stopping', 'saves', 'is_home',
]);
const META_FIELDS = Object.freeze([
  'fbref_id', 'match_url', 'MatchURL', 'match_date', 'Match_Date', 'home_team', 'Home_Team', 'away_team',
  'Away_Team', 'home_score', 'Home_Score', 'away_score', 'Away_Score', 'home_team_id', 'Home_Team_ID',
  'away_team_id', 'Away_Team_ID', 'kickoff_time', 'Kickoff_Time', 'league', 'League', 'season', 'Season',
]);

function value(row, ...names) {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null && String(row[name]).trim() !== '') return row[name];
  }
  return null;
}

function numberOrNull(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim().replace(/%$/, '');
  if (!text || text === '-' || text.toLowerCase() === 'na') return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function stringOrNull(raw) {
  const text = String(raw ?? '').trim();
  return text || null;
}

function csvPath(root, country, seasonEndYear, filename) {
  const seasonDir = path.basename(root) === `${country}_${seasonEndYear}` ? root : path.join(root, `${country}_${seasonEndYear}`);
  return path.join(seasonDir, filename);
}

async function readCsv(filename, fields, includeRow = () => true) {
  let text;
  try {
    text = await fs.readFile(filename, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`FBref export file not found: ${filename}`);
    throw new Error(`FBref export read failed for ${filename}: ${error.message}`);
  }
  return parseCsv(text, includeRow, fields);
}

function rowKey(row) {
  // Keeper rows do not carry a position in the keeper table. Position is therefore not identity;
  // match, player, team and age are stable across all five stat tables.
  return [value(row, 'MatchURL', 'match_url'), value(row, 'Player', 'player'), value(row, 'Team', 'team'),
    value(row, 'Age', 'age')].map(part => String(part ?? '').trim()).join('|');
}

function mergeRows(rowsByType) {
  const rows = new Map();
  for (const type of STAT_FILES) {
    for (const row of rowsByType[type] || []) {
      const key = rowKey(row);
      if (!key || key.startsWith('|||')) continue;
      rows.set(key, {...(rows.get(key) || {}), ...row});
    }
  }
  return [...rows.values()];
}

function metadataRow(row) {
  const matchUrl = stringOrNull(value(row, 'match_url', 'MatchURL'));
  if (!matchUrl) return null;
  const date = stringOrNull(value(row, 'match_date', 'Match_Date'));
  const homeName = stringOrNull(value(row, 'home_team', 'Home_Team'));
  const awayName = stringOrNull(value(row, 'away_team', 'Away_Team'));
  if (!date || !homeName || !awayName) return null;
  return {
    url: matchUrl,
    sourceMatchId: stringOrNull(value(row, 'fbref_id')) || matchUrl,
    date,
    home: {sourceTeamId: stringOrNull(value(row, 'home_team_id', 'Home_Team_ID')) || `name:${homeName}`, name: homeName, score: numberOrNull(value(row, 'home_score', 'Home_Score'))},
    away: {sourceTeamId: stringOrNull(value(row, 'away_team_id', 'Away_Team_ID')) || `name:${awayName}`, name: awayName, score: numberOrNull(value(row, 'away_score', 'Away_Score'))},
    kickoffTime: stringOrNull(value(row, 'kickoff_time', 'Kickoff_Time')),
    sourceUrl: matchUrl,
  };
}

function lineStats(row, position) {
  const won = numberOrNull(value(row, 'Won_Aerial_Duels', 'won'));
  const lost = numberOrNull(value(row, 'Lost_Aerial_Duels', 'lost'));
  const isKeeper = position === 'GK';
  return {
    goals: numberOrNull(value(row, 'Gls', 'gls')),
    own_goals: numberOrNull(value(row, 'Og', 'og', 'Own_Goals')),
    assists: numberOrNull(value(row, 'Ast', 'ast')),
    shots: numberOrNull(value(row, 'Sh', 'sh')),
    shots_on_target: numberOrNull(value(row, 'SoT', 'so_t')),
    shots_outside_box: null,
    key_passes: numberOrNull(value(row, 'KP', 'kp')),
    passes: numberOrNull(value(row, 'Att_Total', 'att', 'Att_Passes')),
    passes_completed: numberOrNull(value(row, 'Cmp_Total', 'cmp', 'Cmp_Passes')),
    tackles: numberOrNull(value(row, 'Tkl_Tackles', 'Tkl', 'tkl')),
    interceptions: numberOrNull(value(row, 'Int', 'int')),
    aerials_attempted: won === null || lost === null ? null : won + lost,
    aerials_won: won,
    fouls: numberOrNull(value(row, 'Fls', 'fls')),
    offsides: numberOrNull(value(row, 'Off', 'off')),
    yellow_cards: numberOrNull(value(row, 'CrdY', 'crd_y')),
    red_cards: numberOrNull(value(row, 'CrdR', 'crd_r')),
    xg: numberOrNull(value(row, 'xG_Expected', 'x_g', 'xG')),
    xa: numberOrNull(value(row, 'xA', 'x_a', 'xAG_Expected', 'xAG')),
    shots_on_target_faced: isKeeper ? numberOrNull(value(row, 'SoTA_Shot_Stopping', 'so_ta')) : null,
    xgot_faced: null,
    saves: isKeeper ? numberOrNull(value(row, 'Saves_Shot_Stopping', 'saves')) : null,
    rating: null,
  };
}

async function readExportedFbrefSeason({dataDir, country = 'ENG', seasonEndYear, competition, source = 'fbref'} = {}) {
  if (!dataDir) throw new Error('dataDir is required for FBref parquet imports');
  if (seasonEndYear === undefined || seasonEndYear === null || String(seasonEndYear).trim() === '') throw new Error('seasonEndYear is required');
  const canonicalCompetition = competition || ({ENG: 'Premier League', ESP: 'La Liga', GER: 'Bundesliga', ITA: 'Serie A', FRA: 'Ligue 1'}[String(country).toUpperCase()]);
  if (!canonicalCompetition) throw new Error(`competition is required for FBref country ${country}`);
  const canonicalCompetitionId = competitionId(canonicalCompetition);
  const normalized = normalizeSeason({source: 'fbref', competitionId: canonicalCompetitionId, label: String(seasonEndYear)});
  const metadata = (await readCsv(csvPath(dataDir, country, seasonEndYear, 'metadata.csv'), META_FIELDS)).map(metadataRow).filter(Boolean);
  if (!metadata.length) throw new Error(`FBref export has no match metadata for ${country} ${seasonEndYear}`);
  const metadataByUrl = new Map(metadata.map(row => [row.url, row]));
  const rowsByType = {};
  for (const type of STAT_FILES) {
    const filename = csvPath(dataDir, country, seasonEndYear, `${country}_M_1st_${type}_player_advanced_match_stats.csv`);
    rowsByType[type] = await readCsv(filename, STAT_FIELDS, row => {
      const rowSeason = value(row, 'Season_End_Year', 'season_end_year');
      return rowSeason === null || String(rowSeason).trim() === String(seasonEndYear).trim();
    });
  }
  const linesByUrl = new Map();
  for (const row of mergeRows(rowsByType)) {
    const url = stringOrNull(value(row, 'MatchURL', 'match_url'));
    const meta = metadataByUrl.get(url);
    const minutes = numberOrNull(value(row, 'Min', 'min'));
    const name = stringOrNull(value(row, 'Player', 'player'));
    const teamName = stringOrNull(value(row, 'Team', 'team'));
    if (!meta || !name || !teamName || minutes === null || minutes <= 0) continue;
    const isHome = String(value(row, 'is_home', 'Home_Away') ?? '').toLowerCase() === 'true'
      || String(value(row, 'Home_Away') ?? '').toLowerCase() === 'home';
    const sourceTeamId = isHome ? meta.home.sourceTeamId : meta.away.sourceTeamId;
    const position = fbrefPosition(value(row, 'Pos', 'pos'));
    const birthDate = birthDateFromAge(value(row, 'Age', 'age'), meta.date);
    const sourcePlayerId = fbrefPlayerKey({name, birthDate, fbrefTeamId: sourceTeamId, seasonLabel: normalized.label});
    const line = {
      sourcePlayerId, sourceTeamId, name, birthDate, ageDays: ageDaysFromAge(value(row, 'Age', 'age')),
      position, minutes, stats: lineStats(row, position),
    };
    if (!linesByUrl.has(url)) linesByUrl.set(url, []);
    linesByUrl.get(url).push(line);
  }
  let matches = metadata.map(meta => ({
    sourceMatchId: meta.sourceMatchId, date: meta.date, kickoffTime: meta.kickoffTime, status: 'finished',
    neutralVenue: false, sourceUrl: meta.sourceUrl, home: meta.home, away: meta.away, lines: linesByUrl.get(meta.url) || [],
  }));
  const filterInput = matches.map(match => ({id: match.sourceMatchId, date: match.date, teams: [match.home.sourceTeamId, match.away.sourceTeamId], lines: match.lines}));
  const pannadataDomestic = new Set(['ENG', 'ESP', 'GER', 'ITA', 'FRA']);
  const filterSource = source === 'fbref' && pannadataDomestic.has(String(country).toUpperCase()) ? 'fbref-pannadata' : source;
  const filteredIds = new Set(filterPannadataMatches(filterInput, filterSource).map(match => match.id));
  matches = matches.filter(match => filteredIds.has(match.sourceMatchId));
  return {source, competition: canonicalCompetition, seasonLabel: normalized.label, matches};
}

async function importFbrefParquetSeason(db, options = {}) {
  const input = await readExportedFbrefSeason(options);
  const result = importSourceSeason(db, {
    source: input.source, competition: input.competition, seasonLabel: input.seasonLabel, matches: input.matches,
    // UEFA competitions have no country to constrain team linking. The local FBref release has
    // stable team names, so the importer records an exact, competition-scoped alias when one
    // global entity is an unambiguous match; ambiguous names remain held for review.
    allowExactCountrylessAliases: input.source === 'fbref'
      && ['uefa-champions-league', 'uefa-europa-league'].includes(competitionId(input.competition)),
  }, {now: options.now});
  return {...result, source: input.source};
}

module.exports = {STAT_FILES, readExportedFbrefSeason, importFbrefParquetSeason};

async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const args = [...argv];
  const readFlag = name => {
    const index = args.findIndex(arg => arg === name || String(arg).startsWith(`${name}=`));
    if (index < 0) return null;
    const value = args[index] === name ? args[index + 1] : String(args[index]).slice(name.length + 1);
    args.splice(index, args[index] === name ? 2 : 1);
    return value || null;
  };
  const dataDir = readFlag('--dir') || env.PSL_FBREF_EXPORT_DIR || path.join(__dirname, '..', 'data', 'fbref-pannadata', 'exported');
  const country = readFlag('--country') || 'ENG';
  const seasonEndYear = readFlag('--season');
  const competition = readFlag('--competition') || undefined;
  if (!seasonEndYear) throw new Error('usage: npm run import-fbref-parquet -- --season YEAR [--country CODE] [--dir DATA_DIR] [--competition NAME]');
  const database = env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(database);
  try {
    const result = await importFbrefParquetSeason(db, {dataDir: path.resolve(dataDir), country, seasonEndYear, competition});
    log(JSON.stringify({database, ...result}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`FBref parquet import failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports.main = main;
