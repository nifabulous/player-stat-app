'use strict';

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function columnExists(db, table, col) {
  return Boolean(db.prepare(`SELECT 1 AS found FROM pragma_table_info('${table}') WHERE name = ?`).get(col));
}

function buildFootballCoverage(db, {date, nowIso, includeCurrentStatus = true}) {
  const empty = {
    scheduledReachedKickoff: 0,
    stillScheduledPastKickoff: includeCurrentStatus ? 0 : null,
    pregamePredictionsRecorded: 0,
    missingPredictions: 0,
    missingBookmakerQuotes: 0,
    missingClosingQuotes: 0,
    unsettledPredictions: 0,
    failedImports: 0,
    excludedFromCalibration: {
      total: 0,
      reasons: {
        quote_imported_after_cutoff: 0,
        post_kickoff_cutoff: 0,
        generated_after_cutoff: 0,
        missing_quote_import_time: 0,
      },
    },
    missingFixtureIds: [],
    overdueFixtureIds: [],
  };
  if (!tableExists(db, 'football_matches')) return empty;

  const hasQuotes = tableExists(db, 'football_market_quotes');
  const hasImportedAt = hasQuotes && columnExists(db, 'football_market_quotes', 'imported_at');
  const hasPredictions = tableExists(db, 'football_predictions');

  const matches = db.prepare(`SELECT id, status, kickoff_time AS kickoffTime
    FROM football_matches
    WHERE match_date = ? AND kickoff_time IS NOT NULL AND julianday(kickoff_time) <= julianday(?)
    ORDER BY kickoff_time ASC, id ASC`).all(date, nowIso);

  const report = structuredClone(empty);
  report.scheduledReachedKickoff = matches.length;
  if (!matches.length) {
    report.failedImports = countFailedImports(db, 'football_import_runs', date, nowIso);
    return report;
  }

  const ids = matches.map(m => m.id);
  const placeholders = ids.map(() => '?').join(',');

  const matchById = new Map(matches.map(m => [m.id, m]));
  const predictedSet = new Set();
  const unsettledIds = new Set();
  const latestPredByMatch = new Map();
  if (hasPredictions) {
    const preds = db.prepare(`SELECT id, match_id AS matchId, generated_at AS generatedAt, cutoff_at AS cutoffAt, settled_at AS settledAt
      FROM football_predictions WHERE match_id IN (${placeholders})
        AND julianday(generated_at) <= julianday(?)
      ORDER BY cutoff_at ASC, id ASC`).all(...ids, nowIso);
    for (const p of preds) {
      const m = matchById.get(p.matchId);
      const genMs = Date.parse(p.generatedAt || '');
      const cutoffMs = Date.parse(p.cutoffAt || '');
      const kickoffMs = Date.parse(m?.kickoffTime || '');
      if (Number.isFinite(genMs) && Number.isFinite(cutoffMs) && Number.isFinite(kickoffMs)
        && genMs <= cutoffMs && cutoffMs < kickoffMs) {
        predictedSet.add(p.matchId);
      }
      const nowMs = Date.parse(nowIso);
      const settledMs = Date.parse(p.settledAt || '');
      if (!Number.isFinite(settledMs) || settledMs > nowMs) unsettledIds.add(p.matchId);
      latestPredByMatch.set(p.matchId, p);
    }
  }

  const quotedSet = new Set();
  const closingSet = new Set();
  const latestImportedByMatch = new Map();
  const missingImportTimeByMatch = new Set();
  if (hasQuotes) {
    const qSql = `SELECT q.match_id AS matchId,
        SUM(CASE WHEN ${hasImportedAt ? 'q.imported_at IS NOT NULL AND julianday(q.imported_at) < julianday(m.kickoff_time)' : '0'}
          AND q.captured_at IS NOT NULL
          AND julianday(q.captured_at) < julianday(m.kickoff_time)
          THEN 1 ELSE 0 END) AS quoteCount,
        SUM(CASE WHEN ${hasImportedAt ? 'q.imported_at IS NOT NULL AND julianday(q.imported_at) < julianday(m.kickoff_time)' : '0'}
          AND q.snapshot = 'close'
          AND q.captured_at IS NOT NULL
          AND julianday(q.captured_at) < julianday(m.kickoff_time)
          THEN 1 ELSE 0 END) AS closeCount
        ${hasImportedAt
          ? `, MAX(CASE WHEN q.imported_at IS NOT NULL AND q.captured_at IS NOT NULL AND julianday(q.captured_at) < julianday(m.kickoff_time) THEN q.imported_at END) AS latestImportedAt,
             SUM(CASE WHEN q.imported_at IS NULL AND q.captured_at IS NOT NULL AND julianday(q.captured_at) < julianday(m.kickoff_time) THEN 1 ELSE 0 END) AS missingImportCount`
          : ', SUM(CASE WHEN q.captured_at IS NOT NULL AND julianday(q.captured_at) < julianday(m.kickoff_time) THEN 1 ELSE 0 END) AS missingImportCount'}
      FROM football_market_quotes q
      JOIN football_matches m ON m.id = q.match_id
      WHERE q.match_id IN (${placeholders})${hasImportedAt ? ' AND (q.imported_at IS NULL OR julianday(q.imported_at) <= julianday(?))' : ''}
      GROUP BY q.match_id`;
    const qArgs = hasImportedAt ? [...ids, nowIso] : ids;
    for (const q of db.prepare(qSql).all(...qArgs)) {
      if (q.quoteCount > 0) quotedSet.add(q.matchId);
      if (q.closeCount > 0) closingSet.add(q.matchId);
      if (q.latestImportedAt) latestImportedByMatch.set(q.matchId, q.latestImportedAt);
      if (q.missingImportCount > 0) missingImportTimeByMatch.add(q.matchId);
    }
  }

  for (const m of matches) {
    if (includeCurrentStatus && m.status === 'scheduled') {
      report.stillScheduledPastKickoff += 1;
      if (report.overdueFixtureIds.length < 50) report.overdueFixtureIds.push(m.id);
    }
    if (predictedSet.has(m.id)) {
      report.pregamePredictionsRecorded += 1;
    } else {
      report.missingPredictions += 1;
      if (report.missingFixtureIds.length < 50) report.missingFixtureIds.push(m.id);
    }
    if (!quotedSet.has(m.id)) report.missingBookmakerQuotes += 1;
    if (!closingSet.has(m.id)) report.missingClosingQuotes += 1;
    if (unsettledIds.has(m.id)) report.unsettledPredictions += 1;

    const pred = latestPredByMatch.get(m.id);
    if (pred) {
      const genMs = Date.parse(pred.generatedAt || '');
      const cutoffMs = Date.parse(pred.cutoffAt || '');
      const kickoffMs = Date.parse(m.kickoffTime || '');
      const latestImp = latestImportedByMatch.get(m.id);
      if (!Number.isFinite(cutoffMs) || (Number.isFinite(kickoffMs) && cutoffMs >= kickoffMs)) {
        report.excludedFromCalibration.total += 1;
        report.excludedFromCalibration.reasons.post_kickoff_cutoff += 1;
      } else if (!Number.isFinite(genMs) || genMs > cutoffMs) {
        report.excludedFromCalibration.total += 1;
        report.excludedFromCalibration.reasons.generated_after_cutoff += 1;
      } else if (missingImportTimeByMatch.has(m.id) || (quotedSet.has(m.id) && (!hasImportedAt || !latestImp))) {
        report.excludedFromCalibration.total += 1;
        report.excludedFromCalibration.reasons.missing_quote_import_time += 1;
      } else if (latestImp && Date.parse(latestImp) > cutoffMs) {
        report.excludedFromCalibration.total += 1;
        report.excludedFromCalibration.reasons.quote_imported_after_cutoff += 1;
      }
    }
  }

  report.failedImports = countFailedImports(db, 'football_import_runs', date, nowIso);
  return report;
}

