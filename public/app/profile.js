const OPP_COLS = {
  football: {FW:['apps','min','g','a','sh','sot','pa','pc'], MF:['apps','min','g','a','kp','pa','pc','tk'],
             DF:['apps','min','tk','ic','aw','pa','pc','yc'], GK:['apps','min','sv','svp','pa','pc','yc']},
  basketball: ['gp','mpg','ppg','rpg','apg','tpmg','tovg','bpg','prpg','prapg','arpg','sbpg','q1ppg','pfpg'],
};

function opponentCard(p){
  const s = p.sport, mk = MK[s];
  const cols = (s === 'football' ? OPP_COLS.football[p.pos] : OPP_COLS.basketball).map(k => mk[k]);
  const ids = Object.keys(p.vs).filter(id => p.vs[id].min > 0);
  // Bands rank each opponent within the column. Games played is a count of fixtures, not a result, so it is not shaded.
  const bandMap = cols.map((m, i) => {
    const bands = PlayerViews.heatBands(ids.map(id => p.vs[id].val[m.key]));
    return Object.fromEntries(ids.map((id, k) => [id, bands[k]]));
  });
  const cellsOf = (src, id) => cols.map((m, i) => {
    if (!m.roles.includes(p.pos)) return '<td class="n"><span class="na">n/a</span></td>';
    const raw = src.val[m.key];
    const band = id && m.key !== 'gp' ? bandMap[i][id] : null;
    return `<td class="n${bandClass(band)}">${fmtOrDash(m, raw)}</td>`;
  }).join('');
  const rows = ids.map(id =>
    `<tr><th scope="row" class="l"><button class="pname" type="button" data-vsgo="${id}">${esc(oppName(id))}</button></th>`
    + cellsOf(p.vs[id], id) + `</tr>`).join('');
  const season = `<tr class="tot"><th scope="row" class="l">Season</th>${cellsOf(p, null)}</tr>`;
  return `
    <section class="card gap">
      <div class="cardhead"><h3>Against each opponent</h3>${heatLegend()}</div>
      <div class="tableWrap">
        <table class="grid-table">
          <thead><tr><th class="l">Opponent</th>${cols.map(m => `<th>${m.col}</th>`).join('')}</tr></thead>
          <tbody>${rows}${season}</tbody>
        </table>
      </div>
      <p class="note">Each row covers only the matches against that opponent. Select an opponent name to see every player against them in Players.</p>
    </section>`;
}

