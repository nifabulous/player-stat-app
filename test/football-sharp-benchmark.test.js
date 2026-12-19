'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {openDb} = require('../server/db');
const {
  parseArgs, seasonCode, isoDateFromUk, referenceRows, teamScore, pairMatches, collectionCutoff, powerFairOver,
  betFor, clusteredMean, buildReport, sportyBetMatches, main,
} = require('../server/football-sharp-benchmark');

const HEADER = 'Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,BFE>2.5,BFE<2.5,BFEC>2.5,BFEC<2.5';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sharp-benchmark-'));
}

function capture(capturedAt, over, under) {
  return {capturedAt, over, under};
}

function match({id = 'fm_1', kickoff = '2026-12-26T15:00:00.000Z', captures, competitionId = 'premier-league', home = 'Leeds United', away = 'Fulham'} = {}) {
  return {id, competitionId, kickoff, home, away, captures};
}

function row({preClose = {over: 2, under: 2}, close = {over: 2, under: 2}, goals = 3, date = '2026-12-26', home = 'Leeds', away = 'Fulham'} = {}) {
  return {competitionId: 'premier-league', date, home, away, goals, preClose, close};
}

test('the cutoff is 18:00 UTC on the latest Tuesday or Friday on or before kickoff', () => {
  assert.equal(collectionCutoff('2026-12-26T15:00:00.000Z'), '2026-12-25T18:00:00.000Z'); // Saturday, from Friday
  assert.equal(collectionCutoff('2026-12-28T20:00:00.000Z'), '2026-12-25T18:00:00.000Z'); // Monday, from Friday
  assert.equal(collectionCutoff('2026-12-30T20:00:00.000Z'), '2026-12-29T18:00:00.000Z'); // Wednesday, from Tuesday
  assert.equal(collectionCutoff('2026-12-25T19:45:00.000Z'), '2026-12-25T18:00:00.000Z'); // Friday evening, same day
});

test('power de-vig gives fair probabilities that sum to one and keep a level price level', () => {
  assert.ok(Math.abs(powerFairOver({over: 1.9, under: 1.9}) - 0.5) < 1e-9);
  const over = powerFairOver({over: 1.5, under: 2.6});
  const under = powerFairOver({over: 2.6, under: 1.5});
  assert.ok(Math.abs(over + under - 1) < 1e-9);
  assert.ok(over > 1 / 2.6 && over < 1 / 1.5);
});

test('reads UK dates and rejects impossible ones', () => {
  assert.equal(isoDateFromUk('05/12/2026'), '2026-12-05');
  assert.equal(isoDateFromUk('5/12/26'), '2026-12-05');
  assert.equal(isoDateFromUk('31/02/2026'), null);
  assert.equal(isoDateFromUk('2026-12-05'), null);
});

test('reads Betfair prices and goals from a division file, keeping rows without a result', () => {
  const text = `\uFEFF${HEADER}\nE0,05/12/2026,15:00,Leeds,Fulham,2,1,1.9,2.0,1.85,2.05\nE0,26/12/2026,15:00,Leeds,Spurs,,,1.8,2.1,,\n`;
  const rows = referenceRows(text, 'premier-league');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].preClose, {over: 1.9, under: 2});
  assert.deepEqual(rows[0].close, {over: 1.85, under: 2.05});
  assert.equal(rows[0].goals, 3);
  assert.equal(rows[1].goals, null);
  assert.equal(rows[1].close, null);
});

test('matches football-data short names to full club names', () => {
  assert.equal(teamScore('Manchester United', 'Man United'), 1);
  assert.equal(teamScore('Nottingham Forest', "Nott'm Forest"), 1);
  assert.equal(teamScore('Atletico Madrid', 'Ath Madrid'), 1);
  assert.equal(teamScore('Leeds United', 'Leeds'), 0.75);
  assert.equal(teamScore('Arsenal', 'Chelsea'), 0);
});

test('pairs a match with the one best row within a day, and leaves ties and shared rows unpaired', () => {
  const one = match();
  const {paired} = pairMatches([one], [row(), row({home: 'Leeds', away: 'Arsenal', date: '2026-12-29'})]);
  assert.equal(paired.length, 1);
  assert.equal(paired[0].row.away, 'Fulham');

  const tie = pairMatches([one], [row(), row()]);
  assert.equal(tie.paired.length, 0);

  const shared = pairMatches([one, match({id: 'fm_2', home: 'Leeds', away: 'Fulham FC'})], [row()]);
  assert.equal(shared.paired.length, 0);
  assert.equal(shared.ambiguous, 2);

  const tooFar = pairMatches([one], [row({date: '2026-12-28'})]);
  assert.equal(tooFar.paired.length, 0);
});