function buildBasketballCoverage(db, {date, nowIso, includeCurrentStatus = true}) {
  const empty = {
    scheduledReachedTipoff: 0,
    stillScheduledPastTipoff: includeCurrentStatus ? 0 : null,
    missingPredictions: 0,
    missingClosingQuotes: 0,
    unsettledSelections: 0,
    failedImports: 0,
  };
  if (!tableExists(db, 'games')) return empty;

  const dayStart = `${date}T00:00:00.000Z`;
  const dayEnd = `${date}T23:59:59.999Z`;
  const games = db.prepare(`SELECT id, status, scheduled_at AS scheduledAt
    FROM games
    WHERE sport = 'basketball' AND scheduled_at >= ? AND scheduled_at <= ?
      AND julianday(scheduled_at) <= julianday(?)`).all(dayStart, dayEnd, nowIso);

  const report = {...empty, scheduledReachedTipoff: games.length};
  if (games.length) {
    const ids = games.map(g => g.id);
    const placeholders = ids.map(() => '?').join(',');
    const predicted = new Set();
    if (tableExists(db, 'player_predictions')) {
      const gameById = new Map(games.map(g => [g.id, g]));
      const predRows = db.prepare(`SELECT game_id AS gameId, generated_at AS generatedAt, cutoff_at AS cutoffAt
        FROM player_predictions WHERE game_id IN (${placeholders})
          AND julianday(generated_at) <= julianday(?)`).all(...ids, nowIso);
      for (const p of predRows) {
        const g = gameById.get(p.gameId);
        const genMs = Date.parse(p.generatedAt || '');
        const cutoffMs = Date.parse(p.cutoffAt || '');
        const tipMs = Date.parse(g?.scheduledAt || '');
        if (Number.isFinite(genMs) && Number.isFinite(cutoffMs) && Number.isFinite(tipMs)
          && genMs <= cutoffMs && cutoffMs < tipMs) {
          predicted.add(p.gameId);
        }
      }
    }
    const closing = new Set();
    if (tableExists(db, 'market_lines')) {
      const hasMlImportedAt = columnExists(db, 'market_lines', 'imported_at');
      if (hasMlImportedAt) {
        const gameById = new Map(games.map(g => [g.id, g]));
        const nowMs = Date.parse(nowIso);
        const lineRows = db.prepare(`SELECT game_id AS gameId, captured_at AS capturedAt, imported_at AS importedAt
          FROM market_lines WHERE scope = 'player' AND game_id IN (${placeholders})`).all(...ids);
        for (const l of lineRows) {
          const g = gameById.get(l.gameId);
          const capMs = Date.parse(l.capturedAt || '');
          const impMs = Date.parse(l.importedAt || '');
          const tipMs = Date.parse(g?.scheduledAt || '');
          if (Number.isFinite(capMs) && Number.isFinite(impMs) && Number.isFinite(tipMs)
            && impMs <= nowMs && impMs < tipMs && capMs < tipMs && (tipMs - capMs) <= 30 * 60000) {
            closing.add(l.gameId);
          }
        }
      }
    }

    for (const g of games) {
      if (includeCurrentStatus && g.status === 'scheduled') report.stillScheduledPastTipoff += 1;
      if (!predicted.has(g.id)) report.missingPredictions += 1;
      if (!closing.has(g.id)) report.missingClosingQuotes += 1;
    }

    if (tableExists(db, 'prediction_selections') && tableExists(db, 'prediction_selection_results')) {
      report.unsettledSelections = Number(db.prepare(`SELECT COUNT(*) AS c
        FROM prediction_selections s
        LEFT JOIN prediction_selection_results r
          ON r.selection_id = s.id AND julianday(r.graded_at) <= julianday(?)
        WHERE s.game_id IN (${placeholders})
          AND julianday(s.created_at) <= julianday(?)
          AND r.selection_id IS NULL`).get(nowIso, ...ids, nowIso)?.c || 0);
    }
  }
  report.failedImports = countFailedImports(db, 'import_runs', date, nowIso);
  return report;
}

