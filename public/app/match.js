const MATCH_STATS = [
  {label: 'Points', value: lines => sumOf(lines, p => p.points), fmt: fmtInt},
  {label: 'Rebounds', value: lines => sumOf(lines, p => p.counts?.reb), fmt: fmtInt},
  {label: 'Assists', value: lines => sumOf(lines, p => p.counts?.ast), fmt: fmtInt},
  {label: '3-pointers made', value: lines => sumOf(lines, p => p.counts?.tpm), fmt: fmtInt},
  {label: 'Field goal %', value: lines => rateOf(lines, p => p.counts?.fgm, p => p.counts?.fga), fmt: fmtPct},
  {label: '3-point %', value: lines => rateOf(lines, p => p.counts?.tpm, p => p.counts?.tpa), fmt: fmtPct},
  {label: 'Free throw %', value: lines => rateOf(lines, p => p.counts?.ftm, p => p.counts?.fta), fmt: fmtPct},
  {label: 'Steals', value: lines => sumOf(lines, p => p.counts?.stl), fmt: fmtInt},
  {label: 'Blocks', value: lines => sumOf(lines, p => p.counts?.blk), fmt: fmtInt},
  {label: 'Turnovers (fewer is better)', value: lines => sumOf(lines, p => p.counts?.tov), fmt: fmtInt, hi: false},
  {label: 'Points + rebounds', value: lines => sumOf(lines, p => Number.isFinite(Number(p.points)) && Number.isFinite(Number(p.counts?.reb)) ? Number(p.points) + Number(p.counts.reb) : null), fmt: fmtInt},
  {label: 'Points + rebounds + assists', value: lines => sumOf(lines, p => [p.points, p.counts?.reb, p.counts?.ast].every(value => Number.isFinite(Number(value))) ? Number(p.points) + Number(p.counts.reb) + Number(p.counts.ast) : null), fmt: fmtInt},
  {label: 'Assists + rebounds', value: lines => sumOf(lines, p => [p.counts?.ast, p.counts?.reb].every(value => Number.isFinite(Number(value))) ? Number(p.counts.ast) + Number(p.counts.reb) : null), fmt: fmtInt},
  {label: 'Steals + blocks', value: lines => sumOf(lines, p => [p.counts?.stl, p.counts?.blk].every(value => Number.isFinite(Number(value))) ? Number(p.counts.stl) + Number(p.counts.blk) : null), fmt: fmtInt},
  {label: 'First-quarter points', value: lines => sumOf(lines, p => p.counts?.q1pts), fmt: fmtInt},
  {label: 'Personal fouls (fewer is better)', value: lines => sumOf(lines, p => p.counts?.pf), fmt: fmtInt, hi: false},
];

const BASKETBALL_LINEUP_VIEW = window.PSLBasketballLineup;

function syncBasketballLineupSelection(){
  const selected = String(state.match?.lineupPlayerId || '');
  document.querySelectorAll('[data-blineup-row-player]').forEach(row => {
    row.classList.toggle('is-selected', String(row.dataset.blineupRowPlayer) === selected);
  });
}

// Head-to-head table from the Compare view.
function matchTotalsCard(data){
  const playedLines = group => group.players.filter(p => p.played !== false && p.availabilityStatus !== 'did-not-play');
  const lines = [playedLines(data.home), playedLines(data.away)];
  const rows = MATCH_STATS.map(stat => {
    const [a, b] = lines.map(l => stat.value(l));
    const hi = stat.hi !== false;
    // Home is index 0. Pick the side with the higher value, or the lower one when fewer is better.
    const best = a !== null && b !== null && a !== b ? ((a > b) === hi ? 0 : 1) : -1;
    const cell = (v, j) => `<td class="${best === j ? 'best' : ''}">${v === null ? 'n/a' : stat.fmt(v)}</td>`;
    return `<tr><th scope="row" class="l">${stat.label}</th>${cell(a, 0)}${cell(b, 1)}</tr>`;
  }).join('');
  return `<section class="card gap"><div class="cardhead"><h3>Team stats</h3><span class="dataset-meta">From the player lines below</span></div>`
    + `<div class="tableWrap"><table class="ct"><thead><tr><th class="l">Stat</th>`
    + `<th style="--c:var(--primary)">${esc(data.home.team.name)}<small>Home</small></th>`
    + `<th style="--c:var(--secondary)">${esc(data.away.team.name)}<small>Away</small></th></tr></thead><tbody>${rows}</tbody></table></div>`
    + `<p class="note">n/a means a player line is missing that stat, or no shots were attempted. The shaded cell marks the better figure.</p></section>`;
}

