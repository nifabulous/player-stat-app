'use strict';

const {localDateKey, utcBoundsForLocalDate} = require('./prediction-schedule');
const {listPlayerPhotos} = require('./player-photos');
const {listTeamLogos} = require('./team-logos');
const {listPredictions} = require('./prediction-queries');
const {projectTeamMarkets} = require('./team-prediction');

const DEFAULT_TIME_ZONE = 'Africa/Lagos';
const STREAK_WINDOW = 20;
const MIN_SAMPLE = 5;
const STAKE_PROVIDER = 'stake-sportsbook';

const STREAK_METRICS = Object.freeze({
  points: Object.freeze({threshold: 10, label: 'PTS', name: 'Points', source: 'points', team: true}),
  rebounds: Object.freeze({threshold: 5, label: 'REB', name: 'Rebounds', source: 'reb', team: true}),
  assists: Object.freeze({threshold: 4, label: 'AST', name: 'Assists', source: 'ast', team: true}),
  threes: Object.freeze({threshold: 2, label: '3PM', name: 'Three-pointers made', source: 'tpm', team: true}),
  turnovers: Object.freeze({threshold: 2, label: 'TO', name: 'Turnovers', source: 'tov', team: true}),
  blocks: Object.freeze({threshold: 1, label: 'BLK', name: 'Blocks', source: 'blk', team: true}),
  pointsRebounds: Object.freeze({threshold: 15, label: 'P+R', name: 'Points + rebounds', source: 'combo', team: true}),
  pointsAssists: Object.freeze({threshold: 15, label: 'P+A', name: 'Points + assists', source: 'combo', team: true}),
  pra: Object.freeze({threshold: 20, label: 'P+R+A', name: 'Points + rebounds + assists', source: 'combo', team: true}),
  assistsRebounds: Object.freeze({threshold: 8, label: 'A+R', name: 'Assists + rebounds', source: 'combo', team: true}),
  stealsBlocks: Object.freeze({threshold: 1.5, label: 'S+B', name: 'Steals + blocks', source: 'combo', team: true}),
  firstQuarterPoints: Object.freeze({threshold: 4, label: 'Q1 PTS', name: 'First-quarter points', source: 'q1pts', team: false}),
  personalFouls: Object.freeze({threshold: 2, label: 'PF', name: 'Personal fouls', source: 'pf', team: true}),
});

const STREAK_MODES = Object.freeze(['perfect', 'strong', 'all']);
const STREAK_BASES = Object.freeze(['canonical', 'relative']);

function relativePlayerThreshold(baselineRows, config) {
  if (!Array.isArray(baselineRows) || baselineRows.length < MIN_SAMPLE) return null;
  const sorted = baselineRows.map(row => row.value).sort((a, b) => a - b);
  const raw = sorted[Math.floor((sorted.length - 1) * 0.25)];
  const step = Number.isInteger(config.threshold) ? 1 : 0.5;
  const floored = Math.floor(raw / step) * step;
  return Math.max(step, floored);
}

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseCounts(value) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function countsFor(line) {
  return parseCounts(line?.counts || line?.countsJson);
}

function metricValue(line, metric) {
  const config = STREAK_METRICS[metric];
  if (!config) return null;
  const counts = countsFor(line);
  const points = finite(line?.points);
  const value = key => finite(counts[key]);
  switch (metric) {
    case 'points': return points;
    case 'rebounds': return value('reb');
    case 'assists': return value('ast');
    case 'threes': return value('tpm');
    case 'turnovers': return value('tov');
    case 'blocks': return value('blk');
    case 'pointsRebounds': {
      const rebounds = value('reb');
      return points === null || rebounds === null ? null : points + rebounds;
    }
    case 'pointsAssists': {
      const assists = value('ast');
      return points === null || assists === null ? null : points + assists;
    }
    case 'pra': {
      const rebounds = value('reb');
      const assists = value('ast');
      return points === null || rebounds === null || assists === null ? null : points + rebounds + assists;
    }
    case 'assistsRebounds': {
      const rebounds = value('reb');
      const assists = value('ast');
      return rebounds === null || assists === null ? null : assists + rebounds;
    }
    case 'stealsBlocks': {
      const steals = value('stl');
      const blocks = value('blk');
      return steals === null || blocks === null ? null : steals + blocks;
    }
    case 'firstQuarterPoints': return value('q1pts');
    case 'personalFouls': return value('pf');
    default: return null;
  }
}

