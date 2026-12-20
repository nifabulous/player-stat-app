'use strict';

function loadLatestRosterByTeam(db, {
  season,
  asOf,
  sport = 'basketball',
  league = 'NBA',
} = {}) {
  const rows = db.prepare(`
    WITH ranked AS (
      SELECT pgl.player_id AS playerId, pgl.team_id AS teamId,
             COALESCE(p.preferred_name, p.display_name) AS playerName,
             pgl.position AS position,
             pgl.started AS started,
             ROW_NUMBER() OVER (PARTITION BY pgl.player_id ORDER BY g.scheduled_at DESC, g.id DESC) AS rn
      FROM player_game_lines pgl
      JOIN games g ON g.id = pgl.game_id
      JOIN canonical_players p ON p.id = pgl.player_id
      WHERE g.sport = ? AND g.league = ? AND g.season = ? AND g.status = 'final'
        AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
        AND COALESCE(pgl.played, 1) = 1 AND pgl.minutes > 0
    )
    SELECT playerId, teamId, playerName, position, started FROM ranked WHERE rn = 1
    ORDER BY playerName ASC, playerId ASC
  `).all(sport, league, season, asOf, asOf, asOf);
  const byTeam = new Map();
  for (const row of rows) {
    if (!byTeam.has(row.teamId)) byTeam.set(row.teamId, []);
    byTeam.get(row.teamId).push({
      playerId: row.playerId,
      playerName: row.playerName,
      position: row.position || null,
      started: row.started === null || row.started === undefined ? null : Boolean(row.started),
    });
  }
  return byTeam;
}

module.exports = {loadLatestRosterByTeam};
