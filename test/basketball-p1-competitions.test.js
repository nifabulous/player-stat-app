'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {openDb} = require('../server/db');
const {listBasketballCompetitions, resolveBasketballCompetition} = require('../server/basketball/competitions');
const {importBasketballBatch} = require('../server/basketball/history-import');
const {generatePredictions} = require('../server/prediction-generation');
const {projectTeamMarkets} = require('../server/team-prediction');
const {runBasketballReplay} = require('../server/basketball/replay');
const {
  getBasketballProviderCapabilities,
  listBasketballProviderCapabilities,
} = require('../server/providers/basketball');
const {
  assessBasketballCompetitionReadiness,
  listP1BasketballReadiness,
} = require('../server/providers/basketball/p1-onboarding');

const REMAINING_13_P1 = [
  'EuroCup',
  'WNBA',
  'Spanish Liga ACB',
  'Turkish Basketball Super League',
  'German Basketball Bundesliga',
  'Italian Lega Basket Serie A',
  'French LNB Élite',
  'Greek Basketball League',
  'Australian NBL',
  'Basketball Champions League',
  'ABA League',
  "NCAA Division I Men's Basketball",
  'Chinese Basketball Association',
];

test('all 15 P1 basketball competitions have provider capabilities and distinct rules', () => {
  const allP1 = listBasketballCompetitions().filter(c => c.priority === 'P1');
  assert.equal(allP1.length, 15);
  const caps = listBasketballProviderCapabilities();
  assert.equal(caps.length, 15);

  for (const league of REMAINING_13_P1) {
    const comp = resolveBasketballCompetition(league);
    assert.equal(comp.priority, 'P1');
    const cap = getBasketballProviderCapabilities(league);
    assert.equal(cap.competitionId, comp.id);
    assert.equal(cap.capabilities.requiresPaidKey, false);
    assert.ok(cap.capabilities.supported.includes('player-boxscores'));
    assert.ok(cap.capabilities.unsupported.includes('personal-fouls'));
    assert.ok(cap.capabilities.unsupported.includes('market-quotes'));
  }

  // NCAA uses 2 x 20-minute halves
  const ncaa = resolveBasketballCompetition('ncaa');
  assert.equal(ncaa.periodCount, 2);
  assert.equal(ncaa.periodMinutes, 20);
  assert.equal(ncaa.periodType, 'half');
  assert.equal(ncaa.regulationMinutes, 40);
});

test('remaining 13 P1 basketball competitions import, predict, project team markets, replay, and report readiness', () => {
  const db = openDb(':memory:');
  try {
    const draftSql = fs.readFileSync(
      path.join(__dirname, '..', 'server/migration-drafts/basketball/001_basketball_memberships_and_workload.sql'),
      'utf8',
    );
    db.exec(draftSql);
    const now = '2026-12-18T12:00:00.000Z';
    for (let i = 0; i < REMAINING_13_P1.length; i += 1) {
      const league = REMAINING_13_P1[i];
      const comp = resolveBasketballCompetition(league);
      const season = comp.seasonFormat === 'calendar' ? '2026' : '2026/27';
      const homeId = `home-${comp.id}`;
      const awayId = `away-${comp.id}`;
      const playerId = `player-${comp.id}`;

      const games = [];
      for (let g = 1; g <= 4; g += 1) {
        const gameId = `g-${comp.id}-${g}`;
        const scheduledAt = `2026-12-0${g}T18:00:00.000Z`;
        games.push({
          providerGameId: gameId,
          scheduledAt,
          status: 'final',
          homeProviderTeamId: homeId,
          awayProviderTeamId: awayId,
          homeScore: comp.defaultLeagueScoringAverage + 4,
          awayScore: comp.defaultLeagueScoringAverage - 2,
          playerLines: [
            {
              providerPlayerId: playerId,
              providerName: `Star ${comp.id}`,
              providerTeamId: homeId,
              played: true,
              started: true,
              rawPosition: 'PG',
              minutes: comp.starterRoleMinutesBenchmark,
              points: 16 + (g % 3),
              counts: {reb: 4, ast: 5, tpm: 2},
            },
          ],
        });
      }

      const nextGameId = `g-${comp.id}-next`;
      games.push({
        providerGameId: nextGameId,
        scheduledAt: '2026-12-19T18:00:00.000Z',
        status: 'scheduled',
        homeProviderTeamId: homeId,
        awayProviderTeamId: awayId,
        playerLines: [],
      });

      importBasketballBatch(db, {
        sport: 'basketball',
        league: comp.league,
        season,
        provider: 'flashscore-web',
        fetchedAt: now,
        teams: [
          {name: `${comp.name} Home`, providerTeamId: homeId},
          {name: `${comp.name} Away`, providerTeamId: awayId},
        ],
        games,
      }, {now});

      const pred = generatePredictions(db, {league: comp.league, season, now});
      assert.ok(pred.predictions.length >= 1, `expected predictions for ${comp.league}`);

      const importedNextGame = db.prepare(`SELECT id FROM games WHERE sport = 'basketball' AND league = ? AND status = 'scheduled' LIMIT 1`).get(comp.league);
      const teamProj = projectTeamMarkets(db, {
        gameId: importedNextGame.id,
        league: comp.league,
        season,
        cutoffAt: now,
      });
      assert.ok(teamProj && teamProj.home && teamProj.home.points.estimate > 0);

      const readiness = assessBasketballCompetitionReadiness(db, {league: comp.league, season});
      assert.equal(readiness.readiness, 'ready');
      assert.equal(readiness.gamesByStatus.final, 4);
      assert.equal(readiness.gamesByStatus.scheduled, 1);

      const replay = runBasketballReplay(db, {league: comp.league, season, before: now});
      assert.equal(replay.competitionId, comp.id);
    }

    const summary = listP1BasketballReadiness(db);
    assert.equal(summary.length, 15);
  } finally {
    db.close();
  }
});
