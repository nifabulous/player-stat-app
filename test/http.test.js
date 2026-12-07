'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {ApiClient} = require('../server/providers/http');

const headers = (values = {}) => ({get: name => values[name.toLowerCase()] ?? null});

test('ApiClient waits and retries when the provider rate-limits a request', async () => {
  const db = openDb(':memory:');
  const sleeps = [];
  const responses = [
    {ok: false, status: 429, headers: headers({'retry-after': '60', 'x-ratelimit-remaining': '0'}),
      json: async () => ({errors: {requests: 'Too many requests'}})},
    {ok: true, status: 200, headers: headers({'x-ratelimit-remaining': '9', 'x-ratelimit-limit': '10'}),
      json: async () => ({results: 1, response: [{id: 1}]})},
  ];
  const client = new ApiClient({
    baseUrl: 'https://example.test', apiKey: 'test', db, fetchImpl: async () => responses.shift(),
    sleep: async ms => sleeps.push(ms), now: () => new Date('2026-11-20T00:00:00.000Z'),
  });

  const body = await client.get('/resource');

  assert.deepEqual(body.response, [{id: 1}]);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0], 60000);
  db.close();
});

test('ApiClient keeps daily request budgets separate by provider scope', async () => {
  const db = openDb(':memory:');
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: headers({'x-ratelimit-remaining': '9', 'x-ratelimit-limit': '10'}),
    json: async () => ({results: 1, response: []}),
  });
  const options = {baseUrl: 'https://example.test', apiKey: 'test', db, dailyLimit: 1, fetchImpl};

  await new ApiClient({...options, scope: 'football'}).get('/football');
  await new ApiClient({...options, scope: 'basketball'}).get('/basketball');

  db.close();
});

test('ApiClient rejects redirects and uses a bounded timeout signal', async () => {
  const db = openDb(':memory:');
  let options;
  const client = new ApiClient({
    baseUrl: 'https://example.test', apiKey: 'test', db,
    fetchImpl: async (_url, requestOptions) => {
      options = requestOptions;
      return {ok: true, status: 200, headers: headers(), json: async () => ({results: 1, response: []})};
    },
  });

  await client.get('/resource');

  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  db.close();
});

test('ApiClient converts an aborted provider request into a safe ApiError', async () => {
  const db = openDb(':memory:');
  const client = new ApiClient({
    baseUrl: 'https://example.test', apiKey: 'test', db,
    fetchImpl: async (_url, options) => {
      options.signal.dispatchEvent(new Event('abort'));
      throw Object.assign(new Error('aborted'), {name: 'AbortError'});
    },
  });

  await assert.rejects(client.get('/resource'), error => error.name === 'ApiError' && /timed out|aborted|network error/i.test(error.message));
  db.close();
});

