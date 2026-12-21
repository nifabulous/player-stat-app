'use strict';

// Stands in for the pick gate so tests can exercise planner and slip mechanics
// without claiming that any market has proven itself.
module.exports = {
  approveAll: ({modelProbability, odds}) => ({approved: true, decision: 'bet', reason: null, betProbability: modelProbability,
    betExpectedValue: odds > 1 ? Number((modelProbability * odds - 1).toFixed(4)) : null}),
};
