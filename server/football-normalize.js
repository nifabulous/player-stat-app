'use strict';

// Pure normalization for football sources: names, team keys, competitions, season labels and birth dates.
// Nothing here touches the database, so every rule can be tested in isolation.

const {P1_FOOTBALL_TARGETS} = require('./football/competition-targets');

const STOP_TOKENS = new Set([
  'de', 'da', 'do', 'dos', 'das', 'del', 'la', 'le', 'van', 'von', 'der', 'den',
  'al', 'el', 'bin', 'ibn', 'junior', 'jr', 'filho', 'neto',
]);

const TEAM_NOISE = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'club', 'cd', 'ud', 'sd', 'fk', 'sk', 'bk', 'the']);
const TEAM_WORDS = new Map([['utd', 'united']]);

const BASE_COMPETITIONS = {
  'premier-league': {name: 'Premier League', country: 'England', kind: 'league', format: 'split', aliases: []},
  'la-liga': {name: 'La Liga', country: 'Spain', kind: 'league', format: 'split', aliases: ['LaLiga']},
  'bundesliga': {name: 'Bundesliga', country: 'Germany', kind: 'league', format: 'split', aliases: ['1. Bundesliga']},
  'serie-a': {name: 'Serie A', country: 'Italy', kind: 'league', format: 'split', aliases: []},
  'ligue-1': {name: 'Ligue 1', country: 'France', kind: 'league', format: 'split', aliases: []},
  'eredivisie': {name: 'Eredivisie', country: 'Netherlands', kind: 'league', format: 'split', aliases: []},
  'primeira-liga': {name: 'Primeira Liga', country: 'Portugal', kind: 'league', format: 'split', aliases: ['Liga Portugal']},
  'belgian-pro-league': {name: 'Belgian Pro League', country: 'Belgium', kind: 'league', format: 'split', aliases: []},
  'scottish-premiership': {name: 'Scottish Premiership', country: 'Scotland', kind: 'league', format: 'split', aliases: []},
  'turkish-super-lig': {name: 'Turkish Super Lig', country: 'Turkey', kind: 'league', format: 'split', aliases: ['Super Lig']},
  'austrian-bundesliga': {name: 'Austrian Bundesliga', country: 'Austria', kind: 'league', format: 'split', aliases: []},
  'swiss-super-league': {name: 'Swiss Super League', country: 'Switzerland', kind: 'league', format: 'split', aliases: []},
  'saudi-pro-league': {name: 'Saudi Pro League', country: 'Saudi Arabia', kind: 'league', format: 'split', aliases: []},
  'liga-mx': {name: 'Liga MX', country: 'Mexico', kind: 'league', format: 'split', aliases: []},
  'mls': {name: 'Major League Soccer', country: 'United States', kind: 'league', format: 'calendar', aliases: ['Major League Soccer (MLS)', 'MLS']},
  'brazilian-serie-a': {name: 'Brazilian Serie A', country: 'Brazil', kind: 'league', format: 'calendar', aliases: []},
  'argentine-liga-profesional': {name: 'Argentine Liga Profesional', country: 'Argentina', kind: 'league', format: 'calendar', aliases: ['Primera LPF']},
  'j1-league': {name: 'J1 League', country: 'Japan', kind: 'league', format: 'calendar', aliases: []},
  'k-league-1': {name: 'K League 1', country: 'South Korea', kind: 'league', format: 'calendar', aliases: ['K-League 1']},
  'chinese-super-league': {name: 'Chinese Super League', country: 'China', kind: 'league', format: 'calendar', aliases: []},
  'uefa-champions-league': {name: 'UEFA Champions League', country: null, kind: 'cup', format: 'split', aliases: ['Champions League']},
  'uefa-europa-league': {name: 'UEFA Europa League', country: null, kind: 'cup', format: 'split', aliases: ['Europa League']},
  'uefa-conference-league': {name: 'UEFA Conference League', country: null, kind: 'cup', format: 'split', aliases: ['Conference League', 'UEFA Europa Conference League', 'Europa Conference League']},
  'uefa-nations-league': {name: 'UEFA Nations League', country: null, kind: 'international', format: 'split', aliases: []},
  'fifa-world-cup': {name: 'FIFA World Cup', country: null, kind: 'international', format: 'calendar', aliases: []},
  'uefa-euro': {name: 'UEFA Euro', country: null, kind: 'international', format: 'calendar', aliases: []},
  'copa-america': {name: 'Copa America', country: null, kind: 'international', format: 'calendar', aliases: []},
  'africa-cup-of-nations': {name: 'African Cup of Nations', country: null, kind: 'international', format: 'calendar', aliases: ['Africa Cup of Nations', 'AFCON']},
  // Expanded daily slate and English U21 competitions (Flashscore verified 2026-12-23).
  'egypt-premier-league': {name: 'Egyptian Premier League', country: 'Egypt', kind: 'league', format: 'split', aliases: ['Egypt Premier League']},
  'morocco-botola-pro': {name: 'Botola Pro', country: 'Morocco', kind: 'league', format: 'split', aliases: ['Morocco Botola Pro']},
  'saudi-division-1': {name: 'Saudi Division 1', country: 'Saudi Arabia', kind: 'league', format: 'split', aliases: ['Division 1 Saudi Arabia']},
  'saudi-super-cup': {name: 'Saudi Super Cup', country: 'Saudi Arabia', kind: 'cup', format: 'split', aliases: []},
  'turkish-cup': {name: 'Turkish Cup', country: 'Turkey', kind: 'cup', format: 'split', aliases: ['Ziraat Turkish Cup']},
  'greek-cup': {name: 'Greek Cup', country: 'Greece', kind: 'cup', format: 'split', aliases: []},
  'liga-portugal-2': {name: 'Liga Portugal 2', country: 'Portugal', kind: 'league', format: 'split', aliases: ['Portugal Liga 2']},
  'scottish-championship': {name: 'Scottish Championship', country: 'Scotland', kind: 'league', format: 'split', aliases: []},
  'uae-pro-league': {name: 'UAE Pro League', country: 'United Arab Emirates', kind: 'league', format: 'split', aliases: ['UAE League']},
  'iran-persian-gulf-pro-league': {name: 'Persian Gulf Pro League', country: 'Iran', kind: 'league', format: 'split', aliases: ['Iran Pro League']},
  'english-premier-league-2': {name: 'Premier League 2', country: 'England', kind: 'league', format: 'split', aliases: ['PL2', 'English U21 Premier League 2']},
  'english-pdl-u21': {name: 'Professional Development League', country: 'England', kind: 'league', format: 'split', aliases: ['PDL U21', 'English PDL U21']},
  'english-premier-league-cup': {name: 'Premier League Cup', country: 'England', kind: 'cup', format: 'split', aliases: ['PL Cup U21']},
};