function renderProfile(){
  const el = $('#profile');
  const p = ALL.find(x => x.id === state.selected);
  if (!p) {
    el.innerHTML = '<div class="empty">Pick a player in Players to open their profile.'
      + '<button class="btn" type="button" data-tab-go="players">Go to Players</button></div>';
    return;
  }
  const s = p.sport, mk = MK[s];
  const inCmp = state.compare.includes(p.id);
  const full = !inCmp && state.compare.length >= 3;
  const axes = radarAxes([p]);
  const pcts = axes.map(([k]) => pctOf(p, mk[k]));
  const vals = pcts.map(v => v ?? 0);
  const tileKeys = s === 'football' ? TILES.football[p.pos] : TILES.basketball;
  const tileTones = ['primary', 'secondary', 'tertiary', 'neutral'];
  const tiles = tileKeys.map((k, i) =>
    `<div class="stat stat--${tileTones[i] || 'neutral'}"><small>${mk[k].label}</small><b>${mk[k].fmt(p.val[k])}</b></div>`
  ).join('');
  const passPct = s === 'football' ? p.val.pc : p.val.fgp;
  const passLabel = s === 'football' ? 'Pass accuracy' : 'Field-goal accuracy';
  const ringCircumference = (2 * Math.PI * 40).toFixed(1);
  const ring = Number.isFinite(passPct)
    ? `<section class="card ring-card"><svg class="ring" width="96" height="96" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="40" fill="none" stroke="var(--surface-2)" stroke-width="12"/><circle class="ring-progress" cx="50" cy="50" r="40" fill="none" stroke="var(--tertiary)" stroke-width="12" stroke-linecap="round" stroke-dasharray="${PlayerViews.ringDash(passPct)}" stroke-dashoffset="${ringCircumference}" style="--ring-circumference:${ringCircumference}" transform="rotate(-90 50 50)"/></svg><div><h3>${passLabel}</h3><p class="big-val">${passPct.toFixed(1)}%</p><p class="note">Season figure from the loaded dataset.</p></div></section>`
    : '';
  const rows = METRICS[s].filter(m => m.roles.includes(p.pos) && (m.tier === 'core' || state.adv)).map(m => {
    const pc = pctOf(p, m);
    const bar = pc === null
      ? '<span class="na">n/a</span>'
      : `<div class="prow"><div class="pbar" role="img" aria-label="${Math.round(pc)}${ordinalSuffix(Math.round(pc))} percentile"><span style="width:${pc.toFixed(1)}%"></span></div><b>${Math.round(pc)}</b></div>`;
    return `<tr><th scope="row">${m.label}</th>`
      + `<td class="n">${m.fmt(p.val[m.key])}</td>`
      + `<td>${bar}</td></tr>`;
  }).join('');
  const form = (p.form || []).map((v, i) =>
    `<div class="fc"><b>${s === 'football' ? v.toFixed(1) : v}</b><small>Game ${i + 1}</small></div>`
  ).join('');
  const formNote = s === 'football'
    ? 'Match ratings for the last five games, oldest first.'
    : 'Points in the last five games, oldest first.';
  const canonicalDetail = s === 'basketball' && state.dataset.basketball === 'live';
  const summaryFormTitle = canonicalDetail ? 'Aggregate form' : 'Recent form';
  const summaryFormNote = p.form
    ? formNote
    : canonicalDetail
      ? 'No aggregate rating form is available for this player from the data source.'
      : 'No recent form is available for this player from the data source.';
  el.innerHTML = `
    <section class="hero">
      <div class="hero-top">
        <button class="btn" type="button" data-tab-go="players">← All players</button>
        <span class="pill">${esc(seasonFor(s))}</span>
      </div>
      <div class="hero-id">
        ${playerPic(p.id, p.name, p.pos, 'lg')}
        <div>
          <h2>${esc(p.name)}</h2>
          <div class="pills"><span class="pill">${esc(p.team)}</span><span class="pill">${ROLE_NAME[p.pos] || 'No position listed'}</span>${p.age != null ? `<span class="pill">Age ${p.age}</span>` : ''}${s === 'basketball' && p.rookie === true ? '<span class="pill rookie-pill">Rookie</span>' : ''}<span class="pill">${SPORT_NAME[s]}</span></div>
        </div>
      </div>
      <div class="rowbtns"><button class="btn${inCmp ? '' : ' primary'}" type="button" data-cmp="${p.id}"${full ? ' disabled' : ''}>${inCmp ? 'Remove from compare' : 'Add to compare'}</button></div>
    </section>
    <div class="tiles">${tiles}</div>
    ${ring}
    <div class="grid2">
      <section class="card">
        <h3>Percentile profile</h3>
        ${radar([{name:p.name, color:COLORS[0], vals}], axes)}
        <p class="note">Each axis shows this player's percentile against ${poolNote(s)}.${pcts.includes(null) ? ' Axes with no data for this player sit at the centre.' : ''}</p>
      </section>
      <section class="card">
        <div class="cardhead"><h3>Metrics</h3>${poolSeg()}</div>
        <div class="tableWrap">
          <table class="mt">
            <thead><tr><th scope="col" class="l">Metric</th><th scope="col">Value</th><th scope="col" class="l">Percentile</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <p class="note">Percentile is the share of the comparison group this player beats. For turnovers and fouls, fewer is better, so the scale is reversed.</p>
      </section>
    </div>
    <div class="grid2 gap">
      <section class="card">
        <h3>Trend</h3>
        ${p.trend ? lineChart([{name:p.name, color:COLORS[0], values:p.trend}], SEASONS, TREND_DEC[s]) : '<p class="note">No season history is available from the data source yet.</p>'}
        ${p.trend ? `<p class="note">${p.trendName}. ${esc(seasonFor(s))} is the selected season.</p>` : ''}
      </section>
      <section class="card">
        <h3>${summaryFormTitle}</h3>
        <div class="form">${form}</div>
        <p class="note">${summaryFormNote}</p>
      </section>
    </div>
    ${opponentCard(p)}
    ${canonicalDetail ? basketballDetailMarkup() : '<section class="card gap"><p class="note">Game-level detail is available for the live canonical NBA dataset only. This profile keeps its summary metrics.</p></section>'}`;
  if (canonicalDetail) {
    const season = seasonFor('basketball');
    if (state.detail.playerId !== p.id || state.detail.season !== season) {
      state.detail = {playerId: p.id, season, offset: 0, data: null, loading: false, error: null};
    }
    if (state.predictionHistory.playerId !== p.id || state.predictionHistory.season !== season) {
      state.predictionHistoryRequestToken++;
      state.predictionHistoryAbortController?.abort();
      state.predictionHistory = {playerId: p.id, season, data: null, loading: false, error: null};
    }
    renderPlayerDetailState();
    renderPredictionHistoryState();
    if (!state.detail.loading && !state.detail.data && !state.detail.error) void loadPlayerGameLog(p.id, season);
    if (!state.predictionHistory.loading && !state.predictionHistory.data && !state.predictionHistory.error) void loadPredictionHistory(p.id, season);
  }
}

function basketballDetailMarkup(){
  return `
    <div class="grid2 gap">
      <section class="card" id="player-recent-form">
        <div class="cardhead"><h3>Recent form</h3><span class="dataset-meta">Last 5 games</span></div>
        <div data-detail-body></div>
      </section>
      <section class="card" id="player-team-schedule">
        <div class="cardhead"><h3>Team fixtures</h3><span class="dataset-meta">Previous and upcoming</span></div>
        <div data-detail-body></div>
      </section>
    </div>
    <section class="card gap" id="player-game-log">
      <div class="cardhead"><h3>Game log</h3><span class="dataset-meta">Newest first</span></div>
      <div data-detail-body></div>
      <p class="note">Rating is a one-game box-score score: PTS + 0.4 FGM − 0.7 FGA − 0.4(FTA−FTM) + 0.4 REB + STL + 0.7 AST + 0.7 BLK − TO. It is separate from prediction confidence.</p>
    </section>
    <section class="card gap" id="player-prediction-history">
      <div class="cardhead"><h3>Prediction history</h3><span class="dataset-meta">Forecast vs actual</span></div>
      <div data-prediction-history-body></div>
    </section>`;
}

