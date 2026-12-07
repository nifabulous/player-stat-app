'use strict';

// One way to compare player names across providers (ESPN, Flashscore, hoopR,
// Basketball-Reference). Each source formats names differently:
//   "Royce O-Neale" / "Royce O'Neale", "Aj Johnson" / "A.J. Johnson" / "AJ Johnson",
//   "Jaime Jaquez-Jr." / "Jaime Jaquez Jr.", "Bobby Portis" / "Bobby Portis Jr."
// A key absorbs formatting only. Nicknames and legal names ("Airious Bailey" /
// "Ace Bailey") are linked through player_aliases, never guessed from spelling.

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);

function nameKey(value) {
  const tokens = String(value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    // Irish O-prefix: "O-Neale", "O'Neale" and "ONeale" are one surname.
    .replace(/\bo['’-](?=[a-z])/g, 'o')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  // Initials: "a j johnson" and "aj johnson" are one first name.
  const merged = [];
  for (const token of tokens) {
    const previous = merged.at(-1);
    if (token.length === 1 && previous && /^[a-z]+$/.test(previous) && previous.length <= 2 && merged.length === 1) merged[0] = previous + token;
    else merged.push(token);
  }
  while (merged.length > 1 && SUFFIXES.has(merged.at(-1))) merged.pop();
  return merged.join(' ');
}

// canonical player id -> Set of name keys (display name, preferred name, and every
// resolved provider alias in any season). Unresolved aliases are not identity evidence.
function playerNameKeys(db, {sport = 'basketball'} = {}) {
  const keys = new Map();
  const add = (id, name) => {
    const key = nameKey(name);
    if (!key) return;
    if (!keys.has(id)) keys.set(id, new Set());
    keys.get(id).add(key);
  };
  const columns = db.prepare('PRAGMA table_info(canonical_players)').all().map(column => column.name);
  const preferred = columns.includes('preferred_name') ? ', preferred_name AS preferredName' : '';
  for (const row of db.prepare(`SELECT id, display_name AS displayName${preferred} FROM canonical_players WHERE sport = ?`).all(sport)) {
    add(row.id, row.displayName);
    if (row.preferredName) add(row.id, row.preferredName);
  }
  // A record holding two different athletes from one provider in one season has fused two people
  // (for example Jalen and Jaylin Williams). Its aliases cannot vouch for anything, so it matches
  // on its own name only until the identity is repaired.
  const fused = new Set(db.prepare(`SELECT a.canonical_player_id AS id FROM player_aliases a
    JOIN canonical_players p ON p.id = a.canonical_player_id
    WHERE p.sport = ? AND a.resolution <> 'unresolved'
    GROUP BY a.canonical_player_id, a.provider, a.season HAVING COUNT(DISTINCT a.provider_player_id) > 1`).all(sport).map(row => row.id));
  for (const row of db.prepare(`SELECT a.canonical_player_id AS id, a.provider_name AS name FROM player_aliases a
    JOIN canonical_players p ON p.id = a.canonical_player_id
    WHERE p.sport = ? AND a.resolution <> 'unresolved'`).all(sport)) {
    if (!fused.has(row.id)) add(row.id, row.name);
  }
  return keys;
}

// Resolves a historical dataset's player name to one cross-season identity: the canonical
// player when exactly one owns that name, otherwise the name key itself.
function identityKeyResolver(db, {sport = 'basketball'} = {}) {
  const owners = new Map();
  for (const [id, keys] of playerNameKeys(db, {sport})) {
    for (const key of keys) {
      if (!owners.has(key)) owners.set(key, new Set());
      owners.get(key).add(id);
    }
  }
  return name => {
    const key = nameKey(name);
    if (!key) return '';
    const ids = owners.get(key);
    return ids && ids.size === 1 ? `player:${[...ids][0]}` : `name:${key}`;
  };
}

// Sets canonical_players.preferred_name, the name shown in the app. ESPN's public name wins
// ("OG Anunoby", "Jaime Jaquez Jr.", "LeBron James") when the record has exactly one ESPN athlete
// for the season; otherwise the reviewed Basketball-Reference roster name; otherwise nothing, and
// the page falls back to display_name. Returns how many rows changed.
function refreshPreferredNames(db, {season, sport = 'basketball'} = {}) {
  const aliasNames = (provider, extra = '') => db.prepare(`SELECT a.canonical_player_id AS id,
      COUNT(DISTINCT a.provider_player_id) AS ids, MAX(a.provider_name) AS name
    FROM player_aliases a JOIN canonical_players p ON p.id = a.canonical_player_id
    WHERE p.sport = ? AND a.season = ? AND a.provider = ? AND a.resolution <> 'unresolved' ${extra}
    GROUP BY a.canonical_player_id`).all(sport, season, provider);
  const espn = new Map(aliasNames('espn-schedule').filter(row => row.ids === 1).map(row => [row.id, row.name]));
  const roster = new Map(aliasNames('basketball-reference', "AND a.resolution = 'reviewed'").filter(row => row.ids === 1).map(row => [row.id, row.name]));
  const update = db.prepare('UPDATE canonical_players SET preferred_name = ? WHERE id = ? AND preferred_name IS NOT ?');
  let changed = 0;
  for (const {id} of db.prepare('SELECT id FROM canonical_players WHERE sport = ?').all(sport)) {
    const preferred = espn.get(id) || roster.get(id) || null;
    if (!preferred) continue;
    changed += update.run(preferred, id, preferred).changes;
  }
  return changed;
}

module.exports = {nameKey, playerNameKeys, identityKeyResolver, refreshPreferredNames};
