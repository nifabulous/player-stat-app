'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {bridgeFootballIdentities, buildEvidenceIndex, buildPlayerNameIndex, candidateRowsForName} = require('../server/football-identity-bridge');

function seedDb() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2025/26', 'split')").run();
  db.prepare("INSERT INTO football_teams (id, name, country) VALUES ('ft_a', 'Arsenal', 'England'), ('ft_b', 'Chelsea', 'England')").run();
  db.prepare("INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status) VALUES ('fm_1', 1000001, '2026-01-10', 'ft_a', 'ft_b', 'finished')").run();
  return db;
}

function addPlayer(db, id, name, birthDate, source, sourceId) {
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)').run(id, name, birthDate);
  db.prepare(`INSERT INTO football_source_ids (source, kind, source_id, entity_id, confidence, source_name, linked_at)
    VALUES (?, 'player', ?, ?, 'exact', ?, '2026-11-28T12:00:00.000Z')`).run(source, sourceId, id, name);
}

function addLine(db, source, sourcePlayerId, playerId, matchId, minutes, goals, assists, yellow = 0, red = 0) {
  db.prepare(`INSERT INTO football_player_lines
    (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, goals, assists, yellow_cards, red_cards)
    VALUES (?, ?, ?, ?, ?, 'ft_a', 'FW', ?, ?, ?, ?, ?)`)
    .run(matchId, source, sourcePlayerId, playerId, `${source}-team`, minutes, goals, assists, yellow, red);
}

test('identity bridge reports and optionally applies a birth-date match with shared-team evidence', () => {
  const db = seedDb();
  try {
    addPlayer(db, 'fp_fb', 'Bukayo Saka', '2001-09-05', 'fbref', 'fb-saka');
    addPlayer(db, 'fp_tm', 'Saka Bukayo', '2001-09-05', 'transfermarkt', 'tm-saka');
    addLine(db, 'fbref', 'fb-saka', 'fp_fb', 'fm_1', 90, 1, 0);
    addLine(db, 'transfermarkt', 'tm-saka', 'fp_tm', 'fm_1', 90, 1, 0);
    const report = bridgeFootballIdentities(db, {apply: false, now: '2026-11-28T12:00:00.000Z'});
    assert.equal(report.applied, 0);
    assert.equal(report.candidates[0].confidence, 'birth_date');
    const applied = bridgeFootballIdentities(db, {apply: true, now: '2026-11-28T12:00:00.000Z'});
    assert.equal(applied.applied, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_players').get().n, 1);
    assert.equal(db.prepare("SELECT entity_id AS id FROM football_source_ids WHERE source = 'transfermarkt' AND source_id = 'tm-saka'").get().id, 'fp_fb');
  } finally {
    db.close();
  }
});

test('identity evidence is indexed once instead of querying once per player pair', () => {
  const db = seedDb();
  try {
    addPlayer(db, 'fp_fb', 'Bukayo Saka', '2001-09-05', 'fbref', 'fb-saka');
    addLine(db, 'fbref', 'fb-saka', 'fp_fb', 'fm_1', 90, 1, 0);
    const index = buildEvidenceIndex(db);
    assert.equal(index.get('fbref|fp_fb').length, 1);
    assert.equal(index.get('fbref|fp_fb')[0].matchId, 'fm_1');
  } finally {
    db.close();
  }
});

test('identity candidates use significant-name token buckets', () => {
  const index = buildPlayerNameIndex([
    {playerId: 'p1', displayName: 'Bukayo Saka'},
    {playerId: 'p2', displayName: 'Martin Odegaard'},
  ]);
  assert.deepEqual(candidateRowsForName(index, 'Saka Bukayo').map(row => row.playerId), ['p1']);
});

test('anchored bridge needs two matching shared matches and keeps ambiguous candidates in review', () => {
  const db = seedDb();
  try {
    db.prepare("INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status) VALUES ('fm_2', 1000001, '2026-01-17', 'ft_a', 'ft_b', 'finished')").run();
    addPlayer(db, 'fp_fs', 'Martin Odegaard', null, 'flashscore', 'fs-odegaard');
    addPlayer(db, 'fp_tm', 'Odegaard Martin', null, 'transfermarkt', 'tm-odegaard');
    addLine(db, 'flashscore', 'fs-odegaard', 'fp_fs', 'fm_1', 88, 0, 1);
    addLine(db, 'flashscore', 'fs-odegaard', 'fp_fs', 'fm_2', 90, 0, 0);
    addLine(db, 'transfermarkt', 'tm-odegaard', 'fp_tm', 'fm_1', 88, 0, 1);
    addLine(db, 'transfermarkt', 'tm-odegaard', 'fp_tm', 'fm_2', 90, 0, 0);
    const report = bridgeFootballIdentities(db, {apply: false});
    assert.equal(report.candidates.find(item => item.fromId === 'fp_fs').confidence, 'anchored');
    assert.equal(report.candidates.find(item => item.fromId === 'fp_fs').evidenceMatches, 2);
  } finally {
    db.close();
  }
});

test('identity review can be written to an explicit path', () => {
  const db = seedDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-identity-'));
  try {
    const reviewPath = path.join(dir, 'review.json');
    const report = bridgeFootballIdentities(db, {reviewPath});
    assert.equal(report.reviewPath, reviewPath);
    assert.deepEqual(JSON.parse(fs.readFileSync(reviewPath, 'utf8')).candidates, []);
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
