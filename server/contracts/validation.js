'use strict';

function text(value, field, {required = true} = {}) {
  if (value === null || value === undefined) {
    if (required) throw new Error(`${field} is required`);
    return null;
  }
  const result = String(value).trim();
  if (required && !result) throw new Error(`${field} is required`);
  return result || null;
}

function timestamp(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} must be a valid ISO timestamp`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value.trim())) throw new Error(`${field} must include an explicit timezone and millisecond precision at most`);
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error(`${field} must be a valid ISO timestamp`);
  return result.toISOString();
}

function finite(value, field, {required = false, min = null, max = null} = {}) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new Error(`${field} is required`);
    return null;
  }
  if (typeof value === 'boolean' || (typeof value === 'string' && !value.trim()) || (typeof value !== 'number' && typeof value !== 'string')) throw new Error(`${field} must be a valid number`);
  const result = Number(value);
  if (!Number.isFinite(result) || (min !== null && result < min) || (max !== null && result > max)) throw new Error(`${field} must be a valid number`);
  return result;
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be an object`);
  return value;
}

module.exports = {finite, object, text, timestamp};
