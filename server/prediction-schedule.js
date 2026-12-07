'use strict';

const DEFAULT_TIME_ZONE = 'Africa/Lagos';

function localDateKey(value = new Date(), timeZone = 'Africa/Lagos') {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Invalid date');
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
  if (!parts.year || !parts.month || !parts.day) throw new Error('Unable to derive local calendar date');
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function dateParts(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey))) throw new Error('date must be YYYY-MM-DD');
  const [year, month, day] = String(dateKey).split('-').map(Number);
  const canonical = new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
  if (canonical !== dateKey) throw new Error('date must be a valid calendar day');
  return {year, month, day};
}

function wallClockOffsetMs(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date).map(part => [part.type, part.value]));
  const wallClock = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return wallClock - date.getTime();
}

function utcAtLocalMidnight(dateKey, timeZone) {
  const {year, month, day} = dateParts(dateKey);
  const nominal = Date.UTC(year, month - 1, day);
  let candidate = nominal - wallClockOffsetMs(new Date(nominal), timeZone);
  // Recalculate after applying the first offset so DST transitions around midnight converge.
  for (let attempt = 0; attempt < 2; attempt++) candidate = nominal - wallClockOffsetMs(new Date(candidate), timeZone);
  return new Date(candidate);
}

function utcBoundsForLocalDate(dateKey, timeZone = DEFAULT_TIME_ZONE) {
  const {year, month, day} = dateParts(dateKey);
  const start = utcAtLocalMidnight(dateKey, timeZone);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  const end = utcAtLocalMidnight(nextDate, timeZone);
  return {start: start.toISOString(), end: end.toISOString()};
}

function nextLocalCalendarDate(value = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  const current = localDateKey(value, timeZone);
  const [year, month, day] = current.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

module.exports = {DEFAULT_TIME_ZONE, localDateKey, nextLocalCalendarDate, utcBoundsForLocalDate};
