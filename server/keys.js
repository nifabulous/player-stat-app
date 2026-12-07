'use strict';

// Raw count fields stored for each player against each opponent. Percentages and per-90 rates are
// derived from these in the browser, so every provider only has to supply counts.
const FOOTBALL_KEYS = ['apps', 'min', 'sh', 'sot', 'sob', 'g', 'a', 'kp', 'pa', 'pcomp', 'tk', 'ic',
  'awatt', 'awon', 'fo', 'off', 'yc', 'rc', 'xgT', 'xaT', 'sotf', 'sv'];
const BASKETBALL_KEYS = ['gp', 'min', 'fga', 'fgm', 'tpa', 'tpm', 'fta', 'ftm', 'reb', 'ast', 'stl', 'blk', 'tov'];
// These are optional provider fields. They are kept out of the legacy golden
// dataset contract when a source never reports them, but are accepted and
// carried whenever a feed supplies them.
const BASKETBALL_OPTIONAL_KEYS = ['pf', 'q1pts'];
const SPORTS = ['football', 'basketball'];

function keysFor(sport) {
  if (sport === 'football') return FOOTBALL_KEYS;
  if (sport === 'basketball') return BASKETBALL_KEYS;
  throw new Error(`unknown sport: ${sport}`);
}

module.exports = {FOOTBALL_KEYS, BASKETBALL_KEYS, BASKETBALL_OPTIONAL_KEYS, SPORTS, keysFor};
