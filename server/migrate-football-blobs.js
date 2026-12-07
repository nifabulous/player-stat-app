'use strict';

// Moves legacy Flashscore football blobs into the canonical tables. The blob remains untouched until
// parity passes; a failed check is persisted as failed for review and the command exits non-zero.

const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');
const {importSourceSeason} = require('./football-import');
const {competitionId: lookupCompetitionId, normalizeSeason, teamKey} = require('./football-normalize');
const {stableSourceMatchId} = require('./football-match-linking');

const SOURCE = 'flashscore';
const STAT_MAP = Object.freeze({
  goals: ['g'], own_goals: ['og'], assists: ['a'], shots: ['sh'], shots_on_target: ['sot'],
  shots_outside_box: ['sob'], key_passes: ['kp'], passes: ['pa'], passes_completed: ['pcomp'],
  tackles: ['tk'], interceptions: ['ic'], aerials_attempted: ['awatt'], aerials_won: ['awon'],
  fouls: ['fo'], offsides: ['off'], yellow_cards: ['yc'], red_cards: ['rc'], xg: ['xgT', 0.1],
  xa: ['xaT', 0.1], shots_on_target_faced: [], xgot_faced: ['sotf'], saves: ['sv'],
});

function count(value) {
  return value === undefined ? null : value;
}

function teamNames(body) {
  return new Map((body.dataset?.teams || body.teams || []).map(team => [String(team.id), team.name]));
}

function sourceMatchId(match) {
  return stableSourceMatchId(SOURCE, String(match.id || match.sourceMatchId));
}

function toStats(counts = {}) {
  const stats = {};
  for (const [key, [oldKey, divisor]] of Object.entries(STAT_MAP)) {
    if (!oldKey) {
      stats[key] = null;
      continue;
    }
    const raw = count(counts[oldKey]);
    stats[key] = raw === null ? null : divisor ? raw * divisor : raw;
  }
  return stats;
}

function toInput(body, {competition, season, source = SOURCE} = {}) {
  if (!Array.isArray(body.matches)) throw new Error('Flashscore football blob has no raw matches');
  const names = teamNames(body);
  const matches = body.matches.map(match => {
    if (!Array.isArray(match.teams) || match.teams.length !== 2) throw new Error(`Flashscore match ${sourceMatchId(match)} has invalid teams`);
    const [homeId, awayId] = match.teams.map(String);
    const scores = match.score || {};
    const lineInput = (match.lines || []).map(line => {
      const counts = line.counts || {};
      if (!Number.isFinite(Number(counts.min)) || Number(counts.min) < 0) throw new Error(`Flashscore line ${line.playerId} has invalid minutes`);
      return {
        sourcePlayerId: String(line.playerId), sourceTeamId: String(line.teamId), name: line.name,
        position: line.pos ?? null, minutes: Number(counts.min), birthDate: null,
        stats: {...toStats(counts), rating: line.rating ?? null},
      };
    });
    return {
      sourceMatchId: sourceMatchId(match), date: match.date, status: match.status || (match.score ? 'finished' : 'scheduled'),
      sourceUrl: match.sourceUrl, neutralVenue: Boolean(match.neutralVenue),
      home: {sourceTeamId: homeId, name: names.get(homeId) || homeId, score: scores.home ?? undefined},
      away: {sourceTeamId: awayId, name: names.get(awayId) || awayId, score: scores.away ?? undefined},
      lines: lineInput,
    };
  });
  return {source, competition, seasonLabel: season, matches};
}

function expectedLineTotals(lines) {
  const totals = {lineCount: lines.length};
  for (const [column, [oldKey, divisor]] of Object.entries(STAT_MAP)) {
    if (!oldKey) continue;
    totals[column] = lines.reduce((sum, line) => {
      const value = line.counts?.[oldKey];
      return value === null || value === undefined ? sum : sum + Number(value) * (divisor || 1);
    }, 0);
  }
  return totals;
}

function closeEnough(left, right) {
  return Math.abs(Number(left) - Number(right)) <= 0.000001;
}

function parityForBlob(db, body, {source = SOURCE} = {}) {
  const mismatches = [];
  for (const match of body.matches || []) {
    const sourceMatch = db.prepare(`SELECT match_id AS matchId FROM football_source_matches
      WHERE source = ? AND source_match_id = ?`).get(source, sourceMatchId(match));
    if (!sourceMatch || !sourceMatch.matchId) {
      mismatches.push({sourceMatchId: sourceMatchId(match), reason: 'source match is missing or held'});
      continue;
    }
    const rows = db.prepare(`SELECT goals, own_goals, assists, shots, shots_on_target,
      shots_outside_box, key_passes, passes, passes_completed, tackles, interceptions,
      aerials_attempted, aerials_won, fouls, offsides, yellow_cards, red_cards, xg, xa, xgot_faced, saves
      FROM football_player_lines WHERE match_id = ? AND source = ?`).all(sourceMatch.matchId, source);
    const actual = {lineCount: rows.length};
    for (const column of Object.keys(STAT_MAP)) actual[column] = rows.reduce((sum, row) => sum + (row[column] ?? 0), 0);
    const expected = expectedLineTotals(match.lines || []);
    const different = Object.keys(expected).filter(key => key === 'lineCount' ? actual[key] !== expected[key] : !closeEnough(actual[key], expected[key]));
    if (different.length) mismatches.push({sourceMatchId: sourceMatchId(match), fields: different, expected, actual});
  }
  return {passed: mismatches.length === 0, mismatches, sourceMatches: (body.matches || []).length};
}

