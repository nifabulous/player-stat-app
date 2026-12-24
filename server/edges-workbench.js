'use strict';

// Unified +EV Edge Screener, Opening-to-Latest CLV tracker, Quarter-Kelly sizer,
// and SportyBet / Stake Slip X-Ray analyzer for personal research workflows.

const {parseJson, finite, clamp, round} = require('./prediction-core');
const {normalizeTwoWayOdds, normalizeThreeWayOdds, marketFreshness} = require('./market-math');
const {PROVEN_MARKETS, judgePick} = require('./pick-gate');
const {listFootballPlayerProps} = require('./football-player-props');
const {simulateSameGameMulti, learnSameGameCorrelations} = require('./same-game-multi');

const SOFT_NBA_MARKETS = new Set(['personalFouls', 'threes', 'rebounds', 'pra']);

// Finds the exact two-sided price behind a saved candidate, which may sit on an alternate line.
function savedQuote(marketMeta, {side, line, odds}) {
  return [marketMeta, ...(Array.isArray(marketMeta.alternatives) ? marketMeta.alternatives : [])]
    .find(option => finite(option?.[side]?.odds) === odds && (option.line == null || finite(option.line) === finite(line))) || null;
}

// The decision and stake start from the bookmaker's probability. Raw model numbers stay for research.
function decisionFields(candidate, evaluatePick) {
  const {approved, decision, reason, betProbability, betExpectedValue} = evaluatePick(candidate);
  return {approved, decision, decisionReason: reason, betProbability, betExpectedValue,
    quarterKelly: quarterKellyFraction(approved ? betProbability : null, candidate.odds)};
}

function classifyNbaWinningPath({market, side, odds, modelProbability, marketProbability}) {
  const marketProb = marketProbability ?? (1 / odds);
  const blendedProbability = round(0.5 * modelProbability + 0.5 * marketProb, 4);
  const blendedExpectedValue = round(blendedProbability * odds - 1, 4);
  const softMarket = SOFT_NBA_MARKETS.has(market);
  const winningPath = modelProbability >= 0.7 && modelProbability < 0.9
    && !(side === 'over' && (market === 'assists' || market === 'points'))
    && blendedExpectedValue > 0.05;
  return {blendedProbability, blendedExpectedValue, softMarket, winningPath};
}

function quarterKellyFraction(probability, odds, maxFraction = 0.05) {
  const p = finite(probability);
  const o = finite(odds);
  if (p === null || o === null || o <= 1 || p <= 0 || p >= 1) {
    return {fraction: 0, percent: 0, units: 0};
  }
  const b = o - 1;
  const rawKelly = (b * p - (1 - p)) / b;
  const fraction = clamp(rawKelly * 0.25, 0, maxFraction);
  return {
    fraction: round(fraction, 4),
    percent: round(fraction * 100, 2),
    units: round(fraction * 100, 2),
  };
}

function nbaOpeningPrice(db, {gameId, playerId, market, side, cutoffAt}) {
  if (!gameId || !market) return null;
  const row = db.prepare(`SELECT line, over_odds AS overOdds, under_odds AS underOdds, captured_at AS capturedAt
    FROM market_lines
    WHERE scope = 'player' AND game_id = ? AND player_id = ? AND market = ? AND captured_at <= ?
    ORDER BY captured_at ASC, id ASC LIMIT 1`).get(gameId, playerId, market, cutoffAt);
  if (!row) return null;
  const odds = side === 'under' ? finite(row.underOdds) : finite(row.overOdds);
  return {line: finite(row.line), odds, capturedAt: row.capturedAt};
}

function footballOpeningQuote(db, {matchId, market, side, entityType = 'match'}) {
  if (!matchId || !market) return null;
  const mappedMarket = market === 'result' ? '1x2' : market === 'total25' ? 'ou25' : market;
  const rows = db.prepare(`SELECT selection, odds, captured_at AS capturedAt
    FROM football_market_quotes
    WHERE match_id = ? AND entity_type = ? AND market = ? AND odds > 1.01
    ORDER BY captured_at ASC, id ASC LIMIT 12`).all(matchId, entityType, mappedMarket);
  if (!rows.length) return null;
  const target = String(side || '').toLowerCase();
  const match = rows.find(r => {
    const sel = String(r.selection || '').toLowerCase();
    if (target === 'home') return sel === '1' || sel === 'home';
    if (target === 'draw') return sel === 'x' || sel === 'draw';
    if (target === 'away') return sel === '2' || sel === 'away';
    return sel.includes(target);
  });
  return match ? {odds: finite(match.odds), capturedAt: match.capturedAt} : null;
}

