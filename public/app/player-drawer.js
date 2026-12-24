/* Player intelligence drawer: a right-hand panel (full screen on phones) with the projection, availability,
   recent form, opponent and teammate context, bookmaker prices and past forecast accuracy. Each section loads
   on its own. Data handling is in player-drawer-model.js. Plan: docs/superpowers/plans/2026-12-22-ui-05-player-drawer.md */

const DRAWER = {open: false, playerId: null, token: 0, trigger: null, base: null, pushed: false, expectPop: false, window: 10, allThresholds: false, sections: {}, shared: {}, openDetails: new Set(), bound: false};
const DRAWER_SHARED_MS = 5 * 60 * 1000;
const DRAWER_BOOKMAKERS = {sportybet: 'SportyBet', stake: 'Stake'};

const drawerSeason = () => (typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27');
const drawerPhone = () => window.matchMedia('(max-width: 639px)').matches;
const drawerHost = () => document.getElementById('playerDrawer');

function drawerEnsureHost(){
  if (drawerHost()) return drawerHost();
  const panel = document.createElement('aside');
  panel.id = 'playerDrawer';
  panel.className = 'drawer';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'drawerTitle');
  panel.hidden = true;
  document.body.appendChild(panel);
  return panel;
}

/* ---- Loading ---- */

async function drawerJson(url){
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
  return body;
}

// The three data sets every player shares are cached for a few minutes so opening a second player is instant.
function drawerShared(key, url){
  const known = DRAWER.shared[key];
  if (known && Date.now() - known.at < DRAWER_SHARED_MS) return known.promise;
  const promise = drawerJson(url).catch(error => { delete DRAWER.shared[key]; throw error; });
  DRAWER.shared[key] = {at: Date.now(), promise};
  return promise;
}

async function drawerSection(name, token, load){
  DRAWER.sections[name] = {status: 'loading'};
  try {
    const data = await load();
    if (token !== DRAWER.token) return null;
    DRAWER.sections[name] = {status: 'ready', data};
    drawerRender();
    return data;
  } catch (error) {
    if (token !== DRAWER.token) return null;
    DRAWER.sections[name] = {status: 'error', error: error.message};
    drawerRender();
    return null;
  }
}

// Only a projection made before tip-off is shown. A run written during or after a game is not a forecast of it.
function drawerUpcoming(report, playerId){
  const now = Date.now() - 4 * 3600000;
  const written = Math.max(Date.parse(report?.result?.asOf) || 0, Date.parse(report?.completedAt) || 0);
  if (!written) return null;
  return (report?.result?.projections || []).filter(row => row.playerId === playerId && Date.parse(row.scheduledAt) >= now && written < Date.parse(row.scheduledAt))
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0] || null;
}

function drawerLoad(playerId){
  const token = ++DRAWER.token;
  const season = drawerSeason();
  const q = `sport=basketball&season=${encodeURIComponent(season)}`;
  DRAWER.sections = {};
  void drawerSection('games', token, () => drawerJson(`/api/players/${encodeURIComponent(playerId)}/games?season=${encodeURIComponent(season)}&limit=40`));
  void drawerSection('history', token, () => drawerJson(`/api/predictions/history?${q}&playerId=${encodeURIComponent(playerId)}&limit=100`));
  void drawerSection('injuries', token, () => drawerShared(`inj:${season}`, '/api/injuries?sport=basketball'));
  void drawerSection('changes', token, () => drawerJson(`/api/agents/player-changes?${new URLSearchParams({season, players: playerId})}`));
  void drawerSection('pf', token, () => drawerShared(`pf:${season}`, `/api/agents/pf?${q}`));
  void drawerSection('three', token, () => drawerShared(`three:${season}`, `/api/agents/three-pm?${q}`)).then(report => {
    const row = report && drawerUpcoming(report, playerId);
    if (!row || token !== DRAWER.token) return;
    void drawerSection('markets', token, () => drawerJson(`/api/markets/history?sport=basketball&gameId=${encodeURIComponent(row.gameId)}&playerId=${encodeURIComponent(playerId)}&market=threes&limit=500`));
  });
}

