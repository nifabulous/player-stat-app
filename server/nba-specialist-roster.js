'use strict';

function loadLatestRosterByTeam(db, {
  season,
  asOf,
  sport = 'basketball',
  league = 'NBA',
} = {}) {
  const rows = db.prepare(`
    WITH verified_pos AS (
      SELECT player_id AS playerId, primary_position AS primaryPosition,
             ROW_NUMBER() OVER (PARTITION BY player_id ORDER BY confidence DESC, retrieved_at DESC) AS pos_rn
      FROM player_positions
      WHERE season = ? AND primary_position IS NOT NULL AND TRIM(primary_position) != ''
        AND retrieved_at IS NOT NULL AND retrieved_at <= ?
    ),
    ranked AS (
      SELECT pgl.player_id AS playerId, pgl.team_id AS teamId,
             COALESCE(p.preferred_name, p.display_name) AS playerName,
             COALESCE(vp.primaryPosition, pgl.position) AS position,
             pgl.started AS started,
             ROW_NUMBER() OVER (PARTITION BY pgl.player_id ORDER BY g.scheduled_at DESC, g.id DESC) AS rn
      FROM player_game_lines pgl
      JOIN games g ON g.id = pgl.game_id
      JOIN canonical_players p ON p.id = pgl.player_id
      LEFT JOIN verified_pos vp ON vp.playerId = pgl.player_id AND vp.pos_rn = 1
      WHERE g.sport = ? AND g.league = ? AND g.season = ? AND g.status = 'final'
        AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?
        AND COALESCE(pgl.played, 1) = 1 AND pgl.minutes > 0
    )
    SELECT playerId, teamId, playerName, position, started FROM ranked WHERE rn = 1
    ORDER BY playerName ASC, playerId ASC
  `).all(season, asOf, sport, league, season, asOf, asOf, asOf);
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
