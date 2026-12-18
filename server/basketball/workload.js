'use strict';

const {finite, round, standardDeviation} = require('../prediction-core');
const {getCompetitionRules} = require('./competitions');

const DAY_MS = 24 * 3600 * 1000;

function parseIsoMs(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Computes cross-competition workload metrics for a canonical basketball player
 * as of `cutoffAt`, combining minutes and appearances across all competitions
 * while keeping per-competition breakdowns separate.
 */
function computeCrossCompetitionWorkload(db, {
  playerId,
  cutoffAt,
  targetLeague = null,
  lookbackDays = 30,
} = {}) {
  if (!playerId || !cutoffAt) return null;
  const cutoffMs = parseIsoMs(cutoffAt);
  if (cutoffMs === null) return null;

  const lookbackStartMs = cutoffMs - lookbackDays * DAY_MS;
  const lookbackStart = new Date(lookbackStartMs).toISOString();
  const rows = db.prepare(`SELECT g.id AS gameId, g.league, g.season, g.scheduled_at AS scheduledAt,
      g.updated_at AS gameUpdatedAt, l.updated_at AS lineUpdatedAt,
      l.team_id AS teamId, l.played, l.started, l.minutes, l.points
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    WHERE l.player_id = ?
      AND g.sport = 'basketball'
      AND g.status = 'final'
      AND julianday(g.scheduled_at) < julianday(?)
      AND julianday(g.scheduled_at) >= julianday(?)
      AND g.updated_at IS NOT NULL AND julianday(g.updated_at) <= julianday(?)
      AND l.updated_at IS NOT NULL AND julianday(l.updated_at) <= julianday(?)
    ORDER BY julianday(g.scheduled_at) DESC, g.id DESC`).all(playerId, cutoffAt, lookbackStart, cutoffAt, cutoffAt)
    .filter(row => {
      const scheduledMs = parseIsoMs(row.scheduledAt);
      const gameUpdatedMs = parseIsoMs(row.gameUpdatedAt);
      const lineUpdatedMs = parseIsoMs(row.lineUpdatedAt);
      return scheduledMs !== null && scheduledMs < cutoffMs && scheduledMs >= lookbackStartMs
        && gameUpdatedMs !== null && gameUpdatedMs <= cutoffMs
        && lineUpdatedMs !== null && lineUpdatedMs <= cutoffMs;
    });

  const playedRows = rows.filter(row => row.played !== 0 && finite(row.minutes) !== null && finite(row.minutes) > 0);
  const cutoff3dMs = cutoffMs - 3 * DAY_MS;
  const cutoff7dMs = cutoffMs - 7 * DAY_MS;
  const cutoff14dMs = cutoffMs - 14 * DAY_MS;

  let minutes3d = 0;
  let minutes7d = 0;
  let minutes14d = 0;
  let appearances7d = 0;
  let appearances14d = 0;
  let overtimeGames14d = 0;
  const byCompetition = new Map();

  for (const row of playedRows) {
    const gameMs = parseIsoMs(row.scheduledAt);
    if (gameMs === null) continue;
    const mins = finite(row.minutes) || 0;
    const comp = getCompetitionRules(row.league || 'NBA');

    if (gameMs >= cutoff3dMs) minutes3d += mins;
    if (gameMs >= cutoff7dMs) {
      minutes7d += mins;
      appearances7d += 1;
    }
    if (gameMs >= cutoff14dMs) {
      minutes14d += mins;
      appearances14d += 1;
      if (mins > comp.regulationMinutes) {
        overtimeGames14d += 1;
      }
    }

    const bucket = byCompetition.get(comp.league) || {
      competitionId: comp.id,
      league: comp.league,
      appearances14d: 0,
      minutes14d: 0,
      appearances30d: 0,
      minutes30d: 0,
    };
    bucket.appearances30d += 1;
    bucket.minutes30d = round(bucket.minutes30d + mins);
    if (gameMs >= cutoff14dMs) {
      bucket.appearances14d += 1;
      bucket.minutes14d = round(bucket.minutes14d + mins);
    }
    byCompetition.set(comp.league, bucket);
  }

  let consecutiveGames = 0;
  for (const row of rows) {
    if (row.played !== 0 && finite(row.minutes) !== null && finite(row.minutes) > 0) {
      consecutiveGames += 1;
    } else {
      break;
    }
  }

  const lastPlayedMs = playedRows.length ? parseIsoMs(playedRows[0].scheduledAt) : null;
  const daysSinceLastAppearance = lastPlayedMs === null ? null : round((cutoffMs - lastPlayedMs) / DAY_MS, 2);

  const recentTen = playedRows.slice(0, 10);
  const starterKnown = recentTen.filter(row => row.started === 0 || row.started === 1);
  const startingFrequency = starterKnown.length
    ? round(starterKnown.filter(row => row.started === 1).length / starterKnown.length, 3)
    : null;

  const targetRows = targetLeague
    ? playedRows.filter(row => row.league === getCompetitionRules(targetLeague).league)
    : playedRows;
  const targetMinutes = targetRows.slice(0, 10).map(row => finite(row.minutes)).filter(v => v !== null);
  const recentPlayingTimeVolatility = targetMinutes.length >= 2
    ? round(standardDeviation(targetMinutes, 0), 2)
    : null;

  let rotationChanges = 0;
  for (let i = 1; i < starterKnown.length; i += 1) {
    if (starterKnown[i].started !== starterKnown[i - 1].started) {
      rotationChanges += 1;
    }
  }

  const fatigueScore = (minutes3d >= 65 ? 2 : minutes3d >= 45 ? 1 : 0)
    + (minutes7d >= 110 ? 2 : minutes7d >= 80 ? 1 : 0)
    + (daysSinceLastAppearance !== null && daysSinceLastAppearance <= 1.25 ? 1 : 0)
    + (overtimeGames14d >= 1 ? 1 : 0);
  const fatigueRisk = fatigueScore >= 4 ? 'high' : fatigueScore >= 2 ? 'moderate' : 'low';

  return {
    asOf: cutoffAt,
    minutes3d: round(minutes3d),
    minutes7d: round(minutes7d),
    minutes14d: round(minutes14d),
    appearances7d,
    appearances14d,
    daysSinceLastAppearance,
    consecutiveGames,
    overtimeGames14d,
    rotationChanges,
    startingFrequency,
    recentPlayingTimeVolatility,
    fatigueRisk,
    competitionsPlayed14d: [...byCompetition.values()].filter(b => b.appearances14d > 0).length,
    competitionBreakdown: [...byCompetition.values()],
  };
}

module.exports = {
  computeCrossCompetitionWorkload,
};
