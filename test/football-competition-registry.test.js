'use strict';

// F02: all 49 P1 football targets are registered, the new Flashscore configs are opt-in, and importers that resolve
// names through the registry keep their previous scope.

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {P1_FOOTBALL_TARGETS} = require('../server/football/competition-targets');
const {
  COMPETITIONS, ESTABLISHED_COMPETITION_IDS, competitionId, normalizeSeason, normalizeText,
} = require('../server/football-normalize');
const {ensureCompetition} = require('../server/football-entities');
const flashscore = require('../server/providers/flashscore-football');
const refresh = require('../server/refresh-flashscore-football');
const importer = require('../server/import-flashscore-football');

// The competitions the scheduled Flashscore refresh and import covered before the F02 configs were added.
const PREVIOUS_DEFAULTS = [
  'champions-league', 'europa-league', 'conference-league', 'nations-league', 'premier-league', 'la-liga', 'serie-a',
  'bundesliga', 'ligue-1', 'brasileirao', 'eredivisie', 'primeira-liga', 'argentina-liga-profesional', 'belgian-pro-league',
  'turkish-super-lig', 'saudi-pro-league', 'mls', 'liga-mx', 'j1-league', 'k-league-1', 'chinese-super-league',
  'scottish-premiership', 'austrian-bundesliga', 'swiss-super-league',
];

test('every target name and alias resolves to exactly one registered competition', () => {
  for (const target of P1_FOOTBALL_TARGETS) {
    const ids = new Set([target.name, ...target.aliases].map(name => competitionId(name)));
    assert.equal(ids.size, 1, `${target.key} resolves to ${[...ids].join(', ')}`);
  }
});

test('registered competition names and aliases are unique across the registry', () => {
  const seen = new Map();
  for (const [id, meta] of Object.entries(COMPETITIONS)) {
    for (const name of [meta.name, ...meta.aliases]) {
      const key = normalizeText(name);
      assert.ok(!seen.has(key) || seen.get(key) === id, `"${name}" is claimed by ${seen.get(key)} and ${id}`);
      seen.set(key, id);
    }
  }
});

test('registered competitions fit the schema and can be stored with a valid season', () => {
  const db = openDb(':memory:');
  for (const [id, meta] of Object.entries(COMPETITIONS)) {
    assert.ok(['league', 'cup', 'international'].includes(meta.kind), id);
    assert.ok(['split', 'calendar'].includes(meta.format), id);
    assert.equal(ensureCompetition(db, meta.name).id, id);
  }
  db.close();
});

test('the new Flashscore configs are opt-in unless they have had a reviewed live import', () => {
  // Competitions that have been imported live and reviewed, and so are scheduled. Add a key here only with that review.
  const scheduled = ['efl-championship', '2-bundesliga', 'serie-b', 'la-liga-2', 'ligue-2', 'danish-superliga', 'greek-super-league', 'norwegian-eliteserien', 'allsvenskan', 'polish-ekstraklasa',
      'fa-cup', 'efl-cup', 'copa-del-rey', 'coppa-italia', 'dfb-pokal', 'coupe-de-france', 'copa-libertadores', 'copa-sudamericana',
      'afc-champions-league-elite', 'caf-champions-league', 'uefa-euro', 'africa-cup-of-nations'];
  assert.deepEqual([...flashscore.SCHEDULED_OPT_IN_KEYS], scheduled);
  const defaults = [...PREVIOUS_DEFAULTS, ...scheduled];
  assert.deepEqual([...flashscore.DEFAULT_COMPETITION_KEYS], defaults);
  assert.deepEqual(refresh.DEFAULT_COMPETITIONS, defaults);
  assert.deepEqual(importer.DEFAULT_COMPETITIONS, defaults);
  assert.equal(flashscore.OPT_IN_COMPETITIONS.length, 38);
  for (const config of flashscore.OPT_IN_COMPETITIONS) {
    assert.ok(flashscore.COMPETITIONS[config.key], config.key);
    assert.ok(!PREVIOUS_DEFAULTS.includes(config.key), config.key);
  }
  for (const key of scheduled) assert.ok(flashscore.OPT_IN_COMPETITIONS.some(config => config.key === key), key);
  assert.equal(new Set(Object.keys(flashscore.COMPETITIONS)).size, PREVIOUS_DEFAULTS.length + 38);
  // The rest stay selectable by name only.
  const unscheduled = flashscore.OPT_IN_COMPETITIONS.filter(config => !scheduled.includes(config.key));
  assert.equal(unscheduled.length, 38 - scheduled.length);
  assert.doesNotThrow(() => refresh.parseArgs(['--competition', unscheduled[0].key]));
});

test('each Flashscore config names a registered competition and a season it can import', () => {
  for (const config of Object.values(flashscore.COMPETITIONS)) {
    const id = competitionId(config.label);
    assert.ok(COMPETITIONS[id], config.key);
    assert.doesNotThrow(() => normalizeSeason({source: 'flashscore', competitionId: id, label: config.season}), config.key);
    assert.match(config.path, /^\/football\/[a-z0-9-]+\/[a-z0-9-]+\/results\/$/, config.key);
    assert.match(String(config.tournamentId), /^[A-Za-z0-9]{8}$/, config.key);
    assert.ok(Number.isInteger(config.countryId), config.key);
  }
});

test('a season-labelled import and the config agree on calendar versus split seasons', () => {
  for (const config of flashscore.OPT_IN_COMPETITIONS) {
    const meta = COMPETITIONS[competitionId(config.label)];
    const split = /^\d{4}\/\d{2}$/.test(config.season);
    assert.equal(split, meta.format === 'split', `${config.key}: season ${config.season} vs format ${meta.format}`);
  }
});

test('competitions registered from the targets are not established, so name-based importers keep their scope', () => {
  assert.equal(ESTABLISHED_COMPETITION_IDS.has('premier-league'), true);
  assert.equal(ESTABLISHED_COMPETITION_IDS.has('fa-cup'), false);
  assert.equal(ESTABLISHED_COMPETITION_IDS.has('efl-championship'), false);
  assert.equal(Object.keys(COMPETITIONS).length, 62);
});
