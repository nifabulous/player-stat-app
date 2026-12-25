'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {resolveBasketballClubAndTeam} = require('../server/basketball/identity');

test('reuses a canonical basketball team when a result provider adds sponsor tokens', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('canonical-besiktas', 'basketball', 'EuroLeague', 'Besiktas JK', 1)").run();
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-euroleague-team-besiktas',
    season: '2026/27',
    league: 'EuroLeague',
    name: 'Besiktas Fuzul Istanbul',
  });
  assert.equal(resolved.teamId, 'canonical-besiktas');
  assert.equal(resolved.resolution, 'name-team');
  db.close();
});

test('does not bind a short city label to a longer canonical club', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('royal-fighters', 'basketball', 'Chinese Basketball Association', 'Beijing Royal Fighters', 1)").run();
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-chinese-cba-team-beijing',
    season: '2026/27',
    league: 'Chinese Basketball Association',
    name: 'Beijing',
    observedTeamNames: ['Beijing Royal Fighters', 'Beijing'],
  });
  assert.notEqual(resolved.teamId, 'royal-fighters');
  assert.equal(resolved.created, true);
  db.close();
});

test('keeps a unique short team alias when no sibling is observed', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('unique-beijing', 'basketball', 'Chinese Basketball Association', 'Beijing Royal Fighters', 1)").run();
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-chinese-cba-team-beijing-unique',
    season: '2026/27',
    league: 'Chinese Basketball Association',
    name: 'Beijing',
    observedTeamNames: ['Beijing'],
  });
  assert.equal(resolved.teamId, 'unique-beijing');
  assert.equal(resolved.created, false);
  db.close();
});

test('does not collapse a longer team into an observed short-name sibling', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('arizona', 'basketball', 'NCAA Division I Men''s Basketball', 'Arizona', 1)`).run();
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-ncaa-team-northern-arizona',
    season: '2026/27',
    league: "NCAA Division I Men's Basketball",
    name: 'Northern Arizona',
    observedTeamNames: ['Arizona', 'Northern Arizona'],
  });
  assert.notEqual(resolved.teamId, 'arizona');
  assert.equal(resolved.created, true);
  db.close();
});

test('keeps an NCAA name with an extra word apart from both canonical siblings', () => {
  const db = openDb(':memory:');
  const insert = db.prepare('INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, ?, ?, ?, 1)');
  insert.run('arizona-short', 'basketball', "NCAA Division I Men's Basketball", 'Arizona');
  insert.run('arizona-northern', 'basketball', "NCAA Division I Men's Basketball", 'Northern Arizona');
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-ncaa-team-northern-arizona-fuzzy',
    season: '2026/27',
    league: "NCAA Division I Men's Basketball",
    name: 'Northern Arizona Lumberjacks',
    observedTeamNames: ['Arizona', 'Northern Arizona', 'Northern Arizona Lumberjacks'],
  });
  assert.notEqual(resolved.teamId, 'arizona-northern');
  assert.notEqual(resolved.teamId, 'arizona-short');
  assert.equal(resolved.created, true);
  db.close();
});

test('rejects only the observed long sibling when multiple canonical teams share a city', () => {
  const db = openDb(':memory:');
  const insert = db.prepare('INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, ?, ?, ?, 1)');
  insert.run('beijing-royal', 'basketball', 'Chinese Basketball Association', 'Beijing Royal Fighters');
  insert.run('beijing-ducks', 'basketball', 'Chinese Basketball Association', 'Beijing Ducks');
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-cba-team-beijing-ducks',
    season: '2026/27',
    league: 'Chinese Basketball Association',
    name: 'Beijing Ducks',
    observedTeamNames: ['Beijing', 'Beijing Royal Fighters', 'Beijing Ducks'],
  });
  assert.equal(resolved.teamId, 'beijing-ducks');
  assert.equal(resolved.created, false);
  db.close();
});

test('does not bind a short city label when another canonical sibling is unobserved', () => {
  const db = openDb(':memory:');
  const insert = db.prepare('INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, ?, ?, ?, 1)');
  insert.run('beijing-royal', 'basketball', 'Chinese Basketball Association', 'Beijing Royal Fighters');
  insert.run('beijing-ducks', 'basketball', 'Chinese Basketball Association', 'Beijing Ducks');
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-cba-team-beijing-short',
    season: '2026/27',
    league: 'Chinese Basketball Association',
    name: 'Beijing',
    observedTeamNames: ['Beijing Ducks'],
  });
  assert.equal(resolved.created, true);
  assert.notEqual(resolved.teamId, 'beijing-royal');
  assert.notEqual(resolved.teamId, 'beijing-ducks');
  db.close();
});

test('keeps an exact short label when the provider observes it beside a longer sibling', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('beijing', 'basketball', 'Chinese Basketball Association', 'Beijing', 1)").run();
  const resolved = resolveBasketballClubAndTeam(db, {
    provider: 'flashscore-web',
    providerTeamId: 'flashscore-basketball-cba-team-beijing-exact',
    season: '2026/27',
    league: 'Chinese Basketball Association',
    name: 'Beijing',
    observedTeamNames: ['Beijing', 'Beijing Royal Fighters'],
  });
  assert.equal(resolved.teamId, 'beijing');
  assert.equal(resolved.created, false);
  db.close();
});