/* ---- Football Match Center: match-level results from imported history. No timeline is stored. ---- */

const matchDate = value => new Intl.DateTimeFormat('en-GB', {timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric'}).format(new Date(value));
const goalsText = value => (value === null || value === undefined ? 'n/a' : fmtInt(value));
const countText = (value, fmt = fmtInt) => (value === null || value === undefined ? 'n/a' : fmt(value));

async function fetchJson(url){
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
  return body;
}

// Loads once per key. The result is cached, or the error is kept, and the view re-renders either way.
function loadFootballJson(key, url){
  if (FOOTBALL.cache.has(key) || FOOTBALL.errors.has(key) || FOOTBALL.pending.has(key)) return;
  FOOTBALL.pending.add(key);
  fetchJson(url)
    .then(body => FOOTBALL.cache.set(key, body))
    .catch(err => FOOTBALL.errors.set(key, err.message))
    .finally(() => { FOOTBALL.pending.delete(key); renderFootballMatchCenter(); });
}

function syncFootballControls(){
  const select = $('#fmDataset');
  const key = FOOTBALL.datasets.map(d => d.id).join(',');
  if (select.dataset.key !== key) {
    select.innerHTML = FOOTBALL.datasets.map(d =>
      `<option value="${d.id}">${esc(d.competition)} ${esc(historySeasonLabel(d.season))}, ${fmtInt(d.matchCount)} matches</option>`).join('');
    select.dataset.key = key;
  }
  select.value = String(FOOTBALL.datasetId);
  const search = $('#fmQ');
  if (search.value !== FOOTBALL.query) search.value = FOOTBALL.query;
}

function footballPredictionPercent(value){
  return Number.isFinite(Number(value)) ? `${(Number(value) * 100).toFixed(1)}%` : 'n/a';
}

function footballPredictionsCard(body){
  const rows = (body?.predictions || []).map(item => {
    const forecast = item.forecast || {};
    const probabilities = forecast.probabilities || {};
    const result = [['home', probabilities.homeWin], ['draw', probabilities.draw], ['away', probabilities.awayWin]]
      .sort((a, b) => Number(b[1]) - Number(a[1]))[0];
    const resultLabel = result?.[0] === 'home' ? forecast.fixture?.homeTeamName : result?.[0] === 'away' ? forecast.fixture?.awayTeamName : 'Draw';
    const totals = Number(probabilities.over25) >= Number(probabilities.under25) ? `Over 2.5 ${footballPredictionPercent(probabilities.over25)}` : `Under 2.5 ${footballPredictionPercent(probabilities.under25)}`;
    return `<tr><td class="l">${esc(forecast.fixture?.homeTeamName || 'n/a')} v ${esc(forecast.fixture?.awayTeamName || 'n/a')}</td><td>${esc(resultLabel || 'n/a')} <small>${footballPredictionPercent(result?.[1])}</small></td><td>${totals}</td><td>${footballPredictionPercent(probabilities.bttsYes)}</td></tr>`;
  }).join('');
  return `<section class="card gap"><div class="cardhead"><div><h3>Football predictions</h3><p class="note">Dixon-Coles xG model; probabilities are research outputs, not automatic bets.</p></div><span class="dataset-meta">${(body?.predictions || []).length.toLocaleString('en-GB')} fixtures</span></div>`
    + (rows ? `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Fixture</th><th>Most likely result</th><th>Total goals</th><th>BTTS yes</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty">No football predictions have been generated for this competition and season yet.</div>')
    + `</section>`;
}

function renderFootballMatchCenter(){
  const el = $('#match-center');
  const filters = $('#footballFilters');
  if (!el) return;
  if (FOOTBALL.datasetsError || !FOOTBALL.datasets.length) {
    filters.hidden = true;
    el.innerHTML = FOOTBALL.datasetsError
      ? `<div class="empty">Could not load football match data. ${esc(FOOTBALL.datasetsError)}</div>`
      : '<div class="empty">No football match-level data has been imported yet.</div>';
    return;
  }
  syncFootballControls();
  filters.hidden = FOOTBALL.matchId !== null;
  if (FOOTBALL.matchId !== null) { renderFootballMatchDetail(el); return; }

  const listKey = `list:${FOOTBALL.datasetId}`;
  loadFootballJson(listKey, `/api/football/matches?dataset=${encodeURIComponent(FOOTBALL.datasetId)}`);
  if (FOOTBALL.errors.has(listKey)) { el.innerHTML = `<div class="empty">Could not load these matches. ${esc(FOOTBALL.errors.get(listKey))}</div>`; return; }
  const list = FOOTBALL.cache.get(listKey);
  if (!list) { el.innerHTML = '<div class="empty">Loading matches…</div>'; return; }
  const predictionKey = `predictions:${FOOTBALL.datasetId}`;
  loadFootballJson(predictionKey, `/api/football/predictions?competition=${encodeURIComponent(list.dataset.competition)}&season=${encodeURIComponent(list.dataset.season)}`);
  const predictions = FOOTBALL.cache.get(predictionKey);

  const matchDays = [...new Set(list.matches.map(m => String(m.date).slice(0, 10)))].sort();
  if (FOOTBALL.date !== 'ALL' && !matchDays.includes(FOOTBALL.date)) {
    FOOTBALL.date = 'ALL';
    state.footballDate = 'ALL';
  }
  $('#fmDate').innerHTML = dateStrip({name: 'football', label: 'Match day', dates: matchDays, selected: FOOTBALL.date, allLabel: 'All'});
  centerSelectedDays($('#fmDate'));
  const q = FOOTBALL.query.trim().toLowerCase();
  const matches = list.matches.filter(m => (FOOTBALL.date === 'ALL' || String(m.date).slice(0, 10) === FOOTBALL.date)
    && (!q || `${m.home.name} ${m.away.name}`.toLowerCase().includes(q)));
  // Like a scores site: results (newest first) and fixtures (soonest first) as separate lists.
  const isPlayed = m => m.goals.home !== null && m.goals.home !== undefined && m.goals.away !== null && m.goals.away !== undefined;
  const results = matches.filter(isPlayed);
  const fixtures = matches.filter(m => !isPlayed(m)).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const row = m => `<tr><td class="l">${matchDate(m.date)}</td><td class="l">${esc(m.home.name)}</td>`
    + `<td>${isPlayed(m) ? `${goalsText(m.goals.home)}-${goalsText(m.goals.away)}` : '<span class="na">vs</span>'}</td><td class="l">${esc(m.away.name)}</td>`
    + `<td><button class="btn btn-sm" type="button" data-fmatch="${esc(m.id)}">Open</button></td></tr>`;
  const table = (title, items) => items.length
    ? `<section class="match-list"><h3 class="list-title">${title} <span class="dataset-meta">${items.length.toLocaleString('en-GB')}</span></h3>`
      + `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Date</th><th class="l">Home</th><th>Score</th><th class="l">Away</th><th><span class="sr-only">Analysis</span></th></tr></thead><tbody>${items.map(row).join('')}</tbody></table></div></section>`
    : '';
  el.innerHTML = `<p class="count">${matches.length.toLocaleString('en-GB')} of ${list.matches.length.toLocaleString('en-GB')} matches, ${esc(list.dataset.competition)} ${esc(historySeasonLabel(list.dataset.season))}</p>`
    + (predictions ? footballPredictionsCard(predictions) : '')
    + (matches.length ? table('Results', results) + table('Fixtures', fixtures) : '<div class="empty">No matches match this filter.</div>')
    + (results.length ? '<p class="note">Goals are summed from player lines, so own goals are not counted.</p>' : '');
}

function footballTeamSide(team, tone, label, end){
  const dot = `<span class="team-dot" style="background:${tone}"></span>`;
  const text = `<div><b>${esc(team.name)}</b><small>${label}</small></div>`;
  return `<div class="match-side${end ? ' end' : ''}">${end ? text + dot : dot + text}</div>`;
}

// Team figures table, in the same shape as the Compare head-to-head table.
const FOOTBALL_STATS = [
  {label: 'Goals (from player lines)', key: 'goals', fmt: fmtInt},
  {label: 'Shots', key: 'shots', fmt: fmtInt},
  {label: 'Shots on target', key: 'shotsOnTarget', fmt: fmtInt},
  {label: 'Expected goals (xG)', key: 'xg', fmt: fmt1},
  {label: 'Passes completed', key: 'passesCompleted', fmt: fmtInt},
  {label: 'Pass completion', key: 'passCompletion', fmt: fmtPct},
  {label: 'Key passes', key: 'keyPasses', fmt: fmtInt},
  {label: 'Tackles', key: 'tackles', fmt: fmtInt},
  {label: 'Interceptions', key: 'interceptions', fmt: fmtInt},
  {label: 'Fouls (fewer is better)', key: 'fouls', fmt: fmtInt, hi: false},
  {label: 'Offsides (fewer is better)', key: 'offsides', fmt: fmtInt, hi: false},
  {label: 'Yellow cards (fewer is better)', key: 'yellowCards', fmt: fmtInt, hi: false},
  {label: 'Red cards (fewer is better)', key: 'redCards', fmt: fmtInt, hi: false},
];

function footballPlayersCard(team){
  const rows = team.players.map(p =>
    `<tr><td class="l"><span class="pcell">${playerPic(p.playerId, p.name, p.position || p.pos)}${esc(p.name)}</span></td><td class="l">${esc(p.position || p.pos || 'n/a')}</td>`
    + `<td>${countText(p.minutes)}</td><td>${countText(p.goals)}</td><td>${countText(p.assists)}</td>`
    + `<td>${countText(p.shots)}</td><td>${countText(p.onTarget)}</td><td>${countText(p.xg, fmt1)}</td>`
    + `<td>${countText(p.yellowCards)}</td><td>${countText(p.redCards)}</td></tr>`).join('');
  return `<section class="card gap"><h3>${esc(team.name)}</h3><div class="tableWrap"><table class="grid-table">`
    + `<thead><tr><th class="l">Player</th><th class="l">Pos</th><th>Min</th><th>G</th><th>A</th><th>Sh</th><th>SoT</th><th>xG</th><th>YC</th><th>RC</th></tr></thead>`
    + `<tbody>${rows}</tbody></table></div></section>`;
}

function renderFootballMatchDetail(el){
  const key = `match:${FOOTBALL.datasetId}:${FOOTBALL.matchId}`;
  const data = FOOTBALL.cache.get(key);
  if (!data) {
    if (FOOTBALL.errors.has(key)) { el.innerHTML = `<div class="empty">Could not load this match. ${esc(FOOTBALL.errors.get(key))}</div>`; return; }
    loadFootballJson(key, `/api/football/matches/${encodeURIComponent(FOOTBALL.matchId)}?dataset=${encodeURIComponent(FOOTBALL.datasetId)}`);
    el.innerHTML = '<div class="empty">Loading match…</div>';
    return;
  }
  const {home, away} = data.match;
  const stats = FOOTBALL_STATS.map(stat => {
    const a = home.figures[stat.key] ?? null, b = away.figures[stat.key] ?? null;
    const hi = stat.hi !== false;
    const best = a !== null && b !== null && a !== b ? ((a > b) === hi ? 0 : 1) : -1;
    const cell = (v, j) => `<td class="${best === j ? 'best' : ''}">${v === null ? 'n/a' : stat.fmt(v)}</td>`;
    return `<tr><th scope="row" class="l">${stat.label}</th>${cell(a, 0)}${cell(b, 1)}</tr>`;
  }).join('');
  el.innerHTML = `<div class="phead"><div><h2>Match Center</h2><p class="meta">${matchDate(data.match.date)}, ${esc(data.dataset.competition)} ${esc(historySeasonLabel(data.dataset.season))}</p></div>`
    + `<div class="rowbtns"><button class="btn" type="button" data-fmatch-back="1">Back to matches</button></div></div>`
    + `<section class="hero match-hero" aria-label="Scoreboard">${footballTeamSide(home, 'var(--primary)', 'Home', false)}`
    + `<div class="match-score"><b>${home.goals === null || away.goals === null ? 'vs' : `${goalsText(home.goals)}-${goalsText(away.goals)}`}</b><small>${matchDate(data.match.date)}, goals from player lines</small></div>`
    + `${footballTeamSide(away, 'var(--secondary)', 'Away', true)}</section>`
    + `<section class="card gap"><div class="cardhead"><h3>Team stats</h3><span class="dataset-meta">From the player lines below</span></div>`
    + `<div class="tableWrap"><table class="ct"><thead><tr><th class="l">Stat</th>`
    + `<th style="--c:var(--primary)">${esc(home.name)}<small>Home</small></th><th style="--c:var(--secondary)">${esc(away.name)}<small>Away</small></th></tr></thead>`
    + `<tbody>${stats}</tbody></table></div>`
    + `<p class="note">n/a means the stat is missing from a player line. The shaded cell marks the better figure.</p></section>`
    + footballPlayersCard(home) + footballPlayersCard(away)
    + `<p class="note">${esc(data.goalsNote)}</p>`;
}

/* ---- Basketball Match Center: a scores-style season catalog plus lineup view. ---- */

function basketballMatchKey(){
  const season = seasonFor('basketball');
  const sync = SOURCE?.basketball?.syncedAt || '';
  return `basketball:${season}:${sync}`;
}

function loadBasketballGames(){
  const key = basketballMatchKey();
  if (BASKETBALL_MATCH.cache.has(key) || BASKETBALL_MATCH.errors.has(key) || BASKETBALL_MATCH.pending.has(key)) return;
  BASKETBALL_MATCH.pending.add(key);
  fetchJson(`/api/games?season=${encodeURIComponent(seasonFor('basketball'))}`)
    .then(body => BASKETBALL_MATCH.cache.set(key, body))
    .catch(error => BASKETBALL_MATCH.errors.set(key, error.message))
    .finally(() => { BASKETBALL_MATCH.pending.delete(key); renderBasketballMatchCenter(); });
}

function basketballMatchControls(days){
  return `<div class="filters basketball-match-filters" aria-label="Basketball match filters">`
    + `<input id="bmQ" class="field search" type="search" placeholder="Filter by team" aria-label="Filter basketball matches by team" autocomplete="off" value="${esc(BASKETBALL_MATCH.query)}">`
    + `<div id="bmDate" class="date-strip-host">${dateStrip({name:'basketball', label:'Match day', dates:days, selected:BASKETBALL_MATCH.date, allLabel:'All'})}</div>`
    + `</div>`;
}

function basketballScore(game){
  const hasScore = [game.homeScore, game.awayScore].every(value => value !== null && value !== undefined);
  return hasScore ? `${fmtInt(game.homeScore)}-${fmtInt(game.awayScore)}` : '<span class="na">vs</span>';
}

function basketballContextValue(value){
  return value === null || value === undefined ? 'n/a' : predictionNumber(value);
}

function basketballMatchContext(data, game){
  const context = game.teamContext || {};
  const availability = game.availabilitySummary || {};
  const teamCard = (side, label, tone, team) => {
    const figures = context[side] || {};
    return `<div class="match-context-team"><div class="match-context-team-head"><span class="team-dot" style="background:${tone}"></span><div><b>${esc(team.name)}</b><small>${label}</small></div></div><div class="match-context-ranks"><span><b>${figures.attackRank ? `#${figures.attackRank}` : 'n/a'}</b><small>Attack rank</small></span><span><b>${figures.defenseRank ? `#${figures.defenseRank}` : 'n/a'}</b><small>Defence rank</small></span><span><b>${basketballContextValue(figures.pointsPerGame)}</b><small>PPG</small></span><span><b>${basketballContextValue(figures.pointsAllowedPerGame)}</b><small>Allowed</small></span></div></div>`;
  };
  const availabilityText = Object.entries(availability).filter(([, count]) => count).map(([status, count]) => `${count} ${status === 'unknown' ? 'awaiting confirmation' : status.replaceAll('_', ' ')}`).join(', ') || 'No injury evidence attached';
  return `<section class="card match-context-card"><div class="cardhead"><div><h3>Match context</h3><p class="note">Pre-game team strength uses completed games before this fixture.</p></div><span class="dataset-meta">${esc(availabilityText)}</span></div><div class="match-context-grid">${teamCard('away', 'Away', 'var(--secondary)', data.away.team)}${teamCard('home', 'Home', 'var(--primary)', data.home.team)}</div></section>`;
}

function renderBasketballMatchCenter(){
  const el = $('#match-center');
  if (!el || state.sport !== 'basketball' || state.view !== 'match' || state.match.gameId) return;
  const key = basketballMatchKey();
  const data = BASKETBALL_MATCH.cache.get(key);
  const error = BASKETBALL_MATCH.errors.get(key);
  if (error) {
    el.innerHTML = `<div class="empty">Could not load basketball matches. ${esc(error)} <button class="btn" type="button" data-bmatch-retry="1">Retry</button></div>`;
    return;
  }
  if (!data) {
    el.innerHTML = basketballMatchControls([]) + '<div class="empty">Loading basketball matches…</div>';
    loadBasketballGames();
    return;
  }
  const gameDate = game => game.localDate || String(game.scheduledAt).slice(0, 10);
  const days = [...new Set(data.games.map(gameDate))].sort();
  if (BASKETBALL_MATCH.date !== 'ALL' && !days.includes(BASKETBALL_MATCH.date)) BASKETBALL_MATCH.date = state.basketballDate = 'ALL';
  const query = BASKETBALL_MATCH.query.trim().toLowerCase();
  const matches = data.games.filter(game => (BASKETBALL_MATCH.date === 'ALL' || gameDate(game) === BASKETBALL_MATCH.date)
    && (!query || `${game.homeTeam?.name || ''} ${game.awayTeam?.name || ''}`.toLowerCase().includes(query)));
  const played = game => game.status === 'final' || [game.homeScore, game.awayScore].every(value => value !== null && value !== undefined);
  const results = matches.filter(played);
  const fixtures = matches.filter(game => !played(game)).sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt)));
  const row = game => `<tr><td class="l"><b>${detailDate(game.scheduledAt)}</b></td><td class="l">${esc(game.homeTeam?.name || 'n/a')}</td>`
    + `<td>${basketballScore(game)}</td><td class="l">${esc(game.awayTeam?.name || 'n/a')}</td>`
    + `<td><button class="btn btn-sm" type="button" data-bmatch="${esc(game.gameId)}">View match</button></td></tr>`;
  const table = (title, items) => items.length
    ? `<section class="match-list"><h3 class="list-title">${title} <span class="dataset-meta">${items.length.toLocaleString('en-GB')}</span></h3>`
      + `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Date</th><th class="l">Home</th><th>Score</th><th class="l">Away</th><th><span class="sr-only">Analysis</span></th></tr></thead><tbody>${items.map(row).join('')}</tbody></table></div></section>`
    : '';
  el.innerHTML = basketballMatchControls(days)
    + `<div class="phead"><div><h2>Basketball Match Center</h2><p class="meta">${esc(data.league || 'NBA')} ${esc(data.season || seasonFor('basketball'))} scores, fixtures and lineups</p></div></div>`
    + `<p class="count">${matches.length.toLocaleString('en-GB')} of ${data.games.length.toLocaleString('en-GB')} games</p>`
    + (matches.length ? table('Results', results) + table('Fixtures', fixtures) : '<div class="empty">No games match this filter.</div>');
  centerSelectedDays($('#bmDate'));
}

function basketballLineupRows(players){
  const starters = players.filter(player => player.started === true);
  const bench = players.filter(player => player.started !== true && player.played !== false && player.availabilityStatus !== 'did-not-play');
  const unavailable = players.filter(player => player.played === false || player.availabilityStatus === 'did-not-play');
  const rows = (group, label) => group.length
    ? `<div class="lineup-group"><h4>${label} <span>${group.length}</span></h4><ul>${group.map(player => `<li><span class="lineup-player">${playerPic(player.playerId, player.name, player.pos, 'xs')}<b>${esc(player.name)}</b></span><span class="lineup-meta">${esc(player.position || 'Not assigned')}${player.started ? ', starter' : ''}${player.notPlayedReason ? `; ${esc(player.notPlayedReason)}` : ''}</span></li>`).join('')}</ul></div>`
    : '';
  return rows(starters, 'Starters') + rows(bench, 'Bench') + rows(unavailable, 'Unavailable / DNP');
}

function basketballLineupCard(group){
  const label = group.players.length ? 'Confirmed from game data' : 'Not supplied for this fixture yet';
  return `<section class="card lineup-card"><div class="cardhead"><h3>${esc(group.team.name)}</h3><span class="dataset-meta">${label}</span></div>`
    + (group.players.length ? basketballLineupRows(group.players) : '<div class="empty">The provider has not supplied a lineup for this fixture. Check again closer to tip-off.</div>')
    + `</section>`;
}

function renderMatchCenter(){
  const el = $('#match-center');
  if (!el) return;
  if (state.sport === 'football') { renderFootballMatchCenter(); return; }
  $('#footballFilters').hidden = true;
  const match = state.match;
  if (!match.gameId) {
    renderBasketballMatchCenter();
    return;
  }
  if (match.error) {
    el.innerHTML = renderDetailError(match.error, `data-match-retry="${esc(match.gameId)}"`);
    return;
  }
  if (match.loading) {
    el.innerHTML = '<div class="empty">Loading Match Center…</div>';
    return;
  }
  if (!match.data) {
    el.innerHTML = '<div class="empty">Loading Match Center…</div>';
    void loadGameCenter(match.gameId, match.fromPlayerId);
    return;
  }
  const data = match.data, game = data.game;
  const back = match.fromPlayerId ? `<button class="btn" type="button" data-back-player="${esc(match.fromPlayerId)}">Back to player</button>` : '';
  const sourceLinks = data.sourceUrls.map(url => {
    const safe = safeSourceUrl(url);
    // Show the site name, not the full address: a long URL cannot wrap and pushed the phone page sideways.
    const site = (() => { try { return new URL(safe).hostname.replace(/^www\./, ''); } catch { return safe; } })();
    return safe ? `<a href="${esc(safe)}" target="_blank" rel="noreferrer" title="${esc(safe)}">${esc(site)}</a>` : '';
  }).filter(Boolean);
  const sources = sourceLinks.length ? `<p class="note">Sources: ${sourceLinks.join(', ')}</p>` : '';
  el.innerHTML = `<div class="phead"><div><h2>Match Center</h2><p class="meta">${detailDate(game.scheduledAt)}, ${esc(detailStatus(game.status))}, ${detailScore({homeScore:game.homeScore, awayScore:game.awayScore})}</p></div><div class="rowbtns">${back}<button class="btn" type="button" data-bmatch-back="1">Back to games</button><button class="btn" type="button" data-match-retry="${esc(game.id)}">Refresh</button></div></div>`
    + `${matchHero(data, game)}${basketballMatchContext(data, game)}${matchTotalsCard(data)}<section class="card gap"><div class="cardhead"><h3>Lineups</h3><span class="dataset-meta">Full court with starters, bench and availability</span></div>${BASKETBALL_LINEUP_VIEW.basketballCourtLineup(data, state.match.lineupPlayerId)}</section><div class="grid2"><section class="card"><h3>${esc(data.home.team.name)} box score</h3>${renderMatchPlayerTable(data.home)}</section><section class="card"><h3>${esc(data.away.team.name)} box score</h3>${renderMatchPlayerTable(data.away)}</section></div>`
    + `${sources}<p class="note">${data.dataQuality.excludedPlayerLines ? `${data.dataQuality.excludedPlayerLines} invalid player line(s) excluded from team tables.` : 'All player lines matched a game team.'}</p>`;
  syncBasketballLineupSelection();
}

async function loadGameCenter(gameId, fromPlayerId = null){
  const season = seasonFor('basketball');
  const sync = SOURCE?.basketball?.syncedAt || '';
  const cacheKey = `game:${gameId}:${season}:${sync}`;
  state.match.fromPlayerId = fromPlayerId || state.match.fromPlayerId;
  if (state.detailCache.has(cacheKey)) {
    state.match = {gameId, fromPlayerId: state.match.fromPlayerId, data: state.detailCache.get(cacheKey), loading: false, error: null, lineupPlayerId: null};
    renderMatchCenter();
    return;
  }
  if (state.match.loading && state.match.gameId === gameId) return;
  state.matchRequestToken++;
  const token = state.matchRequestToken;
  state.matchAbortController?.abort();
  state.matchAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.match = {gameId, fromPlayerId: state.match.fromPlayerId, data: null, loading: true, error: null, lineupPlayerId: null};
  renderMatchCenter();
  try {
    const response = await fetch(`/api/games/${encodeURIComponent(gameId)}`, {signal: state.matchAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.matchRequestToken) return;
    state.detailCache.set(cacheKey, body);
    state.match = {gameId, fromPlayerId: state.match.fromPlayerId, data: body, loading: false, error: null, lineupPlayerId: null};
    renderMatchCenter();
  } catch (error) {
    if (token !== state.matchRequestToken || error.name === 'AbortError') return;
    state.match = {gameId, fromPlayerId: state.match.fromPlayerId, data: null, loading: false, error: error.message, lineupPlayerId: null};
    renderMatchCenter();
  }
}

