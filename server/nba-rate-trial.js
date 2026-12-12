'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {MODEL_NAME, MODEL_VERSION} = require('./prediction-core');

const TRIAL = 'recent-rate-v1';
const STATS = ['points', 'rebounds', 'assists', 'threes'];

function blendRate(lines, key, base, minutes) {
  const history = lines.filter(line => Number.isFinite(line[key]) && Number.isFinite(line.minutes) && line.minutes > 0);
  if (history.length < 3 || !Number.isFinite(base) || !Number.isFinite(minutes) || minutes <= 0) return null;
  const rate = history.reduce((sum, line) => sum + line[key], 0) / history.reduce((sum, line) => sum + line.minutes, 0);
  return (base + rate * minutes) / 2;
}

function projectRate({recent, gameId, cutoffAt, minutes, production}) {
  const lines = (recent || []).filter(line => line.gameId !== gameId && Date.parse(line.scheduledAt) < Date.parse(cutoffAt));
  const pairs = {};
  for (const key of STATS) {
    const base = production[key]?.estimate;
    const trial = blendRate(lines, key, base, minutes);
    if (trial !== null) pairs[key] = {base, trial};
  }
  return Object.keys(pairs).length ? {version: TRIAL, pairs} : null;
}

// The first deployment can register already scheduled predictions without rewriting saved snapshots.
function seedPath(db, season) {
  const file = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file;
  if (!file) return null;
  if (!/^\d{4}(?:\/\d{2})?$/.test(season)) throw new Error('Invalid season');
  return path.join(path.dirname(file), 'exports', path.basename(file) + '-' + TRIAL + '-v' + MODEL_VERSION + '-' + season.replace('/', '-') + '.json');
}

function freezeScheduled(db, season, now = new Date().toISOString()) {
  const file = seedPath(db, season);
  if (!file) throw new Error('A file-backed database is required');
  if (fs.existsSync(file)) return {created: false, file};
  const rows = db.prepare(`SELECT p.id, p.game_id AS gameId, p.player_id AS playerId, p.cutoff_at AS cutoffAt,
    g.scheduled_at AS tip, p.minutes_json AS minutes, p.production_json AS production,
    json_extract(p.feature_snapshot_json, '$.recent') AS recent
    FROM player_predictions p JOIN games g ON g.id=p.game_id JOIN prediction_runs r ON r.id=p.run_id
    WHERE g.status='scheduled' AND g.league='NBA' AND g.season=? AND r.model_name=? AND r.model_version=?
      AND p.actual_json IS NULL AND p.excluded_reason IS NULL AND julianday(g.scheduled_at)>julianday(?)
      AND julianday(p.cutoff_at)<=julianday(p.generated_at) AND julianday(p.generated_at)<=julianday(?)
    ORDER BY julianday(p.generated_at) DESC, p.id`).all(season, MODEL_NAME, MODEL_VERSION, now, now);
  const seen = new Set();
  const frozen = [];
  for (const row of rows) {
    const key = JSON.stringify([row.gameId, row.playerId]);
    if (seen.has(key)) continue;
    seen.add(key);
    const trial = projectRate({...row, recent: JSON.parse(row.recent), minutes: JSON.parse(row.minutes).estimate,
      production: JSON.parse(row.production)});
    if (trial) frozen.push({id: row.id, gameId: row.gameId, playerId: row.playerId, tip: row.tip, lockedAt: now, ...trial});
  }
  if (!frozen.length) return {created: false, reason: 'No eligible scheduled forecasts'};
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(frozen, null, 2), {flag: 'wx'});
  return {created: true, file, count: frozen.length};
}

