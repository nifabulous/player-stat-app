'use strict';
// Decides where each sport's data comes from. Sample data is the default and needs no keys.
// Live sources read their key, league and season from environment variables. Nothing is written into code.
const apiFootball = require('./api-football');
const apiNba = require('./api-nba');

class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'ConfigError'; }
}

const SETTINGS = {
  football: {
    sourceEnv: 'PSL_FOOTBALL_SOURCE', keyEnv: 'PSL_API_FOOTBALL_KEY',
    leagueEnv: 'PSL_FOOTBALL_LEAGUE', seasonEnv: 'PSL_FOOTBALL_SEASON', defaultLeague: '',
    sources: {
      sample: null,
      'api-football': {site: 'API-Football', baseUrl: 'https://v3.football.api-sports.io', provider: apiFootball},
    },
  },
  basketball: {
    sourceEnv: 'PSL_BASKETBALL_SOURCE', keyEnv: 'PSL_API_NBA_KEY',
    leagueEnv: 'PSL_BASKETBALL_LEAGUE', seasonEnv: 'PSL_BASKETBALL_SEASON', defaultLeague: 'standard',
    sources: {
      sample: null,
      'api-nba': {site: 'API-NBA', baseUrl: 'https://v2.nba.api-sports.io', provider: apiNba},
    },
  },
};

// Seasons start in late summer or autumn, so from July on the current season is the year it starts in.
function defaultSeasonYear(now = new Date()) {
  return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

function settingsFor(sport, env = process.env, now = new Date()) {
  const s = SETTINGS[sport];
  if (!s) throw new ConfigError(`Unknown sport "${sport}". Use football or basketball.`);
  const source = (env[s.sourceEnv] || 'sample').trim();
  if (!Object.prototype.hasOwnProperty.call(s.sources, source)) {
    throw new ConfigError(`${s.sourceEnv} must be one of: ${Object.keys(s.sources).join(', ')} (got "${source}").`);
  }
  const info = s.sources[source];
  return {
    sport,
    source,
    sourceEnv: s.sourceEnv,
    site: info ? info.site : null,
    baseUrl: info ? info.baseUrl : null,
    provider: info ? info.provider : null,
    key: (env[s.keyEnv] || '').trim(),
    keyEnv: s.keyEnv,
    league: (env[s.leagueEnv] || s.defaultLeague).trim(),
    leagueEnv: s.leagueEnv,
    season: (env[s.seasonEnv] || String(defaultSeasonYear(now))).trim(),
    seasonEnv: s.seasonEnv,
  };
}

// Stops a live sync before it spends a request when a setting is missing. Sample settings pass through.
function requireLive(s) {
  if (s.source === 'sample') return s;
  if (!s.key) {
    throw new ConfigError(`${s.keyEnv} is not set. Add your ${s.site} key to .env (see .env.example), `
      + `or set ${s.sourceEnv}=sample to keep using sample data.`);
  }
  if (!s.league) throw new ConfigError(`${s.leagueEnv} is not set. Set it to the ${s.site} league id for the competition.`);
  return s;
}

module.exports = {ConfigError, SETTINGS, defaultSeasonYear, settingsFor, requireLive};
