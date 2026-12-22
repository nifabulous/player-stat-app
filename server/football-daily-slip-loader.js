'use strict';

// Read-only loader that joins upcoming football team/game market quotes with
// the newest pre-cutoff football_predictions forecast per match and feeds them
// into buildLowOddsFootballSlip (strictly team/game markets, 1.08-1.35 odds,
// flexible 10x-20x combined odds, shadowOnly: true).

const {
  ALLOWED_TEAM_MARKETS,
  buildLowOddsFootballSlip,
} = require('./football-low-odds-slip');
const {parseStrictUtcMs} = require('./ledger-sequence');

function buildDailyFootballSlipFromDb(db, {
  bookmaker = 'sportybet',
  asOf = null,
  horizonHours = 48,
  minOdds = 1.08,
  maxOdds = 1.35,
  minTargetOdds = 10,
  maxTargetOdds = 20,
  minEdge = 0.02,
  parlayStake = null,
  singleStake = null,
} = {}) {
  const effectiveAsOf = asOf || new Date().toISOString();
  const cutoffMs = parseStrictUtcMs(effectiveAsOf);
  if (!Number.isFinite(cutoffMs)) throw new Error('asOf must be a valid ISO timestamp');
  const maxKickoffMs = cutoffMs + Math.max(1, Math.min(168, Number(horizonHours) || 48)) * 3600_000;
  const normalizedBook = String(bookmaker || 'sportybet').trim().toLowerCase();

  const effectiveAsOfIso = new Date(cutoffMs).toISOString();
  const maxKickoffIso = new Date(maxKickoffMs).toISOString();
  const minCapturedIso = new Date(cutoffMs - 7 * 86_400_000).toISOString();
  const allowedMarkets = [...ALLOWED_TEAM_MARKETS];
  const marketMarks = allowedMarkets.map(() => '?').join(',');

  // Push market, kickoff horizon, capture window, and latest-quote deduplication
  // into SQL (keeping strict JS parseStrictUtcMs checks below as defense-in-depth).
  const quoteRows = db.prepare(`WITH ranked AS (
      SELECT q.match_id AS matchId,
        q.bookmaker,
        q.market,
        q.line,
        q.selection,
        q.odds,
        q.entity_type AS entityType,
        q.captured_at AS capturedAt,
        q.imported_at AS importedAt,
        m.match_date AS matchDate,
        m.kickoff_time AS kickoffTime,
        ht.name AS homeTeam,
        at.name AS awayTeam,
        ROW_NUMBER() OVER (
          PARTITION BY q.match_id, lower(q.market), q.line, lower(TRIM(q.selection))
          ORDER BY q.captured_at DESC, q.imported_at DESC
        ) AS rn
      FROM football_market_quotes q
      JOIN football_matches m ON m.id = q.match_id
      LEFT JOIN football_teams ht ON ht.id = m.home_team_id
      LEFT JOIN football_teams at ON at.id = m.away_team_id
      WHERE lower(q.bookmaker) = ?
        AND COALESCE(lower(q.entity_type), 'match') != 'player'
        AND lower(q.market) IN (${marketMarks})
        AND m.status != 'finished'
        AND m.kickoff_time > ?
        AND m.kickoff_time <= ?
        AND q.captured_at >= ?
        AND q.captured_at <= ?
        AND q.imported_at <= ?
    )
    SELECT matchId, bookmaker, market, line, selection, odds, entityType,
      capturedAt, importedAt, matchDate, kickoffTime, homeTeam, awayTeam
    FROM ranked
    WHERE rn = 1
    ORDER BY kickoffTime ASC, matchId ASC
    LIMIT 5001`).all(
    normalizedBook,
    ...allowedMarkets,
    effectiveAsOfIso,
    maxKickoffIso,
    minCapturedIso,
    effectiveAsOfIso,
    effectiveAsOfIso,
  );
  const truncated = quoteRows.length > 5000;
  const boundedQuoteRows = truncated ? quoteRows.slice(0, 5000) : quoteRows;

  const matchIds = new Set();
  const latestQuotes = new Map();
  for (const row of boundedQuoteRows) {
    if (!ALLOWED_TEAM_MARKETS.has(String(row.market || '').trim().toLowerCase())) continue;
    const tipMs = parseStrictUtcMs(row.kickoffTime);
    const capMs = parseStrictUtcMs(row.capturedAt);
    const impMs = parseStrictUtcMs(row.importedAt);
    if (!Number.isFinite(tipMs) || tipMs <= cutoffMs || tipMs > maxKickoffMs) continue;
    if (!Number.isFinite(capMs) || !Number.isFinite(impMs) || capMs > cutoffMs || impMs > cutoffMs) continue;
    const key = `${row.matchId}|${row.market}|${row.line ?? ''}|${String(row.selection || '').trim().toLowerCase()}`;
    if (latestQuotes.has(key)) continue;
    latestQuotes.set(key, row);
    matchIds.add(row.matchId);
  }

  const forecastByMatch = new Map();
  const ids = [...matchIds];
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    const marks = batch.map(() => '?').join(',');
    const rows = db.prepare(`SELECT id, match_id AS matchId, generated_at AS generatedAt,
        cutoff_at AS cutoffAt, forecast_json AS forecastJson
      FROM football_predictions
      WHERE match_id IN (${marks})
      ORDER BY generated_at DESC, id DESC`).all(...batch);
    for (const row of rows) {
      if (forecastByMatch.has(row.matchId)) continue;
      const genMs = parseStrictUtcMs(row.generatedAt);
      const cutMs = parseStrictUtcMs(row.cutoffAt);
      if (!Number.isFinite(genMs) || !Number.isFinite(cutMs) || genMs > cutoffMs || cutMs > cutoffMs) continue;
      try {
        const forecast = JSON.parse(row.forecastJson || '');
        if (forecast && typeof forecast === 'object') {
          forecastByMatch.set(row.matchId, {
            id: row.id,
            generatedAt: row.generatedAt,
            cutoffAt: row.cutoffAt,
            forecast,
          });
        }
      } catch {
        // Skip malformed forecast payloads.
      }
    }
  }

  const candidates = [];
  let matchesMissingForecast = 0;
  const missingSet = new Set();
  for (const q of latestQuotes.values()) {
    const fp = forecastByMatch.get(q.matchId);
    if (!fp) {
      if (!missingSet.has(q.matchId)) {
        missingSet.add(q.matchId);
        matchesMissingForecast += 1;
      }
      continue;
    }
    candidates.push({
      matchId: q.matchId,
      fixture: q.homeTeam && q.awayTeam ? `${q.homeTeam} vs ${q.awayTeam}` : q.matchId,
      kickoffTime: q.kickoffTime,
      bookmaker: q.bookmaker,
      market: q.market,
      entityType: q.entityType || 'match',
      line: q.line,
      selection: q.selection,
      odds: q.odds,
      capturedAt: q.capturedAt,
      importedAt: q.importedAt,
      forecastId: fp.id,
      forecastGeneratedAt: fp.generatedAt,
      forecastCutoffAt: fp.cutoffAt,
      forecast: fp.forecast,
    });
  }

  const slip = buildLowOddsFootballSlip(candidates, {
    provider: normalizedBook,
    asOf: effectiveAsOf,
    minOdds,
    maxOdds,
    minTargetOdds,
    maxTargetOdds,
    minEdge,
    parlayStake,
    singleStake,
  });

  return {
    ...slip,
    asOf: effectiveAsOf,
    horizonHours,
    truncated,
    scannedMatches: matchIds.size,
    matchesWithForecast: forecastByMatch.size,
    matchesMissingForecast,
    candidateQuotes: candidates.length,
  };
}

module.exports = {buildDailyFootballSlipFromDb};
