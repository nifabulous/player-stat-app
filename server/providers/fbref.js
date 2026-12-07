'use strict';

const {fetchWithTimeout} = require('./fetch-utils');

// Reads the pre-scraped FBref match tables published by worldfootballR_data.
// The release assets are CSVs, so this adapter keeps the app Node-only while
// using the same worldfootballR-derived data as the R package's load_* helpers.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const RELEASE_BASE = 'https://github.com/JaseZiv/worldfootballR_data/releases/download/fb_advanced_match_stats';
const STAT_TYPES = ['summary', 'passing', 'defense', 'misc', 'keeper'];
const COMMON_FIELDS = [
  'MatchURL', 'League', 'Competition_Name', 'Match_Date', 'Date', 'Matchweek',
  'Home_Team', 'Away_Team', 'Team', 'Home_Away', 'Player', 'Player_Href',
  'Pos', 'Age', 'Min', 'Season_End_Year',
];
const FIELDS_BY_TYPE = {
  summary: [...COMMON_FIELDS, 'Gls', 'Ast', 'Sh', 'SoT', 'CrdY', 'CrdR', 'xG_Expected', 'xAG_Expected', 'xG', 'xA', 'xAG'],
  passing: [...COMMON_FIELDS, 'Cmp_Total', 'Att_Total', 'Cmp_Passes', 'Att_Passes', 'xAG', 'xA', 'KP'],
  defense: [...COMMON_FIELDS, 'Tkl_Tackles', 'Tkl', 'Int'],
  misc: [...COMMON_FIELDS, 'CrdY', 'CrdR', 'Fls', 'Off', 'Won_Aerial_Duels', 'Lost_Aerial_Duels', 'Int'],
  keeper: [...COMMON_FIELDS, 'SoTA_Shot_Stopping', 'Saves_Shot_Stopping'],
};

function fbrefAssetUrl(statType, country = 'ENG', tier = '1st', teamOrPlayer = 'player') {
  if (!STAT_TYPES.includes(statType)) throw new Error(`unsupported FBref stat type "${statType}"`);
  const code = String(country).trim().toUpperCase();
  const level = String(tier).trim();
  const side = String(teamOrPlayer).trim();
  return `${RELEASE_BASE}/${code}_M_${level}_${statType}_${side}_advanced_match_stats.csv`;
}

function fbrefPosition(raw) {
  const value = String(raw || '').trim().toUpperCase();
  const first = value.split(/[,/]/)[0].trim();
  if (['GK', 'G', 'GOALKEEPER'].includes(first)) return 'GK';
  if (['DF', 'D', 'CB', 'LB', 'RB', 'LWB', 'RWB', 'WB', 'DEFENDER'].includes(first)) return 'DF';
  if (['FW', 'F', 'ST', 'CF', 'LW', 'RW', 'W', 'FORWARD', 'ATTACKER'].includes(first)) return 'FW';
  if (['MF', 'M', 'DM', 'CM', 'AM', 'LM', 'RM', 'MIDFIELDER'].includes(first)) return 'MF';
  return 'MF';
}

function numberOrNull(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const value = String(raw).trim();
  if (!value || value === '-' || value.toLowerCase() === 'na') return null;
  const n = Number(value.replace(/%$/, ''));
  return Number.isFinite(n) ? n : null;
}

function count(raw) {
  return numberOrNull(raw);
}

function ageOrNull(raw) {
  const direct = numberOrNull(raw);
  if (direct !== null) return direct;
  const match = String(raw || '').trim().match(/^(\d{1,3})-/);
  return match ? Number(match[1]) : null;
}

function firstValue(row, names) {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null && String(row[name]).trim() !== '') return row[name];
  }
  return null;
}

function stableId(prefix, value) {
  const raw = String(value || '').trim();
  const digest = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  return `fbref-${prefix}-${digest}`;
}

function rowKey(row) {
  return [row.MatchURL, row.Player_Href || row.Player, row.Team].map(value => String(value || '').trim()).join('|');
}

// CSV parser with quoted-field and escaped-quote support. FBref tables contain
// commas in text fields, so splitting each line is not sufficient.
function parseCsv(text, includeRow = () => true, fields = null) {
  const output = [];
  let headers = null;
  let selectedHeaders = null;
  let selectedIndexes = null;
  let row = [];
  let cell = '';
  let quoted = false;

  const finishRow = () => {
    row.push(cell.replace(/\r$/, ''));
    cell = '';
    if (!headers) {
      headers = row.map(header => header.trim());
      selectedHeaders = fields ? fields.filter(field => headers.includes(field)) : headers;
      selectedIndexes = selectedHeaders.map(field => headers.indexOf(field));
      row = [];
      return;
    }
    if (!row.some(value => String(value).trim() !== '')) {
      row = [];
      return;
    }
    const record = Object.fromEntries(selectedHeaders.map((header, index) => [header, row[selectedIndexes[index]] ?? '']));
    if (includeRow(record)) output.push(record);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      finishRow();
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) finishRow();
  return output;
}

