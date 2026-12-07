'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('prediction ticket UI exposes the SportyBet checklist contract', () => {
  const ticket = read('public/app/prediction-ticket.js');
  const core = read('public/app/core.js');
  const runtime = read('public/app/runtime.js');
  assert.match(ticket, /loadPredictionTicketExport/);
  assert.match(ticket, /\/api\/ticket-export/);
  assert.match(ticket, /eventUrl/);
  assert.match(ticket, /marketLabel/);
  assert.match(ticket, /selectionLabel/);
  assert.match(ticket, /researchOnly/);
  assert.match(ticket, /no stake placed/i);
  assert.match(core, /predictionTicketExport/);
  assert.match(runtime, /ticketExportRefresh/);
});

test('prediction ticket UI module parses as JavaScript', () => {
  const result = spawnSync(process.execPath, ['--check', path.join(ROOT, 'public/app/prediction-ticket.js')], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
});
