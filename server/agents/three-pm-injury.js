'use strict';

// Compatibility facade: the generic resolver is shared by 3PM and PF agents.
const {loadSpecialistAvailabilityResolver} = require('../nba-specialist-availability');

module.exports = {loadGameInjuryResolver: loadSpecialistAvailabilityResolver};