// The P1 targets are the single list of what football should support. A target already covered by the literal above
// (its name or an alias is a registered name) gives that entry its extra names; any other target is registered from the
// list. Names are matched exactly after normalization, so a name that two competitions would share is rejected.
function registryFromTargets(base) {
  const owner = new Map();
  for (const [id, meta] of Object.entries(base)) for (const name of [meta.name, ...meta.aliases]) owner.set(normalizeText(name), id);
  const merged = Object.fromEntries(Object.entries(base).map(([id, meta]) => [id, {...meta, aliases: [...meta.aliases]}]));
  const added = {};
  for (const target of P1_FOOTBALL_TARGETS) {
    const names = [target.name, ...target.aliases];
    const matches = new Set(names.map(name => owner.get(normalizeText(name))).filter(Boolean));
    if (matches.size > 1) throw new Error(`football target "${target.key}" matches several registered competitions: ${[...matches].join(', ')}`);
    const id = matches.size ? [...matches][0] : target.key;
    if (!matches.size) {
      if (merged[id] || added[id]) throw new Error(`football competition id "${id}" is already registered`);
      added[id] = {name: target.name, country: target.country, kind: target.kind, format: target.format, aliases: []};
    }
    const entry = merged[id] || added[id];
    for (const name of names) {
      const key = normalizeText(name);
      if (owner.has(key) && owner.get(key) !== id) throw new Error(`football competition name "${name}" is claimed by ${owner.get(key)} and ${id}`);
      if (owner.get(key) === id || key === normalizeText(entry.name)) continue;
      entry.aliases.push(name);
      owner.set(key, id);
    }
    owner.set(normalizeText(entry.name), id);
  }
  return {...merged, ...added};
}

const COMPETITIONS = Object.freeze(registryFromTargets(BASE_COMPETITIONS));
// Competitions registered before the P1 targets were added. Importers that resolve names through the registry use this
// to keep their scope until each new competition has had a reviewed import.
const ESTABLISHED_COMPETITION_IDS = Object.freeze(new Set(Object.keys(BASE_COMPETITIONS)));

