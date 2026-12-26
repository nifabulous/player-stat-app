#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {importMarketLines} = require('./market-lines');
const {dueCaptureWindows, normalizeCaptureWindow} = require('./market-capture');
const {resolveBasketballCompetition, listBasketballCompetitions} = require('./basketball/competitions');
const {normalizeSportyBetSeason, providerEventId, syncSportyBetBasketballFixtures} = require('./basketball/sportybet-fixtures');
const {normalizeTeamName, schoolMatchOptions, teamNamesMatch} = require('./basketball/team-matching');
const {
  fetchSportyBetBasketballEventMarkets,
  fetchSportyBetBasketballEvents,
  normalizeSportyBetBasketballMarketQuotes,
} = require('./providers/sportybet-basketball');
const {SportyBetRequestError, sportyBetPausedUntil} = require('./providers/sportybet-requests');
const {planAsks} = require('./sportybet-ask-plan');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
// Unanswered requests can each take the full timeout, so an outage ends the capture instead of holding up the scheduler.
// The limit is three, not one, on purpose: a single dropped connection must not cost the other games and windows.
const MAX_UNANSWERED_IN_A_ROW = 3;

// A rate limit ends the run at once, because more requests would make the limit last longer.
const mustStop = outage => outage.rateLimited || outage.unanswered >= MAX_UNANSWERED_IN_A_ROW;

// Runs one SportyBet request and tracks how many in a row got no answer. A result read from the cache is not an answer.
async function countUnanswered(outage, request) {
  try {
    const result = await request();
    if (result.requests > 0) outage.unanswered = 0;
    return result;
  } catch (error) {
    if (error instanceof SportyBetRequestError) {
      const before = error.answeredBefore ? 0 : outage.unanswered;
      outage.unanswered = error.unanswered ? before + 1 : 0;
      if (error.rateLimited) outage.rateLimited = true;
    }
    throw error;
  }
}

function captureStatus({written, failed, dryRun}) {
  if (failed) return written ? 'completed-with-warnings' : 'failed';
  if (!written) return 'no-matches';
  return dryRun ? 'dry-run' : 'succeeded';
}

function parseArgs(argv = [], env = process.env) {
  const out = {hours: Number(env.PSL_SPORTYBET_TIMELINE_HOURS) || 24, competition: null, season: env.PSL_BASKETBALL_SEASON || '2026/27', now: null, captureWindow: null, dryRun: false};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index] || null;
    if (arg === '--hours') out.hours = Number(next());
    else if (arg.startsWith('--hours=')) out.hours = Number(arg.slice(8));
    else if (arg === '--competition' || arg === '--competitions') out.competition = next();
    else if (arg.startsWith('--competition=') || arg.startsWith('--competitions=')) out.competition = arg.slice(arg.indexOf('=') + 1);
    else if (arg === '--season') out.season = next();
    else if (arg.startsWith('--season=')) out.season = arg.slice(9);
    else if (arg === '--now') out.now = next();
    else if (arg.startsWith('--now=')) out.now = arg.slice(6);
    else if (arg === '--capture-window') out.captureWindow = next();
    else if (arg.startsWith('--capture-window=')) out.captureWindow = arg.slice(17);
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown option "${arg}"`);
  }
  if (!Number.isFinite(out.hours) || out.hours <= 0 || out.hours > 720) throw new Error('--hours must be between 1 and 720');
  if (!/^\d{4}(?:\/\d{2})?$/.test(String(out.season || ''))) throw new Error('--season must be a start year or season label');
  if (out.now !== null && !Number.isFinite(Date.parse(out.now))) throw new Error('--now must be an ISO timestamp');
  if (out.captureWindow !== null) {
    out.captureWindow = normalizeCaptureWindow(out.captureWindow);
    if (out.captureWindow === 'auto') throw new Error('--capture-window must be explicit');
  }
  return out;
}

function numericTime(value) {
  if (typeof value === 'number' || /^\d+$/.test(String(value || ''))) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return new Date(parsed < 10 ** 12 ? parsed * 1000 : parsed).toISOString();
  }
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function canonicalGames(db, {competition = null, season, gameIds = null} = {}) {
  const clauses = ["g.sport = 'basketball'", 'g.season = ?', "g.status = 'scheduled'"];
  const args = [season];
  if (competition) { clauses.push('g.league = ?'); args.push(resolveBasketballCompetition(competition).league); }
  if (Array.isArray(gameIds) && gameIds.length) {
    clauses.push(`g.id IN (${gameIds.map(() => '?').join(',')})`);
    args.push(...gameIds);
  }
  return db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt, g.home_team_id AS homeTeamId,
      g.away_team_id AS awayTeamId, home.name AS homeTeamName, away.name AS awayTeamName, g.league,
      g.selected_source AS selectedSource
    FROM games g JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE ${clauses.join(' AND ')} ORDER BY g.scheduled_at ASC, g.id ASC`).all(...args);
}

