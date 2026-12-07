'use strict';

const DEFAULT_FETCH_TIMEOUT_MS = 20_000;

function configuredTimeoutMs() {
  const value = Number(process.env.PSL_FETCH_TIMEOUT_MS || DEFAULT_FETCH_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_FETCH_TIMEOUT_MS;
}

function timeoutSignal(timeoutMs = configuredTimeoutMs()) {
  const value = Number(timeoutMs);
  if (!Number.isFinite(value) || value <= 0) throw new Error('fetch timeout must be positive');
  return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(value) : undefined;
}

async function fetchWithTimeout(fetchImpl, url, options = {}, {timeoutMs = configuredTimeoutMs()} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation is required');
  const request = {...options, redirect: 'error'};
  if (!request.signal) request.signal = timeoutSignal(timeoutMs);
  return fetchImpl(url, request);
}

module.exports = {DEFAULT_FETCH_TIMEOUT_MS, configuredTimeoutMs, fetchWithTimeout, timeoutSignal};
