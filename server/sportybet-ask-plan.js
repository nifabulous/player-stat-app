'use strict';

// Outside the capture windows, every run used to ask SportyBet about every game in the next 24 hours, which hit its
// rate limit on busy days. Prices of distant games move slowly, so those games take turns.

const NEAR_MS = 2 * 60 * 60 * 1000;
// Thirty minutes, less a minute so that a run which starts slightly early does not wait for the next one.
const DISTANT_INTERVAL_MS = 29 * 60 * 1000;
const MAX_ASKS_PER_RUN = 15;
const FORGET_MS = 24 * 60 * 60 * 1000;

// Picks the games to ask about now: games near their start first, then those that waited longest.
// `askedAt` maps an event id to the time of its last request.
function planAsks(targets, {askedAt, nowMs}) {
  for (const [eventId, at] of askedAt) if (nowMs - at > FORGET_MS) askedAt.delete(eventId);
  return targets
    .map(target => ({target, last: askedAt.get(target.eventId) ?? 0, near: Date.parse(target.game.scheduledAt) - nowMs <= NEAR_MS}))
    .filter(({last, near}) => near || nowMs - last >= DISTANT_INTERVAL_MS)
    .sort((a, b) => Number(b.near) - Number(a.near) || a.last - b.last)
    .slice(0, MAX_ASKS_PER_RUN)
    .map(({target}) => target);
}

module.exports = {DISTANT_INTERVAL_MS, MAX_ASKS_PER_RUN, NEAR_MS, planAsks};