function matchEventToGame(event, games) {
  const startsAt = numericTime(event?.estimateStartTime ?? event?.startTime ?? event?.scheduledAt);
  const startMs = Date.parse(startsAt || '');
  if (!Number.isFinite(startMs)) return null;
  const home = normalizeTeamName(event.homeTeamName);
  const away = normalizeTeamName(event.awayTeamName);
  const candidates = games.filter(game => Math.abs(Date.parse(game.scheduledAt) - startMs) <= 6 * 60 * 60 * 1000
    && teamNamesMatch(game.homeTeamName, home, schoolMatchOptions(game.league))
    && teamNamesMatch(game.awayTeamName, away, schoolMatchOptions(game.league)));
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const first = candidates[0];
    const sameFixture = candidates.every(c => c.homeTeamId === first.homeTeamId
      && c.awayTeamId === first.awayTeamId
      && c.scheduledAt === first.scheduledAt);
    if (sameFixture) {
      const espn = candidates.filter(c => c.selectedSource === 'espn-schedule');
      if (espn.length === 1) return espn[0];
    }
  }
  return null;
}

// The event id binding wins when it points to a results game, even if that game uses other club
// names. A SportyBet-only row may be an unrepaired duplicate, so names are tried first there.
function captureGame(db, event, games) {
  const bound = db.prepare(`SELECT g.id AS gameId, g.selected_source AS selectedSource
    FROM game_sources gs JOIN games g ON g.id = gs.game_id WHERE gs.provider = 'sportybet' AND gs.provider_game_id = ?`)
    .get(String(providerEventId(event)));
  const boundGame = bound ? games.find(game => game.gameId === bound.gameId) || null : null;
  if (bound && bound.selectedSource !== 'sportybet') return boundGame;
  return matchEventToGame(event, games) || boundGame;
}

