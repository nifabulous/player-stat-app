'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {handleMonitoringRequest} = require('../server/monitoring-route');

test('monitoring route returns 400 for invalid date and 500 for operational DB failures', () => {
  const db = openDb(':memory:');
  const calls = [];
  const send = (status, body) => calls.push({status, body});

  assert.equal(handleMonitoringRequest({db, url: new URL('http://localhost/api/monitoring/coverage?date=2026-02-30'), send}), true);
  assert.equal(calls[0].status, 400);

  db.close();
  assert.equal(handleMonitoringRequest({db, url: new URL('http://localhost/api/monitoring/coverage?date=2026-12-19'), send}), true);
  assert.equal(calls[1].status, 500);
  assert.equal(calls[1].body.error, 'Coverage report failed');

  assert.equal(handleMonitoringRequest({db, url: new URL('http://localhost/api/monitoring/reliability'), send}), true);
  assert.equal(calls[2].status, 200);
  assert.ok(Array.isArray(calls[2].body.markets));
  assert.equal(handleMonitoringRequest({db, url: new URL('http://localhost/api/other'), send}), false);
});
