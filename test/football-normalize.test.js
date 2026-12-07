'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeText, sharesSignificantToken, sameTokenSet, teamKey, competitionId, normalizeSeason,
  birthDateFromAge, ageDaysFromAge, fbrefPlayerKey, shiftDate,
} = require('../server/football-normalize');

test('normalizeText strips accents, case and punctuation', () => {
  assert.equal(normalizeText('Atlético  Madrid'), 'atletico madrid');
  assert.equal(normalizeText("N'Golo Kanté"), 'n golo kante');
  assert.equal(normalizeText(null), '');
});

test('name tokens ignore order and never match on a stop token alone', () => {
  assert.equal(sharesSignificantToken('Abraham Tammy', 'Tammy Abraham'), true);
  assert.equal(sameTokenSet('Abraham Tammy', 'Tammy Abraham'), true);
  assert.equal(sharesSignificantToken('Kevin De Bruyne', 'Frenkie de Jong'), false);
  assert.equal(sharesSignificantToken('Virgil van Dijk', 'Donny van de Beek'), false);
  assert.equal(sameTokenSet('de', 'de'), false);
});

test('teamKey removes club noise but keeps words that separate clubs', () => {
  assert.equal(teamKey('AC Milan'), teamKey('Milan'));
  assert.equal(teamKey('Manchester Utd'), teamKey('Manchester United'));
  assert.equal(teamKey('Brentford FC'), 'brentford');
  assert.notEqual(teamKey('Manchester City'), teamKey('Manchester United'));
});

test('competition names resolve through the alias map and unknown names fail', () => {
  assert.equal(competitionId('1. Bundesliga'), 'bundesliga');
  assert.equal(competitionId('Major League Soccer (MLS)'), 'mls');
  assert.equal(competitionId('premier league'), 'premier-league');
  assert.throws(() => competitionId('Isthmian League'), /unknown football competition "Isthmian League"/);
});

test('season labels normalize per source convention', () => {
  const cases = [
    [{source: 'fbref', competitionId: 'premier-league', label: '2024'}, {label: '2023/24', format: 'split'}],
    [{source: 'fbref', competitionId: 'premier-league', label: '2023-2024'}, {label: '2023/24', format: 'split'}],
    [{source: 'statsbomb', competitionId: 'la-liga', label: '2019/2020'}, {label: '2019/20', format: 'split'}],
    [{source: 'statsbomb', competitionId: 'fifa-world-cup', label: '2018'}, {label: '2018', format: 'calendar'}],
    [{source: 'flashscore', competitionId: 'premier-league', label: '2026/27'}, {label: '2026/27', format: 'split'}],
    [{source: 'flashscore', competitionId: 'mls', label: '2026'}, {label: '2026', format: 'calendar'}],
    [{source: 'flashscore', competitionId: 'j1-league', label: '2025'}, {label: '2025', format: 'calendar'}],
    [{source: 'flashscore', competitionId: 'j1-league', label: '2026'}, {label: '2026/27', format: 'split'}],
    [{source: 'flashscore', competitionId: 'uefa-champions-league', label: '1999/00'}, {label: '1999/00', format: 'split'}],
  ];
  for (const [input, expected] of cases) assert.deepEqual(normalizeSeason(input), expected, JSON.stringify(input));
  assert.throws(() => normalizeSeason({source: 'flashscore', competitionId: 'premier-league', label: '2026/28'}), /consecutive years/);
  assert.throws(() => normalizeSeason({source: 'flashscore', competitionId: 'premier-league', label: 'Apertura'}), /unrecognized season label/);
});

test('FBref years-days ages give an exact birth date that stays the same all season', () => {
  assert.equal(birthDateFromAge('19-014', '2020-09-19'), '2001-09-05');
  assert.equal(birthDateFromAge('19-057', '2020-11-01'), '2001-09-05');
  assert.equal(birthDateFromAge('0-365', '2001-02-28'), '2000-02-29');
  assert.equal(birthDateFromAge('20-001', '2020-03-01'), '2000-02-29');
  assert.equal(birthDateFromAge('', '2020-09-19'), null);
  assert.equal(birthDateFromAge('19', '2020-09-19'), null);
  assert.equal(ageDaysFromAge('19-014'), 6954);
});

test('FBref player keys use birth date, and fall back to team and season without an age', () => {
  assert.equal(fbrefPlayerKey({name: 'Nacho', birthDate: '1990-01-18'}), 'nacho|1990-01-18');
  assert.notEqual(fbrefPlayerKey({name: 'Nacho', birthDate: '1990-01-18'}), fbrefPlayerKey({name: 'Nacho', birthDate: '1986-05-18'}));
  assert.equal(fbrefPlayerKey({name: 'Nacho', birthDate: null, fbrefTeamId: '53a2f082', seasonLabel: '2020/21'}), 'nacho|53a2f082|2020/21');
});

test('shiftDate moves across month and year ends', () => {
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDate('2026-03-01', -1), '2026-02-28');
  assert.throws(() => shiftDate('2026-03-01T00:00:00Z', 1), /expected YYYY-MM-DD/);
});
