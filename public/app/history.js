function historyMetricOptions(s){
  const defs = METRICS[s].filter(m => m.tier === 'core' || state.adv);
  if (!defs.some(m => m.key === state.historyMetric)) state.historyMetric = defs[0].key;
  $('#historyMetric').innerHTML = defs.map(m => `<option value="${m.key}">${esc(m.label)}</option>`).join('');
  $('#historyMetric').value = state.historyMetric;
}

function renderHistoryDatasetChoices(s){
  const available = HISTORY.filter(d => d.sport === s);
  const valid = new Set(available.map(d => d.id));
  state.historySelected[s] = state.historySelected[s].filter(id => valid.has(id));
  if (state.historySelected[s].length < 2) {
    if (s === 'football') {
      const seasonStart = dataset => {
        const match = String(dataset.season).match(/^(\d{4})/);
        return match ? Number(match[1]) : -Infinity;
      };
      const newestByCompetition = new Map();
      for (const dataset of available.slice().sort((a, b) => seasonStart(b) - seasonStart(a) || b.id - a.id)) {
        if (!newestByCompetition.has(dataset.competition)) newestByCompetition.set(dataset.competition, dataset);
      }
      state.historySelected[s] = [...newestByCompetition.values()].slice(0, 4).map(d => d.id);
    } else {
      state.historySelected[s] = available.slice().sort((a, b) => b.id - a.id).slice(0, Math.min(4, available.length)).map(d => d.id);
    }
  }
  if (!available.length) {
    $('#historyDatasets').innerHTML = '<div class="empty">No imported history is available for this sport yet.</div>';
    $('#historySelectionNote').textContent = '';
    return;
  }
  $('#historyDatasets').innerHTML = available.map(d => {
    const checked = state.historySelected[s].includes(d.id);
    const disabled = !checked && state.historySelected[s].length >= 6;
    return `<label class="history-pick"><input type="checkbox" data-history-id="${d.id}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}>`
      + `<span><b>${esc(historyDatasetLabel(d))}</b><small>${esc(d.source)}, ${d.matches.toLocaleString('en-GB')} matches, ${d.players.toLocaleString('en-GB')} players</small></span></label>`;
  }).join('');
  $('#historySelectionNote').textContent = `${state.historySelected[s].length} selected, choose 2 to 6`;
}

function historyValue(entry, metric){
  return entry.players.reduce((values, player) => {
    const value = player && metric.roles.includes(player.pos) ? player.val[metric.key] : null;
    values.push(value);
    return values;
  }, []);
}

// Column indexes of the selected datasets, oldest season first.
const seasonOrder = datasets => datasets.map((d, i) => i).sort((a, b) => String(datasets[a].season).localeCompare(String(datasets[b].season)));

// Trend chart from the Compare view, drawn across the selected datasets for the top players in the table.
function historyTrend(datasets, entries, metric){
  const order = seasonOrder(datasets);
  const complete = entries.filter(entry => historyValue(entry, metric).every(v => Number.isFinite(v))).slice(0, 3);
  if (!complete.length || order.length < 2) {
    return '<p class="note">The trend needs at least one player with a value in every selected dataset.</p>';
  }
  const dec = (metric.fmt(1.5).replace('%', '').split('.')[1] || '').length;
  const labels = order.map(i => historySeasonLabel(datasets[i].season));
  const series = complete.map((entry, k) => {
    const values = historyValue(entry, metric);
    return {name: entry.name, color: COLORS[k], values: order.map(i => values[i])};
  });
  const legend = `<ul class="legend">${series.map((s, k) => `<li style="--c:${COLORS[k]}">${esc(s.name)}</li>`).join('')}</ul>`;
  return `<section class="card gap"><div class="cardhead"><h3>Trend</h3><span class="dataset-meta">${esc(metric.label)}, top ${series.length} in this table</span></div>`
    + `${legend}${lineChart(series, labels, dec, 'Trend across seasons for')}`
    + `<p class="note">Seasons run oldest to newest. Only players with a value in every selected dataset are drawn.</p></section>`;
}

