'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'ml', 'train_challenger.py');

function row(index) {
  const gameIndex = Math.floor(index / 4);
  const playerIndex = index % 4;
  const day = String(1 + gameIndex).padStart(2, '0');
  const recentPoints = 10 + gameIndex * 2 + playerIndex;
  const recentRebounds = 4 + (playerIndex % 3) + gameIndex * 0.1;
  const recentAssists = 3 + (playerIndex % 2) + gameIndex * 0.1;
  const recentThrees = 1 + (playerIndex % 2);
  const actual = {
    minutes: 28 + playerIndex + gameIndex * 0.1,
    points: recentPoints * 1.1 + 1,
    rebounds: recentRebounds * 1.05 + 0.5,
    assists: recentAssists * 1.08 + 0.25,
    threes: recentThrees * 1.1 + 0.1,
  };
  actual.pra = actual.points + actual.rebounds + actual.assists;
  const production = Object.fromEntries([
    ['points', actual.points + 5],
    ['rebounds', actual.rebounds + 2],
    ['assists', actual.assists + 2],
    ['threes', actual.threes + 1],
    ['pra', actual.pra + 9],
  ].map(([key, estimate]) => [key, {estimate, lower: Math.max(0, estimate - 2), upper: estimate + 2}]));
  return {
    schemaVersion: 2,
    predictionId: `challenger-prediction-${index}`,
    runId: 'challenger-run',
    gameId: `challenger-game-${gameIndex}`,
    playerId: `challenger-player-${playerIndex}`,
    playerName: `Challenger Player ${playerIndex}`,
    sport: 'basketball',
    league: 'NBA',
    season: '2026/27',
    scheduledAt: `2026-11-${day}T10:00:00.000Z`,
    // Forecast one hour before tip-off; the result is recorded two hours after it.
    generatedAt: `2026-11-${day}T09:00:00.000Z`,
    cutoffAt: `2026-11-${day}T09:00:00.000Z`,
    modelName: 'rolling-form',
    modelVersion: '2',
    featureSnapshot: {
      recentGames: 10,
      recent: [{minutes: 30 + playerIndex, points: recentPoints, rebounds: recentRebounds, assists: recentAssists, threes: recentThrees, started: true}],
      availability: {status: 'available', starterStatus: 'confirmed'},
      teamContext: {
        team: {games: 10, pointsPerGame: 112, pointsAllowedPerGame: 108, attackRank: 5, defenseRank: 8},
        opponent: {games: 10, pointsPerGame: 108, pointsAllowedPerGame: 112, attackRank: 10, defenseRank: 20},
      },
      opponentHistory: {games: 2, averages: {points: recentPoints, rebounds: recentRebounds, assists: recentAssists, threes: recentThrees}},
      opportunity: {homeAway: 'home', daysRest: 2, backToBack: false, starterRate: 0.8, recentMinutesMean: 30, lastThreeMinutesMean: 31, minutesTrend: 1, gamesRead: 10},
    },
    forecast: {
      minutes: {estimate: actual.minutes + 4, lower: actual.minutes + 2, upper: actual.minutes + 6},
      production,
      probabilities: {confidence: 0.7},
    },
    actual,
    actualRecordedAt: `2026-11-${day}T12:00:00.000Z`,
  };
}

function runChallenger(rows, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-challenger-'));
  const input = path.join(dir, 'training.jsonl');
  fs.writeFileSync(input, rows.map(rowValue => JSON.stringify(rowValue)).join('\n') + '\n');
  const result = spawnSync('python3', [SCRIPT, '--input', input, '--minimum-rows', '20', '--minimum-holdout-rows', '8', '--minimum-holdout-groups', '3', ...extraArgs], {encoding: 'utf8'});
  return {result, report: JSON.parse(result.stdout)};
}

test('trains a time-safe challenger and only promotes a better validated model', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  const {result, report} = runChallenger(rows);
  assert.equal(result.status, 0);
  assert.equal(report.ready_for_training, true);
  assert.equal(report.split.train_groups, 7);
  assert.equal(report.split.holdout_groups, 3);
  assert.ok(report.split.max_train_time < report.split.min_holdout_time);
  assert.ok(report.metrics.points.challenger.mae < report.metrics.points.baseline.mae);
  assert.equal(report.promotion.eligible, true);
});

test('strict mode refuses a challenger with an insufficient validation sample', () => {
  const rows = Array.from({length: 12}, (_, index) => row(index));
  const {result, report} = runChallenger(rows, ['--strict']);
  assert.equal(result.status, 2);
  assert.equal(report.promotion.eligible, false);
  assert.match(report.promotion.reasons.join(' '), /holdout/i);
});

