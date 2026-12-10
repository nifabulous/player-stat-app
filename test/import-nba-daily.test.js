'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, readSport} = require('../server/db');
const {listImportRuns, payloadHash} = require('../server/canonical-store');
const {runDailyImport, parseDailyArgs, selectDailySource, defaultLearningCycleRunner} = require('../server/import-nba-daily');
const {generatePredictions} = require('../server/predictions');

function batch(provider = 'fixture-api') {
  return {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider, fetchedAt: '2026-11-24T09:00:00.000Z', requestedDate: null,
    teams: [{providerTeamId: `${provider}-home`, name: 'Home Team'}, {providerTeamId: `${provider}-away`, name: 'Away Team'}],
    games: [{providerGameId: `${provider}-game`, scheduledAt: '2026-11-24T00:00:00.000Z', status: 'final', homeProviderTeamId: `${provider}-home`, awayProviderTeamId: `${provider}-away`, homeScore: 20, awayScore: 18, payload: {provider}, playerLines: [
      {providerPlayerId: `${provider}-p1`, providerName: 'Home Player', providerTeamId: `${provider}-home`, rawPosition: null, minutes: 30, points: 20, counts: {gp: 1, min: 30, fga: 10, fgm: 7, tpa: 3, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 4, stl: 1, blk: 0, tov: 2}},
      {providerPlayerId: `${provider}-p2`, providerName: 'Away Player', providerTeamId: `${provider}-away`, rawPosition: null, minutes: 30, points: 18, counts: {gp: 1, min: 30, fga: 10, fgm: 6, tpa: 2, tpm: 1, fta: 5, ftm: 4, reb: 6, ast: 3, stl: 0, blk: 1, tov: 2}},
    ]}],
  };
}

function twoGameBatch(provider = 'fixture-flashscore', {upcomingStatus = 'scheduled'} = {}) {
  const base = batch(provider);
  const [history] = base.games;
  const lines = history.playerLines;
  return {
    ...base,
    games: [
      {...history, providerGameId: `${provider}-history`, scheduledAt: '2026-11-20T00:00:00.000Z', payload: {provider, game: 'history'}},
      {
        providerGameId: `${provider}-upcoming`,
        scheduledAt: '2026-11-25T00:00:00.000Z',
        status: upcomingStatus,
        homeProviderTeamId: `${provider}-home`,
        awayProviderTeamId: `${provider}-away`,
        homeScore: upcomingStatus === 'final' ? 20 : null,
        awayScore: upcomingStatus === 'final' ? 18 : null,
        payload: {provider, game: 'upcoming', status: upcomingStatus},
        playerLines: upcomingStatus === 'final' ? lines : [],
      },
    ],
  };
}

test('parses daily arguments and source selection', () => {
  assert.deepEqual(parseDailyArgs([]), {source: 'espn-schedule', season: null, date: null, dryRun: false, positionsOnly: false, flashscoreCapture: null});
  assert.deepEqual(parseDailyArgs(['--source=auto', '--season', '2026']), {source: 'auto', season: '2026', date: null, dryRun: false, positionsOnly: false, flashscoreCapture: null});
  assert.deepEqual(parseDailyArgs(['--source', 'auto', '--season', '2026', '--dry-run']), {source: 'auto', season: '2026', date: null, dryRun: true, positionsOnly: false, flashscoreCapture: null});
  assert.equal(selectDailySource({requested: 'auto', apiKey: 'secret'}), 'api-nba');
  assert.equal(selectDailySource({requested: 'auto', apiKey: ''}), 'flashscore-web');
  assert.equal(selectDailySource({requested: 'flashscore-web', apiKey: 'secret'}), 'flashscore-web');
  assert.equal(selectDailySource({requested: 'espn-schedule', apiKey: 'secret'}), 'espn-schedule');
});

