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
  const textValue = value.trim();
  const match = textValue.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})$/);
  if (!match) throw new Error(`${field} must include an explicit timezone and millisecond precision at most`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] || 0);
  const offset = match[8] === 'Z' ? null : match[8].replace(':', '');
  const offsetHour = offset ? Number(offset.slice(1, 3)) : 0;
  const offsetMinute = offset ? Number(offset.slice(3, 5)) : 0;
  const maxDay = month >= 1 && month <= 12 ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 0;
  if (day < 1 || day > maxDay || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) throw new Error(`${field} has invalid calendar components`);
  const result = new Date(textValue);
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
