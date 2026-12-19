'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {CAPTURE_WINDOWS, dueCaptureWindows} = require('./market-capture');
const {competitionId, normalizeSeason} = require('./football-normalize');
const {run: runStakeImport} = require('./import-stake');
const {canonicalMatches, matchCanonical, normalizeStakeFootballMatches, importStakeFootballOdds} = require('./providers/stake-football');
const {importFootballMarketQuotes} = require('./football-market-quotes');
const {fetchSportyBetEventMarkets, fetchSportyBetFootballEvents, normalizeSportyBetEvents, normalizeSportyBetMarketQuotes, DEFAULT_BASE_URL: DEFAULT_SPORTYBET_BASE_URL} = require('./providers/sportybet-football');
const {generateFootballPredictions, settleFootballPredictions} = require('./football-predictions');
const {fetchFplStatus, importFplStatusSnapshot, DEFAULT_URL: DEFAULT_FPL_URL} = require('./snapshot-fpl-status');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {claimPregameCycle, completePregameCycle} = require('./pregame-cycle');

const DEFAULT_TOLERANCE_MINUTES = 10;
const MAX_FOOTBALL_COMPETITIONS = 32;

function competitionFileSlug(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function resolveSportyBetCaptureFile({env = process.env, competition} = {}) {
  const explicit = String(env.PSL_SPORTYBET_CAPTURE_FILE || '').trim();
  if (explicit) return path.resolve(explicit);
  const directory = String(env.PSL_SPORTYBET_CAPTURE_DIR || '').trim();
  if (!directory || !competition) return null;
  return path.resolve(directory, `${competitionFileSlug(competition)}.json`);
}

async function runPreferredFootballOdds(options = {}) {
  const env = options.env || process.env;
  const args = options.args || {};
  const requested = String(env.PSL_FOOTBALL_ODDS_PROVIDER || 'sportybet').trim().toLowerCase();
  const file = requested === 'sportybet' ? resolveSportyBetCaptureFile({env, competition: args.tournament}) : null;
  if (file && fs.existsSync(file)) {
    return runStakeImport({...options, args: {...args, provider: 'sportybet', bookmaker: 'sportybet', file}});
  }
  if (requested === 'sportybet' && String(env.PSL_SPORTYBET_DIRECT || 'true').toLowerCase() !== 'false') {
    try {
      return await runSportyBetFootballImport(options);
    } catch (error) {
      const stakeConfigured = String(env.PSL_STAKE_API_TOKEN || '').trim() || String(env.PSL_STAKE_API_KEY || '').trim();
      if (!stakeConfigured) throw error;
      const fallback = await runStakeImport({...options, args: {...args, provider: 'stake-sportsbook', bookmaker: 'stake'}});
      return {...fallback, preferredProvider: 'sportybet', fallbackReason: error.message};
    }
  }
  return runStakeImport({...options, args: {...args, provider: 'stake-sportsbook', bookmaker: 'stake'}});
}

async function runSportyBetFootballImport({db, env = process.env, args = {}, now = new Date().toISOString(), fetchImpl = globalThis.fetch, feed = null, detailCache = new Map()} = {}) {
  if (!db) throw new Error('db is required');
  const fetched = feed || await fetchSportyBetFootballEvents({
    fetchImpl,
    db,
    now,
    baseUrl: env.PSL_SPORTYBET_BASE_URL || DEFAULT_SPORTYBET_BASE_URL,
    country: env.PSL_SPORTYBET_COUNTRY || 'NG',
    operId: env.PSL_SPORTYBET_OPER_ID || '2',
    timelineHours: env.PSL_SPORTYBET_TIMELINE_HOURS || 24,
    pageSize: env.PSL_SPORTYBET_PAGE_SIZE || 100,
  });
  const matches = normalizeSportyBetEvents(fetched.events, {totalLine: 2.5});
  const snapshot = args.captureWindow === 'closing' ? 'close' : 'pre_close';
  const normalized = normalizeStakeFootballMatches(matches, {
    db,
    competition: args.tournament || 'Premier League',
    season: args.season || '2026/27',
    capturedAt: now,
    snapshot,
    provider: 'sportybet',
    bookmaker: 'sportybet',
    matchIds: args.gameIds,
  });
  const written = args.dryRun ? 0 : importStakeFootballOdds(db, normalized);
  let extraRows = 0;
  let extraRequests = 0;
  let extraCacheHits = 0;
  let extraFixtures = 0;
  if (String(env.PSL_SPORTYBET_EXTRA_MARKETS || 'true').toLowerCase() !== 'false') {
    const games = canonicalMatches(db, {competition: args.tournament || 'Premier League', season: args.season || '2026/27'});
    const wanted = Array.isArray(args.gameIds) && args.gameIds.length ? new Set(args.gameIds.map(String)) : null;
    for (const match of matches) {
      if (!match.eventId) continue;
      const game = matchCanonical(match, games, {competition: args.tournament || 'Premier League'});
      if (!game || (wanted && !wanted.has(String(game.matchId)))) continue;
      let detail = detailCache.get(String(match.eventId));
      if (!detail) {
        const fetchedDetail = await fetchSportyBetEventMarkets({
          fetchImpl, db, now, eventId: match.eventId,
          baseUrl: env.PSL_SPORTYBET_BASE_URL || DEFAULT_SPORTYBET_BASE_URL,
          country: env.PSL_SPORTYBET_COUNTRY || 'NG', operId: env.PSL_SPORTYBET_OPER_ID || '2',
        });
        detail = fetchedDetail.event;
        detailCache.set(String(match.eventId), detail);
        extraRequests += fetchedDetail.requests;
        extraCacheHits += fetchedDetail.cacheHits;
      }
      const quotes = normalizeSportyBetMarketQuotes(detail);
      if (quotes.length) {
        extraFixtures += 1;
        extraRows += args.dryRun ? quotes.length : importFootballMarketQuotes(db, {
          matchId: game.matchId, source: 'sportybet', bookmaker: 'sportybet', snapshot,
          captureWindow: args.captureWindow || null, capturedAt: now, quotes,
        });
      }
    }
  }
  return {
    status: args.dryRun ? 'dry-run' : 'succeeded',
    sport: 'football', provider: 'sportybet', bookmaker: 'sportybet',
    competition: args.tournament || 'Premier League', season: args.season || '2026/27',
    captureWindow: args.captureWindow || null, capturedAt: normalized.capturedAt,
    importedAt: new Date().toISOString(),
    requests: fetched.requests, cacheHits: fetched.cacheHits, availableEvents: fetched.events.length,
    matched: normalized.matched, skipped: normalized.skipped, rows: normalized.odds.length, written,
    extraMarkets: {fixtures: extraFixtures, rows: extraRows, requests: extraRequests, cacheHits: extraCacheHits},
  };
}

function seasonText(value) {
  const text = String(value || '2026/27');
  return /^\d{4}$/.test(text) ? `${text}/${String((Number(text) + 1) % 100).padStart(2, '0')}` : text;
}

function resolveFootballCaptureSeason(db, {
  competition = 'Premier League', season = null, env = process.env,
} = {}) {
  const configured = season || env.PSL_FOOTBALL_ODDS_SEASON;
  if (configured) return seasonText(configured);
  const competitionKey = competitionId(competition);
  const active = db.prepare(`SELECT s.label, SUM(CASE WHEN m.status = 'scheduled' THEN 1 ELSE 0 END) AS scheduled,
      MAX(COALESCE(m.kickoff_time, m.match_date)) AS lastKickoff
    FROM football_seasons s JOIN football_matches m ON m.season_id = s.id
    WHERE s.competition_id = ? GROUP BY s.id
    ORDER BY scheduled DESC, lastKickoff DESC, s.label DESC LIMIT 1`).get(competitionKey);
  return active?.label || seasonText(env.PSL_FOOTBALL_SEASON || '2026/27');
}

function configuredCompetitions({db = null, competition = 'Premier League', env = process.env} = {}) {
  const value = String(env.PSL_FOOTBALL_ODDS_COMPETITIONS || '').trim();
  let values;
  if (value) values = value.split(',');
  else if (String(env.PSL_FOOTBALL_ODDS_ALL_LEAGUES || 'true').toLowerCase() !== 'false' && competition === 'Premier League' && db) {
    values = db.prepare(`SELECT c.name
      FROM football_competitions c JOIN football_seasons s ON s.competition_id = c.id
        JOIN football_matches m ON m.season_id = s.id
      WHERE m.status = 'scheduled'
      GROUP BY c.id, c.name
      HAVING COUNT(*) > 0
      ORDER BY c.name ASC`).all().map(row => row.name);
  } else values = [competition];
  const unique = [...new Set(values.map(item => item.trim()).filter(Boolean))];
  if (unique.length > MAX_FOOTBALL_COMPETITIONS) {
    throw new Error(`PSL_FOOTBALL_ODDS_COMPETITIONS supports at most ${MAX_FOOTBALL_COMPETITIONS} competitions per pass`);
  }
  return unique.length ? unique : ['Premier League'];
}

async function refreshFootballAvailability({db, env = process.env, season = null, now = new Date().toISOString(), fetchImpl = globalThis.fetch} = {}) {
  const payload = await fetchFplStatus({fetchImpl, baseUrl: env.PSL_FPL_URL || DEFAULT_FPL_URL});
  const seasonLabel = season || env.PSL_FOOTBALL_AVAILABILITY_SEASON || resolveFootballCaptureSeason(db, {
    competition: 'Premier League', env,
  });
  return importFplStatusSnapshot(db, {
    payload, seasonLabel, capturedAt: now, reviewPath: env.PSL_FPL_REVIEW_PATH || null,
  });
}

function selectDueFootballCaptureWindows(db, {
  competition = 'Premier League', season = '2026/27', now = new Date().toISOString(), toleranceMinutes = DEFAULT_TOLERANCE_MINUTES,
} = {}) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be an ISO timestamp');
  const competitionKey = competitionId(competition);
  const normalized = normalizeSeason({source: 'flashscore', competitionId: competitionKey, label: season});
  const upper = new Date(nowMs + (24 * 60 + toleranceMinutes) * 60000).toISOString();
  const matches = db.prepare(`SELECT m.id, m.kickoff_time AS scheduledAt, h.name AS homeTeamName, a.name AS awayTeamName
    FROM football_matches m JOIN football_seasons s ON s.id = m.season_id
      JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE s.competition_id = ? AND s.label = ? AND m.status = 'scheduled'
      AND m.kickoff_time >= ? AND m.kickoff_time <= ?
    ORDER BY m.kickoff_time ASC, m.id ASC`).all(competitionKey, normalized.label, now, upper);
  const grouped = new Map();
  for (const match of matches) {
    for (const captureWindow of dueCaptureWindows({scheduledAt: match.scheduledAt, now, toleranceMinutes})) {
      if (!grouped.has(captureWindow)) grouped.set(captureWindow, {
        captureWindow, leadTimeMinutes: CAPTURE_WINDOWS[captureWindow].offsetMinutes, gameIds: [], games: [],
      });
      const entry = grouped.get(captureWindow);
      entry.gameIds.push(match.id);
      entry.games.push(match);
    }
  }
  return [...grouped.values()].sort((left, right) => right.leadTimeMinutes - left.leadTimeMinutes)
    .map(entry => ({...entry, gameIds: [...new Set(entry.gameIds)]}));
}