test('auto uses the ESPN schedule fallback when API-NBA cannot access the season', async () => {
  const db = openDb(':memory:');
  const scheduled = batch('espn-schedule');
  scheduled.games[0] = {...scheduled.games[0], providerGameId: 'espn-upcoming', scheduledAt: '2026-11-25T22:00:00.000Z', status: 'scheduled', homeScore: null, awayScore: null, playerLines: []};
  let fetchOptions = null;
  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'auto', PSL_API_NBA_KEY: 'configured'},
    now: '2026-11-24T09:00:00.000Z',
    apiAdapter: {probeApiNba: async () => {throw new Error('season unavailable');}},
    espnAdapter: {fetchEspnScheduleBatch: async options => { fetchOptions = options; return {...scheduled, teams: scheduled.teams}; }},
    flashscoreAdapter: {readFlashscoreCapture: async () => {throw new Error('should not be called');}},
  });
  assert.equal(result.selectedSource, 'espn-schedule');
  assert.equal(result.fallback, true);
  assert.equal(fetchOptions.lookbackDays, 3);
  assert.equal(fetchOptions.includePositionEvidence, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM games WHERE status = 'scheduled'").get().n, 1);
  db.close();
});

test('automatically reconciles unique new-provider identities after promotion', async () => {
  const db = openDb(':memory:');
  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'espn-schedule'},
    now: '2026-11-25T09:00:00.000Z',
    espnAdapter: {fetchEspnScheduleBatch: async () => batch('espn-schedule')},
  });
  assert.equal(result.identityReconciliation.updated, 2);
  assert.equal(result.identityReconciliation.remaining, 0);
  assert.equal(result.counters.unresolvedIdentities, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_aliases WHERE provider = 'espn-schedule' AND resolution = 'unresolved'").get().n, 0);
  db.close();
});

test('daily import records an ESPN injury snapshot without blocking game results', async () => {
  const db = openDb(':memory:');
  let injuryCalls = 0;
  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'espn-schedule'},
    now: '2026-11-25T09:00:00.000Z',
    espnAdapter: {fetchEspnScheduleBatch: async () => batch('espn-schedule')},
    injuryAdapter: {fetchEspnInjuryReport: async () => { injuryCalls++; return {season: '2026/27', sourceUrl: 'https://injuries.test', observedAt: '2026-11-25T08:00:00.000Z', injuries: []}; }},
  });
  assert.equal(injuryCalls, 1);
  assert.equal(result.injuryReport.status, 'succeeded');
  assert.equal(result.injuryReport.rows, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_injury_reports').get().n, 0);
  db.close();
});

test('falls back cleanly after a failed API attempt', async () => {
  const db = openDb(':memory:');
  const result = await runDailyImport({db, env: {PSL_BASKETBALL_SOURCE: 'auto', PSL_API_NBA_KEY: 'configured'}, now: '2026-11-24T09:00:00.000Z',
    apiAdapter: {probeApiNba: async () => {throw new Error('quota exhausted');}, fetchApiNbaBatch: async () => batch('fixture-api')},
    espnAdapter: {fetchEspnScheduleBatch: async () => {throw new Error('schedule unavailable');}},
    flashscoreAdapter: {readFlashscoreCapture: async () => batch('fixture-flashscore')},
  });
  assert.equal(result.selectedSource, 'flashscore-web');
  assert.equal(result.fallback, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 1);
  assert.equal(readSport(db, 'basketball').players.length, 2);
  const runs = listImportRuns(db);
  assert.equal(runs.length, 3);
  assert.equal(runs[0].status, 'failed');
  assert.equal(runs[1].status, 'failed');
  assert.equal(runs[1].fallbackFromRunId, runs[0].id);
  assert.equal(runs[2].fallbackFromRunId, runs[1].id);
  db.close();
});