/* ---- Small parts ---- */

const drawerSkeleton = () => '<span class="skeleton"></span><span class="skeleton"></span><span class="sr-only">Loading</span>';
const drawerError = entry => `<p class="note">Could not load this: ${esc(entry.error)} <button type="button" class="btn btn-sm" data-drawer-retry>Retry</button></p>`;
const drawerBlock = (title, body) => `<section class="drawer-block"><h3>${title}</h3>${body}</section>`;
const drawerGuard = (names, render) => {
  const failed = names.map(name => DRAWER.sections[name]).find(entry => entry?.status === 'error');
  if (failed) return drawerError(failed);
  if (names.some(name => DRAWER.sections[name]?.status !== 'ready')) return drawerSkeleton();
  return render();
};

function drawerPlayer(){
  const listed = (typeof DATA === 'object' && DATA?.basketball || []).find(player => player.id === DRAWER.playerId);
  const loaded = DRAWER.sections.games?.data?.player;
  const projected = drawerUpcoming(DRAWER.sections.three?.data, DRAWER.playerId);
  return {
    name: listed?.name || loaded?.name || projected?.playerName || 'Player',
    team: listed?.team || loaded?.team?.name || projected?.teamName || null,
    position: listed?.pos && listed.pos !== 'UN' ? listed.pos : projected?.position || null,
  };
}

function drawerProjection(){
  return drawerUpcoming(DRAWER.sections.three?.data, DRAWER.playerId);
}

function drawerStatus(){
  const projection = drawerProjection();
  if (projection?.injuryStatus) return {status: projection.injuryStatus, report: projection.injuryReport, source: 'projection'};
  const row = (DRAWER.sections.injuries?.data?.injuries || []).find(item => item.playerId === DRAWER.playerId);
  if (!row) return {status: null, report: null};
  return {status: row.availabilityStatus || row.reportedStatus, report: {reportedStatus: row.reportedStatus, shortComment: row.shortComment, source: row.provider, observedAt: row.observedAt}};
}

/* ---- Sections ---- */

function drawerHeader(){
  const M = PSLSpecialistModel;
  const player = drawerPlayer();
  const badge = M.availabilityBadge(drawerStatus().status);
  const pic = typeof playerPic === 'function' ? playerPic(DRAWER.playerId, player.name, player.position, 'md') : '';
  return `<header class="drawer-head">${pic}<div class="drawer-who"><h2 id="drawerTitle" tabindex="-1">${esc(player.name)}</h2><p>${esc([player.team, player.position].filter(Boolean).join(', ') || 'n/a')}</p>${badge ? `<span class="badge badge--${badge.tone}">${esc(badge.label)}</span>` : ''}</div>`
    + `${window.PSLWatchlist?.inScope() ? PSLWatchlist.button(DRAWER.playerId, player.name, {text: true}) : ''}`
    + '<button type="button" class="btn btn-sm" data-drawer-close aria-label="Close player panel">Close</button></header>';
}

function drawerNextGame(){
  const M = PSLSpecialistModel;
  const projection = drawerProjection();
  const upcoming = DRAWER.sections.games?.data?.teamSchedule?.upcoming?.[0];
  const when = iso => `${new Date(Date.parse(iso) + 3600000).toISOString().slice(8, 10)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][new Date(Date.parse(iso) + 3600000).getUTCMonth()]}, ${M.timeWat(iso)} WAT`;
  // Saying there is no game while the schedule is still loading would be a wrong claim.
  const settled = ['games', 'three'].every(name => ['ready', 'error'].includes(DRAWER.sections[name]?.status));
  let line = settled ? 'No upcoming game on record.' : 'Loading next game…';
  if (projection) line = `${projection.teamName && String(projection.matchup || '').startsWith(projection.teamName) ? 'at' : 'vs'} ${projection.opponentName}, ${when(projection.scheduledAt)}`;
  else if (upcoming) {
    const team = drawerPlayer().team;
    const away = upcoming.awayTeam?.name || upcoming.awayTeam;
    const home = upcoming.homeTeam?.name || upcoming.homeTeam;
    line = `${away === team ? 'at' : 'vs'} ${away === team ? home : away}, ${when(upcoming.scheduledAt)}`;
  }
  return `<div class="drawer-next"><p>${esc(line)}</p><button type="button" class="btn btn-sm" data-drawer-profile>Open full profile</button></div>`;
}

