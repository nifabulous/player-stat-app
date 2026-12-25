'use strict';

/* Read-only comparison of two stored specialist runs. Frozen projections already live in agent_runs.result_json,
   so a change feed needs no new storage. Only runs of the same agent version are compared, because a new model
   version moves every number. Spec: docs/superpowers/specs/2026-12-20-ui-redesign-v2-design.md, section 9. */

const {BASKETBALL_STAT_SPECS} = require('./basketball-stat-specs');

const THRESHOLDS = Object.freeze({minutes: 1, expected: 0.1, probability: 0.03});
const EPSILON = 1e-9;
// Each kind is capped on its own, so a long list of changed rows can never push the added and removed players out.
const MAX_PER_KIND = Object.freeze({changed: 300, added: 100, removed: 100});
const RUN_WINDOW = 12;

// Number(null) and Number('') are 0, so missing values are ruled out before any conversion.
const num = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const pickProbabilities = (source, keys) => Object.fromEntries(keys.filter(key => num(source?.[key]) !== null).map(key => [key, num(source[key])]));

// The six stat specialists share one result shape. Points move in whole numbers where steals move in tenths, so each stat
// states how far its expected value has to move.
const statConfig = spec => ({
  agentName: spec.agentName,
  thresholds: Object.freeze({...THRESHOLDS, expected: spec.expectedChange}),
  expected: row => row.expectedValue,
  probabilities: row => pickProbabilities(row.probabilities, spec.milestones.map(threshold => `p${threshold}Plus`)),
});

const AGENTS = Object.freeze({
  'three-pm': {
    agentName: 'three-pm-specialist',
    expected: row => row.expectedTpm,
    probabilities: row => pickProbabilities(row, ['p1Plus', 'p2Plus', 'p3Plus', 'p4Plus']),
  },
  pf: {
    agentName: 'pf-specialist',
    expected: row => row.expectedPersonalFouls,
    probabilities: row => pickProbabilities(row.probabilities, ['p1Plus', 'p2Plus', 'p3Plus', 'p4Plus', 'p5Plus', 'p6Plus']),
  },
  ...Object.fromEntries(Object.values(BASKETBALL_STAT_SPECS).map(spec => [spec.key, statConfig(spec)])),
});

const keyOf = row => `${row.gameId || ''}:${row.playerId || ''}`;
const crosses = (from, to, threshold) => from !== null && to !== null && Math.abs(to - from) >= threshold - EPSILON;

// The normalised status wins; the provider's reported status stands in when it is missing (same rule as the workspace).
const effectiveStatus = row => row.injuryStatus || (row.injuryReport?.reportedStatus ? String(row.injuryReport.reportedStatus).toLowerCase() : null);

function snapshot(row, config) {
  return {
    key: keyOf(row),
    playerId: row.playerId,
    playerName: row.playerName || row.playerId,
    gameId: row.gameId,
    matchup: row.matchup || null,
    scheduledAt: row.scheduledAt || null,
    minutes: num(row.expectedMinutes),
    expected: num(config.expected(row)),
    probabilities: config.probabilities(row),
    availability: effectiveStatus(row),
  };
}

const headline = snap => ({playerId: snap.playerId, playerName: snap.playerName, gameId: snap.gameId, matchup: snap.matchup, scheduledAt: snap.scheduledAt});

function diffProjections(baseRows, latestRows, agentKey) {
  const config = AGENTS[agentKey];
  if (!config) throw new Error(`unknown specialist: ${agentKey}`);
  const thresholds = config.thresholds || THRESHOLDS;
  const base = new Map((Array.isArray(baseRows) ? baseRows : []).map(row => [keyOf(row), snapshot(row, config)]));
  const latest = new Map((Array.isArray(latestRows) ? latestRows : []).map(row => [keyOf(row), snapshot(row, config)]));
  const changed = [];
  const added = [];
  const removed = [];

  for (const [key, now] of latest) {
    const before = base.get(key);
    if (!before) {
      added.push({kind: 'added', ...headline(now), minutes: {from: null, to: now.minutes}, expected: {from: null, to: now.expected}, availability: {from: null, to: now.availability}});
      continue;
    }
    const moved = [];
    let score = 0;
    const consider = (field, from, to, threshold) => {
      if (!crosses(from, to, threshold)) return;
      moved.push(field);
      score = Math.max(score, Math.abs(to - from) / threshold);
    };
    consider('minutes', before.minutes, now.minutes, thresholds.minutes);
    consider('expected', before.expected, now.expected, thresholds.expected);
    const probabilities = {};
    for (const name of Object.keys(now.probabilities)) {
      const from = before.probabilities[name] ?? null;
      const to = now.probabilities[name];
      if (!crosses(from, to, thresholds.probability)) continue;
      probabilities[name] = {from, to};
      moved.push(name);
      score = Math.max(score, Math.abs(to - from) / thresholds.probability);
    }
    const availabilityChanged = (before.availability || null) !== (now.availability || null);
    if (availabilityChanged) { moved.push('availability'); score = Math.max(score, 1); }
    if (!moved.length) continue;
    changed.push({
      kind: 'changed', ...headline(now), moved, score,
      minutes: {from: before.minutes, to: now.minutes},
      expected: {from: before.expected, to: now.expected},
      probabilities,
      availability: availabilityChanged ? {from: before.availability, to: now.availability} : null,
    });
  }
  for (const [key, before] of base) {
    if (!latest.has(key)) removed.push({kind: 'removed', ...headline(before), minutes: {from: before.minutes, to: null}, expected: {from: before.expected, to: null}, availability: {from: before.availability, to: null}});
  }
  changed.sort((a, b) => b.score - a.score || String(a.playerName).localeCompare(String(b.playerName)));
  // How many player games both runs project. With none, the runs cover different games and nothing can be compared.
  return {changed, added, removed, shared: latest.size - added.length};
}