function qualifiesByMode(hits, sample, mode) {
  const count = Number(sample);
  const hitCount = Number(hits);
  if (!Number.isFinite(count) || count < MIN_SAMPLE || !Number.isFinite(hitCount)) return false;
  if (mode === 'perfect') return hitCount === count;
  if (mode === 'strong') return hitCount / count >= 0.8;
  if (mode === 'all') return true;
  return false;
}

function assertOptions({scope, metric, mode, basis = 'canonical', limit}) {
  if (!['player', 'team'].includes(scope)) throw new Error('scope must be player or team');
  if (!STREAK_METRICS[metric]) throw new Error('metric is invalid');
  if (!STREAK_MODES.includes(mode)) throw new Error('mode is invalid');
  if (!STREAK_BASES.includes(basis)) throw new Error('basis must be canonical or relative');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('limit must be between 1 and 500');
}

function isoDate(value, label) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw new Error(`${label} must be YYYY-MM-DD`);
  utcBoundsForLocalDate(String(value), DEFAULT_TIME_ZONE);
  return String(value);
}

function normalizedIso(value, label) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`${label} must be an ISO timestamp`);
  return parsed.toISOString();
}

function availableDates(db, {sport, league, season, timeZone, selectedDate}) {
  const rows = db.prepare(`SELECT scheduled_at AS scheduledAt
    FROM games
    WHERE sport = ? AND league = ? AND season = ? AND status IN ('scheduled', 'live')
    ORDER BY scheduled_at ASC`).all(sport, league, season);
  const dates = new Set(rows.map(row => localDateKey(row.scheduledAt, timeZone)));
  if (selectedDate) dates.add(selectedDate);
  return [...dates].sort();
}

function teamLogoMap(db) {
  try {
    return new Map(listTeamLogos(db, {sport: 'basketball', league: 'NBA'}).map(row => [row.teamId, row.logoUrl]));
  } catch {
    return new Map();
  }
}

function playerPhotoMap(db) {
  try { return listPlayerPhotos(db, {sport: 'basketball'}); } catch { return {}; }
}

function rawPlayerRows(db, {sport, league, season, cutoffAt, playerId, teamId}) {
  const clauses = [
    'g.sport = ?', 'g.league = ?', 'g.season = ?', 'g.status = \'final\'', 'g.scheduled_at < ?',
  ];
  const args = [sport, league, season, cutoffAt];
  if (playerId) { clauses.push('l.player_id = ?'); args.push(playerId); }
  if (teamId) { clauses.push('l.team_id = ?'); args.push(teamId); }
  return db.prepare(`SELECT l.game_id AS gameId, g.scheduled_at AS scheduledAt, g.status,
      g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      g.home_score AS homeScore, g.away_score AS awayScore,
      l.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName,
      l.team_id AS teamId, team.name AS teamName,
      l.minutes, l.points, l.counts_json AS countsJson, l.played,
      l.availability_status AS availabilityStatus, l.not_played_reason AS notPlayedReason
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    JOIN canonical_players p ON p.id = l.player_id
    JOIN canonical_teams team ON team.id = l.team_id
    WHERE ${clauses.join(' AND ')}
      AND (l.team_id = g.home_team_id OR l.team_id = g.away_team_id)
    ORDER BY g.scheduled_at DESC, g.id DESC, l.player_id`).all(...args);
}

function dataQuality() {
  return {excludedDidNotPlay: 0, excludedNoMinutes: 0, missingMetricValues: 0, partialGames: 0};
}

