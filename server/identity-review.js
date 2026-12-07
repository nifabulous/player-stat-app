'use strict';

const {normalizePersonName, loadAliasOverrides} = require('./identity');

function unresolvedPlayerIdentities(db, {provider = null, season = null, limit = 100, resolution = 'unresolved', createdAfter = null} = {}) {
  const clauses = ["p.sport = 'basketball'"];
  const args = [];
  if (resolution !== 'all') { clauses.push('a.resolution = ?'); args.push(resolution); }
  if (provider) { clauses.push('a.provider = ?'); args.push(provider); }
  if (season) { clauses.push('a.season = ?'); args.push(season); }
  if (createdAfter) { clauses.push('p.created_at >= ?'); args.push(createdAfter); }
  const rows = db.prepare(`SELECT a.provider, a.provider_player_id AS providerPlayerId, a.season,
      a.canonical_player_id AS canonicalPlayerId, p.display_name AS canonicalPlayerName, p.created_at AS canonicalPlayerCreatedAt,
      a.provider_name AS providerName,
      a.canonical_team_id AS canonicalTeamId, team.name AS canonicalTeamName,
      a.resolution, a.confidence, a.source_url AS sourceUrl,
      COUNT(DISTINCT l.game_id) AS appearances, MAX(g.scheduled_at) AS lastSeen
    FROM player_aliases a
    JOIN canonical_players p ON p.id = a.canonical_player_id
    LEFT JOIN canonical_teams team ON team.id = a.canonical_team_id
    LEFT JOIN player_game_lines l ON l.player_id = a.canonical_player_id AND l.provider = a.provider
    LEFT JOIN games g ON g.id = l.game_id AND g.season = a.season
    WHERE ${clauses.join(' AND ')}
    GROUP BY a.provider, a.provider_player_id, a.season
    ORDER BY a.provider, a.season, a.provider_name, a.provider_player_id
    LIMIT ?`).all(...args, Math.max(1, Math.min(1000, Number(limit) || 100)));
  const players = db.prepare("SELECT id, display_name AS name FROM canonical_players WHERE sport = 'basketball' ORDER BY display_name, id").all();
  return rows.map(row => {
    const candidates = players
      .filter(player => normalizePersonName(player.name) === normalizePersonName(row.providerName))
      .map(player => ({id: player.id, name: player.name}));
    return {
      provider: row.provider,
      providerPlayerId: row.providerPlayerId,
      season: row.season,
      providerName: row.providerName,
      canonicalPlayerId: row.canonicalPlayerId,
      canonicalPlayerName: row.canonicalPlayerName || null,
      canonicalPlayerCreatedAt: row.canonicalPlayerCreatedAt || null,
      canonicalTeamId: row.canonicalTeamId,
      canonicalTeamName: row.canonicalTeamName || null,
      resolution: row.resolution,
      confidence: Number(row.confidence),
      sourceUrl: row.sourceUrl || null,
      appearances: Number(row.appearances || 0),
      lastSeen: row.lastSeen || null,
      candidates,
      safeToReconcile: candidates.length === 1 && candidates[0].id === row.canonicalPlayerId && Boolean(row.canonicalTeamId),
    };
  });
}

function reconcileUnresolvedPlayerIdentities(db, {provider = null, season = null, limit = 1000} = {}) {
  const rows = unresolvedPlayerIdentities(db, {provider, season, limit});
  let updated = 0;
  const update = db.prepare(`UPDATE player_aliases
    SET resolution = 'name-team', confidence = 0.8
    WHERE provider = ? AND provider_player_id = ? AND season = ? AND resolution = 'unresolved'`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      if (!row.safeToReconcile) continue;
      updated += update.run(row.provider, row.providerPlayerId, row.season).changes;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const remaining = unresolvedPlayerIdentities(db, {provider, season, limit: 1000, resolution: 'unresolved'}).length;
  return {updated, skipped: rows.length - updated, remaining};
}

function nearNameMatch(left, right) {
  const a = normalizePersonName(left);
  const b = normalizePersonName(right);
  if (!a || !b || a === b) return false;
  const suffixes = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);
  const tokens = value => normalizePersonName(value).split(' ').filter(token => !suffixes.has(token));
  const signature = value => tokens(value).filter(token => token.length > 1).sort().join(' ');
  if (signature(a) && signature(a) === signature(b)) return true;
  const base = value => tokens(value).filter(token => token.length > 2).sort().join(' ');
  const initials = value => tokens(value).filter(token => token.length <= 2).join('');
  const compactInitialCompatible = (first, second) => {
    const leftInitials = initials(first);
    const rightInitials = initials(second);
    if (!leftInitials || !rightInitials) return false;
    return [...leftInitials].some(letter => rightInitials.includes(letter))
      || [...rightInitials].some(letter => leftInitials.includes(letter));
  };
  return Boolean(base(a) && base(a) === base(b) && compactInitialCompatible(a, b));
}

function playerLinePreference(row) {
  return row.provider === 'espn-schedule' ? 2 : row.provider === 'flashscore-web' ? 1 : 0;
}