function drawerProjectionBlock(){
  return drawerBlock('3PM specialist projection', drawerGuard(['three'], () => {
    const M = PSLSpecialistModel;
    const row = drawerProjection();
    if (!row) return '<p class="note">No upcoming 3PM projection. The specialist covers the next day of games, so this fills in as the next game approaches.</p>';
    const tiles = [['Minutes', M.num(row.expectedMinutes, 1)], ['Attempts', M.num(row.expectedTpa, 1)], ['3P%', M.pct(row.expectedTpp)], ['Expected 3PM', M.num(row.expectedTpm, 2)]];
    const thresholds = Array.from({length: DRAWER.allThresholds ? 10 : 6}, (_, i) => i + 1).filter(k => row[`p${k}Plus`] !== undefined && row[`p${k}Plus`] !== null);
    const ladder = thresholds.map(k => `<li><span>${k}+</span><b>${M.pct(row[`p${k}Plus`])}</b></li>`).join('');
    const more = row.p7Plus !== undefined ? `<button type="button" class="btn btn-sm btn-quiet" data-drawer-thresholds aria-pressed="${DRAWER.allThresholds}">${DRAWER.allThresholds ? 'Fewer thresholds' : 'All thresholds'}</button>` : '';
    return `<dl class="drawer-tiles">${tiles.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl><ul class="drawer-ladder">${ladder}</ul>${more}`;
  }));
}

function drawerReasonsBlock(){
  const row = drawerProjection();
  if (!row) return '';
  const M = PSLSpecialistModel;
  const codes = row.reasonCodes || [];
  const open = DRAWER.openDetails.has('diagnostics') ? ' open' : '';
  return drawerBlock('Why this projection', `${codes.length ? `<ul class="drawer-list">${codes.map(code => `<li>${esc(M.reasonText(code))}</li>`).join('')}</ul>` : '<p class="note">No signals for this projection.</p>'}`
    + `<details class="spec-diag" data-drawer-details="diagnostics"${open}><summary>Diagnostics</summary><p>${codes.length ? codes.map(code => `<code>${esc(code)}</code>`).join(' ') : 'No codes'}</p></details>`);
}

function drawerAvailabilityBlock(){
  return drawerBlock('Availability', drawerGuard(['three', 'injuries'], () => {
    const M = PSLSpecialistModel;
    const {status, report} = drawerStatus();
    const badge = M.availabilityBadge(status);
    if (!report && !badge && status !== 'available') return '<p class="note">No injury report on file.</p>';
    const meta = report?.source ? `Source ${esc(report.source)}${report.observedAt ? `, checked ${esc(M.timeWat(report.observedAt))} WAT, ${esc(M.ageText(report.observedAt, Date.now()))}` : ''}` : '';
    const label = badge ? esc(badge.label) : status === 'available' ? 'Available' : 'Status n/a';
    return `<p>${label}${report?.shortComment ? `. ${esc(report.shortComment)}` : ''}</p>${meta ? `<p class="note">${meta}</p>` : ''}`;
  }));
}