test('includes prior-season evidence in the challenger feature set', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  rows.forEach(value => {
    value.featureSnapshot.historicalPrior = {
      season: '2025/26',
      source: 'hoopR-nba-stats',
      matched: true,
      teamMatched: true,
      games: 70,
      minutesPerGame: 28,
      rates: {points: 0.7, rebounds: 0.25, assists: 0.18, threes: 0.1},
      weight: 0.2,
    };
  });
  const {result, report} = runChallenger(rows);
  assert.equal(result.status, 0);
  assert.ok(report.model.features.includes('historical_prior_weight'));
  assert.ok(report.model.features.includes('historical_points_per_minute'));
});

test('includes opportunity and schedule evidence in the challenger feature set', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  const {result, report} = runChallenger(rows);
  assert.equal(result.status, 0);
  assert.ok(report.model.features.includes('opportunity_days_rest'));
  assert.ok(report.model.features.includes('opportunity_starter_rate'));
  assert.ok(report.model.features.includes('opportunity_back_to_back'));
});

test('includes possession-adjusted team context features when supplied', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  rows.forEach(value => {
    value.featureSnapshot.teamContext.team.pace = 99.5;
    value.featureSnapshot.teamContext.team.offensiveRating = 115.2;
    value.featureSnapshot.teamContext.team.defensiveRating = 108.4;
    value.featureSnapshot.teamContext.team.turnoverRate = 0.12;
    value.featureSnapshot.teamContext.opponent.pace = 101.1;
    value.featureSnapshot.teamContext.opponent.offensiveRating = 110.8;
  });
  const {result, report} = runChallenger(rows);
  assert.equal(result.status, 0);
  assert.ok(report.model.features.includes('team_pace'));
  assert.ok(report.model.features.includes('team_offensiveRating'));
  assert.ok(report.model.features.includes('opponent_offensiveRating'));
  assert.ok(report.model.features.includes('team_turnoverRate'));
});

test('includes market line, probability, edge, and expected value features when available', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  rows.forEach(value => {
    value.featureSnapshot.markets = {
      points: {
        line: 22.5,
        over: {modelProbability: 0.62, edge: 0.08, expectedValue: 0.24},
        under: {modelProbability: 0.38, edge: -0.04, expectedValue: -0.12},
      },
    };
  });
  const {result, report} = runChallenger(rows);
  assert.equal(result.status, 0);
  assert.ok(report.model.features.includes('market_points_line'));
  assert.ok(report.model.features.includes('market_points_over_probability'));
  assert.ok(report.model.features.includes('market_points_over_edge'));
  assert.ok(report.model.features.includes('market_points_over_ev'));
});

test('includes market freshness, recommendation, and availability freshness features', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  rows.forEach(value => {
    value.featureSnapshot.availability.freshnessHours = 2.5;
    value.featureSnapshot.availability.freshnessScore = 0.9;
    value.featureSnapshot.availability.isFresh = true;
    value.featureSnapshot.markets = {
      points: {
        line: 22.5,
        stale: false,
        ageHours: 1.5,
        over: {modelProbability: 0.62, edge: 0.08, expectedValue: 0.24, stale: false},
        under: {modelProbability: 0.38, edge: -0.04, expectedValue: -0.12, stale: false},
      },
    };
    value.featureSnapshot.recommendedMarkets = [{market: 'points', side: 'over', edge: 0.08, expectedValue: 0.24}];
  });
  const {result, report} = runChallenger(rows);
  assert.equal(result.status, 0);
  assert.ok(report.model.features.includes('availability_freshnessHours'));
  assert.ok(report.model.features.includes('availability_freshnessScore'));
  assert.ok(report.model.features.includes('availability_isFresh'));
  assert.ok(report.model.features.includes('market_points_ageHours'));
  assert.ok(report.model.features.includes('market_points_stale'));
  assert.ok(report.model.features.includes('recommended_market_count'));
});

test('includes shared pre-cutoff game market features when available', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  rows.forEach(value => {
    value.featureSnapshot.gameMarkets = {
      available: true,
      overround: 1.04,
      home: {odds: 1.7, impliedProbability: 0.588235, fairProbability: 0.5656},
      away: {odds: 2.3, impliedProbability: 0.434783, fairProbability: 0.4344},
      total: {line: 222.5, over: {odds: 1.9}, under: {odds: 1.9}},
    };
    value.featureSnapshot.teamMarkets = {
      line: 112.5, over: {odds: 1.85}, under: {odds: 1.95},
    };
  });
  const {result, report} = runChallenger(rows);
  assert.equal(result.status, 0);
  assert.ok(report.model.features.includes('game_market_home_odds'));
  assert.ok(report.model.features.includes('game_market_away_fairProbability'));
  assert.ok(report.model.features.includes('game_market_overround'));
  assert.ok(report.model.features.includes('game_market_total_line'));
  assert.ok(report.model.features.includes('game_market_total_over_odds'));
  assert.ok(report.model.features.includes('team_market_line'));
  assert.ok(report.model.features.includes('team_market_under_odds'));
});