// A canonical kickoff is a UTC ISO instant or nothing. FBref supplies only a bare local time such as "20:00",
// which has no date or zone; stored as a timestamp it sorts and compares wrongly against ISO cutoffs. A value
// with an offset is converted to UTC because history compares kickoffs to cutoffs as text.
const ZONED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
function normalizeKickoff(value) {
  const text = String(value ?? '').trim();
  if (!ZONED_INSTANT.test(text)) return null;
  // Date.parse rolls an impossible day such as 02-30 into the next month, so check the calendar date itself.
  const [year, month, day] = text.slice(0, 10).split('-').map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function nameTokens(name) {
  const text = normalizeText(name);
  return text ? text.split(' ') : [];
}

function significantTokens(name) {
  return nameTokens(name).filter(token => !STOP_TOKENS.has(token));
}

function sharesSignificantToken(left, right) {
  const tokens = new Set(significantTokens(left));
  return significantTokens(right).some(token => tokens.has(token));
}

function sameTokenSet(left, right) {
  const a = [...new Set(significantTokens(left))].sort();
  const b = [...new Set(significantTokens(right))].sort();
  return a.length > 0 && a.length === b.length && a.every((token, index) => token === b[index]);
}

function teamKey(name) {
  return nameTokens(name)
    .map(token => TEAM_WORDS.get(token) || token)
    .filter(token => !TEAM_NOISE.has(token))
    .join(' ');
}

const COMPETITION_BY_NAME = new Map();
for (const [id, meta] of Object.entries(COMPETITIONS)) {
  for (const name of [meta.name, ...meta.aliases]) COMPETITION_BY_NAME.set(normalizeText(name), id);
}

function competitionId(name) {
  const id = COMPETITION_BY_NAME.get(normalizeText(name));
  if (!id) throw new Error(`unknown football competition "${name}"; add it to COMPETITIONS in server/football-normalize.js`);
  return id;
}

function seasonFormat(id, startYear) {
  const meta = COMPETITIONS[id];
  if (!meta) throw new Error(`unknown football competition id "${id}"`);
  if (id === 'j1-league' && startYear >= 2026) return 'split';
  return meta.format;
}

function splitSeason(startYear) {
  return {label: `${startYear}/${String((startYear + 1) % 100).padStart(2, '0')}`, format: 'split'};
}

function calendarSeason(year) {
  return {label: String(year), format: 'calendar'};
}

function normalizeSeason({source, competitionId: id, label}) {
  const text = String(label ?? '').trim();
  let match = text.match(/^(\d{4})[/-](\d{4})$/);
  if (match) {
    const start = Number(match[1]);
    if (Number(match[2]) !== start + 1) throw new Error(`season "${label}" does not span consecutive years`);
    return splitSeason(start);
  }
  match = text.match(/^(\d{4})\/(\d{2})$/);
  if (match) {
    const start = Number(match[1]);
    if (Number(match[2]) !== (start + 1) % 100) throw new Error(`season "${label}" does not span consecutive years`);
    return splitSeason(start);
  }
  match = text.match(/^(\d{4})$/);
  if (match) {
    const year = Number(match[1]);
    if (source === 'fbref') return seasonFormat(id, year - 1) === 'split' ? splitSeason(year - 1) : calendarSeason(year);
    return seasonFormat(id, year) === 'split' ? splitSeason(year) : calendarSeason(year);
  }
  throw new Error(`unrecognized season label "${label}" from ${source}`);
}

function isoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''));
}

function birthDateFromAge(age, matchDate) {
  const match = String(age ?? '').trim().match(/^(\d{1,2})-(\d{1,3})$/);
  if (!match || !isoDate(matchDate)) return null;
  const date = new Date(`${matchDate}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() - Number(match[1]));
  date.setUTCDate(date.getUTCDate() - Number(match[2]));
  return date.toISOString().slice(0, 10);
}

function ageDaysFromAge(age) {
  const match = String(age ?? '').trim().match(/^(\d{1,2})-(\d{1,3})$/);
  return match ? Math.round(Number(match[1]) * 365.25 + Number(match[2])) : null;
}

function fbrefPlayerKey({name, birthDate, fbrefTeamId, seasonLabel}) {
  const base = normalizeText(name);
  return birthDate ? `${base}|${birthDate}` : `${base}|${fbrefTeamId}|${seasonLabel}`;
}

function shiftDate(date, days) {
  if (!isoDate(date)) throw new Error(`expected YYYY-MM-DD, got "${date}"`);
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

module.exports = {
  ESTABLISHED_COMPETITION_IDS,
  STOP_TOKENS,
  normalizeKickoff,
  COMPETITIONS,
  normalizeText,
  nameTokens,
  significantTokens,
  sharesSignificantToken,
  sameTokenSet,
  teamKey,
  competitionId,
  seasonFormat,
  normalizeSeason,
  birthDateFromAge,
  ageDaysFromAge,
  fbrefPlayerKey,
  shiftDate,
  isoDate,
};
