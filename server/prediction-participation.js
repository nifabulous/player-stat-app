'use strict';

const {resolveBasketballCompetition} = require('./basketball/competitions');

const RECOMMENDATION_MIN_PLAY_PROBABILITY = 0.85;

function recentParticipation(db, {playerId, teamId, season, league = 'NBA', before, limit = 5}) {
  const safeLimit = Math.max(1, Math.min(10, Number(limit) || 5));
  const competition = resolveBasketballCompetition(league);
  return db.prepare(`SELECT l.game_id AS gameId, g.scheduled_at AS scheduledAt,
      l.played, l.minutes, l.availability_status AS availabilityStatus, l.not_played_reason AS notPlayedReason
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    WHERE l.player_id = ? AND l.team_id = ? AND g.sport = 'basketball' AND g.league = ?
      AND g.season = ? AND g.status = 'final' AND g.scheduled_at < ? AND g.updated_at <= ? AND l.updated_at <= ?
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT ?`).all(playerId, teamId, competition.league, season, before, before, before, safeLimit);
}

function zeroHeavyRecentLog(rows, {minimumNonPlayed = 2} = {}) {
  const recent = Array.isArray(rows) ? rows.slice(0, 5) : [];
  const nonPlayed = recent.filter(row => Number(row?.played) === 0
    || String(row?.availabilityStatus || '').toLowerCase() === 'did-not-play'
    || Number(row?.minutes) === 0).length;
  return {sampleSize: recent.length, nonPlayed, zeroHeavy: nonPlayed >= Math.max(1, Number(minimumNonPlayed) || 2)};
}

function recommendationGuard({availability, playProbability, marketCoverage = null, participationQuality = null}) {
  const status = availability?.effectiveStatus || availability?.status || 'unknown';
  const rawStatus = availability?.status || 'unknown';
  const probability = Number.isFinite(Number(playProbability)) ? Number(playProbability) : null;
  if (status === 'out' || probability === 0) return {allowed: false, reason: 'explicit-out', playProbability: probability, minimumPlayProbability: RECOMMENDATION_MIN_PLAY_PROBABILITY};
  if (rawStatus === 'out' && status === 'unknown') return {allowed: false, reason: 'stale-out-evidence', playProbability: probability, minimumPlayProbability: RECOMMENDATION_MIN_PLAY_PROBABILITY};
  if (status === 'questionable' || status === 'doubtful' || (probability !== null && probability < RECOMMENDATION_MIN_PLAY_PROBABILITY)) {
    return {allowed: false, reason: 'low-play-probability', playProbability: probability, minimumPlayProbability: RECOMMENDATION_MIN_PLAY_PROBABILITY};
  }
  if (participationQuality?.zeroHeavy) return {allowed: false, reason: 'zero-heavy-recent-log', playProbability: probability, minimumPlayProbability: RECOMMENDATION_MIN_PLAY_PROBABILITY};
  if (marketCoverage && marketCoverage.status !== 'available') return {allowed: false, reason: 'market-unavailable', playProbability: probability, minimumPlayProbability: RECOMMENDATION_MIN_PLAY_PROBABILITY};
  return {allowed: true, reason: null, playProbability: probability, minimumPlayProbability: RECOMMENDATION_MIN_PLAY_PROBABILITY};
}

module.exports = {RECOMMENDATION_MIN_PLAY_PROBABILITY, recentParticipation, zeroHeavyRecentLog, recommendationGuard};
