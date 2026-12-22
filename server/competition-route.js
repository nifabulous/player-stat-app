'use strict';

const {SPORTS} = require('./keys');
const {listCompetitionCatalog, syncCompetitionRegistry} = require('./platform/competition-store');
const {listHistoricalDatasets, readSportMeta} = require('./db');
const {memoByDbVersion} = require('./read-cache');

// The registry is part of the code, so one sync for each process is enough. A write on every read would also discard
// every payload in read-cache.js. The server calls this at startup; a handler built without it syncs on first use.
const synced = new WeakSet();
function ensureCompetitionRegistry(db) {
  // The report worker reads through a connection that cannot write; the server has synced by then.
  if (synced.has(db) || db.prepare('PRAGMA query_only').get().query_only) return;
  syncCompetitionRegistry(db);
  synced.add(db);
}

// Every page load asks for this listing, and it counts each season's players and matches.
function cachedHistoricalDatasets(db, sport) {
  const datasets = memoByDbVersion(db, 'historical-datasets', () => listHistoricalDatasets(db));
  return sport ? datasets.filter(dataset => dataset.sport === sport) : datasets;
}

function handleCompetitionRequest(db, url, send) {
  if (url.pathname !== '/api/competitions') return false;
  const sport = url.searchParams.get('sport');
  if (sport !== null && !SPORTS.includes(sport)) return send(400, {error: 'sport must be football or basketball'}), true;
  const activeText = url.searchParams.get('activeOnly') || 'false';
  if (!['true', 'false', '1', '0'].includes(activeText)) return send(400, {error: 'activeOnly must be true or false'}), true;
  const season = url.searchParams.get('season');
  if (season !== null && !/^\d{4}(?:\/\d{2})?$/.test(season)) return send(400, {error: 'season must be YYYY or YYYY/YY'}), true;
  ensureCompetitionRegistry(db);
  const competitions = listCompetitionCatalog(db, {sport, activeOnly: ['true', '1'].includes(activeText), season});
  const historical = cachedHistoricalDatasets(db, sport);
  const liveSeason = sport ? readSportMeta(db, sport).season : null;
  const enriched = competitions.map(item => {
    const seasons = new Set(historical.filter(row => row.sport === item.sport && row.competition === item.label).map(row => row.season));
    if (liveSeason && item.id === (item.sport === 'basketball' ? 'basketball:nba' : 'football:premier-league')) seasons.add(liveSeason);
    return {...item, seasons: [...seasons].sort().reverse()};
  });
  return send(200, {sport, season, competitions: enriched}), true;
}

module.exports = {cachedHistoricalDatasets, ensureCompetitionRegistry, handleCompetitionRequest};
