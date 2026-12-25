'use strict';

const TEAM_NOISE_TOKENS = new Set(['bc', 'bk', 'kk', 'jk', 'fc', 'sk', 'cb', 'ac', 'as', 'sc', 'club', 'team', 'basket', 'basketball',
  'fuzul', 'tarfin', 'ibi', 'mozzart', 'bet', 'ldlc', 'aktor', 'meridianbet', 'kosner', 'rapyd', 'armani']);
const GENERIC_SINGLE_TEAM_TOKENS = new Set(['real', 'hapoel', 'club', 'basket', 'team']);

const NBA_TEAM_ALIASES = new Map([
  ['la clippers', 'los angeles clippers'],
  ['lac', 'los angeles clippers'],
  ['la lakers', 'los angeles lakers'],
  ['lal', 'los angeles lakers'],
  ['ny knicks', 'new york knicks'],
  ['no pelicans', 'new orleans pelicans'],
  ['gs warriors', 'golden state warriors'],
  ['sa spurs', 'san antonio spurs'],
  ['okc thunder', 'oklahoma city thunder'],
  ['phx suns', 'phoenix suns'],
]);

function normalizeTeamName(value, {league = null} = {}) {
  const cleaned = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/olympiakos/g, 'olympiacos').replace(/milano/g, 'milan')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  const isNba = String(league || '').trim().toUpperCase() === 'NBA';
  const aliased = isNba ? (NBA_TEAM_ALIASES.get(cleaned) || cleaned) : cleaned;
  const tokens = aliased.split(/\s+/).filter(Boolean)
    .filter(token => !TEAM_NOISE_TOKENS.has(token));
  return tokens.join(' ');
}

// NCAA provider names are school names, so an extra word names another school or
// campus: "New Mexico State", "Penn State Berks", "Rhode Island Anchormen".
function isSchoolLeague(league) {
  return /^ncaa\b/i.test(String(league || '').trim());
}

// Callers that match without a league keep doing so for every other competition.
function schoolMatchOptions(league) {
  return isSchoolLeague(league) ? {league} : {};
}

function teamNamesMatch(left, right, options = {}) {
  const leftTokens = normalizeTeamName(left, options).split(' ').filter(Boolean);
  const rightTokens = normalizeTeamName(right, options).split(' ').filter(Boolean);
  if (!leftTokens.length || !rightTokens.length) return false;
  if (leftTokens.join(' ') === rightTokens.join(' ')) return true;
  if (isSchoolLeague(options.league)) return false;
  const rightSet = new Set(rightTokens);
  const common = leftTokens.filter(token => rightSet.has(token));
  if (common.length >= 2 && common.length === Math.min(leftTokens.length, rightTokens.length)) return true;
  if (common.length === 1 && Math.min(leftTokens.length, rightTokens.length) === 1
    && common[0].length >= 6 && !GENERIC_SINGLE_TEAM_TOKENS.has(common[0])) return true;
  return false;
}

module.exports = {normalizeTeamName, schoolMatchOptions, teamNamesMatch};
