'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'ml', 'validate_football_replay.py');

function row(index, cutoffAt = '2026-08-01T11:00:00.000Z') {
  return {
    schemaVersion: 1, sport: 'football', replayId: `r-${index}`, gameId: `g-${index}`, playerId: `p-${index}`,
    scheduledAt: '2026-08-01T12:00:00.000Z', cutoffAt, target: {minutes: 90, goals: 1},
    featureSnapshot: {player: {priorAppearances: index}, team: {priorMatches: index}, opponent: {priorMatches: index}},
  };
}

test('football replay validator reports leakage and duplicate quality checks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-football-replay-'));
  const input = path.join(dir, 'replay.jsonl');
  fs.writeFileSync(input, `${JSON.stringify(row(1))}\n${JSON.stringify({...row(1, '2026-08-01T13:00:00.000Z'), replayId: 'r-2'})}\n`);
  const result = spawnSync('python3', [SCRIPT, '--input', input], {encoding: 'utf8'});
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schema_version, 1);
  assert.equal(report.rows, 2);
  assert.equal(report.quality.duplicate_player_games, 1);
  assert.equal(report.quality.cutoff_violations, 1);
  assert.equal(report.ready_for_training, false);
});
