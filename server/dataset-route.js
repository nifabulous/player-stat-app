'use strict';

const {readHistoricalDataset, readSport, listHistoricalDatasets} = require('./db');
const {toDataset} = require('./dataset');
const {classifyRookies} = require('./rookies');
const {getCompetition} = require('./platform/competition-registry');

function scopedDataset(db, {sport, competition = null, season = null} = {}) {
  const catalogItem = competition ? getCompetition(sport, String(competition).split(':').pop()) : null;
  const label = catalogItem?.label || competition;
  const live = readSport(db, sport);
  const liveCompetition = live.meta.competition || (sport === 'basketball' ? 'NBA' : 'Premier League');
  if (live.players.length && (!label || liveCompetition === label) && (!season || live.meta.season === season)) return toDataset(live, {rookieByPlayerId: classifyRookies(db, live)});
  const snapshot = listHistoricalDatasets(db, sport).find(item => (!label || item.competition === label) && (!season || item.season === season));
  if (!snapshot) return null;
  const stored = readHistoricalDataset(db, snapshot.id);
  const historical = stored?.data?.dataset;
  if (!historical) return null;
  const raw = {sport, meta: {source: historical.source || stored.source, season: historical.season || stored.season, syncedAt: historical.syncedAt || stored.importedAt, coverage: historical.coverage ? JSON.stringify(historical.coverage) : null}, teams: historical.teams, players: historical.players, splits: historical.splits};
  return toDataset(raw, {rookieByPlayerId: classifyRookies(db, raw)});
}

function handleDatasetRequest({db, url, memoByDbVersion, send}) {
  if (url.pathname !== '/api/dataset') return false;
  const sport = url.searchParams.get('sport');
  if (!['football', 'basketball'].includes(sport)) return send(400, {error: 'sport must be football or basketball'}), true;
  const competition = url.searchParams.get('competition');
  const season = url.searchParams.get('season');
  if (season !== null && !/^\d{4}(?:\/\d{2})?$/.test(season)) return send(400, {error: 'season must be YYYY or YYYY/YY'}), true;
  const dataset = memoByDbVersion(db, `dataset|${JSON.stringify([sport, competition, season])}`, () => {
    if (competition || season) return scopedDataset(db, {sport, competition, season});
    const raw = readSport(db, sport);
    return raw.players.length === 0 ? null : toDataset(raw, {rookieByPlayerId: classifyRookies(db, raw)});
  });
  if (!dataset) return send(404, {error: `No ${sport} data yet. Run "npm run seed" for sample data or "npm run sync" for live data.`}), true;
  return send(200, dataset, 'application/json; charset=utf-8', {cacheControl: 'private, max-age=30, stale-while-revalidate=60'}), true;
}

module.exports = {handleDatasetRequest, scopedDataset};
