'use strict';

// ESPN athlete objects carry link, logo and headshot blocks that nothing reads and that outweigh the rest of the row.
const STRIP_KEYS = new Set(['links', 'logos', 'headshot']);

// The athlete object also carries the player's news feed, which nothing reads either.
function compactPayloadObject(raw, parent) {
  if (Array.isArray(raw)) return raw.map(item => compactPayloadObject(item, parent));
  if (!raw || typeof raw !== 'object') return raw;
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([key]) => !STRIP_KEYS.has(key) && !(parent === 'athlete' && key === 'notes'))
      .map(([key, value]) => [key, compactPayloadObject(value, key)]),
  );
}

module.exports = {compactPayloadObject};