test('bets the first capture after the cutoff that beats the Betfair price known then, and values it at the close', () => {
  const item = {
    match: match({captures: [
      capture('2026-12-25T10:00:00.000Z', 2.5, 1.5), // before the cutoff: Betfair's price was not yet known
      capture('2026-12-25T19:00:00.000Z', 1.95, 1.85), // no value against an even Betfair price
      capture('2026-12-26T12:00:00.000Z', 2.1, 1.75), // over beats the even pre-closing price
      capture('2026-12-26T14:00:00.000Z', 2.3, 1.6),
    ]}),
    row: row({preClose: {over: 2, under: 2}, close: {over: 1.8, under: 2.25}, goals: 2}),
  };
  const {bet} = betFor(item);
  assert.equal(bet.capturedAt, '2026-12-26T12:00:00.000Z');
  assert.equal(bet.side, 'over');
  assert.equal(bet.price, 2.1);
  assert.ok(Math.abs(bet.closingValue - (2.1 * powerFairOver({over: 1.8, under: 2.25}) - 1)) < 1e-12);
  assert.equal(bet.won, false);
});

test('gives the reason when there is no bet', () => {
  const late = {match: match({captures: [capture('2026-12-25T10:00:00.000Z', 2.5, 1.5)]}), row: row()};
  assert.equal(betFor(late).skip, 'no-capture-after-cutoff');
  const early = {match: match({kickoff: '2026-12-25T17:00:00.000Z', captures: [capture('2026-12-25T16:00:00.000Z', 2.5, 1.5)]}), row: row()};
  assert.equal(betFor(early).skip, 'kickoff-before-cutoff');
  const noClose = {match: match({captures: [capture('2026-12-26T12:00:00.000Z', 2.5, 1.5)]}), row: row({close: null})};
  assert.equal(betFor(noClose).skip, 'no-betfair-prices');
  const fair = {match: match({captures: [capture('2026-12-26T12:00:00.000Z', 1.9, 1.9)]}), row: row()};
  assert.equal(betFor(fair).skip, 'no-value-at-betfair-price');
});

test('clusters the standard error by day', () => {
  const result = clusteredMean([0.1, 0.1, -0.1, -0.1], ['a', 'a', 'b', 'b']);
  assert.equal(result.mean, 0);
  // Day sums of residuals are 0.2 and -0.2: variance = 0.08 / 16 * 2 = 0.01.
  assert.ok(Math.abs(result.se - 0.1) < 1e-12);
  assert.equal(clusteredMean([0.1], ['a']).se, null);
  assert.equal(clusteredMean([], []).mean, null);
});

test('only matches from the start date count, and the test needs enough bets and days', () => {
  const before = match({id: 'fm_old', kickoff: '2026-12-12T15:00:00.000Z', captures: [capture('2026-12-12T12:00:00.000Z', 2.1, 1.75)]});
  const after = match({captures: [capture('2026-12-26T12:00:00.000Z', 2.1, 1.75)]});
  const report = buildReport({matches: [before, after], rows: [row({date: '2026-12-12'}), row()], files: {}, nowIso: '2026-12-30T00:00:00.000Z'});
  assert.equal(report.primary.bets, 1);
  assert.equal(report.primary.status, 'too-few-bets');
  assert.equal(report.exploratory.beforeEvaluateFrom.bets, 1);
  assert.equal(report.coverage.paired, 2);
  assert.equal(report.exploratory.everySportyBetPrice.prices, 4);
});

test('validates arguments', () => {
  assert.throws(() => parseArgs(['--dir', 'a', '--download-dir', 'b']), /not both/);
  assert.throws(() => parseArgs(['--season', '2628']), /consecutive/);
  assert.throws(() => parseArgs(['--now', 'soon']), /ISO/);
  assert.throws(() => parseArgs(['--db']), /needs a value/);
  assert.equal(seasonCode('2026-12-19T00:00:00Z'), '2627');
  assert.equal(seasonCode('2027-03-01T00:00:00Z'), '2627');
  assert.equal(seasonCode('2027-07-01T00:00:00Z'), '2728');
});