function renderHistoryTable(s){
  const datasets = HISTORY_DATA[s];
  const metric = MK[s][state.historyMetric];
  if (!datasets || !metric) return;
  const byName = new Map();
  datasets.forEach((dataset, datasetIndex) => dataset.players.forEach(player => {
    // The server resolves aliases (hoopR "OG Anunoby" and Flashscore "Ogugua Anunoby-OG" are one player).
    const key = player.identityKey || normalizedPlayerName(player.name);
    if (!key) return;
    if (!byName.has(key)) byName.set(key, {name: player.name, teams: new Set(), players: Array(datasets.length).fill(null)});
    const entry = byName.get(key);
    entry.players[datasetIndex] = player;
    if (player.team) entry.teams.add(player.team);
  }));
  const query = state.historyQ.trim().toLowerCase();
  const all = [...byName.values()].filter(entry => !query
    || `${entry.name} ${[...entry.teams].join(' ')}`.toLowerCase().includes(query));
  const score = entry => historyValue(entry, metric).find(value => value !== null) ?? null;
  const sorted = all.sort((a, b) => {
    const x = score(a), y = score(b);
    if (x === y) return a.name.localeCompare(b.name);
    if (x === null) return 1;
    if (y === null) return -1;
    return (x > y ? 1 : -1) * (metric.hi ? 1 : -1);
  });
  const visible = sorted.slice(0, 100);
  $('#historyCount').textContent = `${visible.length} of ${all.length} players, ${metric.label}`
    + (all.length > visible.length ? ', showing the first 100' : '');
  const head = `<tr><th class="l">Player</th>${datasets.map(d => `<th>${esc(historyDatasetLabel(d))}<small>${esc(d.source)}</small></th>`).join('')}<th>Change<small>first to last season</small></th></tr>`;
  // Change = last season with a value minus first season with a value, in season order (not column order).
  // Sign is printed as text. Green when the move is good for the stat (fewer is better for turnovers), otherwise red.
  const changeCell = entry => {
    const ordered = seasonOrder(datasets).map(i => historyValue(entry, metric)[i]).filter(Number.isFinite);
    if (ordered.length < 2) return '<td class="na">n/a</td>';
    const change = ordered.at(-1) - ordered[0];
    const tone = change === 0 ? '' : ((change > 0) === (metric.hi !== false) ? 'change-good' : 'change-bad');
    const sign = change > 0 ? '+' : change < 0 ? '−' : '';
    return `<td class="${tone}">${sign}${metric.fmt(Math.abs(change))}</td>`;
  };
  // Each season column ranks the visible players. Lower-is-better stats are not shaded.
  const columnBands = datasets.map((_, j) => PlayerViews.heatBands(visible.map(entry => {
    const pl = entry.players[j];
    const v = pl && metric.roles.includes(pl.pos) ? pl.val[metric.key] : null;
    return v === null ? null : Number(v);
  })));
  const body = visible.map((entry, k) => `<tr><th scope="row" class="l">${playerPic(entry.players.find(p => p && PLAYER_PHOTOS[p.id])?.id || null, entry.name, entry.players.find(Boolean)?.pos)}${esc(entry.name)}<small class="dataset-meta">${esc([...entry.teams].join(', '))}</small></th>`
    + entry.players.map((player, j) => {
      const value = player && metric.roles.includes(player.pos) ? player.val[metric.key] : null;
      const shade = metric.hi !== false ? bandClass(columnBands[j][k]) : '';
      return value === null ? '<td class="na">n/a</td>' : `<td class="${shade.trim()}">${metric.fmt(value)}</td>`;
    }).join('') + changeCell(entry) + '</tr>').join('');
  $('#historyTable').innerHTML = `<div class="tableWrap"><table class="history-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`
    + `<p class="note">${heatLegend()}</p>`
    + '<p class="note">Change compares the first and last season where the player has a value. n/a means only one season is selected for that player.</p>';
  $('#historyTrend').innerHTML = historyTrend(datasets, visible, metric);
}

async function loadHistoryComparison(s){
  const ids = state.historySelected[s].slice();
  if (ids.length < 2) return;
  const requestKey = ids.join(',');
  HISTORY_KEY[s] = requestKey;
  HISTORY_LOADING[s] = true;
  HISTORY_ERROR[s] = '';
  renderHistory();
  try {
    const r = await fetch(`/api/history/compare?ids=${encodeURIComponent(requestKey)}`);
    const body = await r.json();
    if (!r.ok) throw new Error(body.error || `request failed (${r.status})`);
    if (HISTORY_KEY[s] !== requestKey) return;
    HISTORY_DATA[s] = body.datasets.map(dataset => {
      const players = prepareSport({sport: body.sport, players: dataset.players, teams: []});
      attachValues(players, body.sport);
      return {...dataset, players};
    });
  } catch (err) {
    if (HISTORY_KEY[s] === requestKey) HISTORY_ERROR[s] = err.message;
  } finally {
    if (HISTORY_KEY[s] === requestKey) {
      HISTORY_LOADING[s] = false;
      renderHistory();
    }
  }
}

