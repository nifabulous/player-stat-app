'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {recordUsage, summarize} = require('../server/usage-log');

const request = (referer, site = 'same-origin') => ({headers: {referer, 'sec-fetch-site': site}});
const url = pathname => new URL(pathname, 'http://localhost');

test('usage log keeps one line per screen, endpoint and hour, without ids or free text', t => {
  let text = '';
  t.mock.method(fs, 'appendFile', (file, line) => { assert.equal(file, 'usage.jsonl'); text += line; });
  const at = hour => ({env: {PSL_USAGE_LOG: 'usage.jsonl'}, now: new Date(`2026-12-25T${hour}:10:00.000Z`)});
  const strategy = request('http://localhost:3000/?view=insights&isec=strategy&q=secret%20name');
  recordUsage(strategy, url('/api/agents/strategy?season=2026/27'), at('10'));
  recordUsage(strategy, url('/api/agents/strategy?season=2026/27'), at('10'));
  recordUsage(strategy, url('/api/agents/strategy'), at('11'));
  recordUsage(request('http://localhost:3000/'), url('/api/players/abc-123/games'), at('11'));
  recordUsage(request(undefined, 'none'), url('/api/agents/chat'), at('11'));
  recordUsage(strategy, url('/app/core.js'), at('11'));
  assert.equal(text.trim().split('\n').length, 3);
  assert.doesNotMatch(text, /secret|abc-123/);
  assert.match(text, /\/api\/players\/:id\/games/);
  assert.deepEqual(summarize(text), [
    {screen: 'insights/strategy', days: 1, hours: 2},
    {screen: 'home', days: 1, hours: 1},
  ]);
});

test('usage log does nothing when PSL_USAGE_LOG is not set', t => {
  const append = t.mock.method(fs, 'appendFile', () => {});
  recordUsage(request('http://localhost:3000/?view=today'), url('/api/slate'), {env: {}});
  assert.equal(append.mock.callCount(), 0);
});