function drawerFormBlock(){
  return drawerBlock('Recent form', drawerGuard(['games'], () => {
    const M = PSLSpecialistModel;
    const D = PSLDrawerModel;
    const all = DRAWER.sections.games.data.games || [];
    const recent = D.recentGames(all, DRAWER.window);
    const history = DRAWER.sections.history?.data?.rows || [];
    const rows = D.joinForecasts(recent, history);
    const average = D.averages(rows);
    const skipped = D.didNotPlayCount(all, DRAWER.window);
    const picker = `<div class="seg" role="group" aria-label="Games shown">${D.WINDOWS.map(size => `<button type="button" data-drawer-window="${size}" aria-pressed="${DRAWER.window === size}">Last ${size}</button>`).join('')}</div>`;
    if (!rows.length) return `${picker}<p class="note">No games played yet this season.</p>`;
    const summary = `<p class="drawer-averages">${M.num(average.tpm, 1)} made from ${M.num(average.tpa, 1)} attempts (${M.pct(average.rate)}), ${M.num(average.minutes, 1)} minutes, ${average.games} game${average.games === 1 ? '' : 's'} played${skipped ? `, ${skipped} missed` : ''}.</p>`;
    const open = DRAWER.openDetails.has('table') ? ' open' : '';
    const table = `<details data-drawer-details="table"${open}><summary>Games table</summary><div class="drawer-table"><table class="spec-table"><thead><tr><th class="l" scope="col">Date</th><th class="l" scope="col">Opponent</th><th scope="col">Min</th><th scope="col">3PM</th><th scope="col">3PA</th><th scope="col">Forecast</th></tr></thead><tbody>${[...rows].reverse().map(row => `<tr><td class="l">${drawerDate(row.scheduledAt)}</td><td class="l">${esc(row.opponent || 'n/a')}</td><td>${M.num(row.minutes, 0)}</td><td>${M.num(row.tpm, 0)}</td><td>${M.num(row.tpa, 0)}</td><td>${M.num(row.forecast, 1)}</td></tr>`).join('')}</tbody></table></div></details>`;
    return `${picker}${summary}${drawerMadeChart(rows)}${drawerTrend(rows, 'minutes', 'Minutes')}${drawerTrend(rows, 'tpa', 'Three-point attempts')}${table}`;
  }));
}

const drawerDate = iso => {
  const local = new Date(Date.parse(iso) + 3600000);
  return `${local.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][local.getUTCMonth()]}`;
};

// Actual threes as bars with the pregame rolling-form forecast as a dot on the same axis.
function drawerMadeChart(rows){
  const M = PSLSpecialistModel;
  const max = PSLDrawerModel.niceMax(rows.flatMap(row => [row.tpm, row.forecast]));
  const width = 360;
  const height = 150;
  const left = 24;
  const bottom = 20;
  const top = 8;
  const slot = (width - left) / rows.length;
  const bar = Math.min(16, Math.max(4, slot - 4));
  const radius = Math.min(4, bar / 2);
  const y = value => top + (height - top - bottom) * (1 - value / max);
  const grid = [0, max / 2, max].map(value => `<line class="grid" x1="${left}" x2="${width}" y1="${y(value)}" y2="${y(value)}"/><text class="tick" x="0" y="${y(value) + 4}">${value}</text>`).join('');
  const step = Math.max(1, Math.ceil(rows.length / 5));
  const marks = rows.map((row, i) => {
    const x = left + slot * i + (slot - bar) / 2;
    const tip = `${drawerDate(row.scheduledAt)} ${row.opponent || ''}: ${M.num(row.tpm, 0)} made of ${M.num(row.tpa, 0)}${row.forecast === null ? '' : `, forecast ${M.num(row.forecast, 1)}`}`;
    // A game with no makes still gets a stub on the baseline, so it cannot be mistaken for a missing game.
    const column = row.tpm === null ? '' : row.tpm <= 0 ? `<rect class="actual" x="${x}" y="${y(0) - 2}" width="${bar}" height="2"/>` : `<path class="actual" d="M${x} ${y(0)}V${y(row.tpm) + radius}q0-${radius} ${radius}-${radius}h${bar - 2 * radius}q${radius} 0 ${radius} ${radius}V${y(0)}z"/>`;
    const dot = row.forecast === null ? '' : `<circle class="forecast" cx="${x + bar / 2}" cy="${y(row.forecast)}" r="4"/>`;
    const label = i % step === 0 ? `<text class="tick" x="${x + bar / 2}" y="${height - 6}" text-anchor="middle">${drawerDate(row.scheduledAt)}</text>` : '';
    return `<g><title>${esc(tip)}</title><rect class="hit" x="${left + slot * i}" y="${top}" width="${slot}" height="${height - top - bottom}"/>${column}${dot}</g>${label}`;
  }).join('');
  return `<figure class="drawer-chart"><figcaption>Threes made against the pregame forecast</figcaption>`
    + `<ul class="drawer-legend"><li class="is-actual">Actual made</li><li class="is-forecast">Rolling-form forecast</li></ul>`
    + `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Threes made per game compared with the pregame forecast. The games table below lists every value.">${grid}${marks}</svg></figure>`;
}

