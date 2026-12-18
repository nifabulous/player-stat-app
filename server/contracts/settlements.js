'use strict';

const {finite, object, text, timestamp} = require('./validation');

const STATUSES = new Set(['won', 'lost', 'push', 'void']);

function normalizeSettlement(input) {
  const value = object(input, 'settlement');
  const status = text(value.status, 'settlement.status');
  if (!STATUSES.has(status)) throw new Error('settlement.status is invalid');
  const requiresOutcome = ['won', 'lost', 'push'].includes(status);
  const profit = finite(value.profit, 'settlement.profit', {required: requiresOutcome});
  if (status === 'won' && profit !== null && profit < 0) throw new Error('won settlement profit cannot be negative');
  if (status === 'lost' && profit !== null && profit > 0) throw new Error('lost settlement profit cannot be positive');
  if (status === 'push' && profit !== null && profit !== 0) throw new Error('push settlement profit must be zero');
  if (status === 'void' && profit !== null && profit !== 0) throw new Error('void settlement profit must be zero');
  const revision = finite(value.revision, 'settlement.revision', {required: true, min: 1});
  if (!Number.isInteger(revision)) throw new Error('settlement.revision must be an integer');
  return {
    selectionId: text(value.selectionId, 'settlement.selectionId'), revision,
    status, actualValue: finite(value.actualValue, 'settlement.actualValue', {required: requiresOutcome}), payout: finite(value.payout, 'settlement.payout', {required: requiresOutcome, min: 0}),
    profit, gradedAt: timestamp(value.gradedAt, 'settlement.gradedAt'),
    source: text(value.source, 'settlement.source', {required: false}), notes: text(value.notes, 'settlement.notes', {required: false}), payload: value.payload || {},
  };
}

module.exports = {normalizeSettlement, SETTLEMENT_STATUSES: Object.freeze([...STATUSES])};
