'use strict';

const {listFootballMatchDatasets, listFootballMatches, footballMatchDetail} = require('./football-matches');
const {readHistoricalDataset} = require('./db');
const {handleFootballAvailabilityRequest, handleFootballLineupRequest} = require('./football-availability');
const {listFootballPredictions, evaluateFootballPredictions} = require('./football-predictions');
const {listFootballMarketQuotes} = require('./football-market-quotes');
const {evaluateFootballMarketQuotes, SUPPORTED_FAMILIES} = require('./football-market-evaluation');
const {listFootballPlayerProps, SUPPORTED_PROP_MARKETS} = require('./football-player-props');
const {buildFootballCanaryReport} = require('./football-canary');
const {buildDailyFootballSlipFromDb} = require('./football-daily-slip-loader');
const {parseStrictUtcMs} = require('./ledger-sequence');
const {SEASON_FLOOR, readFootballSeason, redirectSeasonId} = require('./football-table-store');

function handleFootballRequest({db, url, send, memoByDbVersion}) {
  if (url.pathname === '/api/football/match-datasets') {
    send(200, {datasets: memoByDbVersion(db, 'football-match-datasets', () => listFootballMatchDatasets(db))}, 'application/json; charset=utf-8', {cacheControl: 'private, max-age=300, stale-while-revalidate=600'});
    return true;
  }
  if (url.pathname === '/api/football/availability') {
    handleFootballAvailabilityRequest(db, url, send, 'private, max-age=30, stale-while-revalidate=60');
    return true;
  }
  if (url.pathname === '/api/football/lineups') {
    handleFootballLineupRequest(db, url, send, 'private, max-age=30, stale-while-revalidate=60');
    return true;
  }
  if (url.pathname === '/api/football/market-quotes') {
    const matchId = url.searchParams.get('matchId');
    const market = url.searchParams.get('market');
    const entityType = url.searchParams.get('entityType');
    const entityKey = url.searchParams.get('entityKey');
    const bookmaker = url.searchParams.get('bookmaker');
    const limitText = url.searchParams.get('limit') || '500';
    if (matchId !== null && !/^[A-Za-z0-9._:~-]+$/.test(matchId)) return send(400, {error: 'match id is invalid'});
    if (market !== null && !/^[A-Za-z][A-Za-z0-9_+.-]{1,80}$/.test(market)) return send(400, {error: 'market is invalid'});
    if (entityType !== null && !['match', 'team', 'player'].includes(entityType)) return send(400, {error: 'entityType is invalid'});
    if (entityKey !== null && entityKey.length > 160) return send(400, {error: 'entityKey is invalid'});
    if (bookmaker !== null && !/^[A-Za-z][A-Za-z0-9._-]{1,40}$/.test(bookmaker)) return send(400, {error: 'bookmaker is invalid'});
    if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 5000) return send(400, {error: 'limit must be between 1 and 5000'});
    return send(200, {quotes: listFootballMarketQuotes(db, {matchId, market, entityType, entityKey, bookmaker, limit: Number(limitText)})},
      'application/json; charset=utf-8', {cacheControl: 'private, max-age=30, stale-while-revalidate=60'});
  }
  if (url.pathname === '/api/football/market-evaluation') {
    const competition = url.searchParams.get('competition');
    const season = url.searchParams.get('season');
    const market = url.searchParams.get('market');
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (season !== null && !/^\d{4}(?:\/\d{2})?$/.test(season)) return send(400, {error: 'season is invalid'});
    if (market !== null && !SUPPORTED_FAMILIES.includes(market)) return send(400, {error: 'market is invalid'});
    for (const [label, value] of [['from', from], ['to', to]]) {
      if (value !== null && !Number.isFinite(Date.parse(value))) return send(400, {error: `${label} must be an ISO timestamp`});
    }
    return send(200, memoByDbVersion(db, `football-market-evaluation|${JSON.stringify([competition, season, market, from, to])}`, () =>
      evaluateFootballMarketQuotes(db, {competition, season, market, from, to})),
      'application/json; charset=utf-8', {cacheControl: 'private, max-age=30, stale-while-revalidate=60'});
  }
  if (url.pathname === '/api/football/player-props') {
    const matchId = url.searchParams.get('matchId');
    const competition = url.searchParams.get('competition');
    const season = url.searchParams.get('season');
    const market = url.searchParams.get('market');
    const minEdgeText = url.searchParams.get('minEdge');
    const limitText = url.searchParams.get('limit') || '100';
    const cutoffText = url.searchParams.get('cutoff');
    if (matchId !== null && !/^[A-Za-z0-9._:~-]+$/.test(matchId)) return send(400, {error: 'match id is invalid'});
    if (season !== null && !/^\d{4}(?:\/\d{2})?$/.test(season)) return send(400, {error: 'season is invalid'});
    if (market !== null && !SUPPORTED_PROP_MARKETS.includes(market)) return send(400, {error: 'market is invalid'});
    if (minEdgeText !== null && !Number.isFinite(Number(minEdgeText))) return send(400, {error: 'minEdge is invalid'});
    if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 2000) return send(400, {error: 'limit must be between 1 and 2000'});
    if (cutoffText !== null && !Number.isFinite(Date.parse(cutoffText))) return send(400, {error: 'cutoff must be an ISO timestamp'});
    try {
      const key = `football-player-props|${JSON.stringify([matchId, competition, season, market, minEdgeText, limitText, cutoffText])}`;
      const result = memoByDbVersion(db, key, () => listFootballPlayerProps(db, {
        matchId, competition, season, market,
        minEdge: minEdgeText === null ? -1 : Number(minEdgeText),
        limit: Number(limitText),
        cutoffAt: cutoffText || new Date().toISOString(),
      }), {maxAgeMs: 60_000});
      return send(200, result, 'application/json; charset=utf-8', {cacheControl: 'private, max-age=30, stale-while-revalidate=60'});
    } catch (error) {
      return send(400, {error: error.message});
    }
  }
  if (url.pathname === '/api/football/daily-slip') {
    const bookmaker = url.searchParams.get('bookmaker') || 'sportybet';
    const minEdgeText = url.searchParams.get('minEdge');
    const parlayStakeText = url.searchParams.get('parlayStake');
    const singleStakeText = url.searchParams.get('singleStake');
    if (!/^[A-Za-z][A-Za-z0-9._-]{1,40}$/.test(bookmaker)) return send(400, {error: 'bookmaker is invalid'});
    const rawAsOf = url.searchParams.get('asOf');
    if (rawAsOf !== null && !Number.isFinite(parseStrictUtcMs(rawAsOf))) return send(400, {error: 'asOf must be a valid ISO timestamp'});
    const effectiveAsOf = rawAsOf || new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
    const minEdge = minEdgeText === null ? 0.02 : Number(minEdgeText);
    if (!Number.isFinite(minEdge) || minEdge <= 0) return send(400, {error: 'minEdge must be strictly positive'});
    const parlayStake = parlayStakeText === null ? null : Number(parlayStakeText);
    const singleStake = singleStakeText === null ? null : Number(singleStakeText);
    try {
      const key = `football-daily-slip|${JSON.stringify([bookmaker, effectiveAsOf, minEdge, parlayStake, singleStake])}`;
      const result = memoByDbVersion(db, key, () => buildDailyFootballSlipFromDb(db, {
        bookmaker, asOf: effectiveAsOf, minEdge, parlayStake, singleStake,
      }));
      return send(200, result, 'application/json; charset=utf-8', {cacheControl: 'private, max-age=30, stale-while-revalidate=60'});
    } catch (error) {
      return send(400, {error: error.message});
    }
  }
  if (url.pathname === '/api/football/canary') {
    const competition = url.searchParams.get('competition') || 'Premier League';
    const season = url.searchParams.get('season') || '2026/27';
    const now = url.searchParams.get('now') || new Date().toISOString();
    const toleranceText = url.searchParams.get('toleranceMinutes') || '10';
    if (!/^\d{4}(?:\/\d{2})?$/.test(season)) return send(400, {error: 'season is invalid'});
    if (!Number.isFinite(Date.parse(now))) return send(400, {error: 'now must be an ISO timestamp'});
    if (!/^\d+$/.test(toleranceText) || Number(toleranceText) < 1 || Number(toleranceText) > 60) return send(400, {error: 'toleranceMinutes must be between 1 and 60'});
    try { return send(200, buildFootballCanaryReport(db, {competition, season, now, toleranceMinutes: Number(toleranceText)})); }
    catch (error) { return send(400, {error: error.message}); }
  }
  if (url.pathname === '/api/football/predictions' || url.pathname === '/api/football/predictions/evaluation') {
    const competition = url.searchParams.get('competition') || 'Premier League';
    const season = url.searchParams.get('season') || '2026/27';
    if (!/^\d{4}\/\d{2}$/.test(season) && !/^\d{4}$/.test(season)) return send(400, {error: 'season is invalid'});
    const runId = url.searchParams.get('runId');
    if (runId !== null && !/^[A-Za-z0-9._~-]+$/.test(runId)) return send(400, {error: 'run id is invalid'});
    const status = url.searchParams.get('status') || 'all';
    if (!['all', 'settled', 'unsettled'].includes(status)) return send(400, {error: 'status must be all, settled, or unsettled'});
    try {
      if (url.pathname.endsWith('/evaluation')) {
        return send(200, memoByDbVersion(db, `football-evaluation|${JSON.stringify([competition, season, runId, status])}`, () =>
          evaluateFootballPredictions(db, {competition, season, runId, status})));
      }
      const limitText = url.searchParams.get('limit') || '100';
      if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 2000) return send(400, {error: 'limit must be between 1 and 2000'});
      return send(200, memoByDbVersion(db, `football-predictions|${JSON.stringify([competition, season, runId, status, limitText])}`, () =>
        listFootballPredictions(db, {competition, season, runId, status, limit: Number(limitText)})), 'application/json; charset=utf-8', {cacheControl: 'private, max-age=30, stale-while-revalidate=60'});
    } catch (error) {
      return send(400, {error: error.message});
    }
  }
  const footballMatchPath = url.pathname.match(/^\/api\/football\/matches\/([^/]+)$/);
  if (url.pathname !== '/api/football/matches' && !footballMatchPath) return false;
  const datasetText = url.searchParams.get('dataset');
  if (!datasetText || !/^\d+$/.test(datasetText) || !Number.isSafeInteger(Number(datasetText)) || Number(datasetText) < 1) {
    return send(400, {error: 'dataset must be a positive integer'});
  }
  const requestedDatasetId = Number(datasetText);
  const canonicalId = requestedDatasetId >= SEASON_FLOOR ? requestedDatasetId : redirectSeasonId(db, requestedDatasetId);
  const snapshot = canonicalId ? readFootballSeason(db, canonicalId, {withMatches: true}) : readHistoricalDataset(db, requestedDatasetId);
  if (!snapshot || snapshot.sport !== 'football') return send(404, {error: 'football dataset not found'});
  if (!Array.isArray(snapshot.data.matches) || snapshot.data.matches.length === 0) return send(404, {error: 'this dataset has no match-level data'});
  if (!footballMatchPath) return send(200, listFootballMatches(snapshot), 'application/json; charset=utf-8', {cacheControl: 'private, max-age=300, stale-while-revalidate=600'});
  let matchId;
  try { matchId = decodeURIComponent(footballMatchPath[1]); } catch { return send(400, {error: 'match id is invalid'}); }
  const detail = footballMatchDetail(snapshot, matchId);
  return detail ? send(200, detail, 'application/json; charset=utf-8', {cacheControl: 'private, max-age=300, stale-while-revalidate=600'}) : send(404, {error: 'match not found'});
}

module.exports = {handleFootballRequest};