function forwardReport(db, season) {
  const file = seedPath(db, season);
  const seed = new Map((file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []).map(x => [x.id, x]));
  const rows = db.prepare(`SELECT p.id, p.game_id AS gameId, p.player_id AS playerId, p.generated_at AS generatedAt,
    p.cutoff_at AS cutoffAt, p.actual_json AS actual, p.actual_recorded_at AS recordedAt, p.excluded_reason AS excluded,
    g.status, g.scheduled_at AS tip, h.name AS home, a.name AS away, json_extract(p.feature_snapshot_json, '$.rateTrial') AS trial
    FROM player_predictions p JOIN games g ON g.id=p.game_id JOIN prediction_runs r ON r.id=p.run_id
    LEFT JOIN canonical_teams h ON h.id=g.home_team_id LEFT JOIN canonical_teams a ON a.id=g.away_team_id
    WHERE g.league='NBA' AND g.season=? AND r.model_name=? AND r.model_version=?
    ORDER BY julianday(p.generated_at), p.id`).iterate(season, MODEL_NAME, MODEL_VERSION);
  const locked = new Map();
  const original = new Map();
  for (const row of rows) {
    const initial = seed.get(row.id);
    const trial = initial || JSON.parse(row.trial);
    if (!trial || trial.version !== TRIAL || !trial.pairs) continue;
    if (initial && (initial.gameId !== row.gameId || initial.playerId !== row.playerId)) continue;
    const time = Date.parse(trial.lockedAt);
    if (!(Date.parse(row.cutoffAt) <= Date.parse(row.generatedAt) && Date.parse(row.generatedAt) <= time
      && time < Date.parse(row.tip) && time < Date.parse(trial.tip))) continue;
    const key = JSON.stringify([row.gameId, row.playerId]);
    if (initial) original.set(key, {...row, time, pairs: trial.pairs});
    if (!locked.has(key) || locked.get(key).time > time) locked.set(key, {...row, time, pairs: trial.pairs});
  }
  const report = scoreLocks(locked);
  if (seed.size) {
    const groups = new Map();
    for (const [key, row] of original) {
      if (!groups.has(row.gameId)) groups.set(row.gameId, new Map());
      groups.get(row.gameId).set(key, row);
    }
    const fixtures = Array.from(groups.values(), group => {
      const {gameId, home, away, tip, status} = group.values().next().value;
      return {gameId, home, away, tip, status, ...scoreLocks(group)};
    }).sort((a, b) => Date.parse(a.tip) - Date.parse(b.tip));
    report.original = {...scoreLocks(original), registered: seed.size, unmatched: seed.size - original.size, fixtures};
  }
  return report;
}

function scoreLocks(locked) {
  const stats = STATS.map(key => ({key, count: 0, baseline: 0, trial: 0}));
  const games = new Set();
  const settledGames = new Set();
  let pending = 0, excluded = 0, scored = 0;
  for (const row of locked.values()) {
    games.add(row.gameId);
    if (row.excluded || ['cancelled','canceled','postponed'].includes(row.status)) { excluded++; continue; }
    if (row.status !== 'final' || !row.actual || !(Date.parse(row.recordedAt) > Date.parse(row.tip))) { pending++; continue; }
    const actual = JSON.parse(row.actual);
    if (!actual || actual.played === false || actual.status === 'did-not-play' || !(actual.minutes > 0)) { excluded++; continue; }
    let measured = false;
    for (const metric of stats) {
      const pair = row.pairs[metric.key];
      const observed = actual[metric.key];
      if (![observed, pair?.base, pair?.trial].every(Number.isFinite)) continue;
      metric.baseline += Math.abs(pair.base - observed);
      metric.trial += Math.abs(pair.trial - observed);
      metric.count++;
      measured = true;
    }
    if (measured) { scored++; settledGames.add(row.gameId); } else excluded++;
  }
  return {version: TRIAL, games: games.size, settledGames: settledGames.size, locked: locked.size, pending, excluded, scored,
    metrics: stats.map(({key, count, baseline, trial}) => ({key, count, baseline: count ? baseline / count : null,
      trial: count ? trial / count : null, delta: count ? (trial - baseline) / count : null}))};
}

if (require.main === module) {
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(process.env.PSL_DB || path.join(__dirname, '../data/app.db'), {readOnly: true});
  const season = process.env.PSL_BASKETBALL_SEASON || '2026/27';
  try {
    const registration = process.argv.includes('--freeze') ? freezeScheduled(db, season) : undefined;
    console.log(JSON.stringify({registration, ...forwardReport(db, season)}, null, 2));
  } finally { db.close(); }
}

module.exports = {blendRate, freezeScheduled, forwardReport, projectRate, seedPath};
