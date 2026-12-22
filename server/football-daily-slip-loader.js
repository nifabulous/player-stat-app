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

  // 1. Fetch bounded upcoming matches (501 sentinel detects truncation).
  const upcomingRows = db.prepare(`SELECT m.id, m.match_date AS matchDate, m.kickoff_time AS kickoffTime,
      ht.name AS homeTeam, at.name AS awayTeam
    FROM football_matches m
    LEFT JOIN football_teams ht ON ht.id = m.home_team_id
    LEFT JOIN football_teams at ON at.id = m.away_team_id
    WHERE m.status != 'finished'
      AND m.kickoff_time > ?
      AND m.kickoff_time <= ?
    ORDER BY m.kickoff_time ASC, m.id ASC
    LIMIT 501`).all(effectiveAsOfIso, maxKickoffIso);
  const matchesTruncated = upcomingRows.length > 500;
  const boundedMatches = matchesTruncated ? upcomingRows.slice(0, 500) : upcomingRows;
  const matchMeta = new Map(boundedMatches.map(m => [m.id, m]));

  // 2. Fetch newest quotes in bounded batches of matches (7d capture window).
  const latestQuotes = new Map();
  const matchIds = new Set();
  let quotesTruncated = false;
  const upcomingIds = [...matchMeta.keys()];
  for (let i = 0; i < upcomingIds.length; i += 100) {
    const batch = upcomingIds.slice(i, i + 100);
    const idMarks = batch.map(() => '?').join(',');
    const batchRows = db.prepare(`SELECT q.match_id AS matchId,
        q.bookmaker, q.market, q.line, q.selection, q.odds,
        q.entity_type AS entityType, q.captured_at AS capturedAt, q.imported_at AS importedAt
      FROM football_market_quotes q
      WHERE q.match_id IN (${idMarks})
        AND lower(q.bookmaker) = ?
        AND COALESCE(lower(q.entity_type), 'match') != 'player'
        AND lower(q.market) IN (${marketMarks})
        AND q.captured_at >= ?
        AND q.captured_at <= ?
        AND q.imported_at <= ?
      ORDER BY q.captured_at DESC, q.imported_at DESC
      LIMIT 5001`).all(
      ...batch,
      normalizedBook,
      ...allowedMarkets,
      minCapturedIso,
      effectiveAsOfIso,
      effectiveAsOfIso,
    );
    if (batchRows.length > 5000) quotesTruncated = true;
    const rows = batchRows.length > 5000 ? batchRows.slice(0, 5000) : batchRows;
    for (const row of rows) {
      if (!ALLOWED_TEAM_MARKETS.has(String(row.market || '').trim().toLowerCase())) continue;
      const meta = matchMeta.get(row.matchId);
      if (!meta) continue;
      const tipMs = parseStrictUtcMs(meta.kickoffTime);
      const capMs = parseStrictUtcMs(row.capturedAt);
      const impMs = parseStrictUtcMs(row.importedAt);
      if (!Number.isFinite(tipMs) || tipMs <= cutoffMs || tipMs > maxKickoffMs) continue;
      if (!Number.isFinite(capMs) || !Number.isFinite(impMs) || capMs > cutoffMs || impMs > cutoffMs) continue;
      const key = `${row.matchId}|${row.market}|${row.line ?? ''}|${String(row.selection || '').trim().toLowerCase()}`;
      if (latestQuotes.has(key)) continue;
      latestQuotes.set(key, {...row, matchDate: meta.matchDate, kickoffTime: meta.kickoffTime, homeTeam: meta.homeTeam, awayTeam: meta.awayTeam});
      matchIds.add(row.matchId);
    }
  }
  const truncated = matchesTruncated || quotesTruncated;

  const forecastByMatch = new Map();
  const ids = [...matchIds];
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    const marks = batch.map(() => '?').join(',');
    const rows = db.prepare(`WITH ranked_fp AS (
        SELECT id, match_id AS matchId, generated_at AS generatedAt,
          cutoff_at AS cutoffAt, forecast_json AS forecastJson,
          ROW_NUMBER() OVER (
            PARTITION BY match_id
            ORDER BY generated_at DESC, id DESC
          ) AS rn
        FROM football_predictions
        WHERE match_id IN (${marks})
          AND generated_at <= ?
          AND cutoff_at <= ?
      )
      SELECT id, matchId, generatedAt, cutoffAt, forecastJson
      FROM ranked_fp
      WHERE rn = 1`).all(...batch, effectiveAsOfIso, effectiveAsOfIso);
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
