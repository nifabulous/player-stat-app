'use strict';

function parseCounts(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function finite(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value))
    ? Number(value) : null;
}

function loadPlayerGameHistory(db, {
  season,
  asOf,
  sport = 'basketball',
  league = 'NBA',
  metricKey = 'pf',
  maxGames = null,
} = {}) {
  const rows = db.prepare(`
    SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
           g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
           pgl.player_id AS playerId, pgl.team_id AS teamId,
           pgl.minutes AS minutes, pgl.started AS started,
           pgl.counts_json AS countsJson,
           pfo.player_id AS observedPlayerId, pfo.personalFouls AS observedPersonalFouls
    FROM player_game_lines pgl
    JOIN games g ON g.id = pgl.game_id
    LEFT JOIN (
      SELECT game_id, player_id, personal_fouls AS personalFouls
      FROM (
        SELECT game_id, player_id, personal_fouls, observed_at, imported_at,
               ROW_NUMBER() OVER (PARTITION BY game_id, player_id ORDER BY imported_at DESC, observed_at DESC, id DESC) AS rn
        FROM personal_foul_observations
        WHERE imported_at <= ? AND observed_at <= ?
      ) ranked WHERE rn = 1
    ) pfo ON pfo.game_id = pgl.game_id AND pfo.player_id = pgl.player_id
    LEFT JOIN (
      SELECT game_id, player_id FROM personal_foul_observations
      WHERE imported_at <= ? AND observed_at <= ?
      GROUP BY game_id, player_id
    ) pfa
      ON pfa.game_id = pgl.game_id AND pfa.player_id = pgl.player_id
    WHERE g.sport = ? AND g.league = ? AND g.season = ? AND g.status = 'final'
      AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
      AND (pfa.game_id IS NULL OR pfo.player_id IS NOT NULL)
      AND COALESCE(pgl.played, 1) = 1 AND pgl.minutes > 0
    ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(asOf, asOf, asOf, asOf, sport, league, season, asOf, asOf, asOf);
  const history = new Map();
  const missing = new Map();
  const playedGameIds = new Map();
  for (const row of rows) {
    const minutes = finite(row.minutes);
    if (!(minutes > 0)) continue;
    const counts = parseCounts(row.countsJson);
    const value = row.observedPlayerId ? finite(row.observedPersonalFouls) : finite(counts[metricKey]);
    const key = row.playerId;
    if (!history.has(key)) history.set(key, []);
    if (!missing.has(key)) missing.set(key, 0);
    if (value === null || value < 0) {
      missing.set(key, missing.get(key) + 1);
      continue;
    }
    const item = {
      gameId: row.gameId,
      scheduledAt: row.scheduledAt,
      playerId: row.playerId,
      teamId: row.teamId,
      minutes,
      value,
      started: row.started === null || row.started === undefined ? null : Boolean(row.started),
      home: row.teamId === row.homeTeamId,
    };
    history.get(key).push(item);
    const teamKey = `${row.teamId}:${row.playerId}`;
    if (!playedGameIds.has(teamKey)) playedGameIds.set(teamKey, new Set());
    playedGameIds.get(teamKey).add(row.gameId);
  }
  if (maxGames !== null && Number.isFinite(Number(maxGames))) {
    for (const [playerId, rowsForPlayer] of history) history.set(playerId, rowsForPlayer.slice(-Number(maxGames)));
  }
  return {history, missing, playedGameIds, rows};
}

function weightedMean(rows, key, halfLife = 4, fallback = null) {
  if (!Array.isArray(rows) || !rows.length) return fallback;
  const decay = Math.log(2) / Math.max(1, Number(halfLife) || 1);
  let weightTotal = 0;
  let valueTotal = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const value = finite(rows[rows.length - 1 - index]?.[key]);
    if (value === null) continue;
    const weight = Math.exp(-decay * index);
    weightTotal += weight;
    valueTotal += value * weight;
  }
  return weightTotal > 0 ? valueTotal / weightTotal : fallback;
}

module.exports = {finite, loadPlayerGameHistory, parseCounts, weightedMean};
