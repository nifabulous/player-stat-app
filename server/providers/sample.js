'use strict';
// Sample data needs no keys. It is the default for both sports.
const {seedSample} = require('../seed');

function syncSample(db, sport) {
  return seedSample(db, sport);
}

module.exports = {syncSample};
