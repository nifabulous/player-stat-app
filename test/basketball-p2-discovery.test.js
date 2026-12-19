'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  discoverP2BasketballCompetitions,
  probeBasketballCompetitionCapabilities,
} = require('../server/providers/basketball/discovery');

test('P2 basketball discovery deduplicates P1 aliases, preserves unicode names, and probes real capabilities', () => {
  const batches = [
    // P1 alias ("acb" -> Spanish Liga ACB) must NOT be discovered as P2
    {
      league: 'ACB',
      provider: 'flashscore-web',
      games: [{homeScore: 80, awayScore: 75, playerLines: [{points: 18, minutes: 28}]}],
    },
    // Genuine P2 competition with verified box scores but unverified rules
    {
      league: 'Lithuanian LKL',
      country: 'Lithuania',
      provider: 'flashscore-web',
      games: [{homeScore: 85, awayScore: 78, playerLines: [{points: 20, minutes: 30}]}],
    },
    // Non-Latin competition name must still be discovered
    {
      league: 'Ελληνική Α2',
      country: 'Greece',
      provider: 'flashscore-web',
      games: [{homeScore: 74, awayScore: 70, playerLines: [{points: 16, minutes: 26}]}],
    },
    // Genuine P2 competition with fixtures only (no player box scores yet)
    {
      league: 'British SLB',
      country: 'United Kingdom',
      provider: 'flashscore-web',
      games: [{homeScore: null, awayScore: null, playerLines: []}],
    },
  ];

  const discovered = discoverP2BasketballCompetitions(batches);
  assert.equal(discovered.length, 3);

  const lkl = discovered.find(c => c.league === 'Lithuanian LKL');
  assert.ok(lkl);
  assert.equal(lkl.priority, 'P2');
  assert.equal(lkl.rulesVerified, false);
  assert.equal(lkl.regulationMinutes, null);
  assert.equal(lkl.capabilities.verified, true);
  assert.ok(lkl.capabilities.supported.includes('player-boxscores'));
  assert.ok(lkl.capabilities.unsupported.includes('market-quotes'));
  assert.ok(lkl.capabilities.unsupported.includes('personal-fouls'));

  const greekA2 = discovered.find(c => c.league === 'Ελληνική Α2');
  assert.ok(greekA2);
  assert.equal(greekA2.capabilities.verified, true);

  const slb = discovered.find(c => c.league === 'British SLB');
  assert.ok(slb);
  assert.equal(slb.capabilities.verified, false);
  assert.ok(slb.capabilities.unsupported.includes('player-boxscores'));

  const emptyProbe = probeBasketballCompetitionCapabilities({games: []});
  assert.equal(emptyProbe.verified, false);
  assert.equal(emptyProbe.supported.length, 0);

  // Multiple batches for the same league in either order merge valid rules and preserve provider provenance
  const batchWithoutRules = {league: 'Israeli Winner League', country: 'Israel', provider: 'flashscore-web', games: [{homeScore: 80, awayScore: 76}]};
  const batchWithRules = {league: 'Israeli Winner League', country: 'Israel', provider: 'winner-api', regulationMinutes: 40, periodCount: 4, periodMinutes: 10, foulLimit: 5, games: [{homeScore: 82, awayScore: 79, playerLines: [{points: 15, minutes: 24}]}]};
  const orderA = discoverP2BasketballCompetitions([batchWithoutRules, batchWithRules])[0];
  const orderB = discoverP2BasketballCompetitions([batchWithRules, batchWithoutRules])[0];
  assert.equal(orderA.rulesVerified, true);
  assert.equal(orderB.rulesVerified, true);
  assert.equal(orderA.regulationMinutes, 40);
  assert.equal(orderA.country, 'Israel');
  assert.equal(orderB.country, 'Israel');
  assert.equal(orderA.capabilitiesByProvider['flashscore-web'].supported.includes('player-boxscores'), false);
  assert.equal(orderA.capabilitiesByProvider['winner-api'].supported.includes('player-boxscores'), true);

  // Inconsistent rules (40 != 4 * 12) remain unverified; same league name in different countries stays distinct
  const mixed = discoverP2BasketballCompetitions([
    {league: 'Super League', country: 'Ireland', provider: 'flashscore-web', regulationMinutes: 40, periodCount: 4, periodMinutes: 12, foulLimit: 5, games: [{homeScore: 70, awayScore: 68}]},
    {league: 'Super League', country: 'Georgia', provider: 'flashscore-web', regulationMinutes: 40, periodCount: 4, periodMinutes: 10, foulLimit: 5, games: [{homeScore: 80, awayScore: 75}]},
  ]);
  assert.equal(mixed.length, 2);
  assert.equal(mixed[0].rulesVerified, false);
  assert.equal(mixed[1].rulesVerified, true);

  // Conflicting providerCompetitionIds in same country stay distinct; conflicting valid rules mark unverified
  const sameCountryConflict = discoverP2BasketballCompetitions([
    {league: 'National Cup', country: 'Spain', providerCompetitionId: 'cup-1', provider: 'p1', games: []},
    {league: 'National Cup', country: 'Spain', providerCompetitionId: 'cup-2', provider: 'p2', games: []},
  ]);
  assert.equal(sameCountryConflict.length, 2);

  const ruleConflict = discoverP2BasketballCompetitions([
    {league: 'Conflicted League', provider: 'p1', regulationMinutes: 40, periodCount: 4, periodMinutes: 10, foulLimit: 5, games: []},
    {league: 'Conflicted League', provider: 'p2', regulationMinutes: 48, periodCount: 4, periodMinutes: 12, foulLimit: 6, games: []},
  ]);
  assert.equal(ruleConflict.length, 1);
  assert.equal(ruleConflict[0].rulesVerified, false);
  assert.equal(ruleConflict[0].ruleConflict, true);
  assert.equal(ruleConflict[0].regulationMinutes, null);
  assert.equal(ruleConflict[0].capabilities.requiresPaidKey, null);

  // Mixed-script names in the same country stay distinct; same providerCompetitionId in different countries stays distinct
  const mixedScript = discoverP2BasketballCompetitions([
    {league: 'Ελληνική Α2 League', country: 'Greece', provider: 'p1', games: []},
    {league: 'Ελληνική Β2 League', country: 'Greece', provider: 'p1', games: []},
    {league: 'National Cup', country: 'Spain', providerCompetitionId: '10', provider: 'p1', games: []},
    {league: 'National Cup', country: 'Italy', providerCompetitionId: '10', provider: 'p2', games: []},
  ]);
  assert.equal(mixedScript.length, 4);

  // Season-format merging is order-independent: verified rules beat unverified, conflicting verified -> unknown
  const unverifiedCalendar = {league: 'Order Test League', country: 'Poland', provider: 'p1', seasonFormat: 'calendar', games: []};
  const verifiedSplit = {league: 'Order Test League', country: 'Poland', provider: 'p2', seasonFormat: 'split', regulationMinutes: 40, periodCount: 4, periodMinutes: 10, foulLimit: 5, games: []};
  const fmtA = discoverP2BasketballCompetitions([unverifiedCalendar, verifiedSplit])[0];
  const fmtB = discoverP2BasketballCompetitions([verifiedSplit, unverifiedCalendar])[0];
  assert.equal(fmtA.seasonFormat, 'split');
  assert.equal(fmtB.seasonFormat, 'split');

  const verifiedCalendar = {league: 'Format Conflict League', country: 'Finland', provider: 'p1', seasonFormat: 'calendar', regulationMinutes: 40, periodCount: 4, periodMinutes: 10, foulLimit: 5, games: []};
  const verifiedSplitConflict = {league: 'Format Conflict League', country: 'Finland', provider: 'p2', seasonFormat: 'split', regulationMinutes: 40, periodCount: 4, periodMinutes: 10, foulLimit: 5, games: []};
  assert.equal(discoverP2BasketballCompetitions([verifiedCalendar, verifiedSplitConflict])[0].seasonFormat, 'unknown');
  assert.equal(discoverP2BasketballCompetitions([verifiedSplitConflict, verifiedCalendar])[0].seasonFormat, 'unknown');
});