function nbaEdges(db, {season, cutoffAt, minEdge, evaluatePick}) {
  // CROSS JOIN keeps this order: a few upcoming games first, then their predictions. Starting from the runs reads every
  // prediction of the season, which takes seconds when the file is not in memory.
  const rows = db.prepare(`WITH ranked AS (
      SELECT pp.id, pp.game_id AS gameId, pp.player_id AS playerId,
        COALESCE(cp.preferred_name, cp.display_name) AS playerName,
        g.scheduled_at AS scheduledAt, ht.name AS homeTeamName, at.name AS awayTeamName,
        pp.feature_snapshot_json AS snapshotJson, pp.cutoff_at AS cutoffAt,
        ROW_NUMBER() OVER (PARTITION BY pp.game_id, pp.player_id ORDER BY pr.generated_at DESC, pp.id DESC) AS rn
      FROM games g
      CROSS JOIN player_predictions pp ON pp.game_id = g.id
      JOIN prediction_runs pr ON pr.id = pp.run_id
      JOIN canonical_players cp ON cp.id = pp.player_id
      JOIN canonical_teams ht ON ht.id = g.home_team_id
      JOIN canonical_teams at ON at.id = g.away_team_id
      WHERE pr.sport = 'basketball' AND pr.season = ? AND g.status = 'scheduled' AND julianday(g.scheduled_at) > julianday(?)
        AND julianday(pr.generated_at) <= julianday(?)
        AND julianday(pp.generated_at) <= julianday(?)
        AND julianday(pp.cutoff_at) <= julianday(?)
        AND julianday(pr.generated_at) < julianday(g.scheduled_at)
        AND julianday(pp.generated_at) < julianday(g.scheduled_at)
        AND julianday(pp.cutoff_at) < julianday(g.scheduled_at)
    )
    SELECT * FROM ranked WHERE rn = 1`).all(season, cutoffAt, cutoffAt, cutoffAt, cutoffAt);

  const edges = [];
  for (const row of rows) {
    const snapshot = parseJson(row.snapshotJson, {});
    const recs = Array.isArray(snapshot.recommendedMarkets) ? snapshot.recommendedMarkets : [];
    const marketsMap = snapshot.markets || {};
    for (const rec of recs) {
      const edge = finite(rec.edge);
      const odds = finite(rec.odds);
      const prob = finite(rec.modelProbability);
      if (edge === null || odds === null || odds <= 1 || prob === null || edge < minEdge) continue;
      const ev = finite(rec.expectedValue) ?? round(prob * odds - 1, 4);
      const marketMeta = marketsMap[rec.market] || {};
      const quote = savedQuote(marketMeta, {side: rec.side, line: rec.line, odds});
      const capturedAt = quote?.capturedAt || marketMeta.capturedAt;
      if (capturedAfter(capturedAt, cutoffAt)) continue;
      const marketProbability = normalizeTwoWayOdds(quote?.over?.odds, quote?.under?.odds)?.[`${rec.side}Probability`] ?? null;
      const opening = nbaOpeningPrice(db, {
        gameId: row.gameId, playerId: row.playerId, market: rec.market, side: rec.side, cutoffAt,
      });
      const priceDelta = opening?.odds ? round(opening.odds - odds, 4) : null;
      const cohort = classifyNbaWinningPath({
        market: rec.market, side: rec.side, odds, modelProbability: prob, marketProbability,
      });
      const candidate = {sport: 'basketball', market: rec.market, line: finite(rec.line), odds, modelProbability: prob, marketProbability,
        stale: marketFreshness({capturedAt, cutoffAt}).stale};
      edges.push({
        id: `nba:${row.gameId}:${row.playerId}:${rec.market}:${rec.side}:${rec.line ?? ''}`,
        sport: 'basketball',
        category: 'nba_player_prop',
        provider: quote?.provider || marketMeta.provider || 'stake',
        gameId: row.gameId,
        playerId: row.playerId,
        playerName: row.playerName,
        fixture: `${row.homeTeamName} v ${row.awayTeamName}`,
        homeTeam: row.homeTeamName,
        awayTeam: row.awayTeamName,
        scheduledAt: row.scheduledAt,
        market: rec.market,
        side: rec.side,
        line: finite(rec.line),
        odds,
        openingOdds: opening?.odds ?? null,
        clvPriceDelta: priceDelta,
        modelProbability: round(prob, 4),
        impliedProbability: round(1 / odds, 4),
        edge: round(edge, 4),
        expectedValue: round(ev, 4),
        ...cohort,
        marketProbability,
        ...decisionFields(candidate, evaluatePick),
        capturedAt: capturedAt || row.cutoffAt,
        stale: candidate.stale,
      });
    }
  }
  return edges;
}