function normalizeNameKey(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveCanonicalPlayerId(db, entityName, cache) {
  if (!db || !entityName) return null;
  const key = normalizeNameKey(entityName);
  if (!key) return null;
  if (cache.has(key)) return cache.get(key);
  let resolved = null;
  // Build index once per cache lifecycle.
  if (!cache.has('__index__')) {
    const rows = db.prepare(`SELECT id, display_name AS displayName, preferred_name AS preferredName
      FROM canonical_players WHERE sport = 'basketball'`).all();
    const idx = new Map();
    for (const row of rows) {
      for (const candidate of [row.displayName, row.preferredName]) {
        const k = normalizeNameKey(candidate);
        if (!k) continue;
        if (!idx.has(k)) idx.set(k, new Set());
        idx.get(k).add(row.id);
      }
    }
    cache.set('__index__', idx);
  }
  const hits = cache.get('__index__').get(key);
  if (hits && hits.size === 1) resolved = [...hits][0];
  cache.set(key, resolved);
  return resolved;
}

function pairQuotes(game, quotes, capturedAt, db = null, playerCache = new Map()) {
  const grouped = new Map();
  const milestones = [];
  for (const quote of quotes) {
    if (quote.entityType === 'player') {
      const playerId = db ? resolveCanonicalPlayerId(db, quote.entityName, playerCache) : (quote.entityKey || null);
      if (!playerId) continue;
      const baseMeta = {
        period: quote.period,
        includesOvertime: quote.includesOvertime,
        sourceEventId: quote.sourceEventId,
        sourceMarketId: quote.sourceMarketId,
        sourceSpecifier: quote.specifier,
        sourcePlayerName: quote.entityName,
        sourcePlayerId: quote.entityKey,
        capturedAt,
      };
      if (quote.ladderKind === 'milestone') {
        milestones.push({
          gameId: game.gameId,
          scope: 'player',
          playerId,
          teamId: null,
          selection: 'over',
          market: quote.market,
          line: quote.line,
          odds: quote.odds,
          product: quote.product || 'standalone',
          sourceMarketId: quote.sourceMarketId,
          sourceUrl: null,
          metadata: {...baseMeta, ladderKind: 'milestone', threshold: quote.threshold},
        });
        continue;
      }
      const key = ['player', playerId, quote.market, quote.line, quote.sourceMarketId || '', quote.specifier || ''].join('|');
      const current = grouped.get(key) || {
        gameId: game.gameId,
        scope: 'player',
        playerId,
        teamId: null,
        selection: null,
        market: quote.market,
        line: quote.line,
        overOdds: null,
        underOdds: null,
        product: quote.product || 'standalone',
        sourceMarketId: quote.sourceMarketId,
        sourceUrl: null,
        metadata: baseMeta,
      };
      if (quote.selection === 'over') current.overOdds = quote.odds;
      if (quote.selection === 'under') current.underOdds = quote.odds;
      grouped.set(key, current);
      continue;
    }
    const teamId = quote.entityType === 'team'
      ? quote.entityKey === 'home' ? game.homeTeamId : quote.entityKey === 'away' ? game.awayTeamId : null
      : null;
    if (quote.entityType === 'team' && !teamId) continue;
    const overtimeScope = quote.includesOvertime === true ? 'ot' : quote.includesOvertime === false ? 'regulation' : 'unknown';
    const key = [quote.market, quote.line, teamId || 'match', quote.sourceMarketId || '', quote.specifier || '',
      quote.period || '', overtimeScope].join('|');
    const current = grouped.get(key) || {
      gameId: game.gameId,
      scope: teamId ? 'team' : 'game',
      teamId,
      selection: teamId ? null : 'match',
      market: quote.market,
      line: quote.line,
      overOdds: null,
      underOdds: null,
      sourceMarketId: quote.sourceMarketId,
      sourceUrl: null,
      metadata: {
        period: quote.period,
        includesOvertime: quote.includesOvertime,
        sourceEventId: quote.sourceEventId,
        sourceMarketId: quote.sourceMarketId,
        sourceSpecifier: quote.specifier,
        capturedAt,
      },
    };
    if (quote.selection === 'over') current.overOdds = quote.odds;
    if (quote.selection === 'under') current.underOdds = quote.odds;
    grouped.set(key, current);
  }
  return [
    ...[...grouped.values()].filter(row => row.overOdds !== null && row.underOdds !== null),
    ...milestones,
  ];
}

// `outage` is shared by the windows of one cycle, so its limit covers the whole cycle. `askedAt` records when each event
// was last asked for, and `options.paced` uses it to skip distant games that were asked for recently.
async function runSportyBetBasketballCapture({db, env = process.env, options = {}, fetchImpl = globalThis.fetch, outage = {unanswered: 0}, askedAt = null} = {}) {
  if (!db) throw new Error('db is required');
  const now = options.now || new Date().toISOString();
  const season = normalizeSportyBetSeason(options.season || env.PSL_BASKETBALL_SEASON || '2026/27');
  const competitions = options.competition
    ? options.competition.split(',').map(value => value.trim()).filter(Boolean)
    : listBasketballCompetitions().map(comp => comp.league);
  const feed = await countUnanswered(outage, () => fetchSportyBetBasketballEvents({
    db,
    fetchImpl,
    now,
    baseUrl: env.PSL_SPORTYBET_BASE_URL,
    country: env.PSL_SPORTYBET_COUNTRY || 'NG',
    operId: env.PSL_SPORTYBET_OPER_ID || '2',
    timelineHours: options.hours || env.PSL_SPORTYBET_TIMELINE_HOURS || 24,
    pageSize: env.PSL_SPORTYBET_PAGE_SIZE || 100,
  }));
  const fixtureSync = syncSportyBetBasketballFixtures(db, {
    events: feed.events,
    season,
    now,
    competition: options.competition,
    dryRun: options.dryRun,
  });
  const captures = [];
  const failures = [];
  let notTried = 0;
  const playerCache = new Map();
  let written = 0;
  let skipped = 0;
  const targets = [];
  for (const competition of competitions) {
    const games = canonicalGames(db, {competition, season, gameIds: options.gameIds});
    const wanted = new Set(games.map(game => game.gameId));
    for (const event of feed.events) {
      const game = captureGame(db, event, games);
      if (!game || !wanted.has(game.gameId)) continue;
      const eventId = providerEventId(event);
      if (!eventId) { skipped += 1; continue; }
      targets.push({event, game, eventId: String(eventId)});
    }
  }
  const nowMs = Date.parse(now);
  const planned = askedAt && options.paced ? planAsks(targets, {askedAt, nowMs}) : targets;
  for (const {event, game, eventId} of planned) {
    if (mustStop(outage)) { notTried += 1; continue; }
    let detail;
    try {
      askedAt?.set(eventId, nowMs);
      detail = await countUnanswered(outage, () => fetchSportyBetBasketballEventMarkets({
        db, fetchImpl, now, eventId,
        baseUrl: env.PSL_SPORTYBET_BASE_URL,
        country: env.PSL_SPORTYBET_COUNTRY || 'NG', operId: env.PSL_SPORTYBET_OPER_ID || '2',
      }));
    } catch (error) {
      // One game that SportyBet will not serve must not cost the other games their prices.
      if (!(error instanceof SportyBetRequestError)) throw error;
      failures.push({gameId: game.gameId, eventId, error: error.message});
      continue;
    }
    const quotes = normalizeSportyBetBasketballMarketQuotes({...event, ...(detail.event || {}), eventId});
    const rows = pairQuotes(game, quotes, now, db, playerCache);
    if (!rows.length) { skipped += 1; continue; }
    let changed = rows.length;
    if (!options.dryRun) {
      const imported = importMarketLines(db, {
        provider: 'sportybet', capturedAt: now, captureWindow: options.captureWindow,
        rows, now,
      });
      written += imported.rows;
      changed = imported.changed;
    } else written += rows.length;
    captures.push({competition: game.league, gameId: game.gameId, eventId, rows: rows.length, changed});
  }
  const status = captureStatus({written, failed: failures.length > 0, dryRun: options.dryRun});
  return {status, dryRun: Boolean(options.dryRun), sport: 'basketball', provider: 'sportybet',
    season, now, availableEvents: feed.events.length, requests: feed.requests, cacheHits: feed.cacheHits,
    matched: targets.length, deferred: targets.length - planned.length, written, skipped, captures, failures, notTried,
    fixtures: fixtureSync};
}

function selectDueBasketballCaptureWindows(db, {now = new Date().toISOString(), toleranceMinutes = 10, season = '2026/27'} = {}) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be an ISO timestamp');
  const upper = new Date(nowMs + (24 * 60 + toleranceMinutes) * 60000).toISOString();
  const rows = db.prepare(`SELECT id, scheduled_at AS scheduledAt
    FROM games
    WHERE sport = 'basketball' AND status = 'scheduled' AND season = ?
      AND scheduled_at >= ? AND scheduled_at <= ?
    ORDER BY scheduled_at ASC, id ASC`).all(season, now, upper);
  const grouped = new Map();
  for (const row of rows) {
    for (const captureWindow of dueCaptureWindows({scheduledAt: row.scheduledAt, now, toleranceMinutes})) {
      if (!grouped.has(captureWindow)) grouped.set(captureWindow, {captureWindow, gameIds: []});
      grouped.get(captureWindow).gameIds.push(row.id);
    }
  }
  return [...grouped.values()].map(item => ({...item, gameIds: [...new Set(item.gameIds)]}));
}