function footballCycleKey({competition, season, captureWindow, gameIds = []}) {
  const ids = [...new Set((Array.isArray(gameIds) ? gameIds : []).map(String).filter(Boolean))].sort();
  return `pregame:football:${competitionId(competition)}:${season}:${captureWindow || 'default'}:${ids.join(',')}`;
}

function laterIso(...values) {
  let best = null;
  let bestMs = -Infinity;
  for (const value of values) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      best = new Date(ms).toISOString();
    }
  }
  return best;
}

function latestImportedAtForMatches(db, matchIds = []) {
  if (!matchIds.length) return null;
  const hasCol = Boolean(db.prepare("SELECT 1 AS found FROM pragma_table_info('football_market_quotes') WHERE name = 'imported_at'").get());
  if (!hasCol) return null;
  const placeholders = matchIds.map(() => '?').join(',');
  const row = db.prepare(`SELECT MAX(imported_at) AS latest FROM football_market_quotes WHERE match_id IN (${placeholders})`).get(...matchIds);
  return row?.latest || null;
}

function splitPreKickoffMatches(db, matchIds = [], cutoffAt) {
  const cutoffMs = Date.parse(cutoffAt);
  const eligibleIds = [];
  const rejectedPostKickoff = [];
  const stmt = db.prepare('SELECT id, kickoff_time AS kickoffTime FROM football_matches WHERE id = ?');
  for (const id of matchIds) {
    const row = stmt.get(id);
    const kickoffMs = row?.kickoffTime ? Date.parse(row.kickoffTime) : NaN;
    if (!Number.isFinite(kickoffMs) || kickoffMs <= cutoffMs) {
      rejectedPostKickoff.push({matchId: id, kickoffTime: row?.kickoffTime ?? null, cutoffAt,
        reason: Number.isFinite(kickoffMs) ? 'post-kickoff' : 'unknown-kickoff'});
    } else {
      eligibleIds.push(id);
    }
  }
  return {eligibleIds, rejectedPostKickoff};
}