function playerRows(db, options, metric, config, logos, photos, {basis = 'canonical'} = {}) {
  const raw = rawPlayerRows(db, options);
  const byPlayer = new Map();
  for (const row of raw) {
    const state = byPlayer.get(row.playerId) || {
      playerId: row.playerId,
      playerName: row.playerName,
      teamId: row.teamId,
      teamName: row.teamName,
      teamLogoUrl: logos.get(row.teamId) || null,
      playerPhotoUrl: photos[row.playerId] || null,
      raw: [],
      dataQuality: dataQuality(),
    };
    state.raw.push(row);
    byPlayer.set(row.playerId, state);
  }
  const rows = [];
  for (const state of byPlayer.values()) {
    const valid = [];
    for (const row of state.raw) {
      const played = row.played === null || row.played === undefined ? true : Boolean(row.played);
      if (!played) { state.dataQuality.excludedDidNotPlay++; continue; }
      if (!(finite(row.minutes) > 0)) { state.dataQuality.excludedNoMinutes++; continue; }
      const value = metricValue(row, metric);
      if (value === null) { state.dataQuality.missingMetricValues++; continue; }
      valid.push({...row, value});
    }
    const window = basis === 'relative' ? valid.slice(0, 10) : valid.slice(0, STREAK_WINDOW);
    if (!window.length) continue;
    const relativeFloor = basis === 'relative' ? relativePlayerThreshold(valid.slice(10, 30), config) : null;
    const threshold = relativeFloor ?? config.threshold;
    const thresholdBasis = relativeFloor !== null ? 'relative' : 'canonical';
    const hits = window.filter(row => row.value >= threshold).length;
    const last = window[0];
    const recentValues = window.slice(0, 5).reverse().map(row => row.value);
    rows.push({
      scope: 'player', playerId: state.playerId, playerName: state.playerName,
      teamId: last.teamId || state.teamId, teamName: last.teamName || state.teamName,
      teamLogoUrl: logos.get(last.teamId || state.teamId) || state.teamLogoUrl,
      playerPhotoUrl: state.playerPhotoUrl,
      metric, threshold, thresholdBasis, hits, sample: window.length, eligibleGames: window.length,
      hitRate: hits / window.length, lastGameDate: last.scheduledAt.slice(0, 10),
      lastValue: last.value, recentValues, currentGameId: null, currentGameScheduledAt: null,
      availability: 'available', dataQuality: state.dataQuality,
    });
  }
  return rows;
}

function aggregateTeamGame(rows, {teamId, metric, game}) {
  const playedRows = rows.filter(row => {
    const played = row.played === null || row.played === undefined ? true : Boolean(row.played);
    return played && finite(row.minutes) > 0;
  });
  if (!playedRows.length) return {value: null, partial: false, noEligible: true};
  const values = playedRows.map(row => metricValue(row, metric));
  const partial = values.some(value => value === null);
  if (partial) return {value: null, partial: true, noEligible: false};
  const value = values.reduce((sum, current) => sum + current, 0);
  if (metric === 'points') {
    const score = teamId === game.homeTeamId ? finite(game.homeScore) : finite(game.awayScore);
    if (score === null || Math.abs(value - score) > 0.001) return {value: null, partial: true, noEligible: false};
  }
  return {value, partial: false, noEligible: false};
}

function teamRows(db, options, metric, config, logos) {
  const raw = rawPlayerRows(db, options);
  const groups = new Map();
  for (const row of raw) {
    const key = `${row.teamId}|${row.gameId}`;
    const group = groups.get(key) || {teamId: row.teamId, teamName: row.teamName, game: row, rows: []};
    group.rows.push(row);
    groups.set(key, group);
  }
  const byTeam = new Map();
  for (const group of groups.values()) {
    const result = aggregateTeamGame(group.rows, {teamId: group.teamId, metric, game: group.game});
    const state = byTeam.get(group.teamId) || {
      teamId: group.teamId, teamName: group.teamName, raw: [], dataQuality: dataQuality(),
    };
    if (result.noEligible) continue;
    if (result.partial) { state.dataQuality.partialGames++; continue; }
    state.raw.push({...group.game, value: result.value});
    byTeam.set(group.teamId, state);
  }
  const rows = [];
  for (const state of byTeam.values()) {
    state.raw.sort((left, right) => String(right.scheduledAt).localeCompare(String(left.scheduledAt)) || String(right.gameId).localeCompare(String(left.gameId)));
    const window = state.raw.slice(0, STREAK_WINDOW);
    if (!window.length) continue;
    const hits = window.filter(row => row.value >= config.threshold).length;
    const last = window[0];
    rows.push({
      scope: 'team', teamId: state.teamId, teamName: state.teamName, teamLogoUrl: logos.get(state.teamId) || null,
      metric, threshold: config.threshold, hits, sample: window.length, eligibleGames: window.length,
      hitRate: hits / window.length, lastGameDate: last.scheduledAt.slice(0, 10), lastValue: last.value,
      recentValues: window.slice(0, 5).reverse().map(row => row.value), currentGameId: null,
      currentGameScheduledAt: null, availability: 'available', dataQuality: state.dataQuality,
    });
  }
  return rows;
}