function markBlob(db, {blobId, seasonId = null, status, replacedBy = 'migration', now}) {
  db.prepare(`INSERT INTO football_blob_migrations (blob_id, season_id, replaced_by, parity_status, checked_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(blob_id) DO UPDATE SET season_id = excluded.season_id, replaced_by = excluded.replaced_by,
      parity_status = excluded.parity_status, checked_at = excluded.checked_at`)
    .run(blobId, seasonId, replacedBy, status, typeof now === 'function' ? now() : now);
}

function migrateFlashscoreBlob(db, {blobId, body, competition, season, now = () => new Date().toISOString(), force = false} = {}) {
  if (!Number.isInteger(Number(blobId))) throw new Error('blobId must be an integer');
  const previous = db.prepare('SELECT parity_status AS status FROM football_blob_migrations WHERE blob_id = ?').get(blobId);
  if (previous?.status === 'passed' && !force) return {blobId, skipped: true, parity: {passed: true, mismatches: []}};
  const input = toInput(body, {competition, season});
  const imported = importSourceSeason(db, input, {now});
  const parity = parityForBlob(db, body);
  markBlob(db, {blobId, seasonId: imported.seasonId, status: parity.passed ? 'passed' : 'failed', now});
  return {blobId, ...imported, parity};
}

function migrateFlashscoreBlobs(db, {blobId = null, now = () => new Date().toISOString(), repairDir = path.join(__dirname, '..', 'data', 'repairs')} = {}) {
  const rows = db.prepare(`SELECT id, competition, season, data FROM historical_datasets
    WHERE sport = 'football' AND source = 'flashscore-football' ${blobId === null ? '' : 'AND id = ?'} ORDER BY id`)
    .all(...(blobId === null ? [] : [blobId]));
  if (!rows.length) throw new Error(blobId === null ? 'no Flashscore football blobs found' : `no Flashscore football blob ${blobId}`);
  const reports = [];
  for (const row of rows) {
    const result = migrateFlashscoreBlob(db, {blobId: row.id, body: JSON.parse(row.data), competition: row.competition, season: row.season, now});
    reports.push(result);
  }
  fs.mkdirSync(repairDir, {recursive: true});
  const stamp = (typeof now === 'function' ? now() : now).slice(0, 10);
  const reportPath = path.join(repairDir, `football-parity-flashscore-${stamp}.json`);
  fs.writeFileSync(reportPath, `${JSON.stringify({source: SOURCE, generatedAt: typeof now === 'function' ? now() : now, reports}, null, 2)}\n`);
  if (reports.some(report => report.parity && !report.parity.passed)) throw new Error(`Flashscore parity failed; see ${reportPath}`);
  return {reports, reportPath};
}

const FBREF_PARITY_COLUMNS = Object.freeze([
  ['minutes', 'min'],
  ['goals', 'g'],
  ['assists', 'a'],
  ['shots', 'sh'],
  ['shots_on_target', 'sot'],
  ['xg', 'xgT', 0.1],
]);

function fbrefTeamNames(body) {
  return new Map((body.dataset?.teams || body.teams || []).map(team => [String(team.id), team.name]));
}

function fbrefMatchCandidates(db, seasonId, date, home, away) {
  return db.prepare(`SELECT source_match_id AS sourceMatchId, match_id AS matchId,
      match_date AS matchDate, home_source_team_name AS home, away_source_team_name AS away
    FROM football_source_matches
    WHERE source = 'fbref' AND season_id = ? AND match_date = ?`).all(seasonId, date)
    .filter(row => teamKey(row.home) === teamKey(home) && teamKey(row.away) === teamKey(away));
}

function fbrefExpectedTotals(lines = []) {
  const expected = {lineCount: lines.length};
  for (const [column, oldKey, divisor] of FBREF_PARITY_COLUMNS) {
    expected[column] = lines.reduce((sum, line) => {
      const value = line.counts?.[oldKey];
      return value === null || value === undefined ? sum : sum + Number(value) * (divisor || 1);
    }, 0);
  }
  return expected;
}