function mergeCanonicalPlayer(db, {sourceId, targetId, preferredName = null} = {}) {
  if (!sourceId || !targetId || sourceId === targetId) return {merged: false};
  const source = db.prepare('SELECT id, display_name AS displayName FROM canonical_players WHERE id = ?').get(sourceId);
  const target = db.prepare('SELECT id, display_name AS displayName FROM canonical_players WHERE id = ?').get(targetId);
  if (!source || !target) return {merged: false};
  // Two records that each hold a different athlete id from one provider in one season are two people,
  // and two records with lines in the same game are two people. Never fuse them (Jalen and Jaylin Williams).
  const distinctAthletes = db.prepare(`SELECT 1 AS found FROM player_aliases s
    JOIN player_aliases t ON t.provider = s.provider AND t.season = s.season AND t.provider_player_id <> s.provider_player_id
    WHERE s.canonical_player_id = ? AND t.canonical_player_id = ? LIMIT 1`).get(sourceId, targetId);
  if (distinctAthletes) return {merged: false, reason: 'distinct-provider-athletes'};
  const sharedGame = db.prepare(`SELECT 1 AS found FROM player_game_lines s
    JOIN player_game_lines t ON t.game_id = s.game_id
    WHERE s.player_id = ? AND t.player_id = ? LIMIT 1`).get(sourceId, targetId);
  if (sharedGame) return {merged: false, reason: 'shared-game'};

  const aliasRows = db.prepare('SELECT provider, provider_player_id AS providerPlayerId, season FROM player_aliases WHERE canonical_player_id = ?').all(sourceId);
  for (const alias of aliasRows) {
    const conflict = db.prepare('SELECT 1 AS found FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ? AND canonical_player_id <> ?').get(alias.provider, alias.providerPlayerId, alias.season, sourceId);
    if (conflict) db.prepare('DELETE FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ? AND canonical_player_id = ?').run(alias.provider, alias.providerPlayerId, alias.season, sourceId);
    else db.prepare('UPDATE player_aliases SET canonical_player_id = ? WHERE provider = ? AND provider_player_id = ? AND season = ?').run(targetId, alias.provider, alias.providerPlayerId, alias.season);
  }

  const lineRows = db.prepare('SELECT * FROM player_game_lines WHERE player_id = ?').all(sourceId);
  for (const row of lineRows) {
    const targetLine = db.prepare('SELECT * FROM player_game_lines WHERE game_id = ? AND player_id = ?').get(row.game_id, targetId);
    if (!targetLine) {
      db.prepare('UPDATE player_game_lines SET player_id = ? WHERE game_id = ? AND player_id = ?').run(targetId, row.game_id, sourceId);
      continue;
    }
    const sourceWins = playerLinePreference(row) > playerLinePreference(targetLine)
      || (playerLinePreference(row) === playerLinePreference(targetLine) && String(row.updated_at || '') > String(targetLine.updated_at || ''));
    if (sourceWins) {
      db.prepare('DELETE FROM player_game_lines WHERE game_id = ? AND player_id = ?').run(row.game_id, targetId);
      db.prepare('UPDATE player_game_lines SET player_id = ? WHERE game_id = ? AND player_id = ?').run(targetId, row.game_id, sourceId);
    } else {
      db.prepare('DELETE FROM player_game_lines WHERE game_id = ? AND player_id = ?').run(row.game_id, sourceId);
    }
  }

  const positionRows = db.prepare('SELECT * FROM player_positions WHERE player_id = ?').all(sourceId);
  for (const row of positionRows) {
    const existing = db.prepare('SELECT * FROM player_positions WHERE player_id = ? AND season = ?').get(targetId, row.season);
    if (!existing) db.prepare('UPDATE player_positions SET player_id = ? WHERE player_id = ? AND season = ?').run(targetId, sourceId, row.season);
    else {
      if (Number(row.confidence || 0) > Number(existing.confidence || 0)) {
        db.prepare(`UPDATE player_positions SET primary_position = ?, secondary_position = ?, source = ?, confidence = ?, source_url = ?, retrieved_at = ? WHERE player_id = ? AND season = ?`)
          .run(row.primary_position, row.secondary_position, row.source, row.confidence, row.source_url, row.retrieved_at, targetId, row.season);
      }
      db.prepare('DELETE FROM player_positions WHERE player_id = ? AND season = ?').run(sourceId, row.season);
    }
  }

  const evidenceRows = db.prepare('SELECT * FROM player_availability_evidence WHERE player_id = ?').all(sourceId);
  for (const row of evidenceRows) {
    const conflict = db.prepare('SELECT id FROM player_availability_evidence WHERE game_id = ? AND player_id = ? AND source = ? AND observed_at = ?').get(row.game_id, targetId, row.source, row.observed_at);
    if (conflict) db.prepare('DELETE FROM player_availability_evidence WHERE id = ?').run(row.id);
    else db.prepare('UPDATE player_availability_evidence SET player_id = ? WHERE id = ?').run(targetId, row.id);
  }

  const predictionRows = db.prepare('SELECT * FROM player_predictions WHERE player_id = ?').all(sourceId);
  for (const row of predictionRows) {
    const conflict = db.prepare('SELECT id, actual_json, actual_recorded_at FROM player_predictions WHERE run_id = ? AND game_id = ? AND player_id = ?').get(row.run_id, row.game_id, targetId);
    if (!conflict) {
      db.prepare('UPDATE player_predictions SET player_id = ? WHERE id = ?').run(targetId, row.id);
    } else {
      if (!conflict.actual_json && row.actual_json) db.prepare('UPDATE player_predictions SET actual_json = ?, actual_recorded_at = ? WHERE id = ?').run(row.actual_json, row.actual_recorded_at, conflict.id);
      db.prepare('DELETE FROM player_predictions WHERE id = ?').run(row.id);
    }
  }

  db.prepare('UPDATE player_injury_reports SET canonical_player_id = ? WHERE canonical_player_id = ?').run(targetId, sourceId);
  if (preferredName && preferredName !== target.displayName) db.prepare('UPDATE canonical_players SET display_name = ? WHERE id = ?').run(preferredName, targetId);
  db.prepare('DELETE FROM canonical_players WHERE id = ?').run(sourceId);
  return {merged: true, sourceId, targetId};
}

