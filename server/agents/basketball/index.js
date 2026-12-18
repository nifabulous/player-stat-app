'use strict';

const {runBasketballResearchAgent} = require('./research');
const {runBasketballMinutesChallenger} = require('./minutes-challenger');
const {runBasketballPostGameInvestigation} = require('./postgame');

module.exports = {
  runBasketballResearchAgent,
  runBasketballMinutesChallenger,
  runBasketballPostGameInvestigation,
};
