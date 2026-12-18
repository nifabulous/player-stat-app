'use strict';

const ALLOWED_CODES = new Set(['ALL', 'MINUTES_ERROR', 'BLOWOUT', 'LARGE_VARIANCE', 'NORMAL_VARIANCE', 'UNKNOWN']);

const CODE_LABELS = Object.freeze({
  MINUTES_ERROR: 'Material minutes miss (5+ min)',
  BLOWOUT: 'Blowout game script (20+ margin)',
  LARGE_VARIANCE: 'Large stat variance',
  NORMAL_VARIANCE: 'Normal variance',
  UNKNOWN: 'Missing or unverified actuals',
});

function parseJson(text, fallback = null) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function roundOrNull(value, decimals = 2) {
  return value === null || !Number.isFinite(value) ? null : Number(value.toFixed(decimals));
}

const MAX_POSTGAME_RUNS = 250;

function getPostGameIntelligence(db, {sport = 'basketball', season = '2026/27', limit = 100, code = 'ALL'} = {}) {
  if (sport !== 'basketball') throw new Error('post-game intelligence currently supports basketball only');
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  const cleanCode = String(code || 'ALL').toUpperCase();
  if (!ALLOWED_CODES.has(cleanCode)) throw new Error('invalid post-game classification code');

  const totalRunCount = Number(db.prepare(`SELECT COUNT(*) AS count FROM agent_runs
    WHERE sport = ? AND season = ? AND agent_name = 'post-game' AND status = 'completed'`).get(sport, season)?.count || 0);
  const runRows = db.prepare(`SELECT id, started_at AS startedAt, completed_at AS completedAt, result_json AS resultJson
    FROM agent_runs
    WHERE sport = ? AND season = ? AND agent_name = 'post-game' AND status = 'completed'
    ORDER BY COALESCE(completed_at, started_at) DESC, id DESC
    LIMIT ?`).all(sport, season, MAX_POSTGAME_RUNS);

  const runs = [];
  const latestBySelection = new Map();
  for (const row of runRows) {
    const parsed = parseJson(row.resultJson, null);
    if (!parsed) continue;
    const analyzedAt = row.completedAt || row.startedAt;
    runs.push({
      id: row.id,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      analyzed: Number(parsed.analyzed || 0),
      wins: Number(parsed.summary?.wins || 0),
      losses: Number(parsed.summary?.losses || 0),
      codes: parsed.summary?.codes || {},
    });
    for (const item of Array.isArray(parsed.findings) ? parsed.findings : []) {
      if (!item?.selectionId || latestBySelection.has(item.selectionId)) continue;
      latestBySelection.set(item.selectionId, {...item, analyzedAt});
    }
  }

  const codeCounts = new Map();
  let minutesAbsErrSum = 0;
  let minutesErrCount = 0;
  let statAbsErrSum = 0;
  let statErrCount = 0;
  let totalWins = 0;
  let totalLosses = 0;

  const normalized = [];
  for (const item of latestBySelection.values()) {
    const facts = item.facts || {};
    const codes = Array.isArray(item.codes) ? item.codes : [];
    const resultStatus = item.resultStatus || 'unknown';
    if (resultStatus === 'won') totalWins++;
    if (resultStatus === 'lost') totalLosses++;
    for (const c of codes) {
      if (!codeCounts.has(c)) codeCounts.set(c, {code: c, label: CODE_LABELS[c] || c, count: 0, wins: 0, losses: 0});
      const entry = codeCounts.get(c);
      entry.count++;
      if (resultStatus === 'won') entry.wins++;
      if (resultStatus === 'lost') entry.losses++;
    }
    const projectedValue = finiteOrNull(facts.projectedValue);
    const actualValue = finiteOrNull(facts.actualValue);
    const projectedMinutes = finiteOrNull(facts.projectedMinutes);
    const actualMinutes = finiteOrNull(facts.actualMinutes);
    if (projectedMinutes !== null && actualMinutes !== null) {
      minutesAbsErrSum += Math.abs(projectedMinutes - actualMinutes);
      minutesErrCount++;
    }
    if (projectedValue !== null && actualValue !== null) {
      statAbsErrSum += Math.abs(projectedValue - actualValue);
      statErrCount++;
    }
    if (cleanCode === 'ALL' || codes.includes(cleanCode)) {
      normalized.push({
        selectionId: item.selectionId,
        predictionId: item.predictionId || null,
        gameId: item.gameId || null,
        playerId: item.playerId || null,
        market: item.market || null,
        resultStatus,
        codes,
        line: finiteOrNull(facts.line),
        odds: finiteOrNull(facts.odds),
        projectedValue,
        actualValue,
        projectedMinutes,
        actualMinutes,
        gameMargin: finiteOrNull(facts.gameMargin),
        availability: facts.availability || null,
        analyzedAt: item.analyzedAt,
      });
    }
  }

  const pageRows = normalized.slice(0, safeLimit);
  const playerIds = [...new Set(pageRows.map(item => item.playerId).filter(Boolean))];
  const gameIds = [...new Set(pageRows.map(item => item.gameId).filter(Boolean))];

  const playerNames = new Map();
  if (playerIds.length) {
    const placeholders = playerIds.map(() => '?').join(',');
    for (const p of db.prepare(`SELECT id, COALESCE(preferred_name, display_name) AS name FROM canonical_players WHERE id IN (${placeholders})`).all(...playerIds)) {
      playerNames.set(p.id, p.name);
    }
  }

  const gameMeta = new Map();
  if (gameIds.length) {
    const placeholders = gameIds.map(() => '?').join(',');
    for (const g of db.prepare(`SELECT g.id, g.scheduled_at AS scheduledAt,
        CASE WHEN ht.name IS NOT NULL AND at.name IS NOT NULL THEN at.name || ' @ ' || ht.name ELSE NULL END AS fixture
      FROM games g
      LEFT JOIN canonical_teams ht ON ht.id = g.home_team_id
      LEFT JOIN canonical_teams at ON at.id = g.away_team_id
      WHERE g.id IN (${placeholders})`).all(...gameIds)) {
      gameMeta.set(g.id, {scheduledAt: g.scheduledAt, fixture: g.fixture});
    }
  }

  const findings = pageRows.map(item => {
    const game = gameMeta.get(item.gameId) || {};
    return {
      ...item,
      playerName: playerNames.get(item.playerId) || 'Unknown player',
      fixture: game.fixture || null,
      scheduledAt: game.scheduledAt || null,
    };
  });

  return {
    sport,
    season,
    generatedAt: new Date().toISOString(),
    codeFilter: cleanCode,
    runsTruncated: totalRunCount > MAX_POSTGAME_RUNS,
    summary: {
      runsCount: runs.length,
      totalRunCount,
      analyzedSelections: latestBySelection.size,
      wins: totalWins,
      losses: totalLosses,
      minutesErrors: codeCounts.get('MINUTES_ERROR')?.count || 0,
      blowouts: codeCounts.get('BLOWOUT')?.count || 0,
      largeVariance: codeCounts.get('LARGE_VARIANCE')?.count || 0,
      normalVariance: codeCounts.get('NORMAL_VARIANCE')?.count || 0,
      unknown: codeCounts.get('UNKNOWN')?.count || 0,
      avgMinutesError: minutesErrCount > 0 ? roundOrNull(minutesAbsErrSum / minutesErrCount, 2) : null,
      avgStatError: statErrCount > 0 ? roundOrNull(statAbsErrSum / statErrCount, 2) : null,
    },
    codeBreakdown: [...codeCounts.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
    findings,
    runs: runs.slice(0, 20),
  };
}

module.exports = {ALLOWED_CODES, CODE_LABELS, getPostGameIntelligence};