const detailDash = value => value === null || value === undefined || value === '' ? 'n/a' : esc(value);
const detailNumber = value => value === null || value === undefined || !Number.isFinite(Number(value)) ? 'n/a' : esc(value);
const detailDate = value => value ? new Date(value).toLocaleDateString('en-GB', {day:'2-digit', month:'short', year:'numeric'}) : 'n/a';
const detailStatus = value => ({final:'Final', live:'Live', scheduled:'Scheduled', postponed:'Postponed', cancelled:'Cancelled'})[value] || value || 'n/a';
const detailScore = row => row.homeScore === null || row.homeScore === undefined || row.awayScore === null || row.awayScore === undefined
  ? 'n/a' : `${detailNumber(row.homeScore)}-${detailNumber(row.awayScore)}`;
function sumGameStats(game, keys){
  const values = keys.map(key => key === 'points' ? Number(game.points) : Number(game.counts?.[key]));
  return values.every(Number.isFinite) ? values.reduce((sum, value) => sum + value, 0) : null;
}
function safeSourceUrl(value){
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function renderDetailError(message, retryAttribute){
  return `<div class="empty">Could not load game detail. ${esc(message || 'Request failed.')}`
    + (retryAttribute ? `<button class="btn" type="button" ${retryAttribute}>Retry</button>` : '') + '</div>';
}

// Game score: Hollinger's one-game rating from the box score. Fouls and the offensive/defensive rebound split are not
// tracked, so rebounds use a single 0.4 weight and fouls are left out:
// PTS + 0.4 FGM - 0.7 FGA - 0.4 (FTA - FTM) + 0.4 REB + STL + 0.7 AST + 0.7 BLK - TOV. About 10 is an average night.
function gameScore(game){
  if (game.points === null || game.points === undefined || !Number.isFinite(Number(game.points))) return null;
  const c = game.counts || {};
  const n = key => Number(c[key]) || 0;
  return Number(game.points) + 0.4 * n('fgm') - 0.7 * n('fga') - 0.4 * (n('fta') - n('ftm'))
    + 0.4 * n('reb') + n('stl') + 0.7 * n('ast') + 0.7 * n('blk') - n('tov');
}

function gameScoreTone(value){
  if (value === null) return 'none';
  return value >= 25 ? 'top' : value >= 15 ? 'high' : value >= 8 ? 'mid' : 'low';
}

// Recent form: the last five games as a compact table, newest first.
function renderRecentForm(data){
  const body = $('#player-recent-form [data-detail-body]');
  if (!body) return;
  if (!data) { body.innerHTML = '<div class="empty">Loading recent form.</div>'; return; }
  if (!data.recentForm.length) { body.innerHTML = '<div class="empty">No games this season yet.</div>'; return; }
  const shortDate = value => new Date(value).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'});
  const rows = data.recentForm.map(game => {
    const final = game.status === 'final';
    const played = final && game.played !== false && game.availabilityStatus !== 'did-not-play';
    const result = final ? String(game.result || '') : '';
    const resultName = {W: 'Win', L: 'Loss', D: 'Draw'}[result] || (final ? 'Result' : 'Not played yet');
    const score = final && game.teamScore != null && game.opponentScore != null ? `, ${fmtInt(game.teamScore)}-${fmtInt(game.opponentScore)}` : '';
    const who = `<td class="l"><span class="form-opp"><span class="result-chip result-${(result || 'none').toLowerCase()}" title="${resultName}">${esc(result)}</span>`
      + `<span><b>${esc(game.opponent.name)}</b><small>${shortDate(game.scheduledAt)}${score}</small></span></span></td>`;
    if (!played) return `<tr>${who}<td colspan="14" class="form-dnp">${final ? 'Did not play' : 'Not played yet'}</td></tr>`;
    const c = game.counts || {};
    const score10 = gameScore(game);
    const pr = sumGameStats(game, ['points', 'reb']);
    const pra = sumGameStats(game, ['points', 'reb', 'ast']);
    const ar = sumGameStats(game, ['ast', 'reb']);
    const sb = sumGameStats(game, ['stl', 'blk']);
    const cell = (label, value) => `<td data-label="${label}">${value}</td>`;
    return `<tr>${who}${cell('PTS', detailNumber(game.points))}${cell('REB', detailNumber(c.reb))}${cell('AST', detailNumber(c.ast))}`
      + `${cell('3PM', detailNumber(c.tpm))}${cell('MIN', detailNumber(game.minutes))}${cell('TO', detailNumber(c.tov))}${cell('BLK', detailNumber(c.blk))}`
      + `${cell('P+R', detailNumber(pr))}${cell('P+R+A', detailNumber(pra))}${cell('A+R', detailNumber(ar))}${cell('S+B', detailNumber(sb))}${cell('Q1 PTS', detailNumber(c.q1pts))}${cell('PF', detailNumber(c.pf))}`
      + `<td data-label="Rating"><span class="conf-chip conf-${gameScoreTone(score10)}" title="Game score: a one-game rating from the box score. About 10 is an average night.">${score10 === null ? 'n/a' : score10.toFixed(1)}</span></td></tr>`;
  }).join('');
  body.innerHTML = '<div class="tableWrap"><table class="grid-table form-table"><thead><tr><th class="l">Game</th><th>PTS</th><th>REB</th><th>AST</th><th>3PM</th><th>MIN</th><th>TO</th><th>BLK</th><th>P+R</th><th>P+R+A</th><th>A+R</th><th>S+B</th><th>Q1 PTS</th><th>PF</th><th title="Game score: a one-game rating from the box score">Rating</th></tr></thead>'
    + `<tbody>${rows}</tbody></table></div>`;
}

function renderPlayerGameLog(data){
  const body = $('#player-game-log [data-detail-body]');
  if (!body) return;
  if (!data) { body.innerHTML = '<div class="empty">Loading game log…</div>'; return; }
  if (!data.games.length) { body.innerHTML = '<div class="empty">No canonical game rows are available for this season.</div>'; return; }
  const rows = data.games.map(game => {
    const final = game.status === 'final';
    const count = key => final ? detailNumber(game.counts?.[key]) : 'n/a';
    const played = game.played !== false && game.availabilityStatus !== 'did-not-play';
    const pr = final && played ? sumGameStats(game, ['points', 'reb']) : null;
    const pra = final && played ? sumGameStats(game, ['points', 'reb', 'ast']) : null;
    const ar = final && played ? sumGameStats(game, ['ast', 'reb']) : null;
    const sb = final && played ? sumGameStats(game, ['stl', 'blk']) : null;
    const outcome = !final ? detailStatus(game.status) : played ? (game.result || 'n/a') : `DNP${game.notPlayedReason ? `, ${esc(game.notPlayedReason)}` : ''}`;
    return `<tr><td class="l">${detailDate(game.scheduledAt)}</td>`
      + `<td class="l"><button class="pname" type="button" data-open-game="${esc(game.gameId)}">${esc(game.opponent.name)}</button></td>`
      + `<td>${outcome}</td>`
      + `<td>${final && played ? detailNumber(game.minutes) : final ? 'n/a' : 'n/a'}</td><td>${final && played ? detailNumber(game.points) : final ? 'DNP' : 'n/a'}</td>`
      + `<td>${final && played ? count('tpm') : final ? 'DNP' : 'n/a'}</td><td>${final && played ? count('reb') : final ? 'DNP' : 'n/a'}</td><td>${final && played ? count('ast') : final ? 'DNP' : 'n/a'}</td>`
      + `<td>${final && played ? count('tov') : final ? 'DNP' : 'n/a'}</td><td>${final && played ? count('blk') : final ? 'DNP' : 'n/a'}</td><td>${final && played ? detailNumber(pr) : final ? 'DNP' : 'n/a'}</td><td>${final && played ? detailNumber(pra) : final ? 'DNP' : 'n/a'}</td><td>${final && played ? detailNumber(ar) : final ? 'DNP' : 'n/a'}</td><td>${final && played ? detailNumber(sb) : final ? 'DNP' : 'n/a'}</td><td>${final && played ? count('q1pts') : final ? 'DNP' : 'n/a'}</td><td>${final && played ? count('pf') : final ? 'DNP' : 'n/a'}</td><td>${final && played ? (() => { const value = gameScore(game); return value === null ? 'n/a' : `<span class="conf-chip conf-${gameScoreTone(value)}" title="Game score: a one-game rating from the box score. About 10 is an average night.">${value.toFixed(1)}</span>`; })() : 'n/a'}</td></tr>`;
  }).join('');
  const pagination = data.pagination;
  const pager = pagination.total > pagination.limit
    ? `<div class="rowbtns" data-detail-pagination><button class="btn" type="button" data-detail-page="${Math.max(0, pagination.offset - pagination.limit)}"${pagination.offset === 0 ? ' disabled' : ''}>Previous</button><span class="note">Page ${Math.floor(pagination.offset / pagination.limit) + 1}</span><button class="btn" type="button" data-detail-page="${pagination.offset + pagination.limit}"${!pagination.hasMore ? ' disabled' : ''}>Next</button></div>`
    : '';
  body.innerHTML = `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Date</th><th class="l">Opponent</th><th>Result / status</th><th>Min</th><th>PTS</th><th>3PM</th><th>REB</th><th>AST</th><th>TO</th><th>BLK</th><th>P+R</th><th>P+R+A</th><th>A+R</th><th>S+B</th><th>Q1 PTS</th><th>PF</th><th>Rating</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + `<p class="note">${pagination.total.toLocaleString('en-GB')} canonical appearances. Click an opponent to open Match Center.</p>${pager}`;
}

function fixtureRows(rows){
  if (!rows.length) return '<div class="empty">No fixtures in this window.</div>';
  return `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Date</th><th class="l">Match</th><th>Status</th><th>Score</th></tr></thead><tbody>${rows.map(row =>
    `<tr><td class="l">${detailDate(row.scheduledAt)}</td><td class="l"><button class="pname" type="button" data-open-game="${esc(row.gameId)}">${esc(row.homeTeam?.name || 'n/a')} v ${esc(row.awayTeam?.name || 'n/a')}</button></td><td>${esc(detailStatus(row.status))}</td><td>${detailScore(row)}</td></tr>`).join('')}</tbody></table></div>`;
}

function renderTeamSchedule(data){
  const body = $('#player-team-schedule [data-detail-body]');
  if (!body) return;
  if (!data) { body.innerHTML = '<div class="empty">Loading team fixtures…</div>'; return; }
  body.innerHTML = `<h4>Previous</h4>${fixtureRows(data.teamSchedule.previous)}<h4 style="margin-top:14px">Upcoming</h4>${fixtureRows(data.teamSchedule.upcoming)}`;
}

function renderPlayerDetailState(){
  const detail = state.detail;
  if (!detail.playerId) return;
  if (detail.error) {
    const error = renderDetailError(detail.error, `data-detail-retry="${esc(detail.playerId)}" data-detail-offset="${detail.offset || 0}"`);
    const recent = $('#player-recent-form [data-detail-body]');
    const log = $('#player-game-log [data-detail-body]');
    const schedule = $('#player-team-schedule [data-detail-body]');
    if (recent) recent.innerHTML = error;
    if (log) log.innerHTML = error;
    if (schedule) schedule.innerHTML = error;
    return;
  }
  if (detail.loading || !detail.data) {
    renderRecentForm(null); renderPlayerGameLog(null); renderTeamSchedule(null); return;
  }
  renderRecentForm(detail.data);
  renderPlayerGameLog(detail.data);
  renderTeamSchedule(detail.data);
}

async function loadPlayerGameLog(playerId, season, {force = false, offset = 0} = {}){
  if (state.sport !== 'basketball' || state.dataset.basketball !== 'live') return;
  const sync = SOURCE?.basketball?.syncedAt || '';
  const cacheKey = `player:${playerId}:${season}:${offset}:${sync}`;
  if (!force && state.detailCache.has(cacheKey)) {
    state.detail = {playerId, season, offset, data: state.detailCache.get(cacheKey), loading: false, error: null};
    renderPlayerDetailState();
    return;
  }
  if (state.detail.loading && state.detail.playerId === playerId && state.detail.offset === offset && !force) return;
  state.detailRequestToken++;
  const token = state.detailRequestToken;
  state.detailAbortController?.abort();
  state.detailAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.detail = {playerId, season, offset, data: null, loading: true, error: null};
  renderPlayerDetailState();
  try {
    const response = await fetch(`/api/players/${encodeURIComponent(playerId)}/games?season=${encodeURIComponent(season)}&limit=50&offset=${offset}`, {signal: state.detailAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.detailRequestToken) return;
    state.detailCache.set(cacheKey, body);
    state.detail = {playerId, season, offset, data: body, loading: false, error: null};
    renderPlayerDetailState();
  } catch (error) {
    if (token !== state.detailRequestToken || error.name === 'AbortError') return;
    state.detail = {playerId, season, offset, data: null, loading: false, error: error.message};
    renderPlayerDetailState();
  }
}

function predictionHistoryOutcome(row){
  if (!row.actual) return '<span class="actual-under actual-pending">Pending</span>';
  if (row.actual.played === false || row.actual.status === 'did-not-play') return `<span class="actual-under actual-dnp">DNP${row.actual.reason ? `, ${esc(row.actual.reason)}` : ''}</span>`;
  return '<span class="actual-under">Played</span>';
}

function predictionHistoryCell(row, metric){
  const error = row.errors?.[metric];
  const errorText = error !== null && Number.isFinite(Number(error))
    ? `<span class="error-under ${Number(error) >= 0 ? 'positive' : 'negative'}">Error ${Number(error) >= 0 ? '+' : ''}${predictionNumber(error)}</span>`
    : '';
  return `<div class="forecast-cell">${predictionRange(row.forecast?.[metric])}${predictionActualUnder(row.actual, metric, row.forecast?.[metric])}${errorText}</div>`;
}

function predictionHistoryErrorValue(value){
  if (value === null || value === undefined || value === '') return 'n/a';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 'n/a';
  return `${numeric >= 0 ? '+' : ''}${predictionNumber(numeric)}`;
}

const predictionHistoryChartMetrics = {
  points: {label:'PTS', keys:['points'], colors:['var(--s1)']},
  rebounds: {label:'REB', keys:['rebounds'], colors:['var(--s2)']},
  assists: {label:'AST', keys:['assists'], colors:['var(--s3)']},
  threes: {label:'3PM', keys:['threes'], colors:['var(--tertiary)']},
  turnovers: {label:'TO', keys:['turnovers'], colors:['var(--secondary)']},
  blocks: {label:'BLK', keys:['blocks'], colors:['var(--s1)']},
  pointsRebounds: {label:'P+R', keys:['pointsRebounds'], colors:['var(--s2)']},
  pra: {label:'P+R+A', keys:['pra'], colors:['var(--s3)']},
  assistsRebounds: {label:'A+R', keys:['assistsRebounds'], colors:['var(--tertiary)']},
  stealsBlocks: {label:'S+B', keys:['stealsBlocks'], colors:['var(--primary)']},
  firstQuarterPoints: {label:'Q1 PTS', keys:['firstQuarterPoints'], colors:['var(--secondary)']},
  personalFouls: {label:'PF', keys:['personalFouls'], colors:['var(--s1)']},
  minutes: {label:'Minutes', keys:['minutes'], colors:['var(--primary)']},
};

function predictionHistoryErrorChart(summary, metricKey = 'points'){
  const definition = predictionHistoryChartMetrics[metricKey] || predictionHistoryChartMetrics.points;
  const recent = (summary?.recent || []).slice().reverse().filter(row => definition.keys.every(key => Number.isFinite(Number(row.errors?.[key]))));
  if (recent.length < 2) return `<p class="note">The ${esc(definition.label)} trend needs at least two played games with a recorded actual.</p>`;
  const W = 600, H = 220, L = 48, R = 24, T = 18, B = 34;
  const values = recent.flatMap(row => definition.keys.map(key => Number(row.errors[key])));
  const lo = Math.min(0, ...values), hi = Math.max(0, ...values), span = hi - lo || 1;
  const X = i => L + i * (W - L - R) / (recent.length - 1);
  const Y = value => T + (1 - (value - lo) / span) * (H - T - B);
  const tickValues = [lo, (lo + hi) / 2, hi];
  let g = '';
  tickValues.forEach(value => {
    const y = Y(value).toFixed(1);
    g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/>`
      + `<text class="tick" x="${L - 8}" y="${y}" text-anchor="end" dominant-baseline="middle">${value.toFixed(1)}</text>`;
  });
  if (lo < 0 && hi > 0) g += `<line class="zero" x1="${L}" x2="${W - R}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}"/>`;
  recent.forEach((row, index) => {
    g += `<text class="tick" x="${X(index).toFixed(1)}" y="${H - 10}" text-anchor="middle">G${index + 1}</text>`;
  });
  definition.keys.forEach((key, seriesIndex) => {
    const color = definition.colors[seriesIndex];
    const d = recent.map((row, index) => `${index ? 'L' : 'M'}${X(index).toFixed(1)},${Y(Number(row.errors[key])).toFixed(1)}`).join(' ');
    g += `<path class="line" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" d="${d}" style="stroke:${color}"/>`;
    recent.forEach((row, index) => { g += `<circle cx="${X(index).toFixed(1)}" cy="${Y(Number(row.errors[key])).toFixed(1)}" r="3.5" style="fill:${color}"/>`; });
  });
  return `<svg class="prediction-history-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Recent ${esc(definition.label)} prediction error">${g}</svg>`
    + `<p class="note">${esc(definition.label)} by game, oldest to newest. Above zero: the player beat the forecast. Below zero: the forecast was too high.</p>`;
}

