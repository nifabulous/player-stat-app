'use strict';

const {text, timestamp, object} = require('./validation');

const STATUSES = new Set(['scheduled', 'live', 'final', 'postponed', 'cancelled']);

function normalizeFixture(input) {
  const value = object(input, 'fixture');
  const sport = text(value.sport, 'fixture.sport');
  if (!['football', 'basketball'].includes(sport)) throw new Error('fixture.sport is invalid');
  const status = text(value.status, 'fixture.status');
  if (!STATUSES.has(status)) throw new Error('fixture.status is invalid');
  const scheduledAt = timestamp(value.scheduledAt, 'fixture.scheduledAt');
  const fixture = {
    id: text(value.id, 'fixture.id'), sport, competition: text(value.competition, 'fixture.competition'),
    season: text(value.season, 'fixture.season'), scheduledAt, status,
    homeTeamId: text(value.homeTeamId, 'fixture.homeTeamId'), awayTeamId: text(value.awayTeamId, 'fixture.awayTeamId'),
    homeScore: value.homeScore ?? null, awayScore: value.awayScore ?? null,
  };
  if (fixture.homeTeamId === fixture.awayTeamId) throw new Error('fixture teams must differ');
  return fixture;
}

module.exports = {normalizeFixture, STATUSES};
