'use strict';

const {SPORTS} = require('./keys');
const {listCompetitionCatalog, syncCompetitionRegistry} = require('./platform/competition-store');

function handleCompetitionRequest(db, url, send) {
  if (url.pathname !== '/api/competitions') return false;
  const sport = url.searchParams.get('sport');
  if (sport !== null && !SPORTS.includes(sport)) return send(400, {error: 'sport must be football or basketball'}), true;
  const activeText = url.searchParams.get('activeOnly') || 'false';
  if (!['true', 'false', '1', '0'].includes(activeText)) return send(400, {error: 'activeOnly must be true or false'}), true;
  const season = url.searchParams.get('season');
  if (season !== null && !/^\d{4}(?:\/\d{2})?$/.test(season)) return send(400, {error: 'season must be YYYY or YYYY/YY'}), true;
  syncCompetitionRegistry(db);
  return send(200, {sport, season, competitions: listCompetitionCatalog(db, {sport, activeOnly: ['true', '1'].includes(activeText), season})}), true;
}

module.exports = {handleCompetitionRequest};
