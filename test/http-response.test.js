'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const {encodeBody, etagFor, writeResponse} = require('../server/http-response');

const body = 'x'.repeat(4096);

test('prefers Brotli for compressible responses', () => {
  const encoded = encodeBody({headers: {'accept-encoding': 'gzip, br'}}, body, 'text/plain');
  assert.equal(encoded.encoding, 'br');
  assert.equal(zlib.brotliDecompressSync(encoded.body).toString(), body);
});

test('falls back to gzip when Brotli is not accepted', () => {
  const encoded = encodeBody({headers: {'accept-encoding': 'gzip'}}, body, 'text/plain');
  assert.equal(encoded.encoding, 'gzip');
  assert.equal(zlib.gunzipSync(encoded.body).toString(), body);
});

test('does not compress tiny or non-text responses', () => {
  assert.equal(encodeBody({headers: {'accept-encoding': 'br'}}, 'tiny', 'text/plain').encoding, null);
  assert.equal(encodeBody({headers: {'accept-encoding': 'br'}}, Buffer.from(body), 'image/png').encoding, null);
});

test('writes ETag and returns 304 for a matching conditional request', () => {
  const first = {headers: {}, writeHead(status, headers) { this.status = status; this.headers = headers; }, end(value) { this.body = value; }};
  writeResponse({headers: {}}, first, 200, body, 'text/plain');
  assert.equal(first.status, 200);
  assert.ok(first.headers.etag);
  assert.equal(first.headers.vary, 'Accept-Encoding');

  const second = {headers: {}, writeHead(status, headers) { this.status = status; this.headers = headers; }, end(value) { this.body = value; }};
  writeResponse({headers: {'if-none-match': etagFor(body)},}, second, 200, body, 'text/plain');
  assert.equal(second.status, 304);
  assert.equal(second.body, undefined);
});

function capture() {
  return {headers: {}, writeHead(status, headers) { this.status = status; this.headers = headers; }, end(value) { this.body = value; }};
}

test('an error response is never answered with 304, even when its body hash matches', () => {
  const notFound = {error: 'not found'};
  const response = capture();
  writeResponse({headers: {'if-none-match': etagFor(notFound)}}, response, 404, notFound);
  assert.equal(response.status, 404);
});

test('the ETag is weak because br, gzip and identity bodies share it', () => {
  const response = capture();
  writeResponse({headers: {'accept-encoding': 'br'}}, response, 200, body, 'text/plain');
  assert.match(response.headers.etag, /^W\/"/);
});

test('If-None-Match uses weak comparison and accepts a list of tags', () => {
  const tag = etagFor(body);
  const strongForm = tag.replace(/^W\//, '');
  for (const header of [tag, strongForm, `"other", ${tag}`, '*']) {
    const response = capture();
    writeResponse({headers: {'if-none-match': header}}, response, 200, body, 'text/plain');
    assert.equal(response.status, 304, header);
  }
});