function renderPredictionHistoryHealth(summary){
  const points = summary?.metrics?.points || {};
  const sample = points.count || 0;
  if (!sample) return '<div class="prediction-history-health"><strong>Model health: waiting</strong><span>Played games set the error baseline.</span></div>';
  const drift = sample >= 5 && (Number(points.mae) > 5 || Math.abs(Number(points.bias) || 0) > 4);
  const label = sample < 5 ? 'early signal' : drift ? 'watch' : 'stable';
  const tone = drift ? 'warn' : sample < 5 ? '' : 'good';
  const disagreement = summary?.disagreement?.groups || 0;
  return `<div class="prediction-history-health ${tone}"><strong>Model health: ${label}</strong><span>${sample} played games. ${disagreement ? `${disagreement} shared fixture${disagreement === 1 ? '' : 's'} with model disagreement.` : 'No model disagreement recorded yet.'} This is descriptive only and does not change the champion.</span></div>`;
}

function renderPredictionHistorySummary(summary){
  const data = summary || {};
  const metrics = data.metrics || {};
  const played = Number(data.played ?? data.settled ?? 0);
  const health = renderPredictionHistoryHealth(data);
  if (!Number.isFinite(played) || played < 1) {
    return `<section class="prediction-history-summary">${health}<div class="prediction-history-empty" role="status"><strong>No settled games yet</strong><span>Once this player has a completed game, error trends and model scorecards will appear here.</span></div></section>`;
  }
  const tiles = [['points', 'PTS'], ['rebounds', 'REB'], ['assists', 'AST'], ['threes', '3PM']].map(([key, label]) => {
    const metric = metrics[key] || {};
    return `<div class="tile"><div class="l">${label} MAE</div><div class="v">${predictionNumber(metric.mae)}</div><small class="dataset-meta">Bias ${predictionHistoryErrorValue(metric.bias)}, ${metric.count || 0} played</small></div>`;
  }).join('');
  const recentRows = Array.isArray(data.recent) ? data.recent : [];
  const recent = recentRows.map(row => `<tr><td class="l">${healthDate(row.scheduledAt)}</td><td class="l">${esc(row.model?.name || '')} v${esc(row.model?.version || '')}</td><td>${predictionHistoryErrorValue(row.errors?.points)}</td><td>${predictionHistoryErrorValue(row.errors?.rebounds)}</td></tr>`).join('');
  const modelRowsData = Array.isArray(data.models) ? data.models : [];
  const modelRows = modelRowsData.map(model => {
    const points = model.metrics?.points || {};
    const rebounds = model.metrics?.rebounds || {};
    return `<tr><td class="l">${esc(model.name)} v${esc(model.version)}</td><td>${model.played || 0}</td><td>${predictionNumber(points.mae)}</td><td>${predictionNumber(rebounds.mae)}</td></tr>`;
  }).join('');
  const disagreementRows = Array.isArray(data.disagreement?.comparisons) ? data.disagreement.comparisons : [];
  const disagreements = disagreementRows.map(row => `<tr><td class="l">${healthDate(row.scheduledAt)}</td><td>${predictionNumber(row.differences?.points)}</td></tr>`).join('');
  const selectedMetric = predictionHistoryChartMetrics[state.predictionHistoryMetric] ? state.predictionHistoryMetric : 'points';
  const metricOptions = Object.entries(predictionHistoryChartMetrics).map(([key, definition]) => `<option value="${key}"${key === selectedMetric ? ' selected' : ''}>${esc(definition.label)}</option>`).join('');
  return `<section class="prediction-history-summary">${health}`
    + `<div class="prediction-history-panel"><div class="cardhead"><h4>Error trend</h4><label class="dataset-picker">Stat <select id="predictionHistoryMetric" class="field" aria-label="Prediction history error stat">${metricOptions}</select></label></div>${predictionHistoryErrorChart(data, selectedMetric)}</div>`
    + `<div class="tiles">${tiles}</div>`
    + `<div class="grid2 prediction-history-duo"><section class="prediction-history-panel"><div class="cardhead"><h4>Recent errors</h4><span class="dataset-meta">Actual minus forecast</span></div>${recentRows.length ? `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Fixture</th><th class="l">Model</th><th>PTS error</th><th>REB error</th></tr></thead><tbody>${recent}</tbody></table></div>` : '<div class="prediction-history-empty compact"><strong>No recent errors</strong><span>Settled games will appear here after their actuals are recorded.</span></div>'}</section>`
    + `<section class="prediction-history-panel"><div class="cardhead"><h4>Model disagreement</h4><span class="dataset-meta">${data.disagreement?.groups || 0} shared fixtures</span></div>${disagreementRows.length ? `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Fixture</th><th>PTS spread</th></tr></thead><tbody>${disagreements}</tbody></table></div>` : '<div class="prediction-history-empty compact"><strong>No model disagreement</strong><span>A second model has not forecast the same fixture yet.</span></div>'}</section></div>`
    + `${modelRowsData.length ? `<section class="prediction-history-panel prediction-history-scorecard"><div class="cardhead"><h4>Model scorecard</h4><span class="dataset-meta">Played rows by model</span></div><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Model</th><th>Played</th><th>PTS MAE</th><th>REB MAE</th></tr></thead><tbody>${modelRows}</tbody></table></div></section>` : ''}`
    + '</section>';
}

