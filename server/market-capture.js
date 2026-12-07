'use strict';

// The scheduler normally runs every five minutes. These tolerances leave room
// for a delayed process while keeping each snapshot tied to a meaningful
// pre-tip checkpoint.
const CAPTURE_WINDOWS = Object.freeze({
  t24: Object.freeze({offsetMinutes: 24 * 60, toleranceMinutes: 10}),
  t1: Object.freeze({offsetMinutes: 60, toleranceMinutes: 10}),
  t15: Object.freeze({offsetMinutes: 15, toleranceMinutes: 5}),
  closing: Object.freeze({offsetMinutes: 5, toleranceMinutes: 5}),
});

const WINDOW_ALIASES = new Map([
  ['24h', 't24'], ['t-24', 't24'], ['t24', 't24'], ['opening', 't24'],
  ['1h', 't1'], ['t-1', 't1'], ['t1', 't1'],
  ['15m', 't15'], ['t-15', 't15'], ['t15', 't15'],
  ['close', 'closing'], ['closing', 'closing'], ['t-5', 'closing'], ['t5', 'closing'],
  ['auto', 'auto'],
]);

function normalizeCaptureWindow(value = 'auto') {
  const key = String(value || 'auto').trim().toLowerCase();
  const normalized = WINDOW_ALIASES.get(key);
  if (!normalized) throw new Error('capture window must be auto, t24, t1, t15, or closing');
  return normalized;
}

function finiteTime(value, label) {
  const time = Date.parse(String(value || ''));
  if (!Number.isFinite(time)) throw new Error(`${label} must be an ISO timestamp`);
  return time;
}

function minutesToTipoff({scheduledAt, capturedAt}) {
  return (finiteTime(scheduledAt, 'scheduledAt') - finiteTime(capturedAt, 'capturedAt')) / 60000;
}

function captureWindowForGame({scheduledAt, capturedAt, toleranceMinutes = null} = {}) {
  const minutes = minutesToTipoff({scheduledAt, capturedAt});
  // A capture after tipoff is never a pregame snapshot, even if it is close to
  // the nominal closing offset.
  if (minutes < 0) return null;
  const windows = Object.entries(CAPTURE_WINDOWS)
    .map(([name, config]) => ({name, config, distance: Math.abs(minutes - config.offsetMinutes)}))
    .sort((left, right) => left.distance - right.distance);
  const closest = windows[0];
  const tolerance = toleranceMinutes === null || toleranceMinutes === undefined
    ? closest.config.toleranceMinutes
    : Math.max(0, Number(toleranceMinutes));
  return closest.distance <= tolerance ? closest.name : null;
}

function dueCaptureWindows({scheduledAt, now, toleranceMinutes = null} = {}) {
  const minutes = minutesToTipoff({scheduledAt, capturedAt: now});
  if (minutes < 0) return [];
  return Object.entries(CAPTURE_WINDOWS)
    .filter(([, config]) => Math.abs(minutes - config.offsetMinutes)
      <= (toleranceMinutes === null || toleranceMinutes === undefined
        ? config.toleranceMinutes
        : Math.min(config.toleranceMinutes, Math.max(0, Number(toleranceMinutes)))))
    .sort((left, right) => left[1].offsetMinutes - right[1].offsetMinutes)
    .map(([name]) => name);
}

function captureWindowForRows(rows, {scheduledAtByGame = new Map(), capturedAt} = {}) {
  const counts = {t24: 0, t1: 0, t15: 0, closing: 0, unclassified: 0};
  for (const row of Array.isArray(rows) ? rows : []) {
    const scheduledAt = scheduledAtByGame.get(String(row.gameId));
    const window = scheduledAt && capturedAt
      ? captureWindowForGame({scheduledAt, capturedAt})
      : null;
    if (window) counts[window] += 1;
    else counts.unclassified += 1;
  }
  return counts;
}

module.exports = {CAPTURE_WINDOWS, captureWindowForGame, captureWindowForRows, dueCaptureWindows, normalizeCaptureWindow, minutesToTipoff};
