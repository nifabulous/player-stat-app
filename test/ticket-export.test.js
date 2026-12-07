'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {buildTicketExport, sportyBetEventUrl} = require('../server/ticket-export');

test('exports exact SportyBet metadata and a direct event URL', () => {
  const result = buildTicketExport([{
    id: 'leg-a', provider: 'sportybet', eventId: 'sr:match:123',
    homeTeam: 'AZ Alkmaar', awayTeam: 'PSV Eindhoven',
    market: 'btts', marketLabel: 'GG/NG', selection: 'yes', selectionLabel: 'Yes',
    odds: 1.38, capturedAt: '2026-12-05T12:00:00.000Z', stale: false,
  }], {generatedAt: '2026-12-05T12:01:00.000Z'});
  assert.deepEqual(result.eligible[0], {
    id: 'leg-a', provider: 'sportybet', eventId: 'sr:match:123',
    eventUrl: sportyBetEventUrl('sr:match:123', 'AZ Alkmaar', 'PSV Eindhoven'),
    fixture: 'AZ Alkmaar v PSV Eindhoven', market: 'btts', marketLabel: 'GG/NG',
    selection: 'yes', selectionLabel: 'Yes', line: null, odds: 1.38,
    capturedAt: '2026-12-05T12:00:00.000Z',
  });
  assert.equal(result.researchOnly, true);
  assert.equal(result.generatedAt, '2026-12-05T12:01:00.000Z');
});

test('rejects Manchester United, stale, suspended, missing-event, and ambiguous legs', () => {
  const result = buildTicketExport([
    {id: 'united', eventId: 'u', homeTeam: 'Manchester United', awayTeam: 'Everton', marketLabel: '1X2', selectionLabel: 'Home', odds: 1.4},
    {id: 'stale', eventId: 's', homeTeam: 'A', awayTeam: 'B', marketLabel: 'GG/NG', selectionLabel: 'Yes', odds: 1.4, stale: true},
    {id: 'suspended', eventId: 'x', homeTeam: 'A', awayTeam: 'B', marketLabel: 'GG/NG', selectionLabel: 'Yes', odds: 1.4, suspended: true},
    {id: 'no-event', homeTeam: 'A', awayTeam: 'B', marketLabel: 'GG/NG', selectionLabel: 'Yes', odds: 1.4},
    {id: 'ambiguous', eventId: 'a', homeTeam: 'A', awayTeam: 'B', selectionLabel: 'Yes', odds: 1.4},
  ]);
  assert.deepEqual(result.eligible, []);
  assert.deepEqual(Object.fromEntries(result.rejected.map(row => [row.id, row.reasons])), {
    ambiguous: ['missing-market-label'],
    'no-event': ['missing-event-id'],
    stale: ['stale-market'],
    suspended: ['suspended-market'],
    united: ['excluded-team:manchester-united'],
  });
});

test('orders exported legs deterministically and groups by requested ticket', () => {
  const result = buildTicketExport([
    {id: 'b', eventId: 'b', homeTeam: 'B', awayTeam: 'C', marketLabel: '1X2', selectionLabel: 'Away', odds: 1.5, group: 'T100'},
    {id: 'a', eventId: 'a', homeTeam: 'A', awayTeam: 'D', marketLabel: '1X2', selectionLabel: 'Home', odds: 1.4, group: 'T100'},
  ], {generatedAt: '2026-12-05T12:01:00.000Z'});
  assert.deepEqual(result.groups.map(group => [group.name, group.legs.map(leg => leg.id)]), [['T100', ['a', 'b']]]);
});
