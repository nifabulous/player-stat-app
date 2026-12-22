'use strict';

// Enforces the Recovery Plan's immutable prediction and odds sequence:
//   capturedAt <= importedAt <= predictedAt <= decidedAt <= lockedAt < scheduledAt
// Any record violating the sequence is quarantined from prospective performance
// reporting while remaining preserved for historical auditing.

const STRICT_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

function parseStrictUtcMs(value) {
  if (typeof value !== 'string') return NaN;
  const trimmed = value.trim();
  const match = STRICT_ISO_RE.exec(trimmed);
  if (!match) return NaN;
  const [, y, m, d, hh, mm, ss] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return NaN;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return NaN;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : NaN;
}

function validateLedgerSequence({
  capturedAt = null,
  importedAt = null,
  predictedAt = null,
  decidedAt = null,
  lockedAt = null,
  scheduledAt = null,
} = {}) {
  const reasons = [];
  const cap = capturedAt === null ? null : parseStrictUtcMs(capturedAt);
  const imp = importedAt === null ? null : parseStrictUtcMs(importedAt);
  const pred = predictedAt === null ? null : parseStrictUtcMs(predictedAt);
  const dec = decidedAt === null ? null : parseStrictUtcMs(decidedAt);
  const lock = lockedAt === null ? null : parseStrictUtcMs(lockedAt);
  const tip = scheduledAt === null ? null : parseStrictUtcMs(scheduledAt);

  for (const [name, parsed] of [
    ['capturedAt', cap],
    ['importedAt', imp],
    ['predictedAt', pred],
    ['decidedAt', dec],
    ['lockedAt', lock],
    ['scheduledAt', tip],
  ]) {
    if (parsed !== null && !Number.isFinite(parsed)) reasons.push(`invalid-${name}`);
  }
  if (reasons.length) return {valid: false, quarantined: true, reasons};

  if (cap !== null && imp !== null && cap > imp) reasons.push('captured-after-imported');
  if (imp !== null && pred !== null && imp > pred) reasons.push('imported-after-predicted');
  if (cap !== null && pred !== null && cap > pred) reasons.push('captured-after-predicted');
  if (pred !== null && dec !== null && pred > dec) reasons.push('predicted-after-decided');
  if (imp !== null && dec !== null && imp > dec) reasons.push('imported-after-decided');
  if (dec !== null && lock !== null && dec > lock) reasons.push('decided-after-locked');
  if (tip !== null) {
    if (cap !== null && cap >= tip) reasons.push('captured-at-or-after-tipoff');
    if (imp !== null && imp >= tip) reasons.push('imported-at-or-after-tipoff');
    if (pred !== null && pred >= tip) reasons.push('predicted-at-or-after-tipoff');
    if (dec !== null && dec >= tip) reasons.push('decided-at-or-after-tipoff');
    if (lock !== null && lock >= tip) reasons.push('locked-at-or-after-tipoff');
  }

  return {valid: reasons.length === 0, quarantined: reasons.length > 0, reasons};
}

function auditSelectionLedgerSequences(db, {season = '2026/27'} = {}) {
  if (!db) return {total: 0, valid: 0, quarantinedCount: 0, byReason: {}, quarantined: []};
  const rows = db.prepare(`SELECT ps.id, ps.game_id AS gameId, ps.player_id AS playerId,
      ps.provider, ps.market, ps.line,
      ps.quote_captured_at AS capturedAt,
      ml.imported_at AS importedAt,
      r.generated_at AS predictedAt,
      ps.created_at AS decidedAt,
      g.scheduled_at AS scheduledAt
    FROM prediction_selections ps
    JOIN games g ON g.id = ps.game_id
    LEFT JOIN prediction_runs r ON r.id = ps.run_id
    LEFT JOIN market_lines ml ON ml.provider = ps.provider
      AND ml.captured_at = ps.quote_captured_at
      AND ml.game_id = ps.game_id
      AND ml.player_id IS ps.player_id
      AND ml.market = ps.market
      AND ml.line IS ps.line
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
    ORDER BY ps.created_at ASC, ps.id ASC`).all(season);

  const byReason = {};
  const quarantined = [];
  let valid = 0;
  for (const row of rows) {
    const check = validateLedgerSequence({
      capturedAt: row.capturedAt,
      importedAt: row.importedAt,
      predictedAt: row.predictedAt,
      decidedAt: row.decidedAt,
      scheduledAt: row.scheduledAt,
    });
    if (check.valid) {
      valid += 1;
    } else {
      for (const reason of check.reasons) byReason[reason] = (byReason[reason] || 0) + 1;
      quarantined.push({id: row.id, gameId: row.gameId, provider: row.provider, market: row.market, line: row.line, reasons: check.reasons});
    }
  }
  return {total: rows.length, valid, quarantinedCount: quarantined.length, byReason, quarantined};
}

module.exports = {
  auditSelectionLedgerSequences,
  parseStrictUtcMs,
  validateLedgerSequence,
};
