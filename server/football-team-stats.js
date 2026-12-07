'use strict';

// Parses and persists match-level team statistics (corners, cards, shots, fouls, xG)
// into `football_match_team_stats` from Flashscore `df_st_1_` feeds and canonical
// player box-score aggregates.

const {FEED_HOST, DEFAULT_HEADERS, fetchText} = (() => {
  // Lazy-avoid circular require at module load; callers can pass fetchImpl/headers.
  return {
    FEED_HOST: process.env.PSL_FLASHSCORE_FEED_HOST || 'https://local-global.flashscore.ninja',
    DEFAULT_HEADERS: {
      'user-agent': 'Mozilla/5.0 (compatible; PlayerStatLab/1.0)',
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      origin: 'https://www.flashscore.com',
      referer: 'https://www.flashscore.com/',
      'x-fsign': process.env.PSL_FLASHSCORE_FEED_SIGN || 'SW9D1eZo',
    },
    fetchText: null,
  };
})();
const {fetchWithTimeout} = require('./providers/fetch-utils');

function numberOrNull(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  if (!text || text === '-') return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function intOrNull(raw) {
  const parsed = numberOrNull(raw);
  return parsed === null ? null : Math.trunc(parsed);
}

// Parse only the full-match ("SE÷Match") section of Flashscore's `df_st_1_` feed.
function parseFlashscoreTeamStats(feed = '') {
  const text = String(feed || '');
  if (!text.trim()) return null;
  const sections = text.split(/(?:^|~)SE÷/);
  let matchSection = '';
  for (const part of sections) {
    if (!part) continue;
    if (/^Match(?:¬|$)/i.test(part)) {
      matchSection = part;
      break;
    }
  }
  if (!matchSection) matchSection = text.split(/(?:^|~)SE÷(?:1st|2nd)\s*Half/i)[0] || '';
  if (!matchSection) return null;

  const home = {shots: null, shotsOnTarget: null, corners: null, fouls: null, yellowCards: null, redCards: null, xg: null};
  const away = {shots: null, shotsOnTarget: null, corners: null, fouls: null, yellowCards: null, redCards: null, xg: null};
  let foundAny = false;

  for (const block of matchSection.split('~')) {
    if (!block.includes('SG÷')) continue;
    const label = (block.match(/(?:^|¬)SG÷([^¬]*)/)?.[1] || '').trim().toLowerCase();
    const statId = (block.match(/(?:^|¬)SD÷([^¬]*)/)?.[1] || '').trim();
    const homeRaw = block.match(/(?:^|¬)SH÷([^¬]*)/)?.[1];
    const awayRaw = block.match(/(?:^|¬)SI÷([^¬]*)/)?.[1];
    if (!label) continue;

    if (statId === '432' || label === 'expected goals (xg)') {
      home.xg = numberOrNull(homeRaw);
      away.xg = numberOrNull(awayRaw);
      foundAny = true;
    } else if (statId === '34' || label === 'total shots') {
      home.shots = intOrNull(homeRaw);
      away.shots = intOrNull(awayRaw);
      foundAny = true;
    } else if (statId === '13' || label === 'shots on target') {
      home.shotsOnTarget = intOrNull(homeRaw);
      away.shotsOnTarget = intOrNull(awayRaw);
      foundAny = true;
    } else if (statId === '16' || label === 'corner kicks' || label === 'corners') {
      home.corners = intOrNull(homeRaw);
      away.corners = intOrNull(awayRaw);
      foundAny = true;
    } else if (statId === '21' || label === 'fouls') {
      home.fouls = intOrNull(homeRaw);
      away.fouls = intOrNull(awayRaw);
      foundAny = true;
    } else if (statId === '23' || label === 'yellow cards') {
      home.yellowCards = intOrNull(homeRaw);
      away.yellowCards = intOrNull(awayRaw);
      foundAny = true;
    } else if (statId === '24' || label === 'red cards') {
      home.redCards = intOrNull(homeRaw);
      away.redCards = intOrNull(awayRaw);
      foundAny = true;
    }
  }
  if (!foundAny) return null;
  // Flashscore omits `Yellow cards` / `Red cards` rows in `df_st_1_` when both teams had 0.
  // Only infer 0 cards when other Match stats exist and red/yellow was omitted rather than failing to fetch.
  if (home.yellowCards !== null && away.yellowCards !== null) {
    if (home.redCards === null) home.redCards = 0;
    if (away.redCards === null) away.redCards = 0;
  }
  return {home, away};
}

async function fetchFlashscoreTeamStats(eventId, {fetchImpl = globalThis.fetch, feedHost = FEED_HOST} = {}) {
  if (!eventId) return null;
  const cleanId = String(eventId).replace(/^flashscore-football-match-/, '');
  const url = `${feedHost}/2/x/feed/df_st_1_${encodeURIComponent(cleanId)}`;
  const response = await fetchWithTimeout(fetchImpl, url, {headers: DEFAULT_HEADERS});
  if (!response.ok) {
    const error = new Error(`Flashscore team stats returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const text = await response.text();
  return parseFlashscoreTeamStats(text);
}

function writeMatchTeamStats(db, {matchId, homeTeamId, awayTeamId, source, teamStats}) {
  if (!teamStats || !teamStats.home || !teamStats.away) return 0;
  const stmt = db.prepare(`INSERT INTO football_match_team_stats
    (match_id, team_id, source, shots, shots_on_target, corners, fouls, yellow_cards, red_cards, xg)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(match_id, team_id, source) DO UPDATE SET
      shots = COALESCE(excluded.shots, football_match_team_stats.shots),
      shots_on_target = COALESCE(excluded.shots_on_target, football_match_team_stats.shots_on_target),
      corners = COALESCE(excluded.corners, football_match_team_stats.corners),
      fouls = COALESCE(excluded.fouls, football_match_team_stats.fouls),
      yellow_cards = COALESCE(excluded.yellow_cards, football_match_team_stats.yellow_cards),
      red_cards = COALESCE(excluded.red_cards, football_match_team_stats.red_cards),
      xg = COALESCE(excluded.xg, football_match_team_stats.xg)`);
  let written = 0;
  for (const [side, teamId] of [['home', homeTeamId], ['away', awayTeamId]]) {
    const row = teamStats[side];
    if (!row) continue;
    stmt.run(
      matchId, teamId, source,
      row.shots ?? null, row.shotsOnTarget ?? null, row.corners ?? null, row.fouls ?? null,
      row.yellowCards ?? null, row.redCards ?? null, row.xg ?? null,
    );
    written += 1;
  }
  return written;
}

// Aggregates canonical `football_player_lines` into `football_match_team_stats` for matches
// that already have player lines (shots, fouls, cards, xG). Leaves `corners` NULL so missing
// corner counts are never fabricated.
function backfillTeamStatsFromPlayerLines(db, {seasonLabels = null, source = null, limit = 50000} = {}) {
  const where = ["m.status = 'finished'", 'm.lines_source IS NOT NULL'];
  const params = [];
  if (Array.isArray(seasonLabels) && seasonLabels.length) {
    where.push(`s.label IN (${seasonLabels.map(() => '?').join(', ')})`);
    params.push(...seasonLabels);
  }
  if (source) {
    where.push('l.source = ?');
    params.push(source);
  } else {
    where.push('l.source = m.lines_source');
  }
  const rows = db.prepare(`SELECT l.match_id AS matchId, l.team_id AS teamId, l.source,
      CASE WHEN COUNT(l.shots) > 0 THEN SUM(l.shots) ELSE NULL END AS shots,
      CASE WHEN COUNT(l.shots_on_target) > 0 THEN SUM(l.shots_on_target) ELSE NULL END AS shotsOnTarget,
      CASE WHEN COUNT(l.fouls) > 0 THEN SUM(l.fouls) ELSE NULL END AS fouls,
      CASE WHEN COUNT(l.yellow_cards) > 0 THEN SUM(l.yellow_cards) ELSE NULL END AS yellowCards,
      CASE WHEN COUNT(l.red_cards) > 0 THEN SUM(l.red_cards) ELSE NULL END AS redCards,
      CASE WHEN COUNT(l.xg) > 0 THEN ROUND(SUM(l.xg), 4) ELSE NULL END AS xg
    FROM football_player_lines l
    JOIN football_matches m ON m.id = l.match_id
    JOIN football_seasons s ON s.id = m.season_id
    WHERE ${where.join(' AND ')}
      AND NOT EXISTS (
        SELECT 1 FROM football_match_team_stats ts
        WHERE ts.match_id = l.match_id AND ts.team_id = l.team_id AND ts.source = l.source
      )
    GROUP BY l.match_id, l.team_id, l.source
    LIMIT ?`).all(...params, Math.max(1, Number(limit) || 50000));
  const insert = db.prepare(`INSERT INTO football_match_team_stats
    (match_id, team_id, source, shots, shots_on_target, corners, fouls, yellow_cards, red_cards, xg)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
    ON CONFLICT(match_id, team_id, source) DO UPDATE SET
      shots = COALESCE(football_match_team_stats.shots, excluded.shots),
      shots_on_target = COALESCE(football_match_team_stats.shots_on_target, excluded.shots_on_target),
      fouls = COALESCE(football_match_team_stats.fouls, excluded.fouls),
      yellow_cards = COALESCE(football_match_team_stats.yellow_cards, excluded.yellow_cards),
      red_cards = COALESCE(football_match_team_stats.red_cards, excluded.red_cards),
      xg = COALESCE(football_match_team_stats.xg, excluded.xg)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      insert.run(row.matchId, row.teamId, row.source, row.shots, row.shotsOnTarget, row.fouls, row.yellowCards, row.redCards, row.xg);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {rowsWritten: rows.length};
}

async function backfillFlashscoreTeamStats(db, {
  onlyQuoted = true, seasonLabels = null, limit = 500, concurrency = 4, fetchImpl = globalThis.fetch,
} = {}) {
  const where = ["m.status = 'finished'", "sm.source = 'flashscore'"];
  const params = [];
  if (onlyQuoted) {
    where.push('EXISTS (SELECT 1 FROM football_market_quotes q WHERE q.match_id = m.id)');
  }
  if (Array.isArray(seasonLabels) && seasonLabels.length) {
    where.push(`s.label IN (${seasonLabels.map(() => '?').join(', ')})`);
    params.push(...seasonLabels);
  }
  const targets = db.prepare(`SELECT m.id AS matchId, m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId,
      MIN(REPLACE(sm.source_match_id, 'flashscore-football-match-', '')) AS eventId
    FROM football_matches m
    JOIN football_seasons s ON s.id = m.season_id
    JOIN football_source_matches sm ON sm.match_id = m.id AND sm.source = 'flashscore'
    WHERE ${where.join(' AND ')}
      AND NOT EXISTS (
        SELECT 1 FROM football_match_team_stats ts
        WHERE ts.match_id = m.id AND ts.corners IS NOT NULL
      )
    GROUP BY m.id
    ORDER BY m.match_date DESC, m.id DESC
    LIMIT ?`).all(...params, Math.max(1, Number(limit) || 500));

  let cursor = 0;
  let fetched = 0;
  let written = 0;
  const warnings = [];
  async function worker() {
    while (cursor < targets.length) {
      const target = targets[cursor++];
      try {
        const stats = await fetchFlashscoreTeamStats(target.eventId, {fetchImpl});
        fetched += 1;
        if (stats) {
          written += writeMatchTeamStats(db, {
            matchId: target.matchId,
            homeTeamId: target.homeTeamId,
            awayTeamId: target.awayTeamId,
            source: 'flashscore',
            teamStats: stats,
          });
        }
      } catch (error) {
        if (error?.status === 403 || error?.status === 429) throw error;
        warnings.push({matchId: target.matchId, eventId: target.eventId, error: error.message});
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(Math.max(1, Number(concurrency) || 4), Math.max(1, targets.length))}, worker));
  return {targets: targets.length, fetched, rowsWritten: written, warnings};
}

module.exports = {
  parseFlashscoreTeamStats,
  fetchFlashscoreTeamStats,
  writeMatchTeamStats,
  backfillTeamStatsFromPlayerLines,
  backfillFlashscoreTeamStats,
};
