'use strict';

const {SPORTS} = require('./keys');
const {listCompetitionCatalog, syncCompetitionRegistry} = require('./platform/competition-store');
const {listHistoricalDatasets, readSportMeta} = require('./db');

function handleCompetitionRequest(db, url, send) {
  if (url.pathname !== '/api/competitions') return false;
  const sport = url.searchParams.get('sport');
  if (sport !== null && !SPORTS.includes(sport)) return send(400, {error: 'sport must be football or basketball'}), true;
  const activeText = url.searchParams.get('activeOnly') || 'false';
  if (!['true', 'false', '1', '0'].includes(activeText)) return send(400, {error: 'activeOnly must be true or false'}), true;
  const season = url.searchParams.get('season');
  if (season !== null && !/^\d{4}(?:\/\d{2})?$/.test(season)) return send(400, {error: 'season must be YYYY or YYYY/YY'}), true;
  syncCompetitionRegistry(db);
  const competitions = listCompetitionCatalog(db, {sport, activeOnly: ['true', '1'].includes(activeText), season});
  const historical = listHistoricalDatasets(db, sport || undefined);
  const liveSeason = sport ? readSportMeta(db, sport).season : null;
  const enriched = competitions.map(item => {
    const seasons = new Set(historical.filter(row => row.sport === item.sport && row.competition === item.label).map(row => row.season));
    if (liveSeason && item.id === (item.sport === 'basketball' ? 'basketball:nba' : 'football:premier-league')) seasons.add(liveSeason);
    return {...item, seasons: [...seasons].sort().reverse()};
  });
  return send(200, {sport, season, competitions: enriched}), true;
}

module.exports = {handleCompetitionRequest};