function renderHistory(){
  const s = state.sport;
  renderHistoryDatasetChoices(s);
  historyMetricOptions(s);
  $('#historyQ').value = state.historyQ;
  if (state.view !== 'history') return;
  $('#historyTrend').innerHTML = '';
  const ids = state.historySelected[s];
  if (ids.length < 2) {
    $('#historyCount').textContent = '';
    $('#historyTable').innerHTML = '<div class="empty">Select at least two datasets to compare.</div>';
    return;
  }
  if (HISTORY_LOADING[s]) {
    $('#historyCount').textContent = 'Loading historical players…';
    $('#historyTable').innerHTML = '<div class="empty">Loading selected history…</div>';
    return;
  }
  if (HISTORY_ERROR[s]) {
    $('#historyCount').textContent = '';
    $('#historyTable').innerHTML = `<div class="empty">Could not load historical comparisons. ${esc(HISTORY_ERROR[s])}</div>`;
    return;
  }
  if (!HISTORY_DATA[s] || HISTORY_KEY[s] !== ids.join(',')) {
    $('#historyCount').textContent = 'Loading historical players…';
    $('#historyTable').innerHTML = '<div class="empty">Loading selected history…</div>';
    void loadHistoryComparison(s);
    return;
  }
  renderHistoryTable(s);
}

function healthStatus(value){
  const tone = value === 'succeeded' ? 'good' : value === 'failed' ? 'bad' : value === 'fallback' ? 'warn' : 'muted';
  return `<span class="health-status ${tone}">${esc(value || 'n/a')}</span>`;
}

