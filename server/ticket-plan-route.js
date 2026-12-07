'use strict';

const {buildTicketPlan} = require('./ticket-plan');

function handleTicketPlanRequest(url, {send, body = null} = {}) {
  const rawLegs = body && Object.prototype.hasOwnProperty.call(body, 'legs') ? body.legs : url.searchParams.get('legs');
  if (!rawLegs) return send(400, {error: 'legs must be JSON'});
  let legs = rawLegs;
  if (typeof rawLegs === 'string') {
    try { legs = JSON.parse(rawLegs); } catch { return send(400, {error: 'legs must be valid JSON'}); }
  }
  if (!Array.isArray(legs) || !legs.length) return send(400, {error: 'at least one leg is required'});
  try { return send(200, {researchOnly: true, plan: buildTicketPlan(legs)}); }
  catch (error) { return send(400, {error: error.message}); }
}

module.exports = {handleTicketPlanRequest};