function mergeRows(rowsByType = {}) {
  const merged = new Map();
  for (const type of STAT_TYPES) {
    for (const row of rowsByType[type] || []) {
      const key = rowKey(row);
      if (!key || key.startsWith('||')) continue;
      merged.set(key, {...(merged.get(key) || {}), ...row});
    }
  }
  return [...merged.values()];
}

function matchMeta(row) {
  return {
    id: stableId('match', row.MatchURL),
    date: String(row.Match_Date || row.Date || '').trim(),
    url: row.MatchURL,
    home: String(row.Home_Team || '').trim(),
    away: String(row.Away_Team || '').trim(),
  };
}

function playerCounts(row) {
  const pos = fbrefPosition(row.Pos);
  const isKeeper = pos === 'GK';
  const won = numberOrNull(row.Won_Aerial_Duels);
  const lost = numberOrNull(row.Lost_Aerial_Duels);
  const xg = numberOrNull(firstValue(row, ['xG_Expected', 'xG']));
  const xa = numberOrNull(firstValue(row, ['xA', 'xAG', 'xAG_Expected']));
  return {
    apps: 1,
    min: count(row.Min),
    sh: count(row.Sh),
    sot: count(row.SoT),
    sob: null,
    g: count(row.Gls),
    a: count(row.Ast),
    kp: count(row.KP),
    pa: count(firstValue(row, ['Att_Total', 'Att_Passes'])),
    pcomp: count(firstValue(row, ['Cmp_Total', 'Cmp_Passes'])),
    tk: count(firstValue(row, ['Tkl_Tackles', 'Tkl'])),
    ic: count(row.Int),
    awatt: won === null || lost === null ? null : won + lost,
    awon: won,
    fo: count(row.Fls),
    off: count(row.Off),
    yc: count(row.CrdY),
    rc: count(row.CrdR),
    xgT: xg === null ? null : Number((xg * 10).toFixed(6)),
    xaT: xa === null ? null : Number((xa * 10).toFixed(6)),
    sotf: isKeeper ? numberOrNull(row.SoTA_Shot_Stopping) : null,
    sv: isKeeper ? numberOrNull(row.Saves_Shot_Stopping) : null,
  };
}

// The frozen pannadata archive includes promotion/relegation playoff legs in a
// handful of otherwise complete top-flight seasons. Those fixtures are not
// part of the league table, so remove low-participation playoff teams and any
// repeated home/away fixture before building the historical snapshot. Keep the
// rule scoped to the full pannadata release; partial worldfootballR seasons
// may legitimately have teams with only a few matches so they must be kept.
function filterPannadataMatches(matches, source) {
  if (source !== 'fbref-pannadata' || matches.length < 300) return matches;

  const teamMatches = new Map();
  for (const match of matches) {
    for (const teamId of match.teams) teamMatches.set(teamId, (teamMatches.get(teamId) || 0) + 1);
  }
  const playoffTeams = new Set([...teamMatches.entries()]
    .filter(([, count]) => count < 10)
    .map(([teamId]) => teamId));
  const regularSeason = matches.filter(match => !match.teams.some(teamId => playoffTeams.has(teamId)));

  const seenFixtures = new Set();
  return regularSeason
    .slice()
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)))
    .filter(match => {
      const fixture = `${match.teams[0]}|${match.teams[1]}`;
      if (seenFixtures.has(fixture)) return false;
      seenFixtures.add(fixture);
      return true;
    });
}