function countFailedImports(db, tableName, date, nowIso) {
  if (!tableExists(db, tableName)) return 0;
  const cols = new Set(db.prepare(`PRAGMA table_info('${tableName}')`).all().map(r => r.name));
  if (!cols.has('status') || !cols.has('finished_at')) return null;
  return Number(db.prepare(`SELECT COUNT(*) AS c FROM ${tableName}
    WHERE status = 'failed'
      AND finished_at IS NOT NULL
      AND substr(finished_at, 1, 10) = ?
      AND julianday(finished_at) <= julianday(?)`).get(date, nowIso)?.c || 0);
}

function buildPredictionCoverageReport(db, {date = null, now = undefined, includeCurrentStatus = undefined} = {}) {
  const effectiveNow = now === undefined ? new Date().toISOString() : now;
  const nowMs = Date.parse(effectiveNow);
  if (!Number.isFinite(nowMs)) throw new Error('now must be an ISO timestamp');
  const nowIso = new Date(nowMs).toISOString();
  const targetDate = date || nowIso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) throw new Error('date must be YYYY-MM-DD');
  const parsedDate = new Date(`${targetDate}T00:00:00.000Z`);
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== targetDate) {
    throw new Error('date must be a valid calendar date');
  }
  const useCurrentStatus = includeCurrentStatus === undefined ? now === undefined : Boolean(includeCurrentStatus);

  return {
    asOf: nowIso,
    date: targetDate,
    statusSemantics: useCurrentStatus ? 'current-table-status' : 'historical-unknown',
    football: buildFootballCoverage(db, {date: targetDate, nowIso, includeCurrentStatus: useCurrentStatus}),
    basketball: buildBasketballCoverage(db, {date: targetDate, nowIso, includeCurrentStatus: useCurrentStatus}),
  };
}

module.exports = {buildPredictionCoverageReport};