function renderPredictionHistoryState(){
  const body = $('#player-prediction-history [data-prediction-history-body]');
  if (!body) return;
  const history = state.predictionHistory;
  if (history.error) {
    body.innerHTML = `<div class="empty">Could not load prediction history. ${esc(history.error)}<button class="btn" type="button" data-prediction-history-retry="${esc(history.playerId || '')}">Retry</button></div>`;
    return;
  }
  if (history.loading || !history.data) {
    body.innerHTML = '<div class="empty">Loading prediction history…</div>';
    return;
  }
  if (!history.data.rows.length) {
    body.innerHTML = '<div class="empty">No stored forecasts for this player yet. Generate a forecast run to start the audit trail.</div>';
    return;
  }
  const rows = history.data.rows.map(row => `<tr>`
    + `<td class="l history-fixture"><strong>${healthDate(row.scheduledAt)}</strong><small class="dataset-meta">${predictionHistoryOutcome(row)}</small></td>`
    + `<td class="l history-matchup"><strong>${esc(row.team?.name || 'n/a')} <span aria-hidden="true">v</span> ${esc(row.opponent?.name || 'n/a')}</strong></td>`
    + `<td class="l history-model"><strong>${esc(row.model?.name || 'n/a')} v${esc(row.model?.version || 'n/a')}</strong><small class="dataset-meta">Forecast ${healthDate(row.generatedAt)}, cutoff ${healthDate(row.cutoffAt)}</small></td>`
    + `<td>${predictionHistoryCell(row, 'minutes')}</td><td>${predictionHistoryCell(row, 'points')}</td><td>${predictionHistoryCell(row, 'rebounds')}</td><td>${predictionHistoryCell(row, 'assists')}</td><td>${predictionHistoryCell(row, 'threes')}</td><td>${predictionHistoryCell(row, 'turnovers')}</td><td>${predictionHistoryCell(row, 'blocks')}</td><td>${predictionHistoryCell(row, 'pointsRebounds')}</td><td>${predictionHistoryCell(row, 'pra')}</td><td>${predictionHistoryCell(row, 'assistsRebounds')}</td><td>${predictionHistoryCell(row, 'stealsBlocks')}</td><td>${predictionHistoryCell(row, 'firstQuarterPoints')}</td><td>${predictionHistoryCell(row, 'personalFouls')}</td>`
    + `</tr>`).join('');
  const totals = history.data.totals;
  body.innerHTML = `<p class="count">${fmtInt(totals.predictions)} forecasts, ${fmtInt(totals.played)} played, ${fmtInt(totals.didNotPlay)} DNP, ${fmtInt(totals.pending)} pending</p>`
    + renderPredictionHistorySummary(history.data.summary)
    + `<div class="tableWrap"><table class="grid-table prediction-history-table"><thead><tr><th class="l">Fixture</th><th class="l">Matchup</th><th class="l">Model</th><th>Min</th><th>PTS</th><th>REB</th><th>AST</th><th>3PM</th><th>TO</th><th>BLK</th><th>P+R</th><th>P+R+A</th><th>A+R</th><th>S+B</th><th>Q1 PTS</th><th>PF</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + '<p class="note">Each metric shows the forecast range, then the actual below it. Error is actual minus forecast; DNP rows are kept visible but excluded from performance errors.</p>';
  MOTION?.animateCharts(body);
}

async function loadPredictionHistory(playerId, season, {force = false} = {}){
  if (state.sport !== 'basketball' || state.dataset.basketball !== 'live') return;
  if (state.predictionHistory.loading && !force && state.predictionHistory.playerId === playerId && state.predictionHistory.season === season) return;
  if (force) state.predictionHistoryAbortController?.abort();
  state.predictionHistoryRequestToken++;
  const token = state.predictionHistoryRequestToken;
  state.predictionHistoryAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictionHistory = {playerId, season, data:null, loading:true, error:null};
  renderPredictionHistoryState();
  try {
    const response = await fetch(`/api/predictions/history?sport=basketball&season=${encodeURIComponent(season)}&playerId=${encodeURIComponent(playerId)}&limit=100`, {signal: state.predictionHistoryAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionHistoryRequestToken) return;
    state.predictionHistory = {playerId, season, data:body, loading:false, error:null};
    renderPredictionHistoryState();
  } catch (error) {
    if (token !== state.predictionHistoryRequestToken || error.name === 'AbortError') return;
    state.predictionHistory = {playerId, season, data:null, loading:false, error:error.message};
    renderPredictionHistoryState();
  }
}

function renderMatchPlayerTable(group){
  if (!group.players.length) return '<div class="empty">No player lines are available for this fixture.</div>';
  const rows = group.players.map(player => {
    const played = player.played !== false && player.availabilityStatus !== 'did-not-play';
    const pra = played && [player.points, player.counts?.reb, player.counts?.ast].every(value => Number.isFinite(Number(value)))
      ? detailNumber(Number(player.points) + Number(player.counts.reb) + Number(player.counts.ast)) : played ? 'n/a' : 'DNP';
    const status = played ? '' : ` <small class="dataset-meta">DNP${player.notPlayedReason ? `, ${esc(player.notPlayedReason)}` : ''}</small>`;
    return `<tr><td class="l"><span class="pcell">${playerPic(player.playerId, player.name, player.pos)}<button class="pname" type="button" data-open="${esc(player.playerId)}">${esc(player.name)}</button></span>${status}</td><td>${detailDash(player.position)}</td><td>${played ? detailNumber(player.minutes) : 'n/a'}</td><td>${played ? detailNumber(player.points) : 'DNP'}</td><td>${played ? detailNumber(player.counts?.tpm) : 'DNP'}</td><td>${played ? detailNumber(player.counts?.reb) : 'DNP'}</td><td>${played ? detailNumber(player.counts?.ast) : 'DNP'}</td><td>${pra}</td><td>${played ? detailNumber(player.rating) : 'n/a'}</td></tr>`;
  }).join('');
  return `<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Player</th><th>Pos</th><th>Min</th><th>PTS</th><th>3PM</th><th>REB</th><th>AST</th><th>PRA</th><th>Rating</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// Scoreboard for a finished or live game. Uses the same charcoal hero as the player profile.
function matchHero(data, game){
  const hasScore = [game.homeScore, game.awayScore].every(v => v !== null && v !== undefined);
  const score = hasScore ? `${fmtInt(game.homeScore)}-${fmtInt(game.awayScore)}` : 'n/a';
  return `<section class="hero match-hero" aria-label="Scoreboard">`
    + `<div class="match-side"><span class="team-dot" style="background:var(--primary)"></span><div><b>${esc(data.home.team.name)}</b><small>Home</small></div></div>`
    + `<div class="match-score"><b>${score}</b><small>${esc(detailStatus(game.status))}, ${detailDate(game.scheduledAt)}</small></div>`
    + `<div class="match-side end"><div><b>${esc(data.away.team.name)}</b><small>Away</small></div><span class="team-dot" style="background:var(--secondary)"></span></div>`
    + `</section>`;
}

// Team figures are built from the played player lines in the box score.
// Counts add up. Shooting percentages are made divided by attempted across the team.
// A figure is shown only when every played line has the stat, so a missing line never makes a short total.
const sumOf = (lines, get) => {
  if (!lines.length) return null;
  const vals = lines.map(p => Number(get(p)));
  return vals.every(Number.isFinite) ? vals.reduce((sum, v) => sum + v, 0) : null;
};
const rateOf = (lines, made, attempted) => {
  const m = sumOf(lines, made), a = sumOf(lines, attempted);
  return m === null || a === null || a === 0 ? null : m / a * 100;
};