function earlierIso(left, right) {
  const leftMs = Date.parse(left || '');
  const rightMs = Date.parse(right || '');
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs)) return leftMs <= rightMs ? new Date(leftMs).toISOString() : new Date(rightMs).toISOString();
  if (Number.isFinite(leftMs)) return new Date(leftMs).toISOString();
  if (Number.isFinite(rightMs)) return new Date(rightMs).toISOString();
  return null;
}

function capturedAfter(value, cutoffAt) {
  const captured = Date.parse(value || '');
  const cutoff = Date.parse(cutoffAt || '');
  return Number.isFinite(captured) && Number.isFinite(cutoff) && captured > cutoff;
}

function domesticPresenceLookup(db) {
  const query = db.prepare(`SELECT 1 AS found FROM football_matches m
    JOIN football_seasons s ON s.id = m.season_id
    JOIN football_competitions c ON c.id = s.competition_id
    WHERE c.kind = 'league' AND s.label IN (?, ?) AND m.status = 'finished'
      AND m.result_observed_at IS NOT NULL
      AND datetime(m.result_observed_at) <= datetime(?)
      AND datetime(COALESCE(m.kickoff_time, m.match_date || 'T23:59:59.000Z')) < datetime(?)
      AND (m.lineups_observed_at IS NULL OR datetime(m.lineups_observed_at) <= datetime(?))
      AND (m.home_team_id = ? OR m.away_team_id = ?) LIMIT 1`);
  const cache = new Map();
  return (teamId, seasonLabel, beforeCutoff) => {
    const season = String(seasonLabel || '');
    const cutoffIso = earlierIso(beforeCutoff, beforeCutoff);
    if (!cutoffIso) return false;
    const key = `${teamId}|${season}|${cutoffIso}`;
    if (cache.has(key)) return cache.get(key);
    const alt = season.includes('/') ? season.slice(0, 4) : `${season}/${String((Number(season) + 1) % 100).padStart(2, '0')}`;
    const found = Boolean(query.get(season, alt, cutoffIso, cutoffIso, cutoffIso, teamId, teamId));
    cache.set(key, found);
    return found;
  };
}

