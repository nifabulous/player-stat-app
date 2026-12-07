// Wrapped in a function so the top-level names stay private: classic browser scripts share one global scope,
// and view-state.js already declares `api` there.
(function () {
'use strict';
// Pure helpers for the player views. No DOM access, so they run in Node tests and in the browser.

const PASS_MIN_MINUTES = 900;

// The player with the highest value for a key. Players with no value, or below the minutes floor, are skipped.
function leaderOf(players, key, minMinutes = 0) {
  let best = null;
  for (const p of players) {
    const value = p.val?.[key];
    if (!Number.isFinite(value)) continue;
    if (minMinutes > 0 && !(Number(p.val?.min) >= minMinutes)) continue;
    if (!best || value > best.value) best = {player: p, value};
  }
  return best;
}

// The four season highlight tiles for football. Basketball has no highlight row yet.
function pickHighlights(players, sport) {
  if (sport !== 'football') return [];
  // The pass floor is 900 minutes for a full season. Early in a season, nobody reaches 900, so the floor
  // drops to half the highest minutes in the dataset.
  const maxMinutes = Math.max(0, ...players.map(p => Number(p.val?.min) || 0));
  const passFloor = Math.min(PASS_MIN_MINUTES, maxMinutes / 2);
  const specs = [
    {key: 'goals', metric: 'g', label: 'Top scorer', tone: 'primary', min: 0},
    {key: 'assists', metric: 'a', label: 'Most assists', tone: 'secondary', min: 0},
    {key: 'minutes', metric: 'min', label: 'Most minutes', tone: 'accent', min: 0},
    {key: 'pass', metric: 'pc', label: 'Best pass accuracy', tone: 'tertiary', min: passFloor},
  ];
  const out = [];
  for (const spec of specs) {
    const leader = leaderOf(players, spec.metric, spec.min);
    if (leader) out.push({key: spec.key, label: spec.label, tone: spec.tone, value: leader.value, player: leader.player});
  }
  return out;
}

// Heat bands by rank within one column. Pass every value in the column, in display order.
// 'high' (dark green) is the top third, 'mid' (green) the middle third, 'low' (lite green) the bottom third.
// Rank shows position, not the size of the gap, so two close values can land in different bands.
// Missing values get no band, and a column with fewer than two values has nothing to rank against.
function heatBands(values) {
  const finite = values.filter(v => Number.isFinite(v));
  const top = finite.length - 1;
  return values.map(v => {
    if (!Number.isFinite(v) || top < 1) return null;
    const below = finite.filter(x => x < v).length;
    // Integer comparisons: 'high' when below is at least two thirds of the way up, 'mid' at least one third.
    if (3 * below >= 2 * top) return 'high';
    if (3 * below >= top) return 'mid';
    return 'low';
  });
}

// stroke-dasharray for a ring of radius 40 filled to a percentage.
function ringDash(percent) {
  const circumference = 2 * Math.PI * 40;
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  return `${(circumference * pct / 100).toFixed(1)} ${circumference.toFixed(1)}`;
}

// Derived metrics use null for unavailable inputs. A zero denominator is not an observed zero rate.
function safeRate(numerator, denominator, multiplier = 1) {
  return Number.isFinite(numerator) && Number.isFinite(denominator) && denominator > 0 && Number.isFinite(multiplier)
    ? numerator / denominator * multiplier : null;
}

function safeDifference(left, right) {
  return Number.isFinite(left) && Number.isFinite(right) ? left - right : null;
}

// A percentage needs at least one attempt. Zero attempts is a missing rate, not 0%.
function percentOf(made, attempts) {
  const rate = safeRate(made, attempts, 100);
  return rate === null ? null : Math.round(rate * 10) / 10;
}

// Date-only provider values (YYYY-MM-DD) read as "27 Nov 2026", like every other date on the page.
function formatCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return 'n/a';
  const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'})
    : 'n/a';
}

const api = {leaderOf, pickHighlights, heatBands, ringDash, safeRate, safeDifference, percentOf, formatCalendarDate};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else if (typeof window !== 'undefined') window.PlayerViews = api;
})();
