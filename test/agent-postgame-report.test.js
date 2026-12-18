'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {openDb} = require('../server/db');
const {createServer} = require('../server/index');
const {getPostGameIntelligence} = require('../server/agent-postgame-report');

function seedPostGameFixture(db) {
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
    ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
    ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();

  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at, completed_at, result_json) VALUES
    ('pg-old', 'post-game', '1', 'basketball', '2026/27', '{}', 'h-old', 'completed', '2026-12-18T04:05:00.000Z', '2026-12-18T04:05:01.000Z', ?),
    ('pg-new', 'post-game', '1', 'basketball', '2026/27', '{}', 'h-new', 'completed', '2026-12-18T04:10:00.000Z', '2026-12-18T04:10:01.000Z', ?)`)
    .run(
      JSON.stringify({
        analyzed: 1,
        summary: {selections: 1, wins: 0, losses: 1, codes: {NORMAL_VARIANCE: 1}},
        findings: [{
          selectionId: 's-1', gameId: 'g-1', playerId: 'p-1', market: 'points', resultStatus: 'lost',
          codes: ['NORMAL_VARIANCE'],
          facts: {line: 20.5, odds: 1.9, projectedValue: 22, actualValue: 18, projectedMinutes: 34, actualMinutes: 33, gameMargin: 5},
        }],
      }),
      JSON.stringify({
        analyzed: 2,
        summary: {selections: 2, wins: 1, losses: 1, codes: {MINUTES_ERROR: 1, BLOWOUT: 1, NORMAL_VARIANCE: 1}},
        findings: [
          {
            selectionId: 's-1', gameId: 'g-1', playerId: 'p-1', market: 'points', resultStatus: 'lost',
            codes: ['MINUTES_ERROR', 'BLOWOUT'],
            facts: {line: 20.5, odds: 1.9, projectedValue: 22, actualValue: 12, projectedMinutes: 34, actualMinutes: 22, gameMargin: 24},
          },
          {
            selectionId: 's-2', gameId: 'g-1', playerId: 'p-1', market: 'rebounds', resultStatus: 'won',
            codes: ['NORMAL_VARIANCE'],
            facts: {line: 6.5, odds: 1.85, projectedValue: 8, actualValue: 9, projectedMinutes: 34, actualMinutes: 34, gameMargin: 4},
          },
        ],
      }),
    );
}

test('getPostGameIntelligence deduplicates by selection and computes summary and code filters', () => {
  const db = openDb(':memory:');
  try {
    seedPostGameFixture(db);
    const report = getPostGameIntelligence(db, {sport: 'basketball', season: '2026/27'});
    assert.equal(report.summary.runsCount, 2);
    assert.equal(report.summary.analyzedSelections, 2);
    assert.equal(report.summary.minutesErrors, 1);
    assert.equal(report.summary.blowouts, 1);
    assert.equal(report.summary.normalVariance, 1);
    assert.equal(report.summary.avgMinutesError, 6);
    assert.equal(report.summary.avgStatError, 5.5);
    assert.equal(report.findings[0].playerName, 'Player One');
    assert.equal(report.findings[0].fixture, 'Away @ Home');

    const onlyBlowout = getPostGameIntelligence(db, {sport: 'basketball', season: '2026/27', code: 'BLOWOUT'});
    assert.equal(onlyBlowout.findings.length, 1);
    assert.equal(onlyBlowout.findings[0].selectionId, 's-1');
  } finally {
    db.close();
  }
});

test('GET /api/agents/post-game returns 200 and validates params', async () => {
  const db = openDb(':memory:');
  seedPostGameFixture(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ok = await fetch(`${base}/api/agents/post-game?sport=basketball&season=2026%2F27&code=MINUTES_ERROR`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.findings.length, 1);

    const badCode = await fetch(`${base}/api/agents/post-game?code=INVALID`);
    assert.equal(badCode.status, 400);

    const badSport = await fetch(`${base}/api/agents/post-game?sport=football`);
    assert.equal(badSport.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('loadAiPostGame preserves newer request loading state when an older request aborts', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app/ai-postgame.js'), 'utf8');
  const pending = [];
  const context = {
    AbortController,
    state: {
      sport: 'basketball',
      insightsSection: 'postgame',
      insightsPostGameCode: 'ALL',
      aiPostGame: {data: null, season: null, loading: false, error: null},
      aiPostGameRequestToken: 0,
      aiPostGameAbortController: null,
    },
    seasonFor: () => '2026/27',
    esc: s => String(s),
    fmtInt: v => String(v),
    insightTone: () => 'ok',
    insightInt: v => String(v),
    insightNum: v => String(v),
    renderAiInsights: () => {},
    fetch: (_url, {signal}) => new Promise((resolve, reject) => {
      const entry = {resolve, reject};
      signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
      pending.push(entry);
    }),
  };
  vm.runInNewContext(source, context);
  const first = context.loadAiPostGame();
  const second = context.loadAiPostGame({force: true});
  await first;
  assert.equal(context.state.aiPostGame.loading, true);
  pending[1].resolve({ok: true, status: 200, json: async () => ({summary: {analyzedSelections: 2}, findings: []})});
  await second;
  assert.equal(context.state.aiPostGame.loading, false);
  assert.equal(context.state.aiPostGame.data.summary.analyzedSelections, 2);

  context.state.sport = 'football';
  assert.match(context.renderPostGameSection(), /supports basketball only/i);
  await context.loadAiPostGame();
  assert.equal(context.state.aiPostGame.data, null);
});