function parityForFbrefBlob(db, body, {seasonId} = {}) {
  if (!Number.isInteger(Number(seasonId))) throw new Error('seasonId is required for FBref parity');
  const names = fbrefTeamNames(body);
  const mismatches = [];
  let matched = 0;
  for (const match of body.matches || []) {
    const [homeId, awayId] = match.teams || [];
    const home = names.get(String(homeId)) || homeId;
    const away = names.get(String(awayId)) || awayId;
    const candidates = fbrefMatchCandidates(db, seasonId, match.date, home, away);
    if (candidates.length !== 1) {
      mismatches.push({sourceMatchId: String(match.id), date: match.date, home, away,
        reason: candidates.length ? 'several canonical matches fit' : 'canonical match is missing'});
      continue;
    }
    matched += 1;
    const rows = db.prepare(`SELECT minutes, goals, assists, shots, shots_on_target, xg
      FROM football_player_lines WHERE match_id = ? AND source = 'fbref'`).all(candidates[0].matchId);
    const actual = {lineCount: rows.length};
    for (const [column] of FBREF_PARITY_COLUMNS) actual[column] = rows.reduce((sum, row) => sum + (row[column] ?? 0), 0);
    const expected = fbrefExpectedTotals(match.lines || []);
    const different = Object.keys(expected).filter(key => key === 'lineCount'
      ? actual[key] !== expected[key]
      : !closeEnough(actual[key], expected[key]));
    if (different.length) mismatches.push({sourceMatchId: String(match.id), date: match.date,
      fields: different, expected, actual});
  }
  return {passed: mismatches.length === 0, mismatches, sourceMatches: (body.matches || []).length, matched};
}

function auditFbrefBlob(db, {blobId, body, competition, season, now = () => new Date().toISOString()} = {}) {
  if (!Number.isInteger(Number(blobId))) throw new Error('blobId must be an integer');
  const competitionKey = lookupCompetitionId(competition);
  const normalized = normalizeSeason({source: 'fbref', competitionId: competitionKey, label: season});
  const seasonRow = db.prepare('SELECT id FROM football_seasons WHERE competition_id = ? AND label = ?')
    .get(competitionKey, normalized.label);
  const parity = seasonRow
    ? parityForFbrefBlob(db, body, {seasonId: seasonRow.id})
    : {passed: false, mismatches: [{reason: 'canonical season is missing'}], sourceMatches: (body.matches || []).length, matched: 0};
  markBlob(db, {blobId, seasonId: seasonRow?.id ?? null, replacedBy: 'fbref-parquet',
    status: parity.passed ? 'passed' : 'failed', now});
  return {blobId, seasonId: seasonRow?.id ?? null, competition: competitionKey,
    seasonLabel: normalized.label, parity};
}

function auditFbrefBlobs(db, {blobId = null, now = () => new Date().toISOString(),
  repairDir = path.join(__dirname, '..', 'data', 'repairs')} = {}) {
  const rows = db.prepare(`SELECT id, competition, season, data FROM historical_datasets
    WHERE sport = 'football' AND source = 'fbref-pannadata' ${blobId === null ? '' : 'AND id = ?'} ORDER BY id`)
    .all(...(blobId === null ? [] : [blobId]));
  if (!rows.length) throw new Error(blobId === null ? 'no FBref pannadata blobs found' : `no FBref pannadata blob ${blobId}`);
  const reports = rows.map(row => auditFbrefBlob(db, {blobId: row.id, body: JSON.parse(row.data),
    competition: row.competition, season: row.season, now}));
  fs.mkdirSync(repairDir, {recursive: true});
  const generatedAt = typeof now === 'function' ? now() : now;
  const reportPath = path.join(repairDir, `football-parity-fbref-${generatedAt.slice(0, 10)}.json`);
  fs.writeFileSync(reportPath, `${JSON.stringify({source: 'fbref-pannadata', generatedAt, reports}, null, 2)}\n`);
  if (reports.some(report => !report.parity.passed)) throw new Error(`FBref parity failed; see ${reportPath}`);
  return {reports, reportPath};
}

module.exports = {
  toInput, parityForBlob, migrateFlashscoreBlob, migrateFlashscoreBlobs,
  fbrefExpectedTotals, parityForFbrefBlob, auditFbrefBlob, auditFbrefBlobs,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const blobFlag = args.findIndex(arg => arg === '--blob-id' || String(arg).startsWith('--blob-id='));
  const blobId = blobFlag < 0 ? null : Number(args[blobFlag] === '--blob-id' ? args[blobFlag + 1] : String(args[blobFlag]).slice('--blob-id='.length));
  const source = args.find(arg => arg === '--source=fbref' || arg === '--source' && args[args.indexOf(arg) + 1] === 'fbref') ? 'fbref' : 'flashscore';
  const database = process.env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(database);
  try {
    const result = source === 'fbref' ? auditFbrefBlobs(db, {blobId}) : migrateFlashscoreBlobs(db, {blobId});
    console.log(JSON.stringify({database, ...result}));
  } catch (error) {
    console.error(`Flashscore football migration failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