test('passes existing API-NBA game sources to the adapter for incremental fetches', async () => {
  const db = openDb(':memory:');
  const seen = [];
  const apiAdapter = {
    probeApiNba: async () => ({ok: true}),
    fetchApiNbaBatch: async ({existingGameSources}) => {
      seen.push(existingGameSources);
      return batch('api-nba');
    },
  };
  const env = {PSL_BASKETBALL_SOURCE: 'api-nba', PSL_API_NBA_KEY: 'configured'};
  await runDailyImport({db, env, apiAdapter, now: '2026-11-24T09:00:00.000Z'});
  await runDailyImport({db, env, apiAdapter, now: '2026-11-24T10:00:00.000Z'});
  assert.equal(seen.length, 2);
  assert.equal(seen[1].get('api-nba-game').payloadHash, payloadHash({provider: 'api-nba'}));
  db.close();
});

test('positions-only updates evidence without replacing player-game lines', async () => {
  const db = openDb(':memory:');
  await runDailyImport({db, env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'}, now: '2026-11-24T09:00:00.000Z', flashscoreAdapter: {readFlashscoreCapture: async () => batch('fixture-flashscore')}});
  const before = db.prepare('SELECT game_id AS gameId, player_id AS playerId, counts_json AS counts FROM player_game_lines ORDER BY player_id').all();
  const positioned = batch('fixture-flashscore');
  positioned.games[0].playerLines[0].rawPosition = 'PG';
  await runDailyImport({db, env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'}, positionsOnly: true, now: '2026-11-24T10:00:00.000Z', flashscoreAdapter: {readFlashscoreCapture: async () => positioned}});
  const after = db.prepare('SELECT game_id AS gameId, player_id AS playerId, counts_json AS counts FROM player_game_lines ORDER BY player_id').all();
  assert.deepEqual(after, before);
  assert.equal(db.prepare('SELECT primary_position AS position FROM player_positions ORDER BY player_id LIMIT 1').get().position, 'PG');
  assert.equal(readSport(db, 'basketball').players.find(player => player.name === 'Home Player').pos, 'PG');
  db.close();
});

test('positions-only enables ESPN roster enrichment', async () => {
  const db = openDb(':memory:');
  let options = null;
  const adapter = {fetchEspnScheduleBatch: async value => { options = value; return batch('espn-schedule'); }};
  await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'espn-schedule'},
    now: '2026-11-24T08:00:00.000Z',
    espnAdapter: adapter,
  });
  await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'espn-schedule'},
    positionsOnly: true,
    now: '2026-11-24T09:00:00.000Z',
    espnAdapter: adapter,
  });
  assert.equal(options.includePositionEvidence, true);
  db.close();
});

test('dry-run does not promote canonical rows', async () => {
  const db = openDb(':memory:');
  const result = await runDailyImport({db, env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'}, dryRun: true, now: '2026-11-24T09:00:00.000Z', flashscoreAdapter: {readFlashscoreCapture: async () => batch('fixture-flashscore')}});
  assert.equal(result.status, 'dry-run');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 0);
  db.close();
});

test('post-promotion failure does not trigger a second provider import', async () => {
  const db = openDb(':memory:');
  let fallbackCalls = 0;
  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'auto', PSL_API_NBA_KEY: 'configured'},
    now: '2026-11-24T09:00:00.000Z',
    apiAdapter: {probeApiNba: async () => {}, fetchApiNbaBatch: async () => batch('api-nba')},
    espnAdapter: {fetchEspnScheduleBatch: async () => { fallbackCalls++; return batch('espn-schedule'); }},
    afterPromotion: async () => { throw new Error('simulated post-promotion failure'); },
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.fallback, false);
  assert.equal(fallbackCalls, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 1);
  assert.equal(db.prepare('SELECT status FROM import_runs').get().status, 'succeeded');
  assert.match(result.warnings.map(warning => warning.message || '').join(' '), /post-promotion/i);
  db.close();
});