async function runSportyBetBasketballCaptureCycle({db, env = process.env, now = new Date().toISOString(), toleranceMinutes = 10, dryRun = false, fetchImpl = globalThis.fetch, askedAt = null} = {}) {
  if (String(env.PSL_SPORTYBET_BASKETBALL_DIRECT || '').toLowerCase() !== 'true') {
    return {status: 'disabled', reason: 'PSL_SPORTYBET_BASKETBALL_DIRECT is not true'};
  }
  const season = normalizeSportyBetSeason(env.PSL_BASKETBALL_SEASON || '2026/27');
  const paused = sportyBetPausedUntil(db);
  if (paused) {
    return {status: 'paused', pausedUntil: paused, sport: 'basketball', provider: 'sportybet', season, now,
      captures: [], failures: [], notTried: 0, skippedWindows: []};
  }
  const due = selectDueBasketballCaptureWindows(db, {now, toleranceMinutes, season});
  if (!due.length) {
    const bootstrap = await runSportyBetBasketballCapture({db, env, fetchImpl, askedAt,
      options: {season, now, dryRun, hours: 24, paced: true}});
    return {status: bootstrap.status, dryRun, sport: 'basketball', provider: 'sportybet', season, now,
      captures: [bootstrap], failures: bootstrap.failures, notTried: bootstrap.notTried, skippedWindows: [],
      pausedUntil: sportyBetPausedUntil(db),
      fixtures: bootstrap.fixtures};
  }
  // Only the games in the due windows are asked for, to keep busy runs under the SportyBet rate limit. The other games
  // are overdue by then, so the next run without a due window asks for them first.
  const captures = [];
  const failures = [];
  const skippedWindows = [];
  const outage = {unanswered: 0};
  for (const {captureWindow, gameIds} of due) {
    if (mustStop(outage)) { skippedWindows.push(captureWindow); continue; }
    try {
      const capture = await runSportyBetBasketballCapture({db, env, fetchImpl, outage, askedAt, options: {
        season, now, captureWindow, gameIds, dryRun, hours: 24,
      }});
      captures.push(capture);
      failures.push(...capture.failures.map(item => ({captureWindow, ...item})));
    } catch (error) {
      // The games list failed. The next window asks again until the shared limit above skips the rest.
      if (!(error instanceof SportyBetRequestError)) throw error;
      failures.push({captureWindow, error: error.message});
    }
  }
  return {
    status: captureStatus({written: captures.some(item => item.written > 0), failed: failures.length > 0, dryRun}),
    dryRun, sport: 'basketball', provider: 'sportybet', season, now, captures, failures, skippedWindows,
    pausedUntil: sportyBetPausedUntil(db),
    notTried: captures.reduce((sum, item) => sum + item.notTried, 0),
  };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv, env);
  if (options.help) {
    process.stdout.write('Usage: npm run sportybet-basketball-capture -- [--hours 24] [--competition NAME[,NAME]] [--season YYYY/YY] [--capture-window t24|t1|t15|closing] [--dry-run]\n');
    return 0;
  }
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const result = await runSportyBetBasketballCapture({db, env, options, fetchImpl: globalThis.fetch});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return ['succeeded', 'dry-run'].includes(result.status) ? 0 : 1;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`SportyBet basketball capture failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {
  canonicalGames,
  main,
  matchEventToGame,
  teamNamesMatch,
  numericTime,
  pairQuotes,
  parseArgs,
  runSportyBetBasketballCapture,
  runSportyBetBasketballCaptureCycle,
  selectDueBasketballCaptureWindows,
};