function drawerTrend(rows, key, title){
  const M = PSLSpecialistModel;
  const points = rows.map((row, i) => ({i, value: row[key], at: row.scheduledAt})).filter(point => point.value !== null);
  if (points.length < 2) return '';
  const width = 360;
  const height = 56;
  const max = Math.max(...points.map(point => point.value), 1);
  const x = i => 4 + (width - 44) * (rows.length === 1 ? 0.5 : i / (rows.length - 1));
  const y = value => 6 + (height - 14) * (1 - value / max);
  const path = points.map((point, n) => `${n ? 'L' : 'M'}${x(point.i)} ${y(point.value)}`).join('');
  const last = points.at(-1);
  const hits = points.map(point => `<circle class="hit" cx="${x(point.i)}" cy="${y(point.value)}" r="9"><title>${drawerDate(point.at)}: ${M.num(point.value, 0)}</title></circle>`).join('');
  return `<figure class="drawer-chart"><figcaption>${title}: ${M.num(last.value, 0)} in the latest game</figcaption>`
    + `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${title} over the last ${rows.length} games. The games table lists every value."><path class="trend" d="${path}"/><circle class="trend-end" cx="${x(last.i)}" cy="${y(last.value)}" r="4"/>${hits}</svg></figure>`;
}

function drawerContextBlock(){
  const row = drawerProjection();
  if (!row) return '';
  const M = PSLSpecialistModel;
  const impact = row.teammateAbsenceImpact;
  const beneficiary = row.beneficiaryOf?.length ? `<p>Projection lifted by ${row.beneficiaryOf.map(esc).join(', ')} being out.</p>` : '';
  const measured = impact?.measured ? `<p>Without ${esc(impact.absentPlayerName)}: minutes ${M.num(impact.minutesWithout, 1)} against ${M.num(impact.minutesWith, 1)} with, attempts ${M.num(impact.tpaWithout, 1)} against ${M.num(impact.tpaWith, 1)}. Based on ${esc(impact.gamesWithout)} games without and ${esc(impact.gamesWith)} with.</p>` : '';
  return drawerBlock('Opponent and teammates', `<p>${esc(PSLDrawerModel.opponentText(row.opponentFactor, row.opponentName))}.</p>${beneficiary}${measured || (beneficiary ? '' : '<p class="note">No measured teammate absence effect for this game.</p>')}`);
}

function drawerMarketBlock(){
  if (!drawerProjection()) return '';
  return drawerBlock('Bookmaker prices, threes', drawerGuard(['markets'], () => {
    const M = PSLSpecialistModel;
    const books = PSLDrawerModel.marketSummary(DRAWER.sections.markets.data.history?.rows, drawerProjection().scheduledAt);
    if (!books.length) return '<p class="note">No bookmaker prices captured for this player yet.</p>';
    const card = book => {
      const main = book.main ? `<dl class="drawer-price"><div><dt>Over ${book.main.line}</dt><dd>${M.num(book.main.over, 2)}</dd></div><div><dt>Under ${book.main.line}</dt><dd>${M.num(book.main.under, 2)}</dd></div></dl>`
        + `<p class="note">${book.opened && (book.opened.line !== book.main.line || book.opened.over !== book.main.over || book.opened.under !== book.main.under) ? `Opened ${book.opened.line} at ${M.num(book.opened.over, 2)} and ${M.num(book.opened.under, 2)}. ` : 'No change since the first capture. '}Captured ${esc(M.ageText(book.main.capturedAt, Date.now()))}${book.main.fresh ? '' : ', now out of date'}.</p>` : '';
      const ladder = book.ladder.length ? `<ul class="drawer-ladder">${book.ladder.map(step => `<li><span>${step.threshold}+</span><b>${M.num(step.odds, 2)}</b></li>`).join('')}</ul>` : '';
      return `<div class="drawer-book"><h4>${esc(DRAWER_BOOKMAKERS[book.provider] || book.provider)}${book.product === 'standalone' ? '' : `, ${esc(book.product)} product`}</h4>${main}${ladder}</div>`;
    };
    return `${books.map(card).join('')}<p class="note">Prices captured before tip-off, including the bookmaker margin. The app decides bets through its market check, not from these numbers.</p>`;
  }));
}

