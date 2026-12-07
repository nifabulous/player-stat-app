'use strict';

// Match-level football data. Legacy blob snapshots are still supported for compatibility, while
// canonical football seasons are projected into the same response shape by football-table-store.

const sumOrNull = (lines, get) => {
  if (!lines.length) return null;
  const values = lines.map(line => Number(get(line)));
  return values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null;
};

const rateOrNull = (top, bottom) => (top === null || bottom === null || bottom === 0 ? null : top / bottom * 100);

// The import stores player xG multiplied by 10 (see server/providers/fbref.js). Undo that here.
const xgOf = value => (value === null || value === undefined ? null : Number(value) / 10);

function datasetInfo(snapshot) {
  return {
    id: snapshot.id,
    sport: snapshot.sport,
    competition: snapshot.competition,
    season: snapshot.season,
    source: snapshot.source,
  };
}

function teamNameMap(snapshot) {
  return new Map((snapshot.data.dataset?.teams || []).map(team => [team.id, team.name]));
}

// matches[].teams is [home, away] in the import.
function matchSides(match, names) {
  const [homeId, awayId] = match.teams;
  const side = teamId => ({
    id: teamId,
    name: names.get(teamId) || 'Team name not listed',
    lines: match.lines.filter(line => line.teamId === teamId),
  });
  return {home: side(homeId), away: side(awayId)};
}

function goalsOf(side) {
  return sumOrNull(side.lines, line => line.counts?.g);
}

function matchesOf(snapshot) {
  // Flashscore can publish the final score before its player-stat feed. Keep
  // those matches visible in Match Center; aggregate player figures remain
  // null until lines are available.
  return (snapshot.data.matches || []).filter(match =>
    (Array.isArray(match.lines) && match.lines.length > 0) ||
    (match.score && Number.isFinite(match.score.home) && Number.isFinite(match.score.away)) ||
    match.status === 'scheduled');
}

function listFootballMatches(snapshot) {
  const names = teamNameMap(snapshot);
  const matches = matchesOf(snapshot).map(match => {
    const {home, away} = matchSides(match, names);
    const score = match.score && Number.isFinite(match.score.home) && Number.isFinite(match.score.away)
      ? match.score
      : {home: goalsOf(home), away: goalsOf(away)};
    return {
      id: match.id,
      date: match.date,
      ...(match.status ? {status: match.status} : {}),
      home: {id: home.id, name: home.name},
      away: {id: away.id, name: away.name},
      goals: score,
    };
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.id).localeCompare(String(b.id)));
  return {dataset: datasetInfo(snapshot), matches};
}

function playerLine(line) {
  const c = line.counts || {};
  return {
    playerId: line.playerId,
    name: line.name,
    pos: line.pos,
    minutes: c.min ?? null,
    goals: c.g ?? null,
    assists: c.a ?? null,
    shots: c.sh ?? null,
    onTarget: c.sot ?? null,
    xg: xgOf(c.xgT),
    yellowCards: c.yc ?? null,
    redCards: c.rc ?? null,
  };
}

function teamFigures(lines) {
  const counts = key => line => line.counts?.[key];
  const passesCompleted = sumOrNull(lines, counts('pcomp'));
  const passesAttempted = sumOrNull(lines, counts('pa'));
  return {
    goals: sumOrNull(lines, counts('g')),
    shots: sumOrNull(lines, counts('sh')),
    shotsOnTarget: sumOrNull(lines, counts('sot')),
    xg: xgOf(sumOrNull(lines, counts('xgT'))),
    passesCompleted,
    passesAttempted,
    passCompletion: rateOrNull(passesCompleted, passesAttempted),
    tackles: sumOrNull(lines, counts('tk')),
    interceptions: sumOrNull(lines, counts('ic')),
    fouls: sumOrNull(lines, counts('fo')),
    offsides: sumOrNull(lines, counts('off')),
    yellowCards: sumOrNull(lines, counts('yc')),
    redCards: sumOrNull(lines, counts('rc')),
    keyPasses: sumOrNull(lines, counts('kp')),
  };
}

function footballMatchDetail(snapshot, matchId) {
  const match = matchesOf(snapshot).find(item => item.id === matchId);
  if (!match) return null;
  const names = teamNameMap(snapshot);
  const {home, away} = matchSides(match, names);
  const side = team => {
    const players = team.lines.map(playerLine)
      .sort((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0) || a.name.localeCompare(b.name));
    const teamIndex = home.id === team.id ? 0 : 1;
    const scored = match.score && Number.isFinite(match.score.home) && Number.isFinite(match.score.away)
      ? match.score[teamIndex === 0 ? 'home' : 'away']
      : goalsOf(team);
    return {id: team.id, name: team.name, goals: scored, figures: teamFigures(team.lines), players};
  };
  return {
    dataset: datasetInfo(snapshot),
    match: {
      id: match.id,
      date: match.date,
      ...(match.status ? {status: match.status} : {}),
      home: side(home),
      away: side(away),
    },
    goalsNote: 'Official source scores are used where available. If unavailable, goals are summed from player goals. Own goals are not included in that fallback.',
  };
}

// Football datasets that carry match-level lines. Counts come from SQL, so no dataset body is parsed here.
// Football datasets that carry match-level lines. Match counts are cached by row identity (id and import time), like the history listing,
// so the page does not re-measure the large JSON bodies on every load.
const footballCountCaches = new WeakMap();

function listFootballMatchDatasets(db) {
  const {hasCanonicalTables, listFootballMatchDatasets: listCanonical} = require('./football-table-store');
  if (hasCanonicalTables(db)) {
    const canonical = listCanonical(db);
    const legacy = db.prepare(`SELECT h.id, h.competition, h.season, h.source, h.imported_at AS importedAt
      FROM historical_datasets h LEFT JOIN football_blob_migrations bm ON bm.blob_id = h.id
      WHERE h.sport = 'football' AND (bm.parity_status IS NULL OR bm.parity_status <> 'passed')
      ORDER BY h.competition, h.season DESC`).all();
    const countMatches = db.prepare("SELECT json_array_length(data, '$.matches') AS matchCount FROM historical_datasets WHERE id = ?");
    return [...canonical, ...legacy.map(row => ({...row, matchCount: countMatches.get(row.id).matchCount}))]
      .filter(row => row.matchCount > 0).sort((a, b) => Number(a.id) - Number(b.id));
  }
  const rows = db.prepare(`SELECT id, competition, season, source, imported_at AS importedAt
    FROM historical_datasets WHERE sport = 'football' ORDER BY competition, season DESC`).all();
  if (!footballCountCaches.has(db)) footballCountCaches.set(db, new Map());
  const cache = footballCountCaches.get(db);
  const countMatches = db.prepare("SELECT json_array_length(data, '$.matches') AS matchCount FROM historical_datasets WHERE id = ?");
  const current = new Set();
  const listed = [];
  for (const row of rows) {
    const key = `${row.id}|${row.importedAt}`;
    current.add(key);
    if (!cache.has(key)) cache.set(key, countMatches.get(row.id).matchCount);
    const matchCount = cache.get(key);
    if (matchCount > 0) listed.push({id: row.id, competition: row.competition, season: row.season, source: row.source, importedAt: row.importedAt, matchCount});
  }
  for (const key of cache.keys()) if (!current.has(key)) cache.delete(key);
  return listed;
}

module.exports = {listFootballMatches, footballMatchDetail, listFootballMatchDatasets};