async function runFootballMarketCaptureCycle({
  db, env = process.env, competition = 'Premier League', season = null,
  now = new Date().toISOString(), toleranceMinutes = DEFAULT_TOLERANCE_MINUTES, dryRun = false,
  oddsRunner = runPreferredFootballOdds, availabilityRunner = refreshFootballAvailability, predictionRunner = generateFootballPredictions,
} = {}) {
  const competitions = configuredCompetitions({db, competition, env});
  const captures = [];
  const resolvedSeasons = {};
  let availabilityRefreshed = false;
  for (const currentCompetition of competitions) {
    const normalizedSeason = resolveFootballCaptureSeason(db, {competition: currentCompetition, season, env});
    resolvedSeasons[currentCompetition] = normalizedSeason;
    const due = selectDueFootballCaptureWindows(db, {competition: currentCompetition, season: normalizedSeason, now, toleranceMinutes});
    for (const window of due) {
      const cycleKey = footballCycleKey({competition: currentCompetition, season: normalizedSeason,
        captureWindow: window.captureWindow, gameIds: window.gameIds});
      if (!dryRun) {
        const claim = claimPregameCycle(db, {cycleKey, sport: 'football', season: normalizedSeason, gameIds: window.gameIds, now});
        if (!claim.claimed) {
          captures.push({competition: currentCompetition, season: normalizedSeason, captureWindow: window.captureWindow,
            gameIds: window.gameIds, cycleKey, status: 'already-processed',
            result: {status: 'skipped', reason: 'already-processed'}, availability: {status: 'skipped'}, prediction: {status: 'skipped'}});
          continue;
        }
      }
      try {
        const result = await oddsRunner({db, env, now, args: {
          sport: 'football', tournament: currentCompetition, season: normalizedSeason, captureWindow: window.captureWindow,
          gameIds: window.gameIds, dryRun,
        }});
        let availability = {status: 'skipped'};
        let prediction = {status: 'skipped'};
        if (['t1', 't15'].includes(window.captureWindow) && !dryRun && result?.status === 'succeeded') {
          if (competitionId(currentCompetition) === competitionId('Premier League') && !availabilityRefreshed && typeof availabilityRunner === 'function') {
            try {
              const refreshed = await availabilityRunner({db, env, now, season: normalizedSeason, competition: currentCompetition,
                gameIds: window.gameIds});
              availability = {status: 'succeeded', ...refreshed};
            } catch (error) {
              availability = {status: 'failed', error: error.message};
            }
            availabilityRefreshed = true;
          }
          const dbImportedAt = latestImportedAtForMatches(db, window.gameIds);
          const predictionCutoffAt = laterIso(
            now,
            result?.importedAt,
            dbImportedAt,
            availability?.observedAt,
            availability?.importedAt,
          );
          const {eligibleIds, rejectedPostKickoff} = splitPreKickoffMatches(db, window.gameIds, predictionCutoffAt);
          settleFootballPredictions(db, {now: predictionCutoffAt});
          if (!eligibleIds.length) {
            prediction = {status: 'skipped', reason: 'post-kickoff-cutoff', cutoffAt: predictionCutoffAt, rejectedPostKickoff};
          } else {
            const predictionOptions = {
              competition: currentCompetition,
              season: normalizedSeason,
              now: predictionCutoffAt,
              cutoffAt: predictionCutoffAt,
              from: predictionCutoffAt,
              matchIds: eligibleIds,
              horizon: eligibleIds.length,
              window: 8,
              db,
            };
            const generated = predictionRunner === generateFootballPredictions
              ? predictionRunner(db, predictionOptions)
              : predictionRunner(predictionOptions);
            prediction = {status: 'succeeded', cutoffAt: predictionCutoffAt, importedAt: laterIso(result?.importedAt, dbImportedAt),
              rejectedPostKickoff, generated};
          }
        }
        const entry = {competition: currentCompetition, season: normalizedSeason, captureWindow: window.captureWindow,
          gameIds: window.gameIds, cycleKey, result, availability, prediction};
        if (!dryRun) {
          if (result?.status === 'failed') db.prepare("DELETE FROM pregame_cycles WHERE cycle_key = ? AND status = 'running'").run(cycleKey);
          else completePregameCycle(db, {cycleKey, status: availability.status === 'failed' ? 'completed-with-warnings' : 'succeeded', result: entry, now});
        }
        captures.push(entry);
      } catch (error) {
        if (!dryRun) db.prepare("DELETE FROM pregame_cycles WHERE cycle_key = ? AND status = 'running'").run(cycleKey);
        captures.push({competition: currentCompetition, season: normalizedSeason, captureWindow: window.captureWindow,
          gameIds: window.gameIds, cycleKey, result: {status: 'failed', error: error.message}, availability: {status: 'skipped'}, prediction: {status: 'skipped'}});
      }
    }
  }
  const status = captures.some(item => item.result?.status === 'failed' || item.availability?.status === 'failed')
    ? 'completed-with-warnings'
    : !captures.length
      ? 'no-games'
      : captures.every(item => item.status === 'already-processed')
        ? 'already-processed'
        : 'succeeded';
  return {status, sport: 'football', competition: competitions.length === 1 ? competitions[0] : null,
    competitions, season: competitions.length === 1 ? resolvedSeasons[competitions[0]] : null,
    seasons: resolvedSeasons, now, toleranceMinutes, captures};
}

module.exports = {DEFAULT_TOLERANCE_MINUTES, MAX_FOOTBALL_COMPETITIONS, seasonText, configuredCompetitions,
  competitionFileSlug, resolveSportyBetCaptureFile, runPreferredFootballOdds, runSportyBetFootballImport,
  resolveFootballCaptureSeason, refreshFootballAvailability, selectDueFootballCaptureWindows, runFootballMarketCaptureCycle};

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  const env = process.env;
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db'));
  const competition = env.PSL_FOOTBALL_ODDS_COMPETITION || 'Premier League';
  runFootballMarketCaptureCycle({db, env, competition, now: new Date().toISOString()})
    .then(result => { process.stdout.write(`${JSON.stringify(result)}\n`); })
    .catch(error => { process.stderr.write(`Football market capture failed: ${error.message}\n`); process.exitCode = 1; })
    .finally(() => db.close());
}
