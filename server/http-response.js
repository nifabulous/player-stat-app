'use strict';

const crypto = require('node:crypto');
const zlib = require('node:zlib');

const MIN_COMPRESS_BYTES = 1024;
const TEXT_TYPES = /^(text\/|application\/(?:json|javascript|xml|svg\+xml))/i;

function rawBody(body) {
  return Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
}

// Weak: the same tag covers the br, gzip and identity encodings of one payload.
function etagFor(body) {
  return `W/"${crypto.createHash('sha1').update(rawBody(body)).digest('base64url')}"`;
}

// RFC 9110 weak comparison: W/ prefixes are ignored, the header may list several tags or be *.
function matchesIfNoneMatch(header, etag) {
  if (!header || !etag) return false;
  if (header.trim() === '*') return true;
  const opaque = tag => tag.trim().replace(/^W\//, '');
  return header.split(',').some(tag => opaque(tag) === opaque(etag));
}

function acceptedEncodings(request) {
  return String(request?.headers?.['accept-encoding'] || '').toLowerCase();
}

function encodeBody(request, body, contentType) {
  const raw = rawBody(body);
  if (raw.length < MIN_COMPRESS_BYTES || !TEXT_TYPES.test(contentType || '')) {
    return {body: raw, encoding: null};
  }
  const accepted = acceptedEncodings(request);
  if (accepted.includes('br')) {
    const params = {[zlib.constants.BROTLI_PARAM_QUALITY]: 4};
    return {body: zlib.brotliCompressSync(raw, {params}), encoding: 'br'};
  }
  if (accepted.includes('gzip')) return {body: zlib.gzipSync(raw), encoding: 'gzip'};
  return {body: raw, encoding: null};
}

function writeResponse(request, response, status, body, contentType = 'application/json; charset=utf-8', options = {}) {
  const raw = rawBody(body);
  const etag = options.etag === false ? null : etagFor(raw);
  const headers = {
    'content-type': contentType,
    'cache-control': options.cacheControl || (options.immutable ? 'public, max-age=31536000, immutable' : 'no-store'),
    'vary': 'Accept-Encoding',
    'x-content-type-options': 'nosniff',
    ...(options.headers || {}),
  };
  if (etag) headers.etag = etag;
  // Only a successful representation can be revalidated; an error must reach the client.
  const conditional = status === 200 && matchesIfNoneMatch(request?.headers?.['if-none-match'], etag);
  if (conditional) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  const encoded = status === 204 ? {body: Buffer.alloc(0), encoding: null} : encodeBody(request, raw, contentType);
  if (encoded.encoding) headers['content-encoding'] = encoded.encoding;
  headers['content-length'] = encoded.body.length;
  response.writeHead(status, headers);
  if (request?.method === 'HEAD' || status === 204) response.end();
  else response.end(encoded.body);
}

module.exports = {MIN_COMPRESS_BYTES, encodeBody, etagFor, writeResponse};
