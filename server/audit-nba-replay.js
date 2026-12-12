'use strict';

const fs = require('node:fs');
const readline = require('node:readline');
const {eligibleForecasts, productionAudit} = require('./nba-forecast-audit');

async function replayAudit(input) {
  const groups = new Map();
  for await (const line of readline.createInterface({input, crlfDelay: Infinity})) {
    if (!line.trim()) continue;
    const item = JSON.parse(line);
    if (item.sport !== 'basketball' || item.league !== 'NBA' || !item.playerId || !item.gameId ||
        !item.modelVersion || !item.modelName || !item.season || !item.forecast?.production) {
      throw new Error('Expected an NBA prediction replay with model, season and player identifiers');
    }
    const key = JSON.stringify([item.season, item.modelName, item.modelVersion]);
    if (!groups.has(key)) groups.set(key, []);
    const rows = eligibleForecasts([{id: item.predictionId, playerId: item.playerId, gameId: item.gameId,
      generatedAt: item.generatedAt, cutoffAt: item.cutoffAt, scheduledAt: item.scheduledAt,
      actual: item.actual, recordedAt: item.actualRecordedAt, recent: item.featureSnapshot?.recent,
      minutes: item.forecast.minutes, production: item.forecast.production}]);
    groups.get(key).push(...rows);
  }
  return [...groups].map(([key, rows]) => {
    const [season, modelName, modelVersion] = JSON.parse(key);
    rows.sort((a, b) => Date.parse(a.generatedAt) - Date.parse(b.generatedAt) || String(a.id).localeCompare(String(b.id)));
    return {season, modelName, modelVersion, production: productionAudit(rows)};
  });
}

if (require.main === module) {
  if (!process.argv[2]) throw new Error('Pass the path to an NBA JSONL replay');
  replayAudit(fs.createReadStream(process.argv[2])).then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = {replayAudit};