function selectedGame(db, {entityId, scope, metric, season, date, timeZone}) {
  if (!date) return null;
  const bounds = utcBoundsForLocalDate(date, timeZone);
  const clause = scope === 'player' ? 'ml.player_id = ? AND ml.scope = \'player\'' : 'ml.team_id = ? AND ml.scope = \'team\'';
  return db.prepare(`SELECT ml.game_id AS gameId, ml.captured_at AS capturedAt, ml.line, ml.odds,
      ml.over_odds AS overOdds, ml.under_odds AS underOdds, ml.selection, ml.source_url AS sourceUrl,
      g.scheduled_at AS scheduledAt
    FROM market_lines ml JOIN games g ON g.id = ml.game_id
    WHERE ml.provider = ? AND ml.market = ? AND ${clause}
      AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND g.scheduled_at >= ? AND g.scheduled_at < ?
      AND g.status NOT IN ('postponed', 'cancelled')
    ORDER BY g.scheduled_at ASC, ml.captured_at DESC, CASE WHEN ml.line IS NULL THEN 1 ELSE 0 END, ml.line ASC, ml.id DESC`).all(
    STAKE_PROVIDER, metric, entityId, season, bounds.start, bounds.end,
  );
}

function attachCurrentMarket(db, row, {metric, season, date, timeZone}) {
  const entityId = row.scope === 'player' ? row.playerId : row.teamId;
  const all = selectedGame(db, {entityId, scope: row.scope, metric, season, date, timeZone});
  if (!all.length) return {...row, currentLines: [], currentLine: null, currentLineStatus: 'unavailable', lineHistoryStatus: 'insufficient'};
  const gameId = all[0].gameId;
  const gameRows = all.filter(item => item.gameId === gameId);
  const latestCapture = gameRows.reduce((latest, item) => String(item.capturedAt) > String(latest) ? item.capturedAt : latest, gameRows[0].capturedAt);
  const currentLines = gameRows.filter(item => item.capturedAt === latestCapture && item.line !== null).map(item => ({
    gameId: item.gameId, line: finite(item.line), odds: finite(item.odds), overOdds: finite(item.overOdds), underOdds: finite(item.underOdds),
    selection: item.selection, capturedAt: item.capturedAt, sourceUrl: item.sourceUrl,
    stale: Date.parse(item.capturedAt) > Date.parse(item.scheduledAt),
  })).sort((left, right) => left.line - right.line);
  const currentLine = currentLines[0] || null;
  return {
    ...row, currentGameId: gameId, currentGameScheduledAt: all[0].scheduledAt,
    currentLines, currentLine,
    currentLineStatus: currentLine ? (currentLine.stale ? 'stale' : 'fresh') : 'unavailable',
  };
}

function teamGameValue(db, {gameId, teamId, metric}) {
  const game = db.prepare(`SELECT id AS gameId, home_team_id AS homeTeamId, away_team_id AS awayTeamId,
      home_score AS homeScore, away_score AS awayScore
    FROM games WHERE id = ?`).get(gameId);
  if (!game) return null;
  const rows = db.prepare(`SELECT minutes, points, counts_json AS countsJson, played
    FROM player_game_lines WHERE game_id = ? AND team_id = ?`).all(gameId, teamId);
  return aggregateTeamGame(rows, {teamId, metric, game}).value;
}

function playerGameValue(db, {gameId, playerId, metric}) {
  const row = db.prepare(`SELECT minutes, points, counts_json AS countsJson, played
    FROM player_game_lines WHERE game_id = ? AND player_id = ?`).get(gameId, playerId);
  if (!row || row.played === 0 || !(finite(row.minutes) > 0)) return null;
  return metricValue(row, metric);
}

