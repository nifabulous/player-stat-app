'use strict';

const REGULATION_TEAM_MINUTES = 240;
const MAX_PLAYER_MINUTES = 42;
const MAX_STARTER_MINUTES = 38.5;
const MAX_STARTER_INCREASE = 3.5;
const MAX_REGULATION_PLAYER_MINUTES = 48;
const RECENT_TEAM_GAME_WINDOW = 10;
const ROLE_ELASTICITY = {starter: 0.15, rotation: 0.45, bench: 1};

function clamp(value, lower, upper) { return Math.max(lower, Math.min(upper, value)); }
function round(value, digits = 2) {
  if (!Number.isFinite(Number(value))) return 0;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function reconcileTeamMinutes(teamItems, {
  teamId = null,
  targetMinutes = REGULATION_TEAM_MINUTES,
  maxPlayerMinutes = MAX_PLAYER_MINUTES,
  teamRecentGameIds = [],
  playerPlayedGameIds = new Map(),
  onReconcile = null,
} = {}) {
  const active = [];
  let rawTotal = 0;
  let outCount = 0;
  for (const item of teamItems) {
    const raw = Math.max(0, Number(item.expectedMinutes) || 0);
    item.rawExpectedMinutes = round(raw);
    const out = Array.isArray(item.reasonCodes) && item.reasonCodes.includes('INJURY_OUT');
    if (out) {
      outCount += 1;
      item.conditionalMinutes = round(raw);
      item.recentAppearanceRate = 0;
      item.participationProb = 0;
      item.recentAppearanceCount = 0;
      item.recentAppearanceWindow = teamRecentGameIds.length;
      item.rotationRole = 'out';
      item.expectedMinutes = 0;
      if (typeof onReconcile === 'function') onReconcile(item, 0);
      continue;
    }
    rawTotal += raw;
    const lookup = teamId ? `${teamId}:${item.playerId}` : item.playerId;
    const played = playerPlayedGameIds.get(lookup);
    const hasHistory = Boolean(played?.size);
    let recent = 0;
    if (played && teamRecentGameIds.length) {
      for (const gameId of teamRecentGameIds) if (played.has(gameId)) recent += 1;
    }
    const rate = hasHistory && teamRecentGameIds.length ? clamp(recent / teamRecentGameIds.length, 0, 1) : null;
    item.conditionalMinutes = round(raw);
    item.recentAppearanceRate = rate === null ? null : round(rate, 3);
    item.participationProb = item.recentAppearanceRate;
    item.recentAppearanceCount = recent;
    item.recentAppearanceWindow = teamRecentGameIds.length;
    active.push({item, rawMin: raw, participationProb: rate, sortScore: raw * (0.4 + 0.6 * (rate ?? 0.5))});
  }
  active.sort((a, b) => b.rawMin - a.rawMin || b.sortScore - a.sortScore);
  const feasibleCap = active.length >= 5 && active.length * maxPlayerMinutes < targetMinutes
    ? Math.min(MAX_REGULATION_PLAYER_MINUTES, targetMinutes / active.length) : maxPlayerMinutes;
  let starters = 0;
  let rotations = 0;
  const working = active.map(entry => {
    let role = 'bench';
    if (starters < 5 && entry.rawMin >= 22) { role = 'starter'; starters += 1; }
    else if (rotations < 5 && entry.rawMin >= 10) { role = 'rotation'; rotations += 1; }
    const participationWeight = role === 'starter' ? 1 : role === 'rotation'
      ? clamp(0.6 + 0.4 * (entry.participationProb ?? 0.5), 0.6, 1)
      : clamp((entry.participationProb ?? 0.5) * 0.6, 0, 0.6);
    const weighted = entry.rawMin * participationWeight;
    let cap;
    if (feasibleCap > maxPlayerMinutes) {
      cap = feasibleCap;
    } else if (role === 'starter') {
      cap = Math.min(MAX_STARTER_MINUTES, Math.max(weighted, entry.rawMin + MAX_STARTER_INCREASE, entry.rawMin * 1.12));
    } else if (role === 'rotation') {
      cap = Math.min(feasibleCap, Math.max(entry.rawMin + 8, weighted * 1.45, entry.rawMin * 1.25));
    } else {
      cap = Math.min(feasibleCap, Math.max(entry.rawMin + 8, weighted * 1.6, 12));
    }
    return {...entry, role, elasticity: ROLE_ELASTICITY[role], minutes: clamp(weighted, 0, feasibleCap), cap};
  });
  const redistribute = (scaleDown, capFn) => {
    for (let iteration = 0; iteration < 12; iteration += 1) {
      const current = working.reduce((sum, entry) => sum + entry.minutes, 0);
      const diff = current - targetMinutes;
      if (Math.abs(diff) <= 0.01) break;
      const eligible = working.filter(entry => scaleDown ? entry.minutes > 0 : entry.minutes < capFn(entry));
      if (!eligible.length) break;
      const totalCapacity = eligible.reduce((sum, entry) => sum + entry.minutes * entry.elasticity + (scaleDown ? 0 : 0.1 * entry.elasticity), 0);
      if (totalCapacity <= 0) break;
      for (const entry of eligible) {
        const share = (entry.minutes * entry.elasticity + (scaleDown ? 0 : 0.1 * entry.elasticity)) / totalCapacity;
        entry.minutes = clamp(entry.minutes - diff * share, 0, capFn(entry));
      }
    }
  };
  const sum = working.reduce((total, entry) => total + entry.minutes, 0);
  if (working.length && Math.abs(sum - targetMinutes) > 1e-6) {
    const down = sum > targetMinutes;
    redistribute(down, entry => entry.cap);
    if (!down && working.length >= 5 && targetMinutes - working.reduce((s, entry) => s + entry.minutes, 0) > 0.01) {
      const relaxed = Math.min(MAX_REGULATION_PLAYER_MINUTES, Math.max(feasibleCap, targetMinutes / working.length));
      redistribute(false, () => relaxed);
    }
  }
  let reconciledTotal = 0;
  for (const entry of working) {
    const minutes = round(entry.minutes);
    reconciledTotal += minutes;
    entry.item.rotationRole = entry.role;
    entry.item.expectedMinutes = minutes;
    if (typeof onReconcile === 'function') onReconcile(entry.item, minutes);
  }
  return {activeCount: active.length, outCount, rawTotal: round(rawTotal), reconciledTotal: round(reconciledTotal), targetMinutes};
}

module.exports = {MAX_PLAYER_MINUTES, RECENT_TEAM_GAME_WINDOW, REGULATION_TEAM_MINUTES, reconcileTeamMinutes};