function drawerAccuracyBlock(){
  return drawerBlock('Forecast accuracy for this player', drawerGuard(['games', 'history'], () => {
    const M = PSLSpecialistModel;
    const all = DRAWER.sections.games.data.games || [];
    const rows = PSLDrawerModel.joinForecasts(PSLDrawerModel.recentGames(all, 40), DRAWER.sections.history.data.rows);
    const result = PSLDrawerModel.forecastAccuracy(rows);
    const own = result.games ? `<p>The rolling-form forecast missed threes made by ${M.num(result.averageMiss, 2)} on average over ${result.games} settled game${result.games === 1 ? '' : 's'}.</p>` : '<p class="note">No settled forecasts for this player yet.</p>';
    return `${own}<p class="note">This is the rolling-form model. The 3PM specialist has no per-player record yet.</p>`;
  }));
}

function drawerFoulsBlock(){
  const entry = DRAWER.sections.pf;
  if (entry?.status !== 'ready') return drawerBlock('Personal fouls', drawerGuard(['pf'], () => ''));
  const row = drawerUpcoming(entry.data, DRAWER.playerId);
  if (!row) return '';
  const M = PSLSpecialistModel;
  return drawerBlock('Personal fouls', `<p>Expected ${M.num(row.expectedPersonalFouls, 2)} fouls if playing, ${M.pct(row.probabilities?.p4Plus)} chance of 4 or more.</p>`);
}

function drawerRender(){
  const host = drawerHost();
  if (!host || !DRAWER.open) return;
  const scroll = host.querySelector('.drawer-body')?.scrollTop || 0;
  const focused = document.activeElement && host.contains(document.activeElement) ? document.activeElement : null;
  const refocus = focused?.dataset.drawerWindow ? `[data-drawer-window="${focused.dataset.drawerWindow}"]` : focused?.hasAttribute('data-drawer-thresholds') ? '[data-drawer-thresholds]' : focused?.hasAttribute('data-drawer-close') ? '[data-drawer-close]' : focused?.id === 'drawerTitle' ? '#drawerTitle' : focused?.dataset.watch ? '[data-watch]' : null;
  host.innerHTML = `${drawerHeader()}<div class="drawer-body">${drawerNextGame()}${drawerProjectionBlock()}${drawerReasonsBlock()}${drawerAvailabilityBlock()}${drawerBlock('What changed', drawerGuard(['changes'], () => watchDrawerHistory(DRAWER.sections.changes.data)))}${drawerFormBlock()}${drawerContextBlock()}${drawerFoulsBlock()}${drawerMarketBlock()}${drawerAccuracyBlock()}</div>`;
  host.querySelector('.drawer-body').scrollTop = scroll;
  if (refocus) host.querySelector(refocus)?.focus({preventScroll: true});
}

/* ---- Open and close ---- */

const drawerRest = search => { const params = new URLSearchParams(search); params.delete('drawer'); return params.toString(); };

function drawerShow(playerId){
  const host = drawerEnsureHost();
  const changed = DRAWER.playerId !== playerId;
  DRAWER.open = true;
  if (changed) { DRAWER.playerId = playerId; DRAWER.allThresholds = false; DRAWER.openDetails.clear(); }
  host.hidden = false;
  host.setAttribute('aria-modal', String(drawerPhone()));
  if (drawerPhone()) document.getElementById('app').inert = true;
  if (changed || !Object.keys(DRAWER.sections).length) drawerLoad(playerId);
  drawerRender();
  host.querySelector('#drawerTitle')?.focus({preventScroll: true});
}

