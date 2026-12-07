'use strict';

const {HistoryImportError} = require('../history');

function parseMinutes(raw) {
  const value = String(raw ?? '').trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.round(Number(value));
  const match = /^(\d+):(\d{1,2})$/.exec(value);
  return match ? Math.round(Number(match[1]) + Number(match[2]) / 60) : 0;
}

function numberOrNull(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value === '-') return null;
  const number = Number(value.replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

// Flashscore renders zero-count basketball stats as "-". Those are known
// zeros, not missing values, so treating them as null would poison season
// aggregates and every metric derived from them.
function numberOrZero(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value === '-') return 0;
  const number = Number(value.replace(',', '.'));
  return Number.isFinite(number) ? number : 0;
}

function parseFlashscorePlayerProfile(text) {
  const match = /(?:^|\n)Age:\s*(?:\n\s*)?(\d{1,3})(?=\s|\n|$)/i.exec(String(text ?? ''));
  return match ? Number(match[1]) : null;
}

function parseScoreText(text) {
  const value = String(text ?? '');
  const match = /(?:^|\n)(\d+)\n-\n(\d+)(?:\n|$)/.exec(value);
  if (!match) throw new HistoryImportError('Flashscore match score is unavailable');
  return [Number(match[1]), Number(match[2])];
}

function initials(name) {
  return String(name || '')
    .replace(/&/g, ' and ')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(word => word[0].toUpperCase())
    .join('');
}

const NBA_CODE_NAMES = {
  ATL: 'Atlanta Hawks', BOS: 'Boston Celtics', BKN: 'Brooklyn Nets', BRO: 'Brooklyn Nets', CHA: 'Charlotte Hornets',
  CHI: 'Chicago Bulls', CLE: 'Cleveland Cavaliers', DAL: 'Dallas Mavericks', DEN: 'Denver Nuggets',
  DET: 'Detroit Pistons', GSW: 'Golden State Warriors', HOU: 'Houston Rockets', IND: 'Indiana Pacers',
  LAC: 'Los Angeles Clippers', LAL: 'Los Angeles Lakers', MEM: 'Memphis Grizzlies', MIA: 'Miami Heat',
  MIL: 'Milwaukee Bucks', MIN: 'Minnesota Timberwolves', NOP: 'New Orleans Pelicans', NYK: 'New York Knicks',
  OKC: 'Oklahoma City Thunder', ORL: 'Orlando Magic', PHI: 'Philadelphia 76ers', PHX: 'Phoenix Suns', PHO: 'Phoenix Suns',
  POR: 'Portland Trail Blazers', SAC: 'Sacramento Kings', SAS: 'San Antonio Spurs', TOR: 'Toronto Raptors',
  UTA: 'Utah Jazz', WAS: 'Washington Wizards',
};

function playerIdFromHref(href, fallback) {
  const parts = String(href || '').split('/').filter(Boolean);
  const raw = parts.length ? parts[parts.length - 1] : fallback;
  return `flashscore-player-${raw || 'unknown'}`;
}

function titleSlugPart(raw) {
  const value = String(raw || '').toLowerCase();
  const special = {og: 'OG', jr: 'Jr.', sr: 'Sr.', ii: 'II', iii: 'III', iv: 'IV'};
  return special[value] || value.replace(/^[a-z]/, letter => letter.toUpperCase());
}

// Flashscore's player links use a surname-first slug, while the visible table uses an initial.
// Keeping the expanded name makes searches such as "Shai Gilgeous-Alexander" work in the app.
function fullNameFromHref(href, fallback) {
  const parts = String(href || '').split('/').filter(Boolean);
  const slug = parts.length > 1 && parts.at(-2) !== 'player' ? parts.at(-2) : '';
  const words = slug.split('-').filter(Boolean);
  if (words.length < 2) return String(fallback || '').trim();
  const given = titleSlugPart(words.at(-1));
  const surname = words.slice(0, -1).map(titleSlugPart).join('-');
  return `${given} ${surname}`;
}

function teamIdFromCode(code, teams, teamCodes = {}) {
  if (teamCodes[code]) return teamCodes[code];
  const normalized = String(code || '').trim().toUpperCase();
  const found = teams.find(team => initials(team.name) === normalized || initials(team.name).slice(-3) === normalized ||
    NBA_CODE_NAMES[normalized] === team.name);
  return found ? found.id : null;
}

function parseFlashscoreLine(row, teams, teamCodes = {}) {
  if (!row || !Array.isArray(row.values) || row.values.length < 12) {
    throw new HistoryImportError('Flashscore player row is incomplete');
  }
  const teamId = teamIdFromCode(row.team, teams, teamCodes);
  if (!teamId) throw new HistoryImportError(`Flashscore player row has unknown team "${row.team}"`);
  const values = row.values;
  const points = numberOrZero(values[0]);
  return {
    playerId: playerIdFromHref(row.href, `${row.team}-${row.name}`.toLowerCase().replace(/\W+/g, '-')),
    name: fullNameFromHref(row.href, row.name),
    teamId,
    pos: null,
    rating: null,
    points,
    counts: {
      gp: 1,
      min: parseMinutes(values[3]),
      fga: numberOrZero(values[5]),
      fgm: numberOrZero(values[4]),
      tpa: numberOrZero(values[9]),
      tpm: numberOrZero(values[8]),
      fta: numberOrZero(values[11]),
      ftm: numberOrZero(values[10]),
      reb: numberOrZero(values[1]),
      ast: numberOrZero(values[2]),
      stl: numberOrZero(values[16]),
      blk: numberOrZero(values[18]),
      tov: numberOrZero(values[17]),
    },
  };
}

function parseFlashscoreMatchPage({id, date, sourceUrl, teams, scoreText, playerRows, teamCodes = {}}) {
  if (!Array.isArray(teams) || teams.length !== 2) throw new HistoryImportError('Flashscore match must have two teams');
  const [home, away] = parseScoreText(scoreText);
  const lines = (playerRows || []).map(row => parseFlashscoreLine(row, teams, teamCodes));
  if (lines.length === 0) throw new HistoryImportError('Flashscore match has no player rows');
  return {
    id: String(id),
    date: String(date),
    sourceUrl: String(sourceUrl || ''),
    teams: teams.map(team => team.id),
    score: {home, away},
    lines,
  };
}

module.exports = {
  parseFlashscoreMatchPage,
  parseFlashscoreLine,
  parseFlashscorePlayerProfile,
  parseMinutes,
  parseScoreText,
  numberOrNull,
  numberOrZero,
  fullNameFromHref,
};