function footballMatchEdges(db, {cutoffAt, minEdge, evaluatePick, suppressUntrackedCupLongshots = true}) {
  const cutoffDate = cutoffAt.slice(0, 10);
  const rows = db.prepare(`WITH ranked AS (
      SELECT fp.id, fp.match_id AS matchId, fp.cutoff_at AS cutoffAt, fp.forecast_json AS forecastJson,
        m.match_date AS matchDate, m.kickoff_time AS kickoffTime, m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId,
        ht.name AS homeTeamName, at.name AS awayTeamName, c.name AS competition, c.kind AS competitionKind, s.label AS season,
        ROW_NUMBER() OVER (PARTITION BY fp.match_id ORDER BY fpr.generated_at DESC, fp.id DESC) AS rn
      FROM football_predictions fp
      JOIN football_prediction_runs fpr ON fpr.id = fp.run_id
      JOIN football_matches m ON m.id = fp.match_id
      JOIN football_seasons s ON s.id = m.season_id
      JOIN football_competitions c ON c.id = s.competition_id
      JOIN football_teams ht ON ht.id = m.home_team_id
      JOIN football_teams at ON at.id = m.away_team_id
      WHERE m.status = 'scheduled' AND julianday(COALESCE(m.kickoff_time, m.match_date || 'T23:59:59.000Z')) >= julianday(?)
        AND julianday(fpr.generated_at) <= julianday(?)
        AND julianday(fp.generated_at) <= julianday(?)
        AND julianday(fp.cutoff_at) <= julianday(?)
        AND julianday(fpr.generated_at) < julianday(COALESCE(m.kickoff_time, m.match_date || 'T23:59:59.000Z'))
        AND julianday(fp.generated_at) < julianday(COALESCE(m.kickoff_time, m.match_date || 'T23:59:59.000Z'))
        AND julianday(fp.cutoff_at) < julianday(COALESCE(m.kickoff_time, m.match_date || 'T23:59:59.000Z'))
    )
    SELECT * FROM ranked WHERE rn = 1`).all(cutoffDate, cutoffAt, cutoffAt, cutoffAt);

  const hasDomesticGames = suppressUntrackedCupLongshots ? domesticPresenceLookup(db) : null;
  const edges = [];
  for (const row of rows) {
    const forecast = parseJson(row.forecastJson, {});
    const oddsMeta = forecast.marketOdds || {};
    if (oddsMeta.stale) continue;
    if (suppressUntrackedCupLongshots && row.competitionKind === 'cup') {
      // Cup priors collapse untracked teams to baseline averages, inflating edges across 1X2 and totals alike.
      const effectiveCutoff = earlierIso(cutoffAt, row.cutoffAt);
      if (!hasDomesticGames(row.homeTeamId, row.season, effectiveCutoff)
        || !hasDomesticGames(row.awayTeamId, row.season, effectiveCutoff)) {
        continue;
      }
    }
    const fair = {
      result: normalizeThreeWayOdds(oddsMeta.result?.home, oddsMeta.result?.draw, oddsMeta.result?.away),
      total25: normalizeTwoWayOdds(oddsMeta.total25?.over, oddsMeta.total25?.under),
    };
    const recs = Array.isArray(forecast.recommendations) ? forecast.recommendations.filter(r => r.recommended) : [];
    for (const rec of recs) {
      const edge = finite(rec.edge);
      const odds = finite(rec.odds);
      const prob = finite(rec.probability);
      if (edge === null || odds === null || odds <= 1 || prob === null || edge < minEdge) continue;
      const ev = finite(rec.expectedValue) ?? round(prob * odds - 1, 4);
      const marketInfo = oddsMeta.markets?.[rec.market] || {};
      if (capturedAfter(marketInfo.capturedAt || oddsMeta.capturedAt, cutoffAt)) continue;
      const {stale} = marketFreshness({capturedAt: marketInfo.capturedAt || oddsMeta.capturedAt, cutoffAt});
      const marketProbability = fair[rec.market]?.[`${rec.selection}Probability`] ?? null;
      const opening = footballOpeningQuote(db, {matchId: row.matchId, market: rec.market, side: rec.selection});
      edges.push({
        id: `fbm:${row.matchId}:${rec.market}:${rec.selection}`,
        sport: 'football',
        category: 'football_match',
        provider: marketInfo.bookmaker || oddsMeta.bookmaker || marketInfo.source || 'sportybet',
        gameId: row.matchId,
        eventId: oddsMeta.sourceEventId || null,
        playerId: null,
        playerName: `${row.homeTeamName} v ${row.awayTeamName}`,
        fixture: `${row.homeTeamName} v ${row.awayTeamName}`,
        competition: row.competition,
        homeTeam: row.homeTeamName,
        awayTeam: row.awayTeamName,
        scheduledAt: row.kickoffTime || `${row.matchDate}T23:59:59.000Z`,
        market: rec.market,
        side: rec.selection,
        line: rec.market === 'total25' ? 2.5 : null,
        odds,
        openingOdds: opening?.odds ?? null,
        clvPriceDelta: opening?.odds ? round(opening.odds - odds, 4) : null,
        modelProbability: round(prob, 4),
        impliedProbability: round(1 / odds, 4),
        edge: round(edge, 4),
        expectedValue: round(ev, 4),
        marketProbability,
        competitionKind: row.competitionKind,
        ...decisionFields({sport: 'football', competitionKind: row.competitionKind, market: rec.market, odds,
          modelProbability: prob, marketProbability, stale}, evaluatePick),
        capturedAt: marketInfo.capturedAt || oddsMeta.capturedAt || row.cutoffAt,
        stale,
      });
    }
  }
  return edges;
}