function drawerHide({restoreFocus = true} = {}){
  const host = drawerHost();
  if (!host || !DRAWER.open) return;
  DRAWER.open = false;
  DRAWER.token++;
  DRAWER.sections = {};
  DRAWER.playerId = null;
  host.hidden = true;
  host.innerHTML = '';
  document.getElementById('app').inert = false;
  if (restoreFocus) {
    const target = DRAWER.trigger && document.contains(DRAWER.trigger) ? DRAWER.trigger : document.getElementById('pageTitle');
    target?.focus({preventScroll: true});
  }
  DRAWER.trigger = null;
}

function drawerOpen(playerId, {trigger = null, push = true} = {}){
  if (trigger) DRAWER.trigger = trigger;
  state.drawerPlayer = playerId;
  drawerShow(playerId);
  if (push) { syncViewUrl({mode: DRAWER.pushed ? 'replace' : 'push'}); DRAWER.pushed = true; }
  DRAWER.base = drawerRest(window.location.search);
}

// Closed by the user. The history entry added on open is removed so Back keeps working as expected.
function drawerClose(){
  const pushed = DRAWER.pushed;
  DRAWER.pushed = false;
  state.drawerPlayer = null;
  drawerHide();
  // Going back fires popstate, which must not rebuild the page behind.
  if (pushed) { DRAWER.expectPop = true; window.history.back(); }
  else syncViewUrl({mode: 'replace'});
}

// Called when the user moves elsewhere, open or not. The new page writes its own URL, and Back afterwards is a
// normal page change, so the drawer's memory of the old page is dropped.
function drawerDismiss(){
  DRAWER.base = null;
  DRAWER.pushed = false;
  if (!DRAWER.open) return;
  state.drawerPlayer = null;
  drawerHide({restoreFocus: false});
}

// Back and Forward that only change the drawer are handled here, so the page behind is not rebuilt.
function drawerPopstate(){
  if (DRAWER.expectPop) { DRAWER.expectPop = false; return true; }
  const playerId = new URLSearchParams(window.location.search).get('drawer');
  if (DRAWER.base === null || drawerRest(window.location.search) !== DRAWER.base) return false;
  if (playerId) { DRAWER.pushed = true; state.drawerPlayer = playerId; drawerShow(playerId); return true; }
  if (!DRAWER.open) return false;
  DRAWER.pushed = false;
  state.drawerPlayer = null;
  drawerHide();
  return true;
}

if (typeof document !== 'undefined' && !DRAWER.bound) {
  DRAWER.bound = true;
  document.addEventListener('click', event => {
    const panel = drawerHost();
    if (!DRAWER.open || !panel?.contains(event.target)) return;
    if (event.target.closest('[data-drawer-close]')) { drawerClose(); return; }
    if (event.target.closest('[data-drawer-profile]')) {
      const id = DRAWER.playerId;
      drawerDismiss();
      state.selected = id;
      void showView('player', {scrollTop: true});
      return;
    }
    const size = event.target.closest('[data-drawer-window]');
    if (size) { DRAWER.window = Number(size.dataset.drawerWindow); drawerRender(); return; }
    if (event.target.closest('[data-drawer-thresholds]')) { DRAWER.allThresholds = !DRAWER.allThresholds; drawerRender(); return; }
    if (event.target.closest('[data-drawer-retry]')) { DRAWER.shared = {}; drawerLoad(DRAWER.playerId); drawerRender(); }
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && DRAWER.open) { event.preventDefault(); drawerClose(); } });
  document.addEventListener('toggle', event => {
    const key = event.target?.dataset?.drawerDetails;
    if (!key) return;
    if (event.target.open) DRAWER.openDetails.add(key); else DRAWER.openDetails.delete(key);
  }, true);
}

window.PSLDrawer = {open: drawerOpen, close: drawerClose, dismiss: drawerDismiss, popstate: drawerPopstate, state: DRAWER};