function lineHistory(db, row, {metric, season, cutoffAt}) {
  const entityId = row.scope === 'player' ? row.playerId : row.teamId;
  const entityClause = row.scope === 'player' ? 'ml.player_id = ? AND ml.scope = \'player\'' : 'ml.team_id = ? AND ml.scope = \'team\'';
  const snapshots = db.prepare(`SELECT ml.game_id AS gameId, ml.captured_at AS capturedAt, ml.line,
      g.scheduled_at AS scheduledAt
    FROM market_lines ml JOIN games g ON g.id = ml.game_id
    WHERE ml.provider = ? AND ml.market = ? AND ${entityClause}
      AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND g.status = 'final' AND g.scheduled_at < ? AND ml.captured_at <= g.scheduled_at
      AND ml.line IS NOT NULL
    ORDER BY g.scheduled_at DESC, ml.captured_at DESC, ml.line ASC, ml.id DESC`).all(
    STAKE_PROVIDER, metric, entityId, season, cutoffAt,
  );
  const byGame = new Map();
  for (const snapshot of snapshots) {
    const current = byGame.get(snapshot.gameId);
    if (!current || String(snapshot.capturedAt) > String(current.capturedAt)) byGame.set(snapshot.gameId, {capturedAt: snapshot.capturedAt, rows: [snapshot]});
    else if (snapshot.capturedAt === current.capturedAt) current.rows.push(snapshot);
  }
  const observations = [];
  for (const [gameId, group] of byGame) {
    const preferredLine = row.currentLine?.line;
    const selected = group.rows.find(item => preferredLine !== undefined && item.line === preferredLine) || group.rows.sort((a, b) => a.line - b.line)[0];
    const value = row.scope === 'player' ? playerGameValue(db, {gameId, playerId: row.playerId, metric}) : teamGameValue(db, {gameId, teamId: row.teamId, metric});
    if (value === null || selected?.line === null) continue;
    observations.push({line: finite(selected.line), value, gameId, capturedAt: selected.capturedAt});
  }
  const lineSample = observations.length;
  const linePushes = observations.filter(item => item.value === item.line).length;
  const overHits = observations.filter(item => item.value > item.line).length;
  const underHits = observations.filter(item => item.value < item.line).length;
  const lineDecisionSample = overHits + underHits;
  const result = {
    lineSample, lineDecisionSample, linePushes, lineHistoryStatus: lineSample >= MIN_SAMPLE ? 'ready' : 'insufficient',
    lineOverHits: overHits, lineUnderHits: underHits,
  };
  if (lineSample >= MIN_SAMPLE) {
    result.lineOverHitRate = lineDecisionSample ? overHits / lineDecisionSample : null;
    result.lineUnderHitRate = lineDecisionSample ? underHits / lineDecisionSample : null;
    result.lineHitRate = result.lineOverHitRate;
    result.lineHits = overHits;
  }
  return result;
}

function modelMap(db, {season, date, timeZone}) {
  if (!date) return new Map();
  const data = listPredictions(db, {sport: 'basketball', season, date, limit: 5000, offset: 0, compact: false, timeZone});
  const map = new Map();
  for (const prediction of data.predictions || []) map.set(`${prediction.playerId}|${prediction.gameId}`, prediction);
  return map;
}

function attachModel(db, row, {metric, season, date, timeZone, predictions, teamProjections}) {
  if (!row.currentGameId) return {...row, modelEstimate: null, modelConfidence: null, predictionId: null};
  if (row.scope === 'player') {
    const prediction = predictions.get(`${row.playerId}|${row.currentGameId}`);
    const forecast = prediction?.production?.[metric];
    return {...row, modelEstimate: finite(forecast?.estimate), modelConfidence: finite(prediction?.probabilities?.confidence), predictionId: prediction?.id || null};
  }
  let projection = teamProjections.get(row.currentGameId);
  if (!projection) {
    try {
      projection = projectTeamMarkets(db, {gameId: row.currentGameId, season, cutoffAt: row.currentGameScheduledAt});
    } catch {
      projection = null;
    }
    teamProjections.set(row.currentGameId, projection);
  }
  const side = projection?.home?.teamId === row.teamId ? projection.home : projection?.away?.teamId === row.teamId ? projection.away : null;
  return {...row, modelEstimate: finite(side?.[metric]?.estimate), modelConfidence: null, predictionId: null};
}

function attachEvidence(db, rows, options) {
  const predictions = modelMap(db, options);
  const teamProjections = new Map();
  return rows.map(row => {
    let next = attachCurrentMarket(db, row, options);
    next = attachModel(db, next, {...options, predictions, teamProjections});
    const history = lineHistory(db, next, options);
    const cautionFlags = [];
    if (next.currentLineStatus !== 'fresh') cautionFlags.push(`line-${next.currentLineStatus}`);
    if (history.lineHistoryStatus !== 'ready') cautionFlags.push('insufficient-line-history');
    if (next.dataQuality?.missingMetricValues || next.dataQuality?.partialGames) cautionFlags.push('incomplete-source');
    if (next.modelEstimate !== null && next.currentLine && next.modelEstimate <= next.currentLine.line) cautionFlags.push('model-disagreement');
    const marketAligned = next.currentLineStatus === 'fresh' && next.modelEstimate !== null && next.currentLine && next.modelEstimate > next.currentLine.line;
    return {...next, ...history, marketAligned, cautionFlags};
  });
}

