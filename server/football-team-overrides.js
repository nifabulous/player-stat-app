'use strict';

// Reviewed decisions that a source team is an existing entity, kept in data/football-team-link-overrides.json so every
// import honours them. Team linking works within one competition and season, so a club that already exists under
// another source's name (West Brom and West Bromwich Albion) would otherwise be created a second time when a new
// competition is first imported.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_FILE = path.join(__dirname, '..', 'data', 'football-team-link-overrides.json');

function validate(entry, index) {
  const where = `football team link override #${index + 1}`;
  const text = value => typeof value === 'string' && value.trim() !== '';
  if (!entry || typeof entry !== 'object') throw new Error(`${where} must be an object`);
  if (!text(entry.source) || !text(entry.sourceTeamId)) throw new Error(`${where} needs source and sourceTeamId`);
  if (!entry.sameAs || !text(entry.sameAs.source) || !text(entry.sameAs.sourceTeamId)) throw new Error(`${where} needs sameAs.source and sameAs.sourceTeamId`);
  if (entry.source === entry.sameAs.source && entry.sourceTeamId === entry.sameAs.sourceTeamId) throw new Error(`${where} links a team to itself`);
  return {source: entry.source, sourceTeamId: entry.sourceTeamId, sameAs: {source: entry.sameAs.source, sourceTeamId: entry.sameAs.sourceTeamId}};
}

function loadTeamLinkOverrides({file = DEFAULT_FILE} = {}) {
  if (!fs.existsSync(file)) return [];
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { throw new Error(`${file} is not valid JSON: ${error.message}`); }
  if (!Array.isArray(parsed)) throw new Error(`${file} must contain an array`);
  return parsed.map(validate);
}

module.exports = {loadTeamLinkOverrides, DEFAULT_FILE};