function listUnifiedEdges(db, {
  sport = 'all',
  season = '2026/27',
  minEdge = 0.02,
  limit = 100,
  cutoffAt = new Date().toISOString(),
  suppressUntrackedCupLongshots = true,
  winningPath = false,
  evaluatePick = judgePick,
} = {}) {
  const includeBasketball = sport === 'all' || sport === 'basketball';
  const includeFootball = (sport === 'all' || sport === 'football') && !winningPath;

  const basketballRaw = includeBasketball ? nbaEdges(db, {season, cutoffAt, minEdge, evaluatePick}) : [];
  const basketball = winningPath ? basketballRaw.filter(item => item.winningPath) : basketballRaw;
  const footballMatch = includeFootball ? footballMatchEdges(db, {cutoffAt, minEdge, evaluatePick, suppressUntrackedCupLongshots}) : [];
  const footballPropsRaw = includeFootball
    ? listFootballPlayerProps(db, {minEdge, recommendationMinEdge: minEdge, cutoffAt, limit})
    : {recommendations: []};
  const footballProps = footballPropsRaw.recommendations.map(prop => ({
    id: `fbp:${prop.matchId}:${prop.playerId}:${prop.market}:${prop.threshold}`,
    sport: 'football',
    category: 'football_player_prop',
    provider: prop.bookmaker || 'sportybet',
    gameId: prop.matchId,
    playerId: prop.playerId,
    playerName: prop.playerName,
    fixture: `${prop.homeTeamName} v ${prop.awayTeamName}`,
    competition: prop.competition,
    homeTeam: prop.homeTeamName,
    awayTeam: prop.awayTeamName,
    scheduledAt: prop.kickoffTime || `${prop.matchDate}T23:59:59.000Z`,
    market: prop.market,
    side: prop.side,
    line: prop.threshold,
    odds: prop.odds,
    openingOdds: null,
    clvPriceDelta: null,
    modelProbability: prop.modelProbability,
    impliedProbability: prop.impliedProbability,
    edge: prop.edge,
    expectedValue: prop.expectedValue,
    // SportyBet quotes one side only here, so its margin cannot be removed.
    marketProbability: null,
    ...decisionFields({sport: 'football', market: prop.market, odds: prop.odds, modelProbability: prop.modelProbability, marketProbability: null}, evaluatePick),
    lineupRole: prop.lineupRole,
    capturedAt: prop.capturedAt,
    stale: false,
  }));

  const candidates = [...basketball, ...footballMatch, ...footballProps];
  const combined = candidates
    .sort((a, b) => {
      if (a.approved !== b.approved) return a.approved ? -1 : 1;
      if (a.approved) return b.betExpectedValue - a.betExpectedValue;
      if (winningPath) {
        const softDiff = (b.softMarket ? 1 : 0) - (a.softMarket ? 1 : 0);
        if (softDiff !== 0) return softDiff;
        const blendedDiff = (b.blendedExpectedValue ?? b.expectedValue ?? -Infinity) - (a.blendedExpectedValue ?? a.expectedValue ?? -Infinity);
        if (blendedDiff !== 0) return blendedDiff;
      }
      return (b.expectedValue ?? -Infinity) - (a.expectedValue ?? -Infinity) || (b.edge ?? -Infinity) - (a.edge ?? -Infinity);
    })
    .slice(0, limit);

  return {
    generatedAt: new Date().toISOString(),
    cutoffAt,
    counts: {
      total: combined.length,
      basketball: basketball.length,
      footballMatch: footballMatch.length,
      footballProps: footballProps.length,
      approved: candidates.filter(item => item.approved).length,
    },
    provenMarkets: Object.keys(PROVEN_MARKETS),
    edges: combined,
  };
}

