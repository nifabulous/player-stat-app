'use strict';

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function add(...values) {
  return values.every(value => value !== null) ? values.reduce((sum, value) => sum + value, 0) : null;
}

// Raw provider counts stay in their provider-neutral abbreviations. These are the
// display/prediction names used by the rest of the application.
function deriveBasketballStats({points = null, counts = {}} = {}) {
  const values = {
    points: finite(points),
    rebounds: finite(counts.reb),
    assists: finite(counts.ast),
    steals: finite(counts.stl),
    blocks: finite(counts.blk),
    turnovers: finite(counts.tov),
    personalFouls: finite(counts.pf),
    firstQuarterPoints: finite(counts.q1pts),
  };
  return {
    ...values,
    pointsRebounds: add(values.points, values.rebounds),
    pointsAssists: add(values.points, values.assists),
    pra: add(values.points, values.rebounds, values.assists),
    assistsRebounds: add(values.assists, values.rebounds),
    stealsBlocks: add(values.steals, values.blocks),
  };
}

module.exports = {deriveBasketballStats};
