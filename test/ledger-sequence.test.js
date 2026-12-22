'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {auditSelectionLedgerSequences, validateLedgerSequence} = require('../server/ledger-sequence');

test('validates strict pregame ledger sequence and quarantines out-of-order timestamps', () => {
  const ok = validateLedgerSequence({
    capturedAt: '2026-12-21T20:00:00.000Z',
    importedAt: '2026-12-21T20:00:03.000Z',
    cutoffAt: '2026-12-21T20:00:05.000Z',
    predictedAt: '2026-12-21T20:00:10.000Z',
    decidedAt: '2026-12-21T20:00:12.000Z',
    lockedAt: '2026-12-21T20:00:15.000Z',
    scheduledAt: '2026-12-22T00:00:00.000Z',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.quarantined, false);

  const afterCutoffBeforeGen = validateLedgerSequence({
    capturedAt: '2026-12-21T20:00:06.000Z',
    importedAt: '2026-12-21T20:00:08.000Z',
    cutoffAt: '2026-12-21T20:00:05.000Z',
    predictedAt: '2026-12-21T20:00:10.000Z',
    decidedAt: '2026-12-21T20:00:12.000Z',
    scheduledAt: '2026-12-22T00:00:00.000Z',
  });
  assert.equal(afterCutoffBeforeGen.valid, false);
  assert.ok(afterCutoffBeforeGen.reasons.includes('captured-after-cutoff'));
  assert.ok(afterCutoffBeforeGen.reasons.includes('imported-after-cutoff'));

  const lateImport = validateLedgerSequence({
    capturedAt: '2026-12-21T20:00:00.000Z',
    importedAt: '2026-12-21T20:00:20.000Z',
    cutoffAt: '2026-12-21T20:00:05.000Z',
    predictedAt: '2026-12-21T20:00:10.000Z',
    decidedAt: '2026-12-21T20:00:12.000Z',
    scheduledAt: '2026-12-22T00:00:00.000Z',
  });
  assert.equal(lateImport.valid, false);
  assert.ok(lateImport.reasons.includes('imported-after-predicted'));
  assert.ok(lateImport.reasons.includes('imported-after-decided'));

  const postTip = validateLedgerSequence({
    capturedAt: '2026-12-22T00:00:00.000Z',
    scheduledAt: '2026-12-22T00:00:00.000Z',
    requiredFields: ['capturedAt', 'scheduledAt'],
  });
  assert.equal(postTip.valid, false);
  assert.ok(postTip.reasons.includes('captured-at-or-after-tipoff'));

  const badDate = validateLedgerSequence({capturedAt: '2026-02-30T12:00:00.000Z', requiredFields: ['capturedAt']});
  assert.equal(badDate.valid, false);
  assert.ok(badDate.reasons.includes('invalid-capturedAt'));

  const emptyCall = validateLedgerSequence({});
  assert.equal(emptyCall.valid, false, 'empty call must fail closed by default');
  assert.ok(emptyCall.reasons.includes('missing-capturedAt'));
  assert.ok(emptyCall.reasons.includes('missing-scheduledAt'));
});

test('audits selection ledger rows and reports quarantined imported-after-decided entries', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t1', 'basketball', 'NBA', 'Home', 1),
      ('t2', 'basketball', 'NBA', 'Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('p1', 'basketball', 'Player One', '2026-10-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g1', 'basketball', 'NBA', '2026/27', '2026-12-22T01:00:00.000Z', 'scheduled', 't1', 't2', 'test', '2026-12-21T20:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
      ('r1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 2, '2026-12-21T20:00:10.000Z', '2026-12-21T20:00:05.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
      ('pp1', 'r1', 'g1', 'p1', '2026-12-21T20:00:10.000Z', '2026-12-21T20:00:05.000Z', '{}', '{}', '{}', '{}');
    INSERT INTO market_lines (id, provider, captured_at, game_id, player_id, scope, market, selection, line, over_odds, under_odds, payload_json, imported_at) VALUES
      ('ml1', 'stake', '2026-12-21T20:00:00.000Z', 'g1', 'p1', 'player', 'points', NULL, 20.5, 1.9, 1.9, '{}', '2026-12-21T20:00:20.000Z');
    INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, edge, expected_value, snapshot_json, created_at) VALUES
      ('s1', 'k1', 'pp1', 'r1', 'g1', 'p1', 'stake', '2026-12-21T20:00:00.000Z', 'points', 'over', 20.5, 1.9, 0.55, 0.05, 0.045, '{}', '2026-12-21T20:00:12.000Z');
  `);

  const audit = auditSelectionLedgerSequences(db, {season: '2026/27'});
  assert.equal(audit.total, 1);
  assert.equal(audit.valid, 0);
  assert.equal(audit.quarantinedCount, 1);
  assert.equal(audit.quarantined[0].playerId, 'p1');
  assert.equal(audit.lockedAtChecked, false);
  assert.equal(audit.byReason['imported-after-decided'], 1);

  const missingCheck = validateLedgerSequence({requiredFields: ['capturedAt', 'importedAt']});
  assert.equal(missingCheck.valid, false);
  assert.deepEqual(missingCheck.reasons, ['missing-capturedAt', 'missing-importedAt']);
  db.close();
});
