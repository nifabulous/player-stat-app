'use strict';

const fs = require('node:fs');

// Temporary: records which screens the browser opens, so unused ones can be removed on evidence.
// One line per screen and hour. It is off unless PSL_USAGE_LOG names a file.
const PARAMS = ['view', 'psec', 'isec', 'ssec'];
const SAFE = /^[a-z0-9-]{1,40}$/i;
// Features that share a screen with others, so the screen name alone does not show their use.
const FEATURES = new Set(['/api/ticket-plan', '/api/ticket-export', '/api/slip-xray', '/api/agents/chat']);
const seen = new Set();
let seenHour = null;
let warnedHour = null;

function screenFrom(referer) {
  let params;
  try { params = new URL(referer).searchParams; } catch { return 'unknown'; }
  return PARAMS.map(name => params.get(name)).filter(value => value && SAFE.test(value)).join('/') || 'home';
}

function write(file, hour, screen) {
  const row = JSON.stringify({hour, screen});
  if (seen.has(row)) return;
  seen.add(row);
  fs.appendFile(file, `${row}\n`, error => {
    if (!error) return;
    // Forget the row so the next request tries again, and warn once an hour instead of on every request.
    seen.delete(row);
    if (warnedHour !== hour) console.error(`Usage log not written to ${file}: ${error.message}`);
    warnedHour = hour;
  });
}

function recordUsage(req, url, {env = process.env, now = new Date()} = {}) {
  const file = env.PSL_USAGE_LOG;
  if (!file || !url.pathname.startsWith('/api/') || req.headers['sec-fetch-site'] !== 'same-origin') return;
  const hour = now.toISOString().slice(0, 13);
  if (hour !== seenHour) { seen.clear(); seenHour = hour; }
  write(file, hour, screenFrom(req.headers.referer));
  if (FEATURES.has(url.pathname)) write(file, hour, url.pathname);
}

function summarize(text) {
  const screens = new Map();
  for (const line of text.split('\n').filter(Boolean)) {
    const {hour, screen} = JSON.parse(line);
    const entry = screens.get(screen) || {days: new Set(), hours: new Set()};
    entry.days.add(hour.slice(0, 10));
    entry.hours.add(hour);
    screens.set(screen, entry);
  }
  return [...screens].map(([screen, {days, hours}]) => ({screen, days: days.size, hours: hours.size}))
    .sort((a, b) => b.days - a.days || b.hours - a.hours || a.screen.localeCompare(b.screen));
}

if (require.main === module) console.table(summarize(fs.readFileSync(process.argv[2], 'utf8')));

module.exports = {recordUsage, summarize};
