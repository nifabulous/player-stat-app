'use strict';

// A slip or planner request carries prices that the caller supplies. A submitted pick can be a
// bet only when the same pick, at the same price, is an approved candidate in the saved data.

const {judgePick} = require('./pick-gate');
const {listUnifiedEdges} = require('./edges-workbench');

const IDENTITY = ['sport', 'gameId', 'playerId', 'provider', 'product', 'market', 'side', 'line', 'odds'];
const samePick = (left, right) => IDENTITY.every(field => String(left[field] ?? '').trim().toLowerCase() === String(right[field] ?? '').trim().toLowerCase());

function submittedPickJudge(db, {season, cutoffAt = null, evaluatePick = judgePick} = {}) {
  // A historical request sees only what was saved by its own cutoff, and no request sees the future.
  const requested = cutoffAt === null || cutoffAt === undefined ? Date.now() : Date.parse(cutoffAt);
  if (!Number.isFinite(requested)) throw new Error('cutoff must be an ISO timestamp');
  const asOf = new Date(Math.min(requested, Date.now())).toISOString();
  let approved = null;
  return pick => {
    const verdict = evaluatePick(pick);
    if (!verdict.approved) return verdict;
    approved ??= db ? listUnifiedEdges(db, {season, minEdge: 0, limit: 500, cutoffAt: asOf, evaluatePick}).edges.filter(edge => edge.approved) : [];
    const saved = approved.find(edge => samePick(edge, pick));
    if (!saved) return {...verdict, approved: false, decision: 'no-bet', reason: 'price-not-verified'};
    return {...verdict, betProbability: saved.betProbability, betExpectedValue: saved.betExpectedValue};
  };
}

module.exports = {submittedPickJudge};
