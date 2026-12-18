'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-linking');
const {parseFlashscoreTeamStats, backfillTeamStatsFromPlayerLines, backfillFlashscoreTeamStats} = require('../server/football-team-stats');
const {importFootballMarketQuotes} = require('../server/football-market-quotes');
const {evaluateFootballMarketQuotes} = require('../server/football-market-evaluation');

const SAMPLE_FEED = [
  'SE÷Match',
  '~SF÷Top stats',
  '~SD÷432¬SG÷Expected goals (xG)¬SH÷2.22¬SI÷1.15',
  '~SD÷34¬SG÷Total shots¬SH÷14¬SI÷9',
  '~SD÷13¬SG÷Shots on target¬SH÷5¬SI÷3',
  '~SD÷16¬SG÷Corner kicks¬SH÷7¬SI÷4',
  '~SD÷23¬SG÷Yellow cards¬SH÷1¬SI÷2',
  '~SD÷21¬SG÷Fouls¬SH÷11¬SI÷14',
  '~SE÷1st Half',
  '~SD÷16¬SG÷Corner kicks¬SH÷3¬SI÷1',
  '~SE÷2nd Half',
  '~SD÷16¬SG÷Corner kicks¬SH÷4¬SI÷3',
].join('');

test('parses only the Match section of Flashscore df_st_1 feeds', () => {
  const parsed = parseFlashscoreTeamStats(SAMPLE_FEED);
  assert.deepEqual(parsed, {
    home: {shots: 14, shotsOnTarget: 5, corners: 7, fouls: 11, yellowCards: 1, redCards: 0, xg: 2.22, goalKicks: null, throwIns: null},
    away: {shots: 9, shotsOnTarget: 3, corners: 4, fouls: 14, yellowCards: 2, redCards: 0, xg: 1.15, goalKicks: null, throwIns: null},
  });
});

test('backfills cards, shots, fouls, and xG from player lines and corners from Flashscore df_st_1', async () => {
  const db = openDb(':memory:');
  importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27',
    matches: [{
      sourceMatchId: 'ev-1', date: '2026-12-05', kickoffTime: '2026-12-05T15:00:00.000Z', status: 'finished',
      home: {sourceTeamId: 'fs-home', name: 'Home FC', score: 2},
      away: {sourceTeamId: 'fs-away', name: 'Away FC', score: 1},
      lines: [
        {sourcePlayerId: 'hp1', sourceTeamId: 'fs-home', name: 'Home One', minutes: 90, stats: {shots: 4, shots_on_target: 2, fouls: 3, yellow_cards: 1, red_cards: 0, xg: 0.85}},
        {sourcePlayerId: 'ap1', sourceTeamId: 'fs-away', name: 'Away One', minutes: 90, stats: {shots: 3, shots_on_target: 1, fouls: 2, yellow_cards: 2, red_cards: 0, xg: 0.45}},
      ],
    }],
  }, {now: () => '2026-12-05T18:00:00.000Z'});
  const matchId = db.prepare('SELECT id FROM football_matches LIMIT 1').get().id;
  importFootballMarketQuotes(db, {
    matchId, capturedAt: '2026-12-05T14:00:00.000Z',
    quotes: [
      {market: 'cards_total', selection: 'Under 4.5', odds: 1.85, line: 4.5, quoteKey: 'cards-u45', entityType: 'match'},
      {market: 'corners_total', selection: 'Over 9.5', odds: 1.9, line: 9.5, quoteKey: 'corners-o95', entityType: 'match'},
    ],
  });

  const fromLines = backfillTeamStatsFromPlayerLines(db);
  assert.equal(fromLines.rowsWritten, 2);
  const cardsOnly = evaluateFootballMarketQuotes(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(cardsOnly.families.cards_total.wins, 1);
  assert.equal(cardsOnly.families.corners_total.skipped, 1);

  const fromFeed = await backfillFlashscoreTeamStats(db, {
    onlyQuoted: true,
    fetchImpl: async () => ({ok: true, status: 200, text: async () => SAMPLE_FEED}),
  });
  assert.equal(fromFeed.rowsWritten, 2);
  const full = evaluateFootballMarketQuotes(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(full.families.corners_total.wins, 1);
  assert.equal(full.families.cards_total.wins, 1);
  db.close();
});
