'use strict';

const {finite, text, timestamp, object} = require('./validation');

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
    homeScore: finite(value.homeScore, 'fixture.homeScore', {min: 0}), awayScore: finite(value.awayScore, 'fixture.awayScore', {min: 0}),
  };
  if (fixture.homeTeamId === fixture.awayTeamId) throw new Error('fixture teams must differ');
  if ((fixture.homeScore !== null && !Number.isInteger(fixture.homeScore)) || (fixture.awayScore !== null && !Number.isInteger(fixture.awayScore))) throw new Error('fixture scores must be integers');
  if (!['live', 'final'].includes(status) && (fixture.homeScore !== null || fixture.awayScore !== null)) throw new Error(`${status} fixture cannot carry scores`);
  if (status === 'final' && (fixture.homeScore === null || fixture.awayScore === null)) throw new Error('final fixture requires scores');
  return fixture;
}

module.exports = {normalizeFixture, FIXTURE_STATUSES: Object.freeze([...STATUSES])};