function summarizeSlipProbability(db, legs, {quotedOdds, iterations = 5000, cutoffAt = new Date().toISOString()} = {}) {
  const byGame = new Map();
  for (const leg of legs) {
    const key = leg.gameId || `solo:${leg.id}`;
    if (!byGame.has(key)) byGame.set(key, []);
    byGame.get(key).push(leg);
  }
  let jointProbability = 1;
  let naiveJointProbability = 1;
  const gameSimulations = [];
  // A default correlation is a guess, so it must never produce an expected value or a stake.
  let correlationAssumed = false;
  // The same holds for a leg with no margin-free price behind it.
  const priceIncomplete = legs.some(leg => leg.betProbability == null);
  for (const [gameId, group] of byGame.entries()) {
    const simGroup = group.map(item => ({
      ...item,
      probability: clamp(item.slipProbability, 0.001, 0.999),
    }));
    const groupNaive = simGroup.reduce((p, item) => p * item.probability, 1);
    naiveJointProbability *= groupNaive;
    if (simGroup.length === 1) {
      jointProbability *= simGroup[0].probability;
      continue;
    }
    const corr = db ? learnSameGameCorrelations(db, {before: cutoffAt, legs: simGroup}) : null;
    const sim = simulateSameGameMulti(simGroup, {
      iterations,
      seed: 1,
      correlationMatrix: corr?.correlationMatrix || null,
      correlationModel: corr?.source || null,
    });
    jointProbability *= sim.jointProbability;
    if (Object.keys(corr?.correlationMatrix || {}).length < simGroup.length * (simGroup.length - 1) / 2) correlationAssumed = true;
    gameSimulations.push({gameId, legs: simGroup.map(l => l.id), jointProbability: sim.jointProbability, correlationSource: corr?.source || 'conservative-fallback'});
  }
  const singlePrice = legs.length === 1 ? legs[0].odds : null;
  // A single pick already has an exact price. Manual quotes apply only to
  // multi-leg slips, where the book may offer a price different from the
  // product of the individual selections.
  const combinedOdds = singlePrice ?? quotedOdds;
  const pricingSource = singlePrice != null ? 'single-leg' : quotedOdds != null ? 'manual' : 'unpriced';
  return {
    jointProbability: round(jointProbability, 4),
    naiveJointProbability: round(naiveJointProbability, 4),
    correlationAdjustment: round(jointProbability - naiveJointProbability, 4),
    combinedOdds,
    pricingSource,
    fairOdds: jointProbability > 0 ? round(1 / jointProbability, 3) : null,
    correlationAssumed,
    priceIncomplete,
    expectedValue: combinedOdds == null || correlationAssumed || priceIncomplete ? null : round(jointProbability * combinedOdds - 1, 4),
    gameSimulations,
  };
}

