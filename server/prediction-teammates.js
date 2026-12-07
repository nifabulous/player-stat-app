'use strict';

// Point-in-time teammate-absence usage and minutes redistribution for NBA players.
// Only uses fresh pre-cutoff `player_availability_evidence` and prior settled
// `player_game_lines` for the same team and season.

const {round, clamp, weightedMean, finite} = require('./prediction-core');

const AVAILABILITY_FRESHNESS_HOURS = 36;
const MIN_OUT_TEAMMATE_MINUTES = 20;
const MIN_TARGET_PLAYER_MINUTES = 12;

function freshOutTeammates(db, {gameId, playerId, teamId, season, cutoffAt}) {
  const cutoffMs = Date.parse(cutoffAt || '');
  if (!Number.isFinite(cutoffMs)) return [];
  const teamPlayers = db.prepare(`SELECT DISTINCT l.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    JOIN canonical_players p ON p.id = l.player_id
    WHERE l.team_id = ? AND l.player_id <> ? AND g.sport = 'basketball' AND g.league = 'NBA'
      AND g.season = ? AND g.status = 'final' AND g.scheduled_at < ?`).all(teamId, playerId, season, cutoffAt);
  if (!teamPlayers.length) return [];

  const latestEv = db.prepare(`SELECT status, observed_at AS observedAt
    FROM player_availability_evidence
    WHERE game_id = ? AND player_id = ? AND observed_at <= ?
    ORDER BY observed_at DESC, id DESC LIMIT 1`);
  const recentMins = db.prepare(`SELECT l.minutes
    FROM player_game_lines l JOIN games g ON g.id = l.game_id
    WHERE l.player_id = ? AND l.team_id = ? AND g.sport = 'basketball' AND g.league = 'NBA'
      AND g.season = ? AND g.status = 'final' AND g.scheduled_at < ? AND COALESCE(l.played, 1) = 1
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT 10`);

  const outList = [];
  for (const mate of teamPlayers) {
    const ev = latestEv.get(gameId, mate.playerId, cutoffAt);
    if (!ev || ev.status !== 'out') continue;
    const obsMs = Date.parse(ev.observedAt || '');
    if (!Number.isFinite(obsMs)) continue;
    const ageHours = Math.max(0, (cutoffMs - obsMs) / 3_600_000);
    if (ageHours >= AVAILABILITY_FRESHNESS_HOURS) continue;
    const mins = recentMins.all(mate.playerId, teamId, season, cutoffAt)
      .map(row => finite(row.minutes))
      .filter(v => v !== null);
    const avgMin = weightedMean(mins);
    if (avgMin !== null && avgMin >= MIN_OUT_TEAMMATE_MINUTES) {
      outList.push({playerId: mate.playerId, playerName: mate.playerName, avgMinutes: round(avgMin, 2)});
    }
  }
  return outList;
}

function empiricalOnOffRatio(db, {playerId, outPlayerIds, teamId, season, cutoffAt}) {
  if (!outPlayerIds.length) return null;
  const playerGames = db.prepare(`SELECT l.game_id AS gameId, l.minutes, l.points
    FROM player_game_lines l JOIN games g ON g.id = l.game_id
    WHERE l.player_id = ? AND l.team_id = ? AND g.sport = 'basketball' AND g.league = 'NBA'
      AND g.season = ? AND g.status = 'final' AND g.scheduled_at < ? AND COALESCE(l.played, 1) = 1 AND l.minutes > 0`).all(playerId, teamId, season, cutoffAt);
  if (playerGames.length < 5) return null;

  const mateGames = new Set(
    db.prepare(`SELECT DISTINCT l.game_id AS gameId
      FROM player_game_lines l JOIN games g ON g.id = l.game_id
      WHERE l.player_id IN (${outPlayerIds.map(() => '?').join(',')}) AND l.team_id = ?
        AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
        AND g.status = 'final' AND g.scheduled_at < ? AND COALESCE(l.played, 1) = 1 AND l.minutes > 0`)
      .all(...outPlayerIds, teamId, season, cutoffAt)
      .map(row => row.gameId),
  );

  const withMates = playerGames.filter(g => mateGames.has(g.gameId));
  const withoutMates = playerGames.filter(g => !mateGames.has(g.gameId));
  if (withMates.length < 3 || withoutMates.length < 2) return null;

  const avg = (arr, fn) => arr.reduce((s, r) => s + fn(r), 0) / arr.length;
  const minWith = avg(withMates, r => Number(r.minutes) || 0);
  const minWithout = avg(withoutMates, r => Number(r.minutes) || 0);
  const ppmWith = avg(withMates, r => (Number(r.points) || 0) / Math.max(1, Number(r.minutes)));
  const ppmWithout = avg(withoutMates, r => (Number(r.points) || 0) / Math.max(1, Number(r.minutes)));

  const weight = withoutMates.length / (withoutMates.length + 4);
  return {
    absentGames: withoutMates.length,
    presentGames: withMates.length,
    weight: round(weight, 4),
    minutesRatio: minWith > 0 ? clamp(1 + weight * (minWithout / minWith - 1), 1.0, 1.12) : 1.0,
    usageRatio: ppmWith > 0 ? clamp(1 + weight * (ppmWithout / ppmWith - 1), 1.0, 1.10) : 1.0,
  };
}

function teammateAbsenceAdjustment(db, {gameId, playerId, teamId, season, cutoffAt, baseMinutes, playerStatus = 'unknown'}) {
  const empty = {outPlayers: [], outCount: 0, missingMinutes: 0, minutesFactor: 1, usageFactor: 1, basis: 'none'};
  if (playerStatus === 'out' || !Number.isFinite(Number(baseMinutes)) || Number(baseMinutes) < MIN_TARGET_PLAYER_MINUTES) {
    return empty;
  }
  const outPlayers = freshOutTeammates(db, {gameId, playerId, teamId, season, cutoffAt});
  if (!outPlayers.length) return empty;

  const missingMinutes = round(outPlayers.reduce((sum, p) => sum + (p.avgMinutes || 0), 0), 2);
  const share = Math.min(1, missingMinutes / 240);
  const priorMinFactor = round(clamp(1 + Math.min(0.08, share * 0.25), 1.0, 1.08), 4);
  const priorUsageFactor = round(clamp(1 + Math.min(0.06, share * 0.20), 1.0, 1.06), 4);
  const empirical = empiricalOnOffRatio(db, {
    playerId, outPlayerIds: outPlayers.map(p => p.playerId), teamId, season, cutoffAt,
  });

  if (!empirical) {
    return {
      outPlayers,
      outCount: outPlayers.length,
      missingMinutes,
      minutesFactor: priorMinFactor,
      usageFactor: priorUsageFactor,
      basis: 'structural-prior',
    };
  }
  const minutesFactor = round(clamp(0.5 * empirical.minutesRatio + 0.5 * priorMinFactor, 1.0, 1.12), 4);
  const usageFactor = round(clamp(0.5 * empirical.usageRatio + 0.5 * priorUsageFactor, 1.0, 1.10), 4);
  return {
    outPlayers,
    outCount: outPlayers.length,
    missingMinutes,
    minutesFactor,
    usageFactor,
    empirical,
    basis: 'empirical-on-off+prior',
  };
}

module.exports = {teammateAbsenceAdjustment, freshOutTeammates, empiricalOnOffRatio};
