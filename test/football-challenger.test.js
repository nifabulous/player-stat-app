'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'ml', 'train_football_challenger.py');

function row(index) {
  const day = String((index % 8) + 1).padStart(2, '0');
  const goals = index % 3;
  return {
    schemaVersion: 1, sport: 'football', replayId: `r-${index}`, gameId: `g-${Math.floor(index / 5)}`,
    playerId: `p-${index}`, scheduledAt: `2026-08-${day}T12:00:00.000Z`, cutoffAt: `2026-08-${day}T11:00:00.000Z`,
    featureSnapshot: {home: index % 2 === 0, player: {priorAppearances: index, last5: {minutes: 75, goals, assists: 1}},
      team: {priorMatches: index, goalsForPerMatch: 1.5}, opponent: {priorMatches: index, goalsAgainstPerMatch: 1.2}},
    target: {minutes: 60 + (index % 4) * 10, goals, assists: index % 2},
  };
}

test('football challenger reports chronological folds and leakage checks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-football-challenger-'));
  const input = path.join(dir, 'replay.jsonl');
  fs.writeFileSync(input, Array.from({length: 40}, (_, index) => JSON.stringify(row(index))).join('\n') + '\n');
  const result = spawnSync('python3', [SCRIPT, '--input', input, '--minimum-rows', '10', '--minimum-train-groups', '3',
    '--minimum-validation-groups', '2', '--walk-forward-folds', '2'], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schema_version, 1);
  assert.equal(report.rows, 40);
  assert.ok(report.folds.length >= 1);
  assert.equal(report.leakage_checks.walk_forward, true);
  assert.equal(report.leakage_checks.target_cutoffs, true);
  assert.ok(report.metrics.goals.challenger.count > 0);
});
