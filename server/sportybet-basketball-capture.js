#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {importMarketLines} = require('./market-lines');
const {dueCaptureWindows, normalizeCaptureWindow} = require('./market-capture');
const {resolveBasketballCompetition, listBasketballCompetitions} = require('./basketball/competitions');
const {
  fetchSportyBetBasketballEventMarkets,
  fetchSportyBetBasketballEvents,
  normalizeSportyBetBasketballMarketQuotes,
} = require('./providers/sportybet-basketball');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const TEAM_NOISE_TOKENS = new Set(['bc', 'bk', 'kk', 'jk', 'fc', 'sk', 'cb', 'ac', 'as', 'sc', 'club', 'team', 'basket', 'basketball',
  'fuzul', 'tarfin', 'ibi', 'mozzart', 'bet', 'ldlc', 'aktor', 'meridianbet', 'kosner', 'rapyd', 'armani']);
const GENERIC_SINGLE_TEAM_TOKENS = new Set(['real', 'hapoel', 'club', 'basket', 'team']);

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

function normalizeTeamName(value) {
  const tokens = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/olympiakos/g, 'olympiacos').replace(/milano/g, 'milan')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
    .filter(token => !TEAM_NOISE_TOKENS.has(token));
  return tokens.join(' ');
}

function teamNamesMatch(left, right) {
  const leftTokens = normalizeTeamName(left).split(' ').filter(Boolean);
  const rightTokens = normalizeTeamName(right).split(' ').filter(Boolean);
  if (!leftTokens.length || !rightTokens.length) return false;
  if (leftTokens.join(' ') === rightTokens.join(' ')) return true;
  const rightSet = new Set(rightTokens);
  const common = leftTokens.filter(token => rightSet.has(token));
  if (common.length >= 2 && common.length === Math.min(leftTokens.length, rightTokens.length)) return true;
  if (common.length === 1 && Math.min(leftTokens.length, rightTokens.length) === 1
    && common[0].length >= 6 && !GENERIC_SINGLE_TEAM_TOKENS.has(common[0])) return true;
  return false;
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
      g.away_team_id AS awayTeamId, home.name AS homeTeamName, away.name AS awayTeamName, g.league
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
    && teamNamesMatch(game.homeTeamName, home)
    && teamNamesMatch(game.awayTeamName, away));
  return candidates.length === 1 ? candidates[0] : null;
}

function pairQuotes(game, quotes, capturedAt) {
  const grouped = new Map();
  for (const quote of quotes) {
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
  return [...grouped.values()].filter(row => row.overOdds !== null && row.underOdds !== null);
}

async function runSportyBetBasketballCapture({db, env = process.env, options = {}, fetchImpl = globalThis.fetch} = {}) {
  if (!db) throw new Error('db is required');
  const now = options.now || new Date().toISOString();
  const season = options.season || env.PSL_BASKETBALL_SEASON || '2026/27';
  const competitions = options.competition
    ? options.competition.split(',').map(value => value.trim()).filter(Boolean)
    : listBasketballCompetitions().map(comp => comp.league);
  const feed = await fetchSportyBetBasketballEvents({
    db,
    fetchImpl,
    now,
    baseUrl: env.PSL_SPORTYBET_BASE_URL,
    country: env.PSL_SPORTYBET_COUNTRY || 'NG',
    operId: env.PSL_SPORTYBET_OPER_ID || '2',
    timelineHours: options.hours || env.PSL_SPORTYBET_TIMELINE_HOURS || 24,
    pageSize: env.PSL_SPORTYBET_PAGE_SIZE || 100,
  });
  const captures = [];
  let matched = 0;
  let written = 0;
  let skipped = 0;
  for (const competition of competitions) {
    const games = canonicalGames(db, {competition, season, gameIds: options.gameIds});
    const wanted = new Set(games.map(game => game.gameId));
    for (const event of feed.events) {
      const game = matchEventToGame(event, games);
      if (!game || !wanted.has(game.gameId)) continue;
      matched += 1;
      const detail = await fetchSportyBetBasketballEventMarkets({
        db, fetchImpl, now, eventId: event.eventId,
        baseUrl: env.PSL_SPORTYBET_BASE_URL,
        country: env.PSL_SPORTYBET_COUNTRY || 'NG', operId: env.PSL_SPORTYBET_OPER_ID || '2',
      });
      const quotes = normalizeSportyBetBasketballMarketQuotes({...event, ...(detail.event || {})});
      const rows = pairQuotes(game, quotes, now);
      if (!rows.length) { skipped += 1; continue; }
      if (!options.dryRun) {
        written += importMarketLines(db, {
          provider: 'sportybet', capturedAt: now, captureWindow: options.captureWindow,
          rows, now,
        }).rows;
      } else written += rows.length;
      captures.push({competition: game.league, gameId: game.gameId, eventId: event.eventId, rows: rows.length});
    }
  }
  const status = written > 0 ? (options.dryRun ? 'dry-run' : 'succeeded') : 'no-matches';
  return {status, sport: 'basketball', provider: 'sportybet',
    season, now, availableEvents: feed.events.length, requests: feed.requests, cacheHits: feed.cacheHits,
    matched, written, skipped, captures};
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

async function runSportyBetBasketballCaptureCycle({db, env = process.env, now = new Date().toISOString(), toleranceMinutes = 10, dryRun = false, fetchImpl = globalThis.fetch} = {}) {
  if (String(env.PSL_SPORTYBET_BASKETBALL_DIRECT || '').toLowerCase() !== 'true') {
    return {status: 'disabled', reason: 'PSL_SPORTYBET_BASKETBALL_DIRECT is not true'};
  }
  const season = env.PSL_BASKETBALL_SEASON || '2026/27';
  const due = selectDueBasketballCaptureWindows(db, {now, toleranceMinutes, season});
  if (!due.length) return {status: 'no-games', sport: 'basketball', provider: 'sportybet', season, now, captures: []};
  const captures = [];
  for (const window of due) {
    captures.push(await runSportyBetBasketballCapture({db, env, fetchImpl, options: {
      season, now, captureWindow: window.captureWindow, gameIds: window.gameIds, dryRun,
      hours: 24,
    }}));
  }
  return {
    status: captures.some(item => item.status === 'succeeded' || item.status === 'dry-run') ? (dryRun ? 'dry-run' : 'succeeded') : 'no-matches',
    sport: 'basketball', provider: 'sportybet', season, now, captures,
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