test('settles completed forecasts after the daily import promotes final games', async () => {
  const db = openDb(':memory:');
  await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'},
    now: '2026-11-24T09:00:00.000Z',
    flashscoreAdapter: {readFlashscoreCapture: async () => twoGameBatch('settlement-feed')},
  });
  const generated = generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  assert.equal(generated.predictions.length, 2);

  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'},
    now: '2026-11-25T09:00:00.000Z',
    flashscoreAdapter: {readFlashscoreCapture: async () => twoGameBatch('settlement-feed', {upcomingStatus: 'final'})},
  });
  assert.equal(result.settledPredictions, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_predictions WHERE actual_json IS NOT NULL').get().n, 2);

  const repeat = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'},
    now: '2026-11-25T10:00:00.000Z',
    flashscoreAdapter: {readFlashscoreCapture: async () => twoGameBatch('settlement-feed', {upcomingStatus: 'final'})},
  });
  assert.equal(repeat.settledPredictions, 0);
  db.close();
});

test('runs the learning handoff after settlement without changing import success', async () => {
  const db = openDb(':memory:');
  await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'},
    now: '2026-11-24T09:00:00.000Z',
    flashscoreAdapter: {readFlashscoreCapture: async () => twoGameBatch('learning-feed')},
  });
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  let handoff = null;
  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'flashscore-web'},
    now: '2026-11-25T09:00:00.000Z',
    flashscoreAdapter: {readFlashscoreCapture: async () => twoGameBatch('learning-feed', {upcomingStatus: 'final'})},
    learningCycleRunner: async args => { handoff = args; return {status: 'waiting', exportPath: '/tmp/training.jsonl'}; },
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.settledPredictions, 2);
  assert.equal(result.learning.status, 'waiting');
  assert.equal(handoff.settledPredictions, 2);
  assert.equal(handoff.season, '2026/27');
  db.close();
});

test('runs the scheduled prediction handoff after promotion and reports its target slate', async () => {
  const db = openDb(':memory:');
  let handoff = null;
  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'flashscore-web', PSL_TIMEZONE: 'Africa/Lagos'},
    now: '2026-11-27T20:00:00.000Z',
    flashscoreAdapter: {readFlashscoreCapture: async () => batch('prediction-feed')},
    predictionRunner: async args => { handoff = args; return {status: 'succeeded', targetDate: '2026-11-28', predictions: 2}; },
  });
  assert.equal(result.prediction.status, 'succeeded');
  assert.equal(result.prediction.targetDate, '2026-11-28');
  assert.equal(handoff.season, '2026/27');
  assert.equal(handoff.date, null);
  db.close();
});

test('advances prediction cutoff when ESPN injury report timestamp is later than import start', async () => {
  const db = openDb(':memory:');
  let handoffNow = null;
  const result = await runDailyImport({
    db,
    env: {PSL_BASKETBALL_SOURCE: 'espn-schedule'},
    now: '2026-11-25T09:00:00.000Z',
    espnAdapter: {fetchEspnScheduleBatch: async () => batch('espn-schedule')},
    injuryAdapter: {fetchEspnInjuryReport: async () => ({season: '2026/27', sourceUrl: 'https://injuries.test', observedAt: '2026-11-25T09:00:22.000Z', injuries: []})},
    predictionRunner: async args => { handoffNow = args.now; return {status: 'succeeded', targetDate: '2026-11-26', predictions: 2}; },
  });
  assert.equal(result.injuryReport.observedAt, '2026-11-25T09:00:22.000Z');
  assert.equal(handoffNow, '2026-11-25T09:00:22.000Z');
  db.close();
});

test('default learning runner passes the database through to the learning cycle', async () => {
  const db = openDb(':memory:');
  const result = await defaultLearningCycleRunner({
    db,
    sport: 'basketball',
    season: '2026/27',
    outputDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'player-stat-learning-default-')),
    modelsDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'player-stat-learning-models-')),
    execFileSync: () => `${JSON.stringify({ready_for_training: false, rows: 0, missing_rows: 50, quality: {duplicate_prediction_ids: 0, cutoff_violations: 0}})}\n`,
  });
  assert.equal(result.status, 'waiting');
  db.close();
});