function databaseFile(dir) {
  const file = path.join(dir, 'app.db');
  const db = openDb(file);
  db.exec(`
    INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split');
    INSERT INTO football_teams (id, name) VALUES ('ft_leeds', 'Leeds United'), ('ft_fulham', 'Fulham');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status)
      VALUES ('fm_1', 1000001, '2026-12-26', '2026-12-26T15:00:00.000Z', 'ft_leeds', 'ft_fulham', 'finished');
    INSERT INTO football_match_odds (match_id, source, bookmaker, market, snapshot, line, price_over, price_under, captured_at)
      VALUES ('fm_1', 'sportybet', 'sportybet', 'ou25', 'pre_close', 2.5, 2.1, 1.75, '2026-12-26T12:00:00.000Z'),
             ('fm_1', 'sportybet', 'sportybet', 'ou25', 'close', 2.5, 2.2, 1.7, '2026-12-26T15:30:00.000Z');
  `);
  db.close();
  return file;
}

function sink() {
  let text = '';
  return {write: chunk => { text += chunk; }, get text() { return text; }};
}

test('reads the database without changing it and writes a new report', async () => {
  const dir = tempDir();
  const dbFile = databaseFile(dir);
  const files = path.join(dir, 'files');
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, 'E0.csv'), `${HEADER}\nE0,26/12/2026,15:00,Leeds,Fulham,1,1,2.0,2.0,1.8,2.25\n`);
  const before = fs.readFileSync(dbFile);
  const stdout = sink();
  const stderr = sink();
  const reportDir = path.join(dir, 'reports');
  const code = await main(['--db', dbFile, '--dir', files, '--report-dir', reportDir, '--now', '2026-12-30T00:00:00Z'], {stdout, stderr, env: {}});
  assert.equal(code, 0, stderr.text);
  assert.ok(fs.readFileSync(dbFile).equals(before));
  const [reportName] = fs.readdirSync(reportDir);
  const report = JSON.parse(fs.readFileSync(path.join(reportDir, reportName), 'utf8'));
  // The capture after kickoff is ignored; the one before it beats Betfair's even pre-closing price.
  assert.equal(report.primary.bets, 1);
  assert.equal(report.bets[0].capturedAt, '2026-12-26T12:00:00.000Z');
  assert.equal(report.bets[0].won, false);
  assert.match(stdout.text, /status: too-few-bets/);
  const check = new DatabaseSync(dbFile, {readOnly: true});
  assert.equal(sportyBetMatches(check)[0].captures.length, 1);
  check.close();
});

test('downloads each division into a new folder and stops when a file lacks the Betfair columns', async () => {
  const dir = tempDir();
  const dbFile = databaseFile(dir);
  const good = `${HEADER}\nE0,26/12/2026,15:00,Leeds,Fulham,1,1,2.0,2.0,1.8,2.25\n`;
  const requested = [];
  const fetchImpl = async url => {
    requested.push(url);
    return {ok: true, status: 200, text: async () => good};
  };
  const downloadDir = path.join(dir, 'downloads');
  const code = await main(['--db', dbFile, '--download-dir', downloadDir, '--report-dir', path.join(dir, 'reports'),
    '--now', '2026-12-30T00:00:00Z'], {stdout: sink(), stderr: sink(), env: {}, fetchImpl});
  assert.equal(code, 0);
  assert.ok(requested.every(url => url.startsWith('https://football-data.co.uk/mmz4281/2627/')));
  const [folder] = fs.readdirSync(downloadDir);
  assert.ok(fs.readdirSync(path.join(downloadDir, folder)).includes('E0.csv'));

  const stderr = sink();
  const broken = async () => ({ok: true, status: 200, text: async () => 'Div,Date,HomeTeam,AwayTeam\n'});
  const failed = await main(['--db', dbFile, '--download-dir', downloadDir, '--report-dir', path.join(dir, 'reports-2'),
    '--now', '2026-12-31T00:00:00Z'], {stdout: sink(), stderr, env: {}, fetchImpl: broken});
  assert.equal(failed, 1);
  assert.match(stderr.text, /missing columns/);

  const offline = sink();
  const refused = async () => { throw new TypeError('fetch failed', {cause: new Error('redirect mode is set to error')}); };
  const down = await main(['--db', dbFile, '--download-dir', downloadDir, '--report-dir', path.join(dir, 'reports-3'),
    '--now', '2027-01-01T00:00:00Z'], {stdout: sink(), stderr: offline, env: {}, fetchImpl: refused});
  assert.equal(down, 1);
  assert.match(offline.text, /E0\.csv could not be fetched: redirect mode is set to error/);
  assert.equal(fs.existsSync(path.join(dir, 'reports-2')), false);
});
