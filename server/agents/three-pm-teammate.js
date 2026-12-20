'use strict';

const MIN_GAMES_WITH = 3;
const MIN_GAMES_WITHOUT = 2;
const SHRINK_PRIOR_GAMES = 8;
const MIN_MULTIPLIER = 0.92;
const MAX_MULTIPLIER = 1.15;

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Measure a healthy player's historical 3PA and minutes split with vs without
 * an absent teammate on the same team, using strictly pre-cutoff finalized games.
 *
 * Returns null when the player has no team history with the absent teammate.
 */
function measureTeammateAbsenceImpact({
  playerId,
  absentPlayerId,
  absentPlayerName,
  teamId,
  teamGameStats = new Map(), // Map<`${teamId}:${gameId}`, Map<playerId, {minutes, tpa}>>
}) {
  if (!playerId || !absentPlayerId || playerId === absentPlayerId || !teamId) return null;
  const prefix = `${teamId}:`;
  let gamesWith = 0;
  let tpaWithSum = 0;
  let minWithSum = 0;
  let gamesWithout = 0;
  let tpaWithoutSum = 0;
  let minWithoutSum = 0;

  for (const [key, gamePlayers] of teamGameStats.entries()) {
    if (!key.startsWith(prefix)) continue;
    const pStats = gamePlayers.get(playerId);
    if (!pStats) continue;
    if (gamePlayers.has(absentPlayerId)) {
      gamesWith += 1;
      tpaWithSum += pStats.tpa;
      minWithSum += pStats.minutes;
    } else {
      gamesWithout += 1;
      tpaWithoutSum += pStats.tpa;
      minWithoutSum += pStats.minutes;
    }
  }

  if (gamesWith === 0 && gamesWithout === 0) return null;
  const tpaWith = gamesWith > 0 ? tpaWithSum / gamesWith : null;
  const tpaWithout = gamesWithout > 0 ? tpaWithoutSum / gamesWithout : null;
  const minutesWith = gamesWith > 0 ? minWithSum / gamesWith : null;
  const minutesWithout = gamesWithout > 0 ? minWithoutSum / gamesWithout : null;
  const tpaPerMinWith = minWithSum > 0 ? tpaWithSum / minWithSum : null;
  const tpaPerMinWithout = minWithoutSum > 0 ? tpaWithoutSum / minWithoutSum : null;
  const deltaMinutes = minutesWith !== null && minutesWithout !== null ? round(minutesWithout - minutesWith, 2) : null;

  // Measure the shooting-rate multiplier on 3PA per minute (NOT 3PA per game)
  // so extra playing time already modeled by minutes reconciliation is not double-counted.
  let appliedMultiplier = 1;
  let measured = false;
  if (
    gamesWith >= MIN_GAMES_WITH
    && gamesWithout >= MIN_GAMES_WITHOUT
    && tpaPerMinWith !== null && tpaPerMinWith > 0
    && tpaPerMinWithout !== null
  ) {
    const rawRelLift = (tpaPerMinWithout - tpaPerMinWith) / tpaPerMinWith;
    const shrinkWeight = gamesWithout / (gamesWithout + SHRINK_PRIOR_GAMES);
    appliedMultiplier = round(clamp(1 + rawRelLift * shrinkWeight, MIN_MULTIPLIER, MAX_MULTIPLIER), 4);
    measured = Math.abs(appliedMultiplier - 1) >= 0.005;
  }

  return {
    absentPlayerId,
    absentPlayerName,
    gamesWith,
    gamesWithout,
    tpaWith: tpaWith === null ? null : round(tpaWith, 2),
    tpaWithout: tpaWithout === null ? null : round(tpaWithout, 2),
    minutesWith: minutesWith === null ? null : round(minutesWith, 1),
    minutesWithout: minutesWithout === null ? null : round(minutesWithout, 1),
    deltaMinutes,
    tpaPerMinWith: tpaPerMinWith === null ? null : round(tpaPerMinWith, 4),
    tpaPerMinWithout: tpaPerMinWithout === null ? null : round(tpaPerMinWithout, 4),
    appliedMultiplier: measured ? appliedMultiplier : 1,
    measured,
  };
}

// Choose by strongest sample evidence (gamesWithout, then gamesWith) rather than
// largest absolute effect size to avoid selection bias.
function selectBestTeammateImpact(playerId, outShooterEntries, teamId, teamGameStats) {
  let best = null;
  for (const out of outShooterEntries) {
    const impact = measureTeammateAbsenceImpact({
      playerId,
      absentPlayerId: out.playerId,
      absentPlayerName: out.playerName,
      teamId,
      teamGameStats,
    });
    if (!impact) continue;
    if (!best) {
      best = impact;
      continue;
    }
    if (impact.measured && !best.measured) {
      best = impact;
      continue;
    }
    if (impact.measured === best.measured) {
      if (impact.gamesWithout > best.gamesWithout
        || (impact.gamesWithout === best.gamesWithout && impact.gamesWith > best.gamesWith)) {
        best = impact;
      }
    }
  }
  return best;
}

function applyTeammateAbsenceContext(teamItems, teamId, teamGameStats) {
  const outShooters = [];
  const outShooterEntries = [];
  for (const item of teamItems) {
    const rawTpa = item.rawExpectedMinutes * (item.projectedTpaPerMin || 0) * (item.opponentFactor || 1);
    if (item.reasonCodes.includes('INJURY_OUT') && rawTpa >= 3.0) {
      outShooters.push(item.playerName);
      outShooterEntries.push({playerId: item.playerId, playerName: item.playerName});
    }
  }
  if (!outShooters.length) return;
  for (const item of teamItems) {
    if (item.reasonCodes.includes('INJURY_OUT') || item.expectedTpa < 2.0) continue;
    item.beneficiaryOf = [...outShooters];
    item.reasonCodes.push('TEAMMATE_OUT_CONTEXT');
    const impact = selectBestTeammateImpact(item.playerId, outShooterEntries, teamId, teamGameStats);
    if (!impact) continue;
    item.teammateAbsenceImpact = impact;
    if (impact.measured) {
      item.reasonCodes.push('TEAMMATE_ABSENCE_MEASURED');
      item.shadowTeammateAdjustedTpa = round(item.expectedTpa * impact.appliedMultiplier, 3);
    }
  }
}

module.exports = {
  MAX_MULTIPLIER,
  MIN_GAMES_WITH,
  MIN_GAMES_WITHOUT,
  MIN_MULTIPLIER,
  SHRINK_PRIOR_GAMES,
  applyTeammateAbsenceContext,
  measureTeammateAbsenceImpact,
  selectBestTeammateImpact,
};