function marketFreshness(db, {season, date, timeZone}) {
  if (!date) return null;
  const bounds = utcBoundsForLocalDate(date, timeZone);
  return db.prepare(`SELECT MAX(ml.captured_at) AS capturedAt
    FROM market_lines ml JOIN games g ON g.id = ml.game_id
    WHERE ml.provider = ? AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND g.scheduled_at >= ? AND g.scheduled_at < ?`).get(STAKE_PROVIDER, season, bounds.start, bounds.end)?.capturedAt || null;
}

function listPredictionStreaks(db, {
  sport = 'basketball', league = 'NBA', season = '2026/27', date = null, cutoffAt = null,
  scope = 'player', metric = 'points', mode = 'strong', basis = 'canonical', playerId = null, teamId = null,
  limit = 200, timeZone = DEFAULT_TIME_ZONE, now = new Date().toISOString(), includeEvidence = true,
} = {}) {
  assertOptions({scope, metric, mode, basis, limit});
  if (sport !== 'basketball' || league !== 'NBA') throw new Error('streaks currently support NBA basketball only');
  if (!/^\d{4}\/\d{2}$/.test(String(season))) throw new Error('season must be YYYY/YY');
  const selectedDate = date ? isoDate(date, 'date') : availableDates(db, {sport, league, season, timeZone})[0] || null;
  const cutoff = normalizedIso(cutoffAt || (selectedDate ? utcBoundsForLocalDate(selectedDate, timeZone).start : now), 'cutoffAt');
  const config = STREAK_METRICS[metric];
  const logos = teamLogoMap(db);
  const photos = playerPhotoMap(db);
  const effectiveBasis = scope === 'team' ? 'canonical' : basis;
  if (scope === 'team' && !config.team) {
    return {
      asOf: normalizedIso(now, 'now'), sport, league, season, date: selectedDate, cutoffAt: cutoff, scope, mode, basis: effectiveBasis, metric,
      threshold: config.threshold, rows: [], totals: {qualified: 0, perfect: 0, marketAligned: 0, cautionFlags: 0},
      availableDates: availableDates(db, {sport, league, season, timeZone, selectedDate}), marketFreshness: marketFreshness(db, {season, date: selectedDate, timeZone}),
      unsupported: {supported: false, reason: 'team metric is not backed by a reliable team aggregate'},
    };
  }
  const rawRows = scope === 'player'
    ? playerRows(db, {sport, league, season, cutoffAt: cutoff, playerId, teamId}, metric, config, logos, photos, {basis: effectiveBasis})
    : teamRows(db, {sport, league, season, cutoffAt: cutoff, teamId}, metric, config, logos);
  let rows = rawRows.filter(row => qualifiesByMode(row.hits, row.sample, mode));
  rows.sort((left, right) => right.hitRate - left.hitRate
    || (effectiveBasis === 'relative' ? (right.threshold / config.threshold) - (left.threshold / config.threshold) : 0)
    || right.sample - left.sample
    || String(right.lastGameDate).localeCompare(String(left.lastGameDate)) || String(left.playerName || left.teamName).localeCompare(String(right.playerName || right.teamName)));
  if (includeEvidence) rows = attachEvidence(db, rows, {metric, season, date: selectedDate, cutoffAt: cutoff, timeZone});
  rows = rows.slice(0, limit);
  const perfect = rawRows.filter(row => row.sample >= MIN_SAMPLE && row.hits === row.sample).length;
  return {
    asOf: normalizedIso(now, 'now'), sport, league, season, date: selectedDate, cutoffAt: cutoff, scope, mode, basis: effectiveBasis, metric,
    threshold: config.threshold, rows, totals: {
      qualified: rows.length, perfect, marketAligned: rows.filter(row => row.marketAligned).length,
      cautionFlags: rows.reduce((count, row) => count + (row.cautionFlags?.length || 0), 0),
    },
    availableDates: availableDates(db, {sport, league, season, timeZone, selectedDate}),
    marketFreshness: marketFreshness(db, {season, date: selectedDate, timeZone}),
    unsupported: null,
  };
}

module.exports = {
  STREAK_METRICS,
  STREAK_MODES,
  STREAK_BASES,
  STREAK_WINDOW,
  metricValue,
  qualifiesByMode,
  listPredictionStreaks,
};
