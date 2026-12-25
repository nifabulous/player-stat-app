'use strict';
// Web server: serves the page and a small JSON API over the database.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {openDb, readSport, readSportMeta, countPlayers, readHistoricalDataset} = require('./db');
const {toDataset} = require('./dataset');
const {listFootballMatchDatasets} = require('./football-matches');
const {listPlayerPhotos} = require('./player-photos');
const {SPORTS} = require('./keys');
const {seedSample} = require('./seed');
const {loadDotEnv} = require('./env');
const {getPlayerGameLog, getGameCenter, listBasketballGames, getDataHealth} = require('./research-queries');
const {listPredictions, getPredictionDetail, listDailySlate, listPlayerPredictionHistory, evaluatePredictions} = require('./predictions');
const {getPredictionTrainingReadiness} = require('./prediction-training');
const {getPredictionModelHealth} = require('./prediction-health');
const {handleMonitoringRequest} = require('./monitoring-route');
const {listUnresolvedPlayerIdentities} = require('./identity-review');
const {listInjuryReports} = require('./injury-reports');
const {writeResponse} = require('./http-response');
const {readJsonBody} = require('./request-body'); const {recordUsage} = require('./usage-log');
const {memoByDbVersion} = require('./read-cache');
const {createBackgroundReports, defaultReportUrls} = require('./background-reports');
const {identityKeyResolver} = require('./player-names');
const {listMarketLines} = require('./market-lines');
const {handleMarketHistoryRequest} = require('./market-history-route');
const {listTeamLogos} = require('./team-logos');
const {projectTeamMarkets} = require('./team-prediction');
const {handlePredictionStreaksRequest} = require('./prediction-streaks-route');
const {simulateSameGameMulti, learnSameGameCorrelations} = require('./same-game-multi');
const {handleTicketPlanRequest} = require('./ticket-plan-route');
const {handleTicketExportRequest} = require('./ticket-export-route');
const {handlePredictionLedgerRequest} = require('./prediction-ledger-route'); const {handlePerformanceRequest} = require('./performance-route');
const {handlePredictionIntegrityRequest} = require('./prediction-integrity-route');
const {handleEdgesRequest} = require('./edges-route');
const {DEFAULT_TIME_ZONE} = require('./prediction-schedule');
const {createMarketCaptureScheduler} = require('./market-capture-scheduler');
const {runFootballMarketCaptureCycle} = require('./football-market-capture-cycle');
const {runSportyBetBasketballCaptureCycle} = require('./sportybet-basketball-capture');
const {runBasketballResultsRefresh} = require('./refresh-basketball-results');
const {handleFootballRequest} = require('./football-route');
const {handleAgentInsightsRequest} = require('./agent-insights-route'); const {cachedHistoricalDatasets, ensureCompetitionRegistry, handleCompetitionRequest} = require('./competition-route'); const {handleDatasetRequest} = require('./dataset-route');
const PUBLIC_DIR = path.join(__dirname, '..', 'public'); const PAGE = path.join(PUBLIC_DIR, 'index.html');
const MOTION_BUNDLE = path.join(__dirname, '..', 'node_modules', 'motion', 'dist', 'motion.js'); const STYLESHEETS = new Set(['theme.css', 'app.css', 'components.css', 'shell.css', 'today.css', 'performance.css', 'specialists.css', 'drawer.css', 'watchlist.css', 'phone-tables.css']);
const APP_MODULES = new Set(['ai-insights.js', 'ai-postgame.js', 'ai-strategy.js', 'ai-analyst.js', 'ai-three-pm.js', 'ai-pf.js', 'ai-stat-specialists.js', 'today-model.js', 'today.js', 'performance-charts.js', 'performance.js', 'watchlist-view.js', 'specialist-model.js', 'specialist-table.js', 'specialist-workspace.js', 'player-drawer-model.js', 'player-drawer.js', 'core.js', 'competition-manager.js', 'history.js', 'prediction-core.js', 'prediction-ledger.js', 'prediction-panels.js', 'football-predictions.js', 'prediction-ticket.js', 'edges-panel.js', 'views.js', 'module-loader.js', 'profile.js', 'basketball-lineup.js', 'match.js', 'runtime.js', 'bootstrap.js', 'basketball/workload-card.js', 'basketball/competition-profile.js', 'basketball/rotation-predictions.js', 'basketball/index.js']);
const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const SHORT_READ_CACHE = 'private, max-age=30, stale-while-revalidate=60';
const STABLE_READ_CACHE = 'private, max-age=300, stale-while-revalidate=600';
// Dataset route cache key remains memoByDbVersion(db, `dataset|scope`).
function publicFiles(directory) {
  return fs.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? publicFiles(file) : [file];
  });
}
function publicAssetVersion() {
  const hash = crypto.createHash('sha1');
  for (const file of publicFiles(PUBLIC_DIR).sort()) {
    hash.update(path.relative(PUBLIC_DIR, file));
    hash.update(fs.readFileSync(file));
  }
  return hash.digest('hex').slice(0, 12);
}
const PAGE_SOURCE = fs.readFileSync(PAGE, 'utf8');
const ASSET_VERSION = publicAssetVersion();
const LOCAL_ASSET = /(src|href)="(\/(?:app\/)?[A-Za-z0-9-]+\.js|\/styles\/[A-Za-z0-9-]+\.css)"/g;
function renderPage() {
  return PAGE_SOURCE
    .replaceAll('__PSL_ASSET_VERSION__', ASSET_VERSION)
    .replace(LOCAL_ASSET, (match, attribute, asset) => `${attribute}="${asset}?v=${ASSET_VERSION}"`);
}

