'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {parseFlashscoreCapture, readFlashscoreCapture} = require('../server/providers/flashscore-daily');

function capture() {
  return {
    capturedAt: '2026-11-24T09:00:00.000Z', sport: 'basketball', league: 'NBA', season: '2026/27',
    teams: [{providerTeamId: 'fs-home', name: 'Home Team', sourceUrl: 'https://flashscore.test/team/home'}, {providerTeamId: 'fs-away', name: 'Away Team', sourceUrl: 'https://flashscore.test/team/away'}],
    games: [{providerGameId: 'fs-game-1', scheduledAt: '2026-11-24T00:00:00.000Z', status: 'final', homeProviderTeamId: 'fs-home', awayProviderTeamId: 'fs-away', homeScore: 20, awayScore: 18, sourceUrl: 'https://flashscore.test/game/fs-game-1', playerRows: [
      {team: 'fs-home', href: '/player/example-player/a1', name: 'E. Player', values: ['20', '5', '4', '30:00', '7', '10', '', '', '2', '3', '4', '4', '', '', '', '', '1', '2', '0']},
      {team: 'fs-away', href: '/player/away-player/a2', name: 'A. Player', values: ['18', '6', '3', '30:00', '6', '10', '', '', '1', '2', '4', '5', '', '', '', '', '0', '2', '1']},
    ]}],
  };
}

test('parses a sanitized Flashscore capture into the canonical batch', () => {
  const batch = parseFlashscoreCapture(capture());
  assert.equal(batch.provider, 'flashscore-web');
  assert.equal(batch.games[0].status, 'final');
  assert.equal(batch.games[0].playerLines.length, 2);
  assert.equal(batch.games[0].playerLines[0].rawPosition, null);
});

test('rejects stale or incomplete captures', () => {
  const stale = capture();
  stale.capturedAt = '2026-11-20T09:00:00.000Z';
  assert.throws(() => parseFlashscoreCapture(stale, {requestedDate: '2026-11-24'}), /stale/);
  const incomplete = capture();
  incomplete.games[0].playerRows = [];
  assert.throws(() => parseFlashscoreCapture(incomplete), /no player rows/);
});

test('reads a capture file without loading browser state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flashscore-capture-'));
  const file = path.join(dir, 'capture.json');
  fs.writeFileSync(file, JSON.stringify(capture()));
  assert.equal(readFlashscoreCapture({captureFile: file, season: '2026/27', requestedDate: '2026-11-24'}).games.length, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});