test('trains only on outcomes that were known before the validation cutoff', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  // Games 5 and 6 tip off before the holdout, but their results arrive after it (same-night games).
  for (const item of rows) {
    if (item.gameId === 'challenger-game-5' || item.gameId === 'challenger-game-6') item.actualRecordedAt = '2026-11-30T12:00:00.000Z';
  }
  const {report} = runChallenger(rows);
  assert.ok(report.split.information_cutoff, 'the split reports the cutoff it enforced');
  assert.equal(report.split.train_rows_unknown_at_cutoff, 8);
  assert.ok(report.split.max_train_recorded_at <= report.split.information_cutoff);
  for (const fold of report.folds) {
    assert.ok(!fold.max_train_recorded_at || fold.max_train_recorded_at <= fold.information_cutoff, `fold ${fold.fold} trains on a result recorded after its cutoff`);
  }
});

test('the interval gate measures distance from the target coverage, not from the baseline', () => {
  const code = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(path.dirname(SCRIPT))})`,
    'from train_challenger import calibration_regressed as worse',
    'print(worse(0.78, 1.0, 0.8, 0.05), worse(0.78, 0.80, 0.8, 0.05), worse(0.5, 0.75, 0.8, 0.05), worse(0.8, 0.6, 0.8, 0.05))',
  ].join('\n');
  const result = spawnSync('python3', ['-I', '-c', code], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  // Too-wide (100%) fails, near-target passes, closer-than-baseline passes, too-narrow fails.
  assert.equal(result.stdout.trim(), 'True False False True');
});

test('a sharper range that over-covers is not treated as a calibration regression', () => {
  const code = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(path.dirname(SCRIPT))})`,
    'from train_challenger import calibration_regressed as worse',
    // Narrower than the baseline yet still covering everything: fine. Wider and over-covering: regression.
    'print(worse(0.92, 1.0, 0.8, 0.05, baseline_width=4.0, challenger_width=1.25), worse(0.92, 1.0, 0.8, 0.05, baseline_width=1.0, challenger_width=4.0))',
  ].join('\n');
  const result = spawnSync('python3', ['-I', '-c', code], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'False True');
});

test('interval metrics keep each bound aligned with its own forecast when some forecasts are missing', () => {
  const code = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(path.dirname(SCRIPT))})`,
    'from train_challenger import metric',
    // The first estimate is missing. The second row (actual 10, range 9 to 11) is covered.
    'm = metric([5, 10], [None, 10], [0, 9], [1, 11])',
    'print(m["count"], m["interval_coverage"], m["mean_width"])',
  ].join('\n');
  const result = spawnSync('python3', ['-I', '-c', code], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '1 1.0 2.0');
});

test('the challenger refuses to train when one player-game appears twice', () => {
  const rows = Array.from({length: 40}, (_, index) => row(index));
  rows.push({...row(0), predictionId: 'challenger-prediction-0-v1', modelVersion: '1'});
  const {report} = runChallenger(rows);
  assert.equal(report.training_gate.quality.duplicate_player_games, 1);
  assert.equal(report.ready_for_training, false);
});

test('the report says plainly when no training outcome was known before the holdout cutoff', () => {
  const rows = Array.from({length: 40}, (_, index) => ({...row(index), actualRecordedAt: '2026-12-31T12:00:00.000Z'}));
  const {report} = runChallenger(rows);
  assert.equal(report.split.train_rows, 0);
  assert.equal(report.promotion.eligible, false);
  assert.match(report.promotion.reasons[0], /no training outcome was recorded before the holdout cutoff/i);
});

test('CatBoost research runner fits residuals on earlier data and keeps matched baselines', () => {
  const rows = Array.from({length: 112}, (_, i) => row(i));
  const script = `
import json, sys
from benchmark_catboost import benchmark
class ZeroResidual:
    def __init__(self, **kwargs):
        assert kwargs['allow_writing_files'] is False
    def fit(self, features, target):
        assert len(features) == len(target) >= 50
        self.width = len(features[0])
    def predict(self, features):
        assert all(len(row) == self.width for row in features)
        return [0] * len(features)
rows = json.load(sys.stdin)
report = benchmark(rows, ZeroResidual)
assert report['folds']
for fold in report['folds']:
    assert fold['max_train_recorded_at'] <= fold['information_cutoff']
    scores = fold['metrics']['points']
    assert scores['baseline'] == scores['catboost']
assert not benchmark(rows + [rows[0]], ZeroResidual)['folds']
`;
  const result = spawnSync('python3', ['-c', script], {cwd: path.dirname(SCRIPT), input: JSON.stringify(rows), encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
});
