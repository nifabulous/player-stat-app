'use strict';

/* Pure model for the Today overview: Africa/Lagos windows, window filtering, counts, countdown and freshness.
   No DOM and no fetching. Spec: docs/superpowers/specs/2026-12-20-ui-redesign-v2-design.md, section 8. */
(function exposeTodayModel(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLTodayModel = api;
})(typeof window === 'object' ? window : null, function factory() {
  // Africa/Lagos is UTC+1 all year, with no daylight saving.
  const OFFSET = 3600000;
  const HOUR = 3600000;
  const DAY = 24 * HOUR;
  const WINDOW_KINDS = Object.freeze(['yesterday', 'today', 'tonight', 'tomorrow', 'custom']);
  const WINDOW_NAMES = Object.freeze({yesterday: 'Yesterday', today: 'Today', tonight: 'Tonight', tomorrow: 'Tomorrow', custom: 'Custom date'});
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const QUESTIONABLE = new Set(['questionable', 'doubtful']);
  const COVERAGE_TEXT = {'no-eligible-player-history': 'No player forecasts, limited history'};

  const lagosDate = ms => new Date(ms + OFFSET).toISOString().slice(0, 10);
  const lagosHour = ms => new Date(ms + OFFSET).getUTCHours();
  const midnight = date => Date.parse(`${date}T00:00:00.000Z`) - OFFSET;
  const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY).toISOString().slice(0, 10);
  const validDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
    const time = Date.parse(`${value}T00:00:00.000Z`);
    // Month 13 or day 40 parse to NaN, and toISOString() would throw on that.
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
  };
  const pad = value => String(value).padStart(2, '0');

  function dayWindow(kind, date) {
    const start = midnight(date);
    return {kind, start, end: start + DAY, dates: [date]};
  }

  function windowFor(kind, nowMs, customDate) {
    const today = lagosDate(nowMs);
    if (kind === 'yesterday') return dayWindow(kind, addDays(today, -1));
    if (kind === 'tomorrow') return dayWindow(kind, addDays(today, 1));
    if (kind === 'custom' && validDate(customDate)) return dayWindow(kind, customDate);
    if (kind === 'tonight') {
      // Overnight games in progress still belong to the evening that started them.
      const anchor = lagosHour(nowMs) < 9 ? addDays(today, -1) : today;
      const next = addDays(anchor, 1);
      return {kind, start: midnight(anchor) + 17 * HOUR, end: midnight(next) + 9 * HOUR, dates: [anchor, next]};
    }
    return dayWindow('today', today);
  }

  function dayName(date) {
    const parsed = new Date(`${date}T00:00:00.000Z`);
    return `${WEEKDAYS[parsed.getUTCDay()]} ${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]}`;
  }

  function windowLabel(win) {
    if (win.kind === 'tonight') return `${dayName(win.dates[0])} 17:00 to ${dayName(win.dates[1])} 09:00 WAT`;
    return `${dayName(win.dates[0])}, 00:00 to 24:00 WAT`;
  }

  function inWindow(iso, win) {
    const time = Date.parse(iso);
    return Number.isFinite(time) && time >= win.start && time < win.end;
  }

  const rowsIn = (rows, win) => (Array.isArray(rows) ? rows : []).filter(row => inWindow(row?.scheduledAt, win));

  function summarize({games, projections, overCandidates, injuryExcluded} = {}, win) {
    return {
      games: new Set(rowsIn(games, win).map(game => game.gameId)).size,
      playersProjected: new Set(rowsIn(projections, win).map(row => row.playerId)).size,
      shortlist: rowsIn(overCandidates, win).length,
      injuryExcluded: rowsIn(injuryExcluded, win).length,
    };
  }

  function fixtureRows({games, projections, injuryExcluded} = {}, win) {
    const seen = new Set();
    return rowsIn(games, win)
      .filter(game => !seen.has(game.gameId) && seen.add(game.gameId))
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))
      .map(game => {
        const projected = (Array.isArray(projections) ? projections : []).filter(row => row.gameId === game.gameId);
        return {
          gameId: game.gameId,
          scheduledAt: game.scheduledAt,
          status: game.status,
          home: game.home,
          away: game.away,
          forecastCount: game.forecastCount || 0,
          coverageReason: game.coverageReason || '',
          projectedPlayers: new Set(projected.map(row => row.playerId)).size,
          questionablePlayers: projected.filter(row => QUESTIONABLE.has(row.injuryStatus)).length,
          excludedPlayers: (Array.isArray(injuryExcluded) ? injuryExcluded : []).filter(row => row.gameId === game.gameId).length,
          injuryReports: Number(game.injuries) || 0,
        };
      });
  }

  function countdown(scheduledAt, status, nowMs) {
    if (status === 'final') return {state: 'final', text: 'Final'};
    const diff = Date.parse(scheduledAt) - nowMs;
    if (!(diff > 0)) return {state: 'started', text: 'Started'};
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return {state: 'upcoming', text: 'in under 1m'};
    if (minutes < 60) return {state: 'upcoming', text: `in ${minutes}m`};
    if (minutes < 1440) return {state: 'upcoming', text: `in ${Math.floor(minutes / 60)}h ${minutes % 60}m`};
    return {state: 'upcoming', text: `in ${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`};
  }

  function freshness(iso, nowMs, staleHours = 36) {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return {text: 'n/a', stale: true};
    const age = Math.max(0, nowMs - time);
    const minutes = Math.floor(age / 60000);
    const text = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
    return {text, stale: age > staleHours * HOUR};
  }

  function timeWat(iso) {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return 'n/a';
    const shifted = new Date(time + OFFSET);
    return `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
  }

  function coverageText(game) {
    const count = Number(game?.forecastCount) || 0;
    if (count > 0) return `${count} player forecast${count === 1 ? '' : 's'}`;
    return COVERAGE_TEXT[game?.coverageReason] || 'No forecasts yet';
  }

  return {WINDOW_KINDS, WINDOW_NAMES, windowFor, windowLabel, inWindow, summarize, fixtureRows, countdown, freshness, timeWat, coverageText, lagosDate};
});