function analyzeSlipXRay(db, {
  legs: rawLegs,
  quotedOdds = null,
  bankroll = 100,
  iterations = 5000,
  maxKeep = 3,
  cutoffAt = new Date().toISOString(),
  evaluatePick = judgePick,
} = {}) {
  if (!Array.isArray(rawLegs) || !rawLegs.length) throw new Error('at least one leg is required');
  if (rawLegs.length > 12) throw new Error('at most 12 legs are supported in Slip X-Ray');

  if (quotedOdds != null && (!Number.isFinite(quotedOdds) || quotedOdds <= 1)) {
    throw new Error('quotedOdds must be decimal odds greater than 1');
  }

  const audited = rawLegs.map((raw, index) => {
    const id = String(raw?.id || `leg-${index + 1}`);
    const odds = finite(raw?.odds);
    const modelProbability = finite(raw?.modelProbability ?? raw?.probability);
    if (modelProbability === null || modelProbability <= 0 || modelProbability >= 1) {
      throw new Error(`leg ${id} requires modelProbability between 0 and 1`);
    }
    const implied = odds && odds > 1 ? 1 / odds : null;
    const edge = finite(raw?.edge) ?? (implied !== null ? round(modelProbability - implied, 4) : 0);
    const expectedValue = finite(raw?.expectedValue) ?? (odds && odds > 1 ? round(modelProbability * odds - 1, 4) : 0);
    const stale = Boolean(raw?.stale);
    const {approved, decision, reason, betProbability, betExpectedValue} = evaluatePick({
      sport: raw?.sport, competitionKind: raw?.competitionKind, gameId: raw?.gameId, playerId: raw?.playerId,
      market: raw?.market, side: raw?.side, line: finite(raw?.line), stale, odds, modelProbability, marketProbability: finite(raw?.marketProbability),
    });
    return {
      ...raw,
      approved, decision, decisionReason: reason, betProbability, betExpectedValue,
      // Without both sides of a price, the implied probability still includes the margin, so it flatters the slip.
      slipProbability: betProbability ?? implied ?? modelProbability,
      id,
      gameId: raw?.gameId ? String(raw.gameId) : null,
      playerId: raw?.playerId ? String(raw.playerId) : null,
      market: raw?.market ? String(raw.market) : null,
      side: raw?.side ? String(raw.side).toLowerCase() : null,
      odds: odds && odds > 1 ? odds : null,
      modelProbability,
      edge,
      expectedValue,
      stale,
      warnings: [],
    };
  });

  const conflicts = new Set();
  for (let i = 0; i < audited.length; i++) {
    for (let j = i + 1; j < audited.length; j++) {
      const a = audited[i];
      const b = audited[j];
      if (!a.gameId || a.gameId !== b.gameId) continue;
      if (a.market === 'result' && b.market === 'result' && a.side !== b.side) {
        conflicts.add(a.id); conflicts.add(b.id);
      }
      if (a.playerId && a.playerId === b.playerId && a.market === b.market && a.side !== b.side) {
        conflicts.add(a.id); conflicts.add(b.id);
      }
    }
  }

  for (const leg of audited) {
    if (leg.stale) leg.warnings.push('stale-market');
    if (!leg.approved && leg.decisionReason !== 'stale-market') leg.warnings.push(leg.decisionReason);
    if ((leg.betExpectedValue ?? leg.expectedValue) <= 0 || leg.edge < 0) leg.warnings.push('negative-ev');
    if ((leg.market === 'result' || leg.market === '1x2') && leg.modelProbability < 0.55) leg.warnings.push('draw-trap-risk');
    if (conflicts.has(leg.id)) leg.warnings.push('contradictory-same-game-leg');
    leg.keepCandidate = leg.approved && !leg.stale && leg.betExpectedValue > 0 && leg.edge >= 0.02;
  }

  const fullStats = summarizeSlipProbability(db, audited, {iterations, cutoffAt, quotedOdds});
  const keepPool = audited
    .filter(leg => leg.keepCandidate)
    .sort((a, b) => b.betExpectedValue - a.betExpectedValue || b.edge - a.edge);
  const kept = [];
  const usedGames = new Set();
  for (const leg of keepPool) {
    if (leg.gameId && usedGames.has(leg.gameId)) continue;
    if (leg.gameId) usedGames.add(leg.gameId);
    kept.push(leg);
    if (kept.length >= Math.max(1, Math.min(3, Number(maxKeep) || 3))) break;
  }
  const trimmedStats = kept.length ? summarizeSlipProbability(db, kept, {iterations, cutoffAt,
    quotedOdds: kept.length === audited.length ? quotedOdds : null}) : null;
  const allApproved = audited.every(leg => leg.approved);
  const fullKelly = fullStats.expectedValue == null || !allApproved ? null : quarterKellyFraction(fullStats.jointProbability, fullStats.combinedOdds);
  const trimmedKelly = trimmedStats?.expectedValue != null ? quarterKellyFraction(trimmedStats.jointProbability, trimmedStats.combinedOdds) : null;

  return {
    researchOnly: true,
    legCount: audited.length,
    legs: audited,
    approvedCount: audited.filter(leg => leg.approved).length,
    warningsCount: audited.reduce((sum, l) => sum + l.warnings.length, 0),
    fullSlip: {
      ...fullStats,
      quarterKelly: fullKelly,
      recommendedStake: !fullKelly ? null : round(bankroll * fullKelly.fraction, 2),
    },
    trimmedBestSlip: trimmedStats
      ? {
        legs: kept,
        strippedCount: audited.length - kept.length,
        ...trimmedStats,
        quarterKelly: trimmedKelly,
        recommendedStake: !trimmedKelly ? null : round(bankroll * trimmedKelly.fraction, 2),
      }
      : {legs: [], strippedCount: audited.length, reason: 'no approved legs'},
  };
}

module.exports = {
  quarterKellyFraction,
  listUnifiedEdges,
  analyzeSlipXRay,
};
