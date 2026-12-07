'use strict';

// Headshots for basketball players. The schedule import stores each player's ESPN athlete id in player_aliases,
// and ESPN serves headshots by that id. An alias is used only when a person reviewed it, it came from a provider
// id, or its name matches the stored name. A wrong identity must never show the wrong face, so every other player
// gets no URL and the client shows initials instead.

const {nameKey} = require('./player-names');

const SCHEDULE_PROVIDER = 'espn-schedule';
const ATHLETE_ID = /^\d{1,12}$/;

// ESPN headshots are 600x436 PNGs (about 200 KB). The plain path ignores size query parameters,
// so small avatars go through ESPN's image combiner, which returns a resized copy (120 wide is about 12 KB).
const HEADSHOT_ASPECT = 436 / 600;
const headshotUrl = (athleteId, size = 120) => {
  const original = `/i/headshots/nba/players/full/${athleteId}.png`;
  const width = [120, 240, 600].includes(Number(size)) ? Number(size) : 120;
  if (width === 600) return `https://a.espncdn.com${original}`;
  return `https://a.espncdn.com/combiner/i?img=${original}&w=${width}&h=${Math.round(width * HEADSHOT_ASPECT)}`;
};

// Names are compared with the shared player-name key ("Royce O'Neale" = "Royce O-Neale",
// "Jaime Jaquez-Jr." = "Jaime Jaquez Jr.") against both the identity name and the public name.
function trustedAlias(row) {
  if (row.resolution === 'reviewed' || row.resolution === 'provider-id') return true;
  const provider = nameKey(row.providerName);
  return provider !== '' && [row.displayName, row.preferredName].some(name => name && nameKey(name) === provider);
}

// Returns {canonicalPlayerId: url}. Players without a trusted id are left out.
function listPlayerPhotos(db, {sport = 'basketball'} = {}) {
  if (sport !== 'basketball') return {};
  const rows = db.prepare(`SELECT c.id AS playerId, c.display_name AS displayName, c.preferred_name AS preferredName,
      a.provider_player_id AS athleteId, a.provider_name AS providerName, a.resolution AS resolution
    FROM player_aliases a
    JOIN canonical_players c ON c.id = a.canonical_player_id
    WHERE a.provider = ? AND c.sport = ? AND a.resolution <> 'unresolved'`).all(SCHEDULE_PROVIDER, sport);
  const photos = {};
  for (const row of rows) {
    if (photos[row.playerId] || !ATHLETE_ID.test(String(row.athleteId))) continue;
    if (trustedAlias(row)) photos[row.playerId] = headshotUrl(row.athleteId);
  }
  return photos;
}

module.exports = {listPlayerPhotos, headshotUrl};