// Imported history as coverage by season: matches and players per dataset, as loaded.
function historyCoverageCard(){
  const rows = HISTORY.slice()
    .sort((a, b) => a.sport.localeCompare(b.sport) || String(a.competition).localeCompare(String(b.competition)) || String(b.season).localeCompare(String(a.season)))
    .map(d => `<tr><td class="l">${esc(SPORT_NAME[d.sport] || d.sport)}</td><td class="l">${esc(d.competition || 'n/a')}</td><td class="l">${esc(historySeasonLabel(d.season))}</td><td class="l">${esc(d.source)}</td><td>${fmtInt(d.matches)}</td><td>${fmtInt(d.players)}</td></tr>`).join('');
  return `<section class="card gap"><h3>Imported coverage by season</h3>`
    + (rows
      ? `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Sport</th><th class="l">Competition</th><th class="l">Season</th><th class="l">Source</th><th>Matches</th><th>Players</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : '<p class="note">No imported history is loaded yet.</p>')
    + `<p class="note">Live season coverage is in the sport cards above. This table lists the imported history datasets.</p></section>`;
}

function renderDataHealth(){
  const el = $('#health');
  if (!el) return;
  const health = state.health;
  if (health.loading) { el.innerHTML = '<div class="empty">Loading data health…</div>'; return; }
  if (health.error) { el.innerHTML = `<div class="empty">Could not load data health. ${esc(health.error)}<button class="btn" type="button" data-health-retry>Retry</button></div>`; return; }
  if (!health.data) { el.innerHTML = '<div class="empty">Open this tab to load data health.</div>'; return; }
  const data = health.data;
  const sportCards = Object.entries(data.sports).map(([sport, value]) => {
    const games = value.canonical.games;
    const legacy = value.legacy;
    const positionExamples = (value.unknownPositionPlayers || []).slice(0, 3).map(player => `${player.name} (${player.lines})`).join(', ');
    const legacyNote = legacy.stale
      ? `Legacy data is stale (${legacy.ageHours} hours old; last synced ${healthDate(legacy.syncedAt)})`
      : `Legacy source ${legacy.source || 'n/a'}, synced ${healthDate(legacy.syncedAt)}`;
    const positionNote = value.unknownPositions
      ? `Missing positions: ${fmtInt(value.unknownPositions)} player-game lines${positionExamples ? `, examples ${esc(positionExamples)}` : ''}`
      : 'All canonical player-game lines have a resolved position';
    return `<section class="card"><div class="cardhead"><h3>${esc(SPORT_NAME[sport])}</h3><span class="dataset-meta">${esc(value.legacy.season || 'No legacy season')}</span></div>`
      + `<div class="tiles"><div class="tile"><div class="l">Canonical games</div><div class="v">${fmtInt(games.total)}</div></div><div class="tile"><div class="l">Final</div><div class="v">${fmtInt(games.final)}</div></div><div class="tile"><div class="l">Player lines</div><div class="v">${fmtInt(value.canonical.playerLines)}</div></div><div class="tile"><div class="l">Unresolved IDs</div><div class="v">${fmtInt(value.unresolvedIdentities)}</div></div></div>`
      + `<p class="note">${fmtInt(games.scheduled)} scheduled, ${fmtInt(games.live)} live, ${fmtInt(games.finalMissingScores)} final games missing scores, last canonical update ${healthDate(value.canonical.lastUpdatedAt)}.</p>`
      + `<p class="note">${legacyNote}. ${positionNote}.</p></section>`;
  }).join('');
  const sourceRows = data.sources.length ? data.sources.map(source => `<tr><td class="l">${esc(SPORT_NAME[source.sport])}</td><td class="l">${esc(source.provider)}</td><td>${fmtInt(source.games)}</td><td>${healthDate(source.lastFetchedAt)}</td></tr>`).join('') : '<tr><td colspan="4" class="l">No canonical source observations recorded.</td></tr>';
  const runRows = data.runs.length ? data.runs.map(run => `<tr><td class="l">${healthDate(run.startedAt)}</td><td>${healthStatus(run.status)}</td><td class="l">${esc(run.selectedSource || run.requestedSource || 'n/a')}${run.fallbackFromRunId ? `<small class="dataset-meta">fallback from ${esc(run.fallbackFromRunId)}</small>` : ''}</td><td>${fmtInt(run.fixturesSeen)} / ${fmtInt(run.finalGamesSeen)}</td><td>${fmtInt(run.canonicalGamesChanged)} / ${fmtInt(run.playerLinesChanged)}</td><td>${fmtInt(run.warningCount)}</td></tr>`).join('') : '<tr><td colspan="6" class="l">No import runs recorded.</td></tr>';
  const warningRows = data.warnings.length ? `<ul class="legend">${data.warnings.map(warning => `<li class="health-warning ${esc(warning.severity)}"><b>${esc(warning.kind)}</b>, ${esc(warning.message)}</li>`).join('')}</ul>` : '<p class="note">No warnings or data-quality exceptions are currently reported.</p>';
  el.innerHTML = `<p class="note">Generated ${healthDate(data.generatedAt)}. This view reads canonical tables and import metadata; it does not infer quality from browser aggregates.</p>`
    + `<div class="grid2 gap">${sportCards}</div>`
    + `<section class="card gap"><h3>Source freshness</h3><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Sport</th><th class="l">Provider</th><th>Games</th><th>Last fetched</th></tr></thead><tbody>${sourceRows}</tbody></table></div></section>`
    + historyCoverageCard()
    + `<section class="card gap"><h3>Recent import runs</h3><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Started</th><th>Status</th><th class="l">Source</th><th>Fixtures / finals</th><th>Games / lines changed</th><th>Warnings</th></tr></thead><tbody>${runRows}</tbody></table></div></section>`
    + `<section class="card gap"><h3>Warnings</h3>${warningRows}</section>`;
}

async function loadDataHealth({force = false} = {}){
  if (state.health.loading && !force) return;
  if (force) state.healthAbortController?.abort();
  state.healthRequestToken++;
  const token = state.healthRequestToken;
  state.healthAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.health = {data: null, loading: true, error: null};
  renderDataHealth();
  try {
    const response = await fetch('/api/data-health?limit=20', {signal: state.healthAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.healthRequestToken) return;
    state.health = {data: body, loading: false, error: null};
    renderDataHealth();
  } catch (error) {
    if (token !== state.healthRequestToken || error.name === 'AbortError') return;
    state.health = {data: null, loading: false, error: error.message};
    renderDataHealth();
  }
}

function predictionNumber(value){
  if (value === null || value === undefined || value === '') return 'n/a';
  return Number.isFinite(Number(value)) ? Number(value).toFixed(1) : 'n/a';
}

// The estimate, with the likely band under it: "18.4" over "12.1 to 24.3".
// Range switch. The server sends all three ranges with every forecast; the page shows the one picked here.