function reconcileNearNameDuplicates(db, {provider = null, season = null, limit = 1000} = {}) {
  const clauses = ["p.sport = 'basketball'", 'a.canonical_team_id IS NOT NULL'];
  const args = [];
  if (provider) { clauses.push('a.provider = ?'); args.push(provider); }
  if (season) { clauses.push('a.season = ?'); args.push(season); }
  const aliases = db.prepare(`SELECT a.provider, a.provider_player_id AS providerPlayerId, a.season, a.canonical_player_id AS sourceId,
      a.provider_name AS providerName, a.canonical_team_id AS teamId
    FROM player_aliases a JOIN canonical_players p ON p.id = a.canonical_player_id
    WHERE ${clauses.join(' AND ')} ORDER BY a.provider, a.provider_player_id LIMIT ?`).all(...args, Math.max(1, Math.min(5000, Number(limit) || 1000)));
  const mergedPairs = new Set();
  let merged = 0;
  let skipped = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const alias of aliases) {
      const source = db.prepare('SELECT id, display_name AS displayName FROM canonical_players WHERE id = ?').get(alias.sourceId);
      if (!source) continue;
      const candidates = db.prepare(`SELECT DISTINCT p.id, p.display_name AS displayName
        FROM canonical_players p JOIN player_aliases other ON other.canonical_player_id = p.id
        WHERE p.sport = 'basketball' AND p.id <> ? AND other.season = ? AND other.canonical_team_id = ?`).all(alias.sourceId, alias.season, alias.teamId)
        .filter(candidate => nearNameMatch(alias.providerName, candidate.displayName));
      if (candidates.length !== 1) { if (candidates.length > 1) skipped++; continue; }
      const target = candidates[0];
      const pair = [alias.sourceId, target.id].sort().join(':');
      if (mergedPairs.has(pair)) continue;
      const result = mergeCanonicalPlayer(db, {sourceId: alias.sourceId, targetId: target.id, preferredName: alias.provider === 'espn-schedule' ? alias.providerName : target.displayName});
      if (result.merged) { merged++; mergedPairs.add(pair); }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {merged, skipped};
}

function reconcileReviewedPlayerAliases(db, {provider = null, season = null, overrides = loadAliasOverrides()} = {}) {
  const rows = (Array.isArray(overrides) ? overrides : []).filter(row =>
    row && (!provider || row.provider === provider) && (!season || row.season === season));
  let merged = 0;
  let updated = 0;
  let skipped = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const override of rows) {
      const alias = db.prepare('SELECT canonical_player_id AS canonicalPlayerId FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?')
        .get(override.provider, override.providerPlayerId, override.season);
      if (!alias) { skipped++; continue; }
      if (alias.canonicalPlayerId !== override.canonicalPlayerId) {
        const source = db.prepare('SELECT id FROM canonical_players WHERE id = ?').get(alias.canonicalPlayerId);
        const target = db.prepare('SELECT id FROM canonical_players WHERE id = ?').get(override.canonicalPlayerId);
        if (!source || !target) { skipped++; continue; }
        const result = mergeCanonicalPlayer(db, {sourceId: source.id, targetId: target.id});
        if (!result.merged) { skipped++; continue; }
        merged++;
      }
      const result = db.prepare(`UPDATE player_aliases SET canonical_player_id = ?, resolution = 'reviewed', confidence = 0.95,
          source_url = COALESCE(?, source_url)
        WHERE provider = ? AND provider_player_id = ? AND season = ?`)
        .run(override.canonicalPlayerId, override.sourceUrl || null, override.provider, override.providerPlayerId, override.season);
      updated += result.changes;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {merged, updated, skipped};
}

module.exports = {unresolvedPlayerIdentities, listUnresolvedPlayerIdentities: unresolvedPlayerIdentities, reconcileUnresolvedPlayerIdentities, reconcileNearNameDuplicates, reconcileReviewedPlayerAliases, mergeCanonicalPlayer};
