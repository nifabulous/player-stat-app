'use strict';

const {buildTicketPlan} = require('./ticket-plan');
const {submittedPickJudge} = require('./submitted-picks');

function handleTicketPlanRequest(url, {db = null, send, body = null} = {}) {
  const rawLegs = body && Object.prototype.hasOwnProperty.call(body, 'legs') ? body.legs : url.searchParams.get('legs');
  if (!rawLegs) return send(400, {error: 'legs must be JSON'});
  let legs = rawLegs;
  if (typeof rawLegs === 'string') {
    try { legs = JSON.parse(rawLegs); } catch { return send(400, {error: 'legs must be valid JSON'}); }
  }
  if (!Array.isArray(legs) || !legs.length) return send(400, {error: 'at least one leg is required'});
  try {
    const options = body && typeof body === 'object' ? {db, season: body.season, before: body.before} : {db};
    options.evaluatePick = submittedPickJudge(db, {season: options.season, cutoffAt: options.before});
    return send(200, {researchOnly: true, plan: buildTicketPlan(legs, options)});
  } catch (error) { return send(400, {error: error.message}); }
}

module.exports = {handleTicketPlanRequest};