function contentSecurityPolicy(html) {
  const inlineHashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(match => `'sha256-${crypto.createHash('sha256').update(match[1]).digest('base64')}'`);
  return [
    "default-src 'self'",
    `script-src 'self' ${inlineHashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https://a.espncdn.com",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const PAGE_HTML = renderPage();
const PAGE_HEADERS = {'content-security-policy': contentSecurityPolicy(PAGE_HTML), 'referrer-policy': 'same-origin'};

const JS = 'application/javascript; charset=utf-8';
const STATIC_ASSETS = new Map([
  ...['prediction-sort.js', 'view-state.js', 'interaction-scheduler.js', 'controls.js', 'motion-adapter.js', 'player-views.js', 'shell-nav.js', 'shell.js', 'watchlist.js', 'saved-views.js', 'a11y.js', 'phone-tables.js']
    .map(name => [`/${name}`, {body: fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8'), type: JS}]),
  ...[...STYLESHEETS].map(name => [`/styles/${name}`, {body: fs.readFileSync(path.join(PUBLIC_DIR, 'styles', name), 'utf8'), type: 'text/css; charset=utf-8'}]),
  ...[...APP_MODULES].map(name => [`/app/${name}`, {body: fs.readFileSync(path.join(PUBLIC_DIR, 'app', name), 'utf8'), type: JS}]),
]);
const MOTION_SOURCE = fs.existsSync(MOTION_BUNDLE) ? fs.readFileSync(MOTION_BUNDLE, 'utf8') : null;

function staticCache(url) {
  return url.searchParams.get('v') === ASSET_VERSION
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=60, stale-while-revalidate=300';
}
function send(res, status, body, type = 'application/json; charset=utf-8', options = {}) {
  return writeResponse(res._pslRequest || {headers: {}}, res, status, body, type, options);
}
function providerSettings(env) {
  return {
    football: env.PSL_FOOTBALL_SOURCE || 'sample',
    basketball: env.PSL_BASKETBALL_SOURCE || 'sample',
  };
}
function compactHistorySnapshot(snapshot, identityKey = () => '') {
  const historical = snapshot.data.dataset;
  const dataset = toDataset({
    sport: snapshot.sport,
    meta: {
      source: historical.source || snapshot.source,
      season: historical.season || snapshot.season,
      syncedAt: historical.syncedAt || snapshot.importedAt,
      coverage: historical.coverage ? JSON.stringify(historical.coverage) : null,
    },
    teams: historical.teams,
    players: historical.players,
    splits: historical.splits,
  });
  return {
    id: snapshot.id,
    sport: snapshot.sport,
    source: snapshot.source,
    competition: snapshot.competition,
    season: snapshot.season,
    importedAt: snapshot.importedAt,
    players: dataset.players.map(player => ({
      id: player.id,
      name: player.name,
      // One player across seasons and providers ("OG Anunoby" in hoopR, "Ogugua Anunoby-OG" in Flashscore).
      identityKey: identityKey(player.name),
      teamId: player.teamId,
      team: player.team,
      pos: player.pos,
      age: player.age,
      ...(typeof player.points === 'number' ? {points: player.points} : {}),
      counts: player.counts,
      vs: {},
    })),
  };
}
function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._~-]+$/.test(value);
}
function parsePage(url) {
  const season = url.searchParams.get('season');
  const limitText = url.searchParams.get('limit') ?? '50';
  const offsetText = url.searchParams.get('offset') ?? '0';
  if (season !== null && !/^\d{4}\/\d{2}$/.test(season)) throw new Error('season must be YYYY/YY');
  if (!/^\d+$/.test(limitText) || !/^\d+$/.test(offsetText)) throw new Error('limit and offset must be integers');
  const limit = Number(limitText);
  const offset = Number(offsetText);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be between 1 and 100');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) throw new Error('offset must be between 0 and 10000');
  return {season, limit, offset};
}
function pathId(value) {
  try { return decodeURIComponent(value); } catch { return null; }
}
function localHostAllowed(req) {
  const raw = String(req?.headers?.host || '').trim().toLowerCase();
  if (!raw) return true;
  const host = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw.split(':')[0];
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

// Builds the request handler. Takes the database and environment so tests can run it on an in-memory database.
function createHandler({db, env = process.env, reports = null}) {
  return async (req, res) => {
    res._pslRequest = req;
    if (!localHostAllowed(req)) return send(res, 421, {error: 'host not allowed'});
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return send(res, 400, {error: 'malformed request target'});
    }
    try {
      const allowedPost = req.method === 'POST' && ['/api/ticket-plan', '/api/ticket-export', '/api/slip-xray', '/api/agents/chat', '/api/agents/three-pm', '/api/agents/pf', '/api/agents/basketball-specialists', '/api/agents/basketball-games', '/api/agents/alternate-lines'].includes(url.pathname);
      if (req.method !== 'GET' && req.method !== 'HEAD' && !allowedPost) return send(res, 405, {error: 'method not allowed'});
      recordUsage(req, url, {env});

    if (reports?.handles(url) && await reports.respond(url, (...reply) => send(res, ...reply))) return;

    if (url.pathname === '/favicon.ico') {
      return send(res, 204, '', 'image/x-icon');
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return send(res, 200, PAGE_HTML, 'text/html; charset=utf-8', {headers: PAGE_HEADERS});
    }

    const asset = STATIC_ASSETS.get(url.pathname);
    if (asset) return send(res, 200, asset.body, asset.type, {cacheControl: staticCache(url)});

    if (url.pathname === '/motion.js') {
      if (MOTION_SOURCE === null) return send(res, 503, {error: 'Motion runtime is not installed'});
      return send(res, 200, MOTION_SOURCE, 'application/javascript; charset=utf-8', {immutable: true});
    }

    if (url.pathname.startsWith('/styles/') || url.pathname.startsWith('/app/')) return send(res, 404, {error: 'not found'});

    if (url.pathname === '/api/status') {
      const statusPayload = memoByDbVersion(db, 'status', () => {
        const canonicalFootballDatasets = listFootballMatchDatasets(db);
        const latestFootball = canonicalFootballDatasets.sort((a, b) => String(b.importedAt || '').localeCompare(String(a.importedAt || '')))[0];
        const sports = Object.fromEntries(SPORTS.map(sport => {
          const meta = readSportMeta(db, sport);
          const canonicalFootball = sport === 'football' ? latestFootball : null;
          return [sport, {
            source: canonicalFootball?.source || meta.source || null,
            season: canonicalFootball?.season || meta.season || null,
            syncedAt: canonicalFootball?.importedAt || meta.syncedAt || null,
            players: canonicalFootball?.players || countPlayers(db, sport),
          }];
        }));
        return {sports, providers: providerSettings(env)};
      });
      return send(res, 200, statusPayload);
    }

    if (handleCompetitionRequest(db, url, (status, body) => send(res, status, body))) return;

    if (url.pathname === '/api/data-health') {
      const limitText = url.searchParams.get('limit') ?? '20';
      if (!/^\d+$/.test(limitText)) return send(res, 400, {error: 'limit must be an integer'});
      const limit = Number(limitText);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return send(res, 400, {error: 'limit must be between 1 and 100'});
      }
      return send(res, 200, getDataHealth(db, {runLimit: limit}));
    }

    if (handleMonitoringRequest({db, url, send: (status, body) => send(res, status, body)})) return;

    if (url.pathname === '/api/agents/insights' || url.pathname === '/api/agents/effectiveness' || url.pathname === '/api/agents/selection-history' || url.pathname === '/api/agents/post-game' || url.pathname === '/api/agents/specialist-changes' || url.pathname === '/api/agents/player-changes' || url.pathname === '/api/agents/strategy' || url.pathname === '/api/agents/model-improvement' || url.pathname === '/api/agents/ticket-analysis' || url.pathname === '/api/agents/briefing' || url.pathname === '/api/agents/three-pm' || url.pathname === '/api/agents/three-pm/eval' || url.pathname === '/api/agents/pf' || url.pathname.startsWith('/api/agents/pf/') || url.pathname === '/api/agents/basketball-specialists' || url.pathname === '/api/agents/basketball-games' || url.pathname === '/api/agents/basketball-games/backtest' || url.pathname === '/api/agents/alternate-lines' || url.pathname === '/api/agents/chat') {
      return await handleAgentInsightsRequest({db, url, req, readJsonBody, send: (status, body) => send(res, status, body)});
    }

    if (url.pathname === '/api/identity-review') {
      const provider = url.searchParams.get('provider');
      if (provider !== null && !/^[A-Za-z0-9._-]+$/.test(provider)) return send(res, 400, {error: 'provider is invalid'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const resolution = url.searchParams.get('resolution') || 'unresolved';
      if (!['all', 'unresolved', 'name-team', 'reviewed', 'provider-id'].includes(resolution)) return send(res, 400, {error: 'resolution is invalid'});
      const createdAfter = url.searchParams.get('createdAfter');
      if (createdAfter !== null && (!Number.isFinite(Date.parse(createdAfter)) || createdAfter.length > 40)) return send(res, 400, {error: 'createdAfter must be an ISO timestamp'});
      const limitText = url.searchParams.get('limit') ?? '100';
      if (!/^\d+$/.test(limitText)) return send(res, 400, {error: 'limit must be an integer'});
      const limit = Number(limitText);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) return send(res, 400, {error: 'limit must be between 1 and 500'});
      const season = seasonText || readSportMeta(db, 'basketball').season || '2026/27';
      const identities = listUnresolvedPlayerIdentities(db, {provider, season, resolution, createdAfter, limit});
      return send(res, 200, {provider: provider || null, season, resolution, createdAfter: createdAfter || null, limit, total: identities.length, identities});
    }

    if (url.pathname === '/api/injuries') {
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const limitText = url.searchParams.get('limit') ?? '200';
      if (!/^\d+$/.test(limitText)) return send(res, 400, {error: 'limit must be an integer'});
      const limit = Number(limitText);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) return send(res, 400, {error: 'limit must be between 1 and 1000'});
      const snapshot = url.searchParams.get('snapshot') || 'latest';
      if (!['latest', 'all'].includes(snapshot)) return send(res, 400, {error: 'snapshot must be latest or all'});
      const season = seasonText || readSportMeta(db, 'basketball').season || '2026/27';
      const injuries = listInjuryReports(db, {season, limit, latestOnly: snapshot === 'latest'});
      return send(res, 200, {season, limit, snapshot, observedAt: injuries[0]?.observedAt || null, total: injuries.length, injuries});
    }

    if (url.pathname === '/api/predictions/training-readiness') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'predictions currently support basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const runId = url.searchParams.get('runId');
      if (runId !== null && !validId(runId)) return send(res, 400, {error: 'run id is invalid'});
      const season = seasonText || readSportMeta(db, sport).season || '2026/27';
      return send(res, 200, memoByDbVersion(db, `training-readiness|${JSON.stringify([sport, season, runId])}`, () => getPredictionTrainingReadiness(db, {sport, season, runId})));
    }

    if (url.pathname === '/api/predictions/health') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'predictions currently support basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const runId = url.searchParams.get('runId');
      if (runId !== null && !validId(runId)) return send(res, 400, {error: 'run id is invalid'});
      const season = seasonText || readSportMeta(db, sport).season || '2026/27';
      return send(res, 200, memoByDbVersion(db, `health|${sport}|${season}|${runId || ''}`, () => getPredictionModelHealth(db, {sport, season, runId})));
    }

    if (url.pathname === '/api/predictions/evaluation') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'predictions currently support basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const runId = url.searchParams.get('runId');
      if (runId !== null && !validId(runId)) return send(res, 400, {error: 'run id is invalid'});
      const scope = url.searchParams.get('scope') || 'run';
      if (!['run', 'season'].includes(scope)) return send(res, 400, {error: 'scope must be run or season'});
      const playerId = url.searchParams.get('playerId') || null;
      if (playerId !== null && !validId(playerId)) return send(res, 400, {error: 'player id is invalid'});
      const modelVersion = url.searchParams.get('modelVersion') || null;
      if (modelVersion !== null && !validId(modelVersion)) return send(res, 400, {error: 'model version is invalid'});
      const from = url.searchParams.get('from') || null;
      const to = url.searchParams.get('to') || null;
      for (const [label, value] of [['from', from], ['to', to]]) {
        if (value !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)))) {
          return send(res, 400, {error: `${label} must be YYYY-MM-DD`});
        }
      }
      const confidenceBand = url.searchParams.get('confidenceBand') || null;
      const status = url.searchParams.get('status') || 'all';
      if (!['all', 'settled', 'unsettled'].includes(status)) return send(res, 400, {error: 'status must be all, settled, or unsettled'});
      const season = seasonText || readSportMeta(db, sport).season || '2026/27';
      try {
        return send(res, 200, memoByDbVersion(db, `evaluation|${JSON.stringify([sport, season, runId, scope, playerId, from, to, modelVersion, confidenceBand, status])}`, () => evaluatePredictions(db, {sport, season, runId, scope, playerId, from, to, modelVersion, confidenceBand, status})));
      } catch (error) {
        return send(res, 400, {error: error.message});
      }
    }

    if (url.pathname === '/api/predictions/ledger') return handlePredictionLedgerRequest({db, url, validId, send: (status, body) => send(res, status, body)});
    if (handlePerformanceRequest({db, url, memoByDbVersion, send: (status, body) => send(res, status, body)})) return;

    if (url.pathname === '/api/predictions/integrity' || url.pathname === '/api/predictions/recovery-readiness') {
      return handlePredictionIntegrityRequest({db, url, validId, send: (status, body) => send(res, status, body)});
    }

    if (url.pathname === '/api/predictions/history') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'predictions currently support basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const playerId = url.searchParams.get('playerId');
      if (!playerId || !validId(playerId)) return send(res, 400, {error: 'player id is invalid'});
      const limitText = url.searchParams.get('limit') ?? '50';
      if (!/^\d+$/.test(limitText)) return send(res, 400, {error: 'limit must be an integer'});
      const limit = Number(limitText);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return send(res, 400, {error: 'limit must be between 1 and 200'});
      const season = seasonText || readSportMeta(db, sport).season || '2026/27';
      const history = listPlayerPredictionHistory(db, {sport, season, playerId, limit});
      if (!history.player) return send(res, 404, {error: 'player not found'});
      return send(res, 200, history);
    }

    if (url.pathname === '/api/predictions/detail') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'predictions currently support basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const predictionId = url.searchParams.get('predictionId');
      if (!predictionId || !validId(predictionId)) return send(res, 400, {error: 'prediction id is invalid'});
      const season = seasonText || readSportMeta(db, sport).season || '2026/27';
      const detail = getPredictionDetail(db, {sport, season, predictionId});
      return detail ? send(res, 200, detail) : send(res, 404, {error: 'prediction not found'});
    }
    if (url.pathname === '/api/markets') {
      const gameId = url.searchParams.get('gameId');
      const playerId = url.searchParams.get('playerId');
      const teamId = url.searchParams.get('teamId');
      const scope = url.searchParams.get('scope');
      const market = url.searchParams.get('market');
      const captureWindow = url.searchParams.get('captureWindow');
      const before = url.searchParams.get('before');
      for (const [label, value] of [['game id', gameId], ['player id', playerId], ['team id', teamId]]) {
        if (value !== null && !validId(value)) return send(res, 400, {error: `${label} is invalid`});
      }
      if (before !== null && (!Number.isFinite(Date.parse(before)) || !before.includes('T'))) return send(res, 400, {error: 'before must be an ISO timestamp'});
      if (scope !== null && !['player', 'team', 'game'].includes(scope)) return send(res, 400, {error: 'scope must be player, team, or game'});
      if (market !== null && !/^[A-Za-z][A-Za-z0-9_+.-]{1,80}$/.test(market)) return send(res, 400, {error: 'market is invalid'});
      if (captureWindow !== null && !/^(?:t24|t1|t15|closing)$/.test(captureWindow)) return send(res, 400, {error: 'captureWindow must be t24, t1, t15, or closing'});
      const limitText = url.searchParams.get('limit') ?? '500';
      if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 1000) return send(res, 400, {error: 'limit must be between 1 and 1000'});
      return send(res, 200, {lines: listMarketLines(db, {gameId, playerId, teamId, scope, market, captureWindow, before, limit: Number(limitText)})});
    }
    if (url.pathname === '/api/markets/history') return handleMarketHistoryRequest(db, url, {send: (status, body) => send(res, status, body)});
    if (url.pathname === '/api/team-predictions') {
      const gameId = url.searchParams.get('gameId');
      if (!gameId || !validId(gameId)) return send(res, 400, {error: 'game id is invalid'});
      const season = url.searchParams.get('season') || readSportMeta(db, 'basketball').season || '2026/27';
      if (!/^\d{4}\/\d{2}$/.test(season)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const cutoff = url.searchParams.get('cutoff') || new Date().toISOString();
      if (!Number.isFinite(Date.parse(cutoff))) return send(res, 400, {error: 'cutoff must be an ISO timestamp'});
      const projection = projectTeamMarkets(db, {gameId, season, cutoffAt: new Date(cutoff).toISOString()});
      return send(res, 200, projection);
    }

    if (url.pathname === '/api/same-game-multi') {
      const rawLegs = url.searchParams.get('legs');
      if (!rawLegs) return send(res, 400, {error: 'legs must be JSON'});
      let legs;
      try { legs = JSON.parse(rawLegs); } catch { return send(res, 400, {error: 'legs must be valid JSON'}); }
      if (!Array.isArray(legs) || !legs.length) return send(res, 400, {error: 'at least one leg is required'});
      if (legs.length > 12) return send(res, 400, {error: 'at most 12 legs are supported'});
      const iterationsText = url.searchParams.get('iterations') || '10000';
      if (!/^\d+$/.test(iterationsText)) return send(res, 400, {error: 'iterations must be an integer'});
      const seedText = url.searchParams.get('seed') || '1';
      const gameId = url.searchParams.get('gameId');
      if (gameId !== null && !validId(gameId)) return send(res, 400, {error: 'game id is invalid'});
      const targetGame = gameId ? db.prepare("SELECT scheduled_at AS scheduledAt FROM games WHERE id = ? AND sport = 'basketball' AND league = 'NBA'").get(gameId) : null;
      if (gameId && !targetGame) return send(res, 404, {error: 'game not found'});
      const season = url.searchParams.get('season') || readSportMeta(db, 'basketball').season || '2026/27';
      if (!/^\d{4}\/\d{2}$/.test(season)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const before = url.searchParams.get('before') || targetGame?.scheduledAt || new Date().toISOString();
      if (!Number.isFinite(Date.parse(before)) || !before.includes('T')) return send(res, 400, {error: 'before must be an ISO timestamp'});
      try {
        const correlationModel = gameId ? learnSameGameCorrelations(db, {season, before, legs}) : null;
        const result = simulateSameGameMulti(legs, {
          iterations: Number(iterationsText), seed: Number(seedText),
          correlationMatrix: correlationModel?.correlationMatrix || null,
          correlationModel: correlationModel ? correlationModel.source : null,
          requireQuality: true,
        });
        return send(res, 200, {researchOnly: true, ...result, learnedCorrelations: correlationModel});
      } catch (error) {
        return send(res, 400, {error: error.message});
      }
    }

    if (url.pathname === '/api/ticket-export') {
      let body = null;
      if (req.method === 'POST') {
        try { body = await readJsonBody(req); }
        catch (error) { return send(res, 400, {error: error.message}); }
      }
      return handleTicketExportRequest({body, send: (status, responseBody) => send(res, status, responseBody)});
    }
    if (url.pathname === '/api/ticket-plan') {
      let body = null;
      if (req.method === 'POST') {
        try { body = await readJsonBody(req); }
        catch (error) { return send(res, 400, {error: error.message}); }
      }
      return handleTicketPlanRequest(url, {db, body, send: (status, responseBody) => send(res, status, responseBody)});
    }
    if (await handleEdgesRequest({db, url, req, readJsonBody, memoByDbVersion, send: (status, responseBody, type, options) => send(res, status, responseBody, type, options)})) return;
    if (url.pathname === '/api/predictions/streaks') return handlePredictionStreaksRequest(db, url, {readSport, readSportMeta, memoByDbVersion, send: (status, body, type, options) => send(res, status, body, type, options)});

    if (url.pathname === '/api/predictions') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'predictions currently support basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const limitText = url.searchParams.get('limit') ?? '100';
      if (!/^\d+$/.test(limitText)) return send(res, 400, {error: 'limit must be an integer'});
      const limit = Number(limitText);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2000) return send(res, 400, {error: 'limit must be between 1 and 2000'});
      const offsetText = url.searchParams.get('offset') ?? '0';
      if (!/^\d+$/.test(offsetText)) return send(res, 400, {error: 'offset must be an integer'});
      const offset = Number(offsetText);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) return send(res, 400, {error: 'offset must be between 0 and 10000'});
      const date = url.searchParams.get('date');
      if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00.000Z`)))) {
        return send(res, 400, {error: 'date must be YYYY-MM-DD'});
      }
      const teamId = url.searchParams.get('teamId');
      if (teamId !== null && !validId(teamId)) return send(res, 400, {error: 'team id is invalid'});
      const playerId = url.searchParams.get('playerId');
      if (playerId !== null && !validId(playerId)) return send(res, 400, {error: 'player id is invalid'});
      const runId = url.searchParams.get('runId');
      if (runId !== null && !validId(runId)) return send(res, 400, {error: 'run id is invalid'});
      const detail = url.searchParams.get('detail') || 'compact';
      if (!['compact', 'full'].includes(detail)) return send(res, 400, {error: 'detail must be compact or full'});
      const season = seasonText || readSportMeta(db, sport).season || '2026/27';
      const predictionsPayload = memoByDbVersion(db, `predictions|${JSON.stringify([sport, season, runId, limit, offset, date, teamId, playerId, detail])}`, () =>
        listPredictions(db, {sport, season, runId, limit, offset, date, teamId, playerId, compact: detail !== 'full', timeZone: env.PSL_TIMEZONE || DEFAULT_TIME_ZONE}));
      return send(res, 200, predictionsPayload);
    }

    if (url.pathname === '/api/slate') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'predictions currently support basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const date = url.searchParams.get('date');
      if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00.000Z`)))) {
        return send(res, 400, {error: 'date must be YYYY-MM-DD'});
      }
      const limitText = url.searchParams.get('limit') ?? '100';
      if (!/^\d+$/.test(limitText)) return send(res, 400, {error: 'limit must be an integer'});
      const limit = Number(limitText);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return send(res, 400, {error: 'limit must be between 1 and 200'});
      const runId = url.searchParams.get('runId');
      if (runId !== null && !validId(runId)) return send(res, 400, {error: 'run id is invalid'});
      const season = seasonText || readSportMeta(db, sport).season || '2026/27';
      const slatePayload = memoByDbVersion(db, `slate|${JSON.stringify([sport, season, date, limit, runId])}`, () =>
        listDailySlate(db, {sport, season, date, limit, runId, timeZone: env.PSL_TIMEZONE || DEFAULT_TIME_ZONE}));
      return send(res, 200, slatePayload);
    }

    if (handleDatasetRequest({db, url, memoByDbVersion, send: (status, body, type, options) => send(res, status, body, type, options)})) return;

    const playerGamesMatch = url.pathname.match(/^\/api\/players\/([^/]+)\/games$/);
    if (playerGamesMatch) {
      const playerId = pathId(playerGamesMatch[1]);
      if (!validId(playerId)) return send(res, 400, {error: 'player id is invalid'});
      let page;
      try { page = parsePage(url); } catch (error) { return send(res, 400, {error: error.message}); }
      const currentSeason = readSportMeta(db, 'basketball').season || '2026/27';
      const result = getPlayerGameLog(db, {
        playerId,
        season: page.season || currentSeason,
        limit: page.limit,
        offset: page.offset,
        now: new Date().toISOString(),
      });
      if (result.notFound) return send(res, 404, {error: 'player not found'});
      return send(res, 200, result);
    }

    if (url.pathname === '/api/games') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'Match Center currently supports basketball only'});
      const seasonText = url.searchParams.get('season');
      if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(res, 400, {error: 'season must be YYYY/YY'});
      const status = url.searchParams.get('status');
      if (status !== null && !['scheduled', 'live', 'final', 'postponed', 'cancelled'].includes(status)) {
        return send(res, 400, {error: 'status is invalid'});
      }
      const query = url.searchParams.get('q') || '';
      if (query.length > 200) return send(res, 400, {error: 'q is too long'});
      const season = seasonText || readSportMeta(db, 'basketball').season || '2026/27';
      return send(res, 200, listBasketballGames(db, {season, query, status, timeZone: env.PSL_TIMEZONE || DEFAULT_TIME_ZONE}), 'application/json; charset=utf-8', {cacheControl: SHORT_READ_CACHE});
    }

    const gameMatch = url.pathname.match(/^\/api\/games\/([^/]+)$/);
    if (gameMatch) {
      const gameId = pathId(gameMatch[1]);
      if (!validId(gameId)) return send(res, 400, {error: 'game id is invalid'});
      const result = getGameCenter(db, {gameId});
      if (result.notFound) return send(res, 404, {error: 'game not found'});
      return send(res, 200, result);
    }

    if (url.pathname === '/api/player-photos') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (!['basketball', 'football'].includes(sport)) return send(res, 400, {error: 'sport must be basketball or football'});
      return send(res, 200, {sport, photos: listPlayerPhotos(db, {sport})}, 'application/json; charset=utf-8', {cacheControl: STABLE_READ_CACHE});
    }

    if (url.pathname === '/api/team-logos') {
      const sport = url.searchParams.get('sport') || 'basketball';
      if (sport !== 'basketball') return send(res, 400, {error: 'team logos currently support basketball only'});
      return send(res, 200, {sport, logos: listTeamLogos(db, {sport})}, 'application/json; charset=utf-8', {cacheControl: STABLE_READ_CACHE});
    }

    if (handleFootballRequest({db, url, memoByDbVersion, send: (status, body, type, options) => { send(res, status, body, type, options); return true; }})) return;

    if (url.pathname === '/api/history/compare') {
      const rawIds = url.searchParams.get('ids');
      if (!rawIds) return send(res, 400, {error: 'ids must contain at least two dataset ids'});
      const parts = rawIds.split(',').map(id => id.trim());
      if (parts.length < 2 || parts.length > 6 || parts.some(id => !/^\d+$/.test(id) || Number(id) < 1 || !Number.isSafeInteger(Number(id)))) {
        return send(res, 400, {error: 'ids must contain between two and six positive integers'});
      }
      const ids = [...new Set(parts.map(Number))];
      if (ids.length !== parts.length) return send(res, 400, {error: 'ids must not contain duplicates'});
      const snapshots = ids.map(id => readHistoricalDataset(db, id));
      if (snapshots.some(snapshot => !snapshot)) return send(res, 404, {error: 'historical dataset not found'});
      const sport = snapshots[0].sport;
      if (snapshots.some(snapshot => snapshot.sport !== sport)) {
        return send(res, 400, {error: 'all comparison datasets must use the same sport'});
      }
      const identityKey = identityKeyResolver(db, {sport});
      return send(res, 200, {sport, datasets: snapshots.map(snapshot => compactHistorySnapshot(snapshot, identityKey))}, 'application/json; charset=utf-8', {cacheControl: STABLE_READ_CACHE});
    }

    if (url.pathname === '/api/history') {
      const idParam = url.searchParams.get('id');
      if (idParam !== null) {
        if (!/^\d+$/.test(idParam) || Number(idParam) < 1 || !Number.isSafeInteger(Number(idParam))) {
          return send(res, 400, {error: 'id must be a positive integer'});
        }
        const snapshot = readHistoricalDataset(db, Number(idParam));
        if (!snapshot) return send(res, 404, {error: 'historical dataset not found'});
        const historical = snapshot.data.dataset;
        const dataset = toDataset({
          sport: snapshot.sport,
          meta: {
            source: historical.source || snapshot.source,
            season: historical.season || snapshot.season,
            syncedAt: historical.syncedAt || snapshot.importedAt,
            coverage: historical.coverage ? JSON.stringify(historical.coverage) : null,
          },
          teams: historical.teams,
          players: historical.players,
          splits: historical.splits,
        });
        return send(res, 200, {...snapshot, data: {...snapshot.data, dataset}}, 'application/json; charset=utf-8', {cacheControl: STABLE_READ_CACHE});
      }
      const sport = url.searchParams.get('sport');
      if (sport !== null && !SPORTS.includes(sport)) {
        return send(res, 400, {error: 'sport must be football or basketball'});
      }
      return send(res, 200, {datasets: cachedHistoricalDatasets(db, sport)}, 'application/json; charset=utf-8', {cacheControl: STABLE_READ_CACHE});
    }
      return send(res, 404, {error: 'not found'});
    } catch {
      if (res.headersSent) return res.destroy();
      return send(res, 500, {error: 'internal server error'});
    }
  };
}
// On first run the database is empty, so load the sample league for any sport that has no data yet.
function ensureSeeded(db, log = console.log) {
  for (const sport of SPORTS) {
    if (countPlayers(db, sport) === 0) {
      const r = seedSample(db, sport);
      log(`Loaded sample ${sport} data: ${r.players} players.`);
    }
  }
}
function createServer({db, env, reports}) {
  return http.createServer(createHandler({db, env, reports}));
}
if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  const env = process.env;
  const file = env.PSL_DB || DEFAULT_DB;
  const port = Number(env.PORT || 3000);
  const db = openDb(file);
  ensureSeeded(db); ensureCompetitionRegistry(db);
  const reports = createBackgroundReports({db, file, urls: defaultReportUrls(db)}), server = createServer({db, env, reports}), marketCaptureScheduler = createMarketCaptureScheduler({
    db, env, runFootballCycle: runFootballMarketCaptureCycle,
    runSportyBetBasketballCycle: runSportyBetBasketballCaptureCycle,
    runBasketballResultsCycle: runBasketballResultsRefresh,
  });
  const shutdown = () => { marketCaptureScheduler.stop(); server.close(() => db.close()); void reports.stop(); };
  process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
  server.listen(port, '127.0.0.1', () => {
    console.log(`Player Stat Lab running at http://localhost:${port}`);
    console.log(`Database: ${file}`);
    reports.start();
    void marketCaptureScheduler.start();
  });
}
module.exports = {createHandler, createServer, ensureSeeded};
