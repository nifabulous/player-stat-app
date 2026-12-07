'use strict';

const {buildTicketExport} = require('./ticket-export');

function handleTicketExportRequest({body, send} = {}) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.legs)) {
    return send(400, {error: 'legs must be an array'});
  }
  try {
    const exported = buildTicketExport(body.legs, {
      provider: body.provider,
      generatedAt: body.generatedAt,
      excludedTeams: body.excludedTeams,
    });
    return send(200, {researchOnly: true, export: exported});
  } catch (error) {
    return send(400, {error: error.message});
  }
}

module.exports = {handleTicketExportRequest};
