'use strict';

const {listPredictionStreaks, STREAK_METRICS, STREAK_MODES, STREAK_BASES} = require('./prediction-streaks');
const {DEFAULT_TIME_ZONE, utcBoundsForLocalDate} = require('./prediction-schedule');

const SHORT_READ_CACHE = 'private, max-age=30, stale-while-revalidate=60';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9._~-]+$/.test(value);

function handlePredictionStreaksRequest(db, url, {readSport, readSportMeta, memoByDbVersion, send}) {
  const sport = url.searchParams.get('sport') || 'basketball';
  if (sport !== 'basketball') return send(400, {error: 'predictions currently support basketball only'});
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
  const season = seasonText || (readSportMeta ? readSportMeta(db, sport).season : readSport(db, sport).meta.season) || '2026/27';
  const date = url.searchParams.get('date');
  if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00.000Z`)))) {
    return send(400, {error: 'date must be YYYY-MM-DD'});
  }
  if (date !== null) {
    try { utcBoundsForLocalDate(date, DEFAULT_TIME_ZONE); } catch { return send(400, {error: 'date must be YYYY-MM-DD'}); }
  }
  const scope = url.searchParams.get('scope') || 'player';
  if (!['player', 'team'].includes(scope)) return send(400, {error: 'scope must be player or team'});
  const metric = url.searchParams.get('metric') || 'points';
  if (!STREAK_METRICS[metric]) return send(400, {error: 'metric is invalid'});
  const mode = url.searchParams.get('mode') || 'strong';
  if (!STREAK_MODES.includes(mode)) return send(400, {error: 'mode is invalid'});
  const basis = url.searchParams.get('basis') || 'canonical';
  if (!STREAK_BASES.includes(basis)) return send(400, {error: 'basis must be canonical or relative'});
  const limitText = url.searchParams.get('limit') || '200';
  if (!/^\d+$/.test(limitText)) return send(400, {error: 'limit must be an integer'});
  const limit = Number(limitText);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) return send(400, {error: 'limit must be between 1 and 500'});
  const playerId = url.searchParams.get('playerId');
  const teamId = url.searchParams.get('teamId');
  if (playerId !== null && !validId(playerId)) return send(400, {error: 'player id is invalid'});
  if (teamId !== null && !validId(teamId)) return send(400, {error: 'team id is invalid'});
  try {
    const marketFreshness = date
      ? db.prepare(`SELECT MAX(ml.captured_at) AS capturedAt
          FROM market_lines ml JOIN games g ON g.id = ml.game_id
          WHERE ml.provider = 'stake-sportsbook' AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
            AND g.scheduled_at >= ? AND g.scheduled_at < ?`).get(
        season,
        utcBoundsForLocalDate(date, DEFAULT_TIME_ZONE).start,
        utcBoundsForLocalDate(date, DEFAULT_TIME_ZONE).end,
      )?.capturedAt || null
      : null;
    const key = `streaks|${JSON.stringify([sport, season, date, scope, metric, mode, basis, playerId, teamId, limit, marketFreshness])}`;
    const payload = memoByDbVersion(db, key, () => listPredictionStreaks(db, {
      sport, league: 'NBA', season, date, scope, metric, mode, basis, playerId, teamId, limit,
    }));
    return send(200, payload, 'application/json; charset=utf-8', {cacheControl: SHORT_READ_CACHE});
  } catch (error) {
    return send(400, {error: error.message});
  }
}

module.exports = {handlePredictionStreaksRequest};