function parseFbrefDataset({country = 'ENG', tier = '1st', competition, seasonEndYear,
  source = 'fbref-worldfootballR', rowsByType = {}} = {}) {
  const rows = mergeRows(rowsByType);
  if (rows.length === 0) throw new Error('FBref data contains no player match rows');
  const matchesByUrl = new Map();
  const teamNames = new Set();
  const ages = {};
  const linesByMatch = new Map();

  for (const row of rows) {
    const meta = matchMeta(row);
    if (!meta.url || !meta.home || !meta.away || !meta.date) continue;
    teamNames.add(meta.home);
    teamNames.add(meta.away);
    const teamName = String(row.Team || '').trim();
    const min = count(row.Min);
    if (!teamName || min <= 0) continue;
    const playerId = stableId('player', row.Player_Href || `${country}|${row.Player}`);
    const teamId = stableId('team', `${country}|${teamName}`);
    if (!linesByMatch.has(meta.url)) linesByMatch.set(meta.url, []);
    linesByMatch.get(meta.url).push({
      playerId,
      name: String(row.Player || '').trim(),
      teamId,
      pos: fbrefPosition(row.Pos),
      rating: null,
      counts: playerCounts(row),
    });
    const age = ageOrNull(row.Age);
    if (age !== null) ages[playerId] = age;
    matchesByUrl.set(meta.url, meta);
  }

  const teams = [...teamNames].map(name => ({id: stableId('team', `${country}|${name}`), name}));
  const allMatches = [...matchesByUrl.values()].map(meta => ({
    id: meta.id,
    date: meta.date,
    teams: [stableId('team', `${country}|${meta.home}`), stableId('team', `${country}|${meta.away}`)],
    lines: linesByMatch.get(meta.url) || [],
  })).filter(match => match.lines.length > 0);
  const matches = filterPannadataMatches(allMatches, source);
  const usedTeamIds = new Set(matches.flatMap(match => match.teams));
  const first = rows.find(row => row.Competition_Name || row.League);
  const label = competition || first?.Competition_Name || first?.League || `${country} ${tier}`;
  const season = String(seasonEndYear ?? first?.Season_End_Year ?? '').trim();
  if (!season) throw new Error('FBref data is missing Season_End_Year');
  return {
    sport: 'football',
    source,
    competition: label,
    season,
    teams: teams.filter(team => usedTeamIds.has(team.id)),
    matches,
    ages,
    finishedMatches: matches.length,
  };
}

async function fetchCsv(url, fetchImpl, includeRow, fields) {
  let response;
  try {
    response = await fetchWithTimeout(fetchImpl, url, {headers: {accept: 'text/csv'}});
  } catch (error) {
    throw new Error(`FBref download failed for ${url}: ${error.message}`);
  }
  if (!response.ok) throw new Error(`FBref download returned HTTP ${response.status}`);
  return parseCsv(await response.text(), includeRow, fields);
}

function localFbrefAssetPath(dataDir, statType, country = 'ENG', tier = '1st', teamOrPlayer = 'player') {
  if (!STAT_TYPES.includes(statType)) throw new Error(`unsupported FBref stat type "${statType}"`);
  const code = String(country).trim().toUpperCase();
  const level = String(tier).trim();
  const side = String(teamOrPlayer).trim();
  return path.join(dataDir, `${code}_M_${level}_${statType}_${side}_advanced_match_stats.csv`);
}

async function readLocalFbrefDataset({dataDir, country = 'ENG', tier = '1st', seasonEndYear, competition,
  source = 'fbref-worldfootballR', statTypes = STAT_TYPES} = {}) {
  if (!dataDir) throw new Error('dataDir is required for local FBref imports');
  const rowsByType = {};
  for (const statType of statTypes) {
    const filename = localFbrefAssetPath(dataDir, statType, country, tier);
    let text;
    try {
      text = await fs.readFile(filename, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') throw new Error(`FBref local data file not found: ${filename}`);
      throw new Error(`FBref local data read failed for ${filename}: ${error.message}`);
    }
    rowsByType[statType] = parseCsv(
      text,
      row => String(row.Season_End_Year).trim() === String(seasonEndYear).trim(),
      FIELDS_BY_TYPE[statType],
    );
  }
  if (!(rowsByType.summary || []).length) {
    throw new Error(`FBref local data has no ${country} ${tier} rows for season ${seasonEndYear}`);
  }
  return parseFbrefDataset({country, tier, competition, seasonEndYear, source, rowsByType});
}

async function fetchFbrefDataset({country = 'ENG', tier = '1st', seasonEndYear, competition, dataDir, fetchImpl = globalThis.fetch,
  source = 'fbref-worldfootballR', statTypes = STAT_TYPES} = {}) {
  if (seasonEndYear === undefined || seasonEndYear === null || String(seasonEndYear).trim() === '') {
    throw new Error('seasonEndYear is required');
  }
  if (dataDir) return readLocalFbrefDataset({dataDir, country, tier, seasonEndYear, competition, source, statTypes});
  const rowsByType = {};
  for (const statType of statTypes) {
    rowsByType[statType] = await fetchCsv(
      fbrefAssetUrl(statType, country, tier),
      fetchImpl,
      row => String(row.Season_End_Year).trim() === String(seasonEndYear).trim(),
      FIELDS_BY_TYPE[statType],
    );
  }
  if (!(rowsByType.summary || []).length) {
    throw new Error(`FBref worldfootballR release has no ${country} ${tier} rows for season ${seasonEndYear}`);
  }
  return parseFbrefDataset({country, tier, competition, seasonEndYear, source, rowsByType});
}

module.exports = {
  STAT_TYPES,
  fbrefAssetUrl,
  localFbrefAssetPath,
  fbrefPosition,
  parseCsv,
  parseFbrefDataset,
  filterPannadataMatches,
  readLocalFbrefDataset,
  fetchFbrefDataset,
};
