'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {openDb, readSport} = require('../server/db');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(ROOT, 'data', 'app.db');
const DEFAULT_OUTPUT = path.join(ROOT, 'docs', 'basketball-player-positions-2026-27.md');

function option(name, fallback) {
  const prefix = `--${name}=`;
  const arg = process.argv.find(value => value.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : fallback;
}

function markdown(value) {
  return String(value ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ');
}

function positionLabel(row) {
  if (!row) return 'Unknown';
  return [row.primary_position, row.secondary_position].filter(Boolean).join(' / ') || 'Unknown';
}

function confidenceLabel(value) {
  if (value === null || value === undefined) return '—';
  return `${Math.round(Number(value) * 100)}%`;
}

function buildReport(raw, positionRows, {generatedAt}) {
  const teamNames = new Map(raw.teams.map(team => [team.id, team.name]));
  const positions = new Map(positionRows.map(row => [row.player_id, row]));
  const rows = raw.players
    .map(player => {
      const canonical = positions.get(player.id);
      return {
        team: teamNames.get(player.teamId) || 'Unassigned team',
        name: player.name,
        id: player.id,
        appPosition: player.pos || 'Unknown',
        canonicalPosition: positionLabel(canonical),
        source: canonical?.source || 'dataset',
        confidence: confidenceLabel(canonical?.confidence),
      };
    })
    .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const counts = new Map();
  for (const row of rows) counts.set(row.appPosition, (counts.get(row.appPosition) || 0) + 1);
  const countText = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([position, count]) => `**${position}:** ${count}`)
    .join(' · ');
  const unknown = rows.filter(row => row.appPosition === 'Unknown' || row.canonicalPosition === 'Unknown').length;

  const lines = [
    `# Basketball player positions — ${markdown(raw.meta.season || 'current season')}`,
    '',
    `> Generated ${generatedAt} from the app's current basketball dataset (${markdown(raw.meta.source || 'unknown source')}). Dataset sync: ${markdown(raw.meta.syncedAt || 'unknown')}.`,
    '',
    'This is a review worksheet, not a claim that every stored position is correct. The app position is what the current player dataset exposes. The canonical position record is the separate position table used by the data pipeline. Please use the final column to provide the verified position (for example `PG`, `SG`, `SF`, `PF`, `C`, or a secondary position such as `SF / PF`).',
    '',
    `**Players:** ${rows.length} · **Position values:** ${countText || 'none'} · **Rows needing a position check:** ${unknown}`,
    '',
    '| Team | Player | Player ID | App current position | Canonical position record | Source | Confidence | Your verified position |',
    '|---|---|---|---|---|---|---:|---|',
    ...rows.map(row => `| ${markdown(row.team)} | ${markdown(row.name)} | \`${markdown(row.id)}\` | ${markdown(row.appPosition)} | ${markdown(row.canonicalPosition)} | ${markdown(row.source)} | ${markdown(row.confidence)} | |`),
    '',
    '## How to send corrections back',
    '',
    'Reply with one correction per line in this format:',
    '',
    '```text',
    'Player name — current app position → verified position',
    '```',
    '',
    'Keep the player ID when two players have similar names. After review, the corrections can be recorded in the position override file with a source URL and review note.',
    '',
  ];
  return lines.join('\n');
}

function main() {
  const output = path.resolve(ROOT, option('output', DEFAULT_OUTPUT));
  const db = openDb(DB_FILE, {migrate: false});
  const raw = readSport(db, 'basketball');
  const season = option('season', raw.meta.season || '2026/27');
  const positionRows = db.prepare(`
    SELECT player_id, primary_position, secondary_position, source, confidence
      FROM player_positions
     WHERE season = ?
  `).all(season);
  const report = buildReport(raw, positionRows, {generatedAt: new Date().toISOString()});
  fs.mkdirSync(path.dirname(output), {recursive: true});
  fs.writeFileSync(output, report);
  console.log(`Wrote ${output} (${raw.players.length} players, ${positionRows.length} canonical position rows)`);
}

if (require.main === module) main();

module.exports = {buildReport, positionLabel};