const describe = run => ({runId: run.id, agentVersion: run.agentVersion, completedAt: run.completedAt});

function loadProjections(db, runId) {
  const row = db.prepare('SELECT result_json AS resultJson FROM agent_runs WHERE id = ?').get(runId);
  try {
    const parsed = JSON.parse(row?.resultJson || '{}');
    return Array.isArray(parsed.projections) ? parsed.projections : [];
  } catch (error) {
    return [];
  }
}

// Newest first, by start time to match the specialist reports, or by finish time for a history of what was known when.
// A run counts only once it has completed. slateOnly leaves out runs limited to one game, and completedBy leaves out
// runs that finished after that time. Both apply before the limit.
function completedRuns(db, {agentName, sport = 'basketball', season, limit = RUN_WINDOW, slateOnly = false, completedBy = null, byFinish = false}) {
  const args = [agentName, sport, season];
  if (completedBy) args.push(completedBy);
  return db.prepare(`
    SELECT id, agent_version AS agentVersion, completed_at AS completedAt
    FROM agent_runs
    WHERE agent_name = ? AND sport = ? AND season = ? AND status = 'completed' AND completed_at IS NOT NULL
      ${slateOnly ? "AND CASE WHEN json_valid(scope_json) THEN json_extract(scope_json, '$.gameId') END IS NULL" : ''}
      ${completedBy ? 'AND julianday(completed_at) <= julianday(?)' : ''}
    ORDER BY ${byFinish ? 'julianday(completed_at)' : 'started_at'} DESC, id DESC
    LIMIT ?
  `).all(...args, limit);
}

function getSpecialistChanges(db, {agent, sport = 'basketball', season = '2026/27', baseRunId = null} = {}) {
  const config = AGENTS[agent];
  if (!config) throw new Error(`unknown specialist: ${agent}`);
  const base = {agent, sport, season, thresholds: config.thresholds || THRESHOLDS};
  const runs = completedRuns(db, {agentName: config.agentName, sport, season});
  if (!runs.length) return {...base, status: 'no-runs', latest: null, baseline: null};

  const latest = runs[0];
  const sameVersion = runs.slice(1).filter(run => run.agentVersion === latest.agentVersion);
  base.runs = sameVersion.map(describe);
  if (baseRunId && baseRunId === latest.id) {
    return {...base, status: 'up-to-date', latest: describe(latest), baseline: {...describe(latest), source: 'requested'}, requestedBaselineUsed: true, counts: {changed: 0, added: 0, removed: 0, availability: 0}, changes: [], truncated: false};
  }
  const requested = baseRunId ? sameVersion.find(run => run.id === baseRunId) : null;
  const baseline = requested || sameVersion[0] || null;
  if (!baseline) {
    return {...base, status: 'no-baseline', reason: runs[1] ? 'version-changed' : 'no-previous-run', previousVersion: runs[1]?.agentVersion ?? null, latest: describe(latest), baseline: null};
  }
  const diff = diffProjections(loadProjections(db, baseline.id), loadProjections(db, latest.id), agent);
  const kept = {changed: diff.changed.slice(0, MAX_PER_KIND.changed), added: diff.added.slice(0, MAX_PER_KIND.added), removed: diff.removed.slice(0, MAX_PER_KIND.removed)};
  const omitted = {changed: diff.changed.length - kept.changed.length, added: diff.added.length - kept.added.length, removed: diff.removed.length - kept.removed.length};
  return {
    ...base,
    status: 'ok',
    latest: describe(latest),
    baseline: {...describe(baseline), source: requested ? 'requested' : 'previous-run'},
    requestedBaselineUsed: Boolean(requested) || !baseRunId,
    counts: {shared: diff.shared, changed: diff.changed.length, added: diff.added.length, removed: diff.removed.length, availability: diff.changed.filter(row => row.availability).length},
    changes: [...kept.changed, ...kept.added, ...kept.removed],
    truncated: omitted.changed + omitted.added + omitted.removed > 0,
    omitted,
  };
}

module.exports = {THRESHOLDS, AGENTS, completedRuns, diffProjections, getSpecialistChanges, snapshot};
