'use strict';

// ESPN athlete objects carry link, logo and headshot blocks that nothing reads and that outweigh the rest of the row.
const STRIP_KEYS = new Set(['links', 'logos', 'headshot']);

function compactPayloadObject(raw) {
  if (Array.isArray(raw)) return raw.map(compactPayloadObject);
  if (!raw || typeof raw !== 'object') return raw;
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([key]) => !STRIP_KEYS.has(key))
      .map(([key, value]) => [key, compactPayloadObject(value)]),
  );
}

module.exports = {compactPayloadObject};
