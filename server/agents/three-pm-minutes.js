'use strict';

const REGULATION_TEAM_MINUTES = 240;
const MAX_PLAYER_MINUTES = 42;
const MAX_REGULATION_PLAYER_MINUTES = 48;
const RECENT_TEAM_GAME_WINDOW = 10;

const ROLE_ELASTICITY = {
  starter: 0.15,
  rotation: 0.45,
  bench: 1.0,
};

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function computeParticipationProb(recentPlayedCount, teamRecentCount, hasPlayerTeamHistory) {
  if (!teamRecentCount || teamRecentCount <= 0 || !hasPlayerTeamHistory) return null;
  return clamp(recentPlayedCount / teamRecentCount, 0, 1);
}

// Role identification uses conditional minutes (not appearance rate) so a returning
// starter who missed recent games is not demoted to bench and crushed by a bench multiplier.
function weightForRole(role, participationProb) {
  if (role === 'starter') return 1.0;
  if (participationProb === null) return 0.5;
  if (role === 'rotation') return clamp(0.6 + 0.4 * participationProb, 0.6, 1.0);
  return clamp(participationProb * 0.6, 0, 0.6);
}

function reconcileTeamMinutes(teamItems, {
  teamId = null,
  targetMinutes = REGULATION_TEAM_MINUTES,
  maxPlayerMinutes = MAX_PLAYER_MINUTES,
  teamRecentGameIds = [],
  playerPlayedGameIds = new Map(),
  phi = 0.12,
  negbinProbAtLeast,
} = {}) {
  const active = [];
  let rawTotal = 0;
  let outCount = 0;

  for (const item of teamItems) {
    const rawMin = Math.max(0, Number(item.expectedMinutes) || 0);
    item.rawExpectedMinutes = round(rawMin, 2);
    const isOut = Array.isArray(item.reasonCodes) && item.reasonCodes.includes('INJURY_OUT');
    if (isOut) {
      outCount += 1;
      item.conditionalMinutes = round(rawMin, 2);
      item.recentAppearanceRate = 0;
      item.participationProb = 0;
      item.rotationRole = 'out';
      item.expectedMinutes = 0;
      item.expectedTpa = 0;
      item.expectedTpm = 0;
      const zeroLadder = {};
      for (let k = 1; k <= 10; k += 1) {
        zeroLadder[`p${k}Plus`] = 0;
        item[`p${k}Plus`] = 0;
      }
      item.probabilities = zeroLadder;
      continue;
    }
    rawTotal += rawMin;
    let playedRecent = 0;
    const lookupKey = teamId ? `${teamId}:${item.playerId}` : item.playerId;
    const playedIds = playerPlayedGameIds.get(lookupKey);
    const hasPlayerTeamHistory = Boolean(playedIds && playedIds.size > 0);
    if (playedIds && teamRecentGameIds.length > 0) {
      for (const gid of teamRecentGameIds) {
        if (playedIds.has(gid)) playedRecent += 1;
      }
    }
    // Always use the full recent team-game window until confirmed roster-membership dates exist.
    const recentAppearanceRate = computeParticipationProb(playedRecent, teamRecentGameIds.length, hasPlayerTeamHistory);
    item.conditionalMinutes = round(rawMin, 2);
    item.recentAppearanceRate = recentAppearanceRate === null ? null : round(recentAppearanceRate, 3);
    item.participationProb = item.recentAppearanceRate;
    const scoreWeight = recentAppearanceRate === null ? 0.5 : recentAppearanceRate;
    active.push({
      item,
      rawMin,
      participationProb: recentAppearanceRate,
      hasTeamHistory: recentAppearanceRate !== null,
      sortScore: rawMin * (0.4 + 0.6 * scoreWeight),
    });
  }

  active.sort((a, b) => b.rawMin - a.rawMin || b.sortScore - a.sortScore);
  const feasibleCap = active.length >= 5 && active.length * maxPlayerMinutes < targetMinutes
    ? Math.min(MAX_REGULATION_PLAYER_MINUTES, targetMinutes / active.length)
    : maxPlayerMinutes;
  let startersAssigned = 0;
  let rotationAssigned = 0;
  const working = active.map(entry => {
    let role = 'bench';
    if (startersAssigned < 5 && entry.rawMin >= 22) {
      role = 'starter';
      startersAssigned += 1;
    } else if (rotationAssigned < 5 && entry.rawMin >= 10) {
      role = 'rotation';
      rotationAssigned += 1;
    }
    const weighted = entry.rawMin * weightForRole(role, entry.participationProb);
    const cap = feasibleCap > maxPlayerMinutes
      ? feasibleCap
      : Math.min(feasibleCap, Math.max(weighted * 1.25, entry.rawMin * 1.15, weighted + 4));
    return {
      ...entry,
      role,
      weighted,
      minutes: clamp(weighted, 0, feasibleCap),
      cap: Math.min(feasibleCap, cap),
      elasticity: ROLE_ELASTICITY[role],
    };
  });

  const weightedSum = working.reduce((sum, w) => sum + w.minutes, 0);
  if (working.length && Math.abs(weightedSum - targetMinutes) > 1e-6) {
    const scalingDown = weightedSum > targetMinutes;
    const redistribute = (capFn) => {
      for (let iter = 0; iter < 12; iter += 1) {
        const current = working.reduce((sum, w) => sum + w.minutes, 0);
        const diff = current - targetMinutes;
        if (Math.abs(diff) <= 0.01) break;
        const eligible = working.filter(w => (scalingDown ? w.minutes > 0 : w.minutes < capFn(w)));
        if (!eligible.length) break;
        const totalCapacity = eligible.reduce((sum, w) => sum + w.minutes * w.elasticity + (scalingDown ? 0 : 0.1 * w.elasticity), 0);
        if (totalCapacity <= 0) break;
        for (const w of eligible) {
          const share = (w.minutes * w.elasticity + (scalingDown ? 0 : 0.1 * w.elasticity)) / totalCapacity;
          w.minutes = clamp(w.minutes - diff * share, 0, capFn(w));
        }
      }
    };
    redistribute(w => w.cap);
    if (!scalingDown && working.length >= 5) {
      const afterFirst = working.reduce((sum, w) => sum + w.minutes, 0);
      if (targetMinutes - afterFirst > 0.01) {
        const relaxedCap = Math.min(MAX_REGULATION_PLAYER_MINUTES, Math.max(feasibleCap, targetMinutes / working.length));
        redistribute(() => Math.max(relaxedCap, maxPlayerMinutes));
      }
    }
  }

  let reconciledTotal = 0;
  for (const w of working) {
    const min = round(w.minutes, 2);
    reconciledTotal += min;
    const item = w.item;
    item.rotationRole = w.role;
    item.expectedMinutes = min;
    const expTpa = Math.max(0, min * (Number(item.projectedTpaPerMin) || 0) * (Number(item.opponentFactor) || 1));
    const expTpm = expTpa * (Number(item.expectedTpp) || 0);
    item.expectedTpa = round(expTpa, 3);
    item.expectedTpm = round(expTpm, 3);
    if (typeof negbinProbAtLeast === 'function') {
      const ladder = {};
      for (let k = 1; k <= 10; k += 1) {
        const val = round(negbinProbAtLeast(expTpm, k, phi), 6);
        ladder[`p${k}Plus`] = val;
        item[`p${k}Plus`] = val;
      }
      item.probabilities = ladder;
    }
    if (Array.isArray(item.reasonCodes)) {
      const hasLow = item.reasonCodes.includes('LOW_VOLUME');
      if (expTpa < 2 && !hasLow) item.reasonCodes.push('LOW_VOLUME');
      else if (expTpa >= 2 && hasLow) item.reasonCodes = item.reasonCodes.filter(c => c !== 'LOW_VOLUME');

      // Re-evaluate cold-streak eligibility against reconciled expectedTpa.
      const hasCold = item.reasonCodes.includes('BUY_LOW_COLD_STREAK');
      const l5Tpp = item.l5Tpp;
      const expTpp = Number(item.expectedTpp);
      const qualifiesCold = l5Tpp !== null && Number.isFinite(l5Tpp) && Number.isFinite(expTpp)
        && l5Tpp <= expTpp - 0.10 && expTpa >= 3.5;
      if (hasCold && !qualifiesCold) {
        item.reasonCodes = item.reasonCodes.filter(c => c !== 'BUY_LOW_COLD_STREAK');
      } else if (!hasCold && qualifiesCold) {
        item.reasonCodes.push('BUY_LOW_COLD_STREAK');
      }
    }
  }

  return {
    activeCount: active.length,
    outCount,
    rawTotal: round(rawTotal, 2),
    reconciledTotal: round(reconciledTotal, 2),
    targetMinutes,
  };
}

module.exports = {
  MAX_PLAYER_MINUTES,
  RECENT_TEAM_GAME_WINDOW,
  REGULATION_TEAM_MINUTES,
  reconcileTeamMinutes,
};
