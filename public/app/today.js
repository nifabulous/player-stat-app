/* Today overview (basketball). Loads /api/slate once per Lagos date plus the 3PM specialist run and its
   frozen evaluation, and renders the window control, summary, fixtures and results into #todayContent.
   All window maths and counting lives in today-model.js. Plan: docs/superpowers/plans/2026-12-20-ui-03-today.md */
const TODAY = {slates: new Map(), threePm: {status: 'idle'}, evaluation: {status: 'idle'}, season: null, token: 0, tick: null};
const TODAY_REFRESH_MS = 5 * 60 * 1000;

function todayCurrentWindow(){
  return PSLTodayModel.windowFor(state.todayWindow || 'today', Date.now(), state.todayDate);
}

function todayResetIfSeasonChanged(season){
  if (TODAY.season === season) return;
  TODAY.season = season;
  TODAY.slates.clear();
  TODAY.threePm = {status: 'idle'};
  TODAY.evaluation = {status: 'idle'};
}

async function todayFetchJson(url, signal){
  const response = await fetch(url, {signal});
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
  return body;
}

async function todayLoadSlate(date, season, force){
  const known = TODAY.slates.get(date);
  if (known && !force && (known.status === 'loading' || (known.status === 'ready' && Date.now() - known.loadedAt < TODAY_REFRESH_MS))) return;
  const token = ++TODAY.token;
  TODAY.slates.set(date, {status: 'loading', token, data: known?.data || null});
  if (state.view === 'today') renderToday();
  try {
    const params = new URLSearchParams({sport: 'basketball', season, limit: '100', date});
    const data = await todayFetchJson(`/api/slate?${params}`);
    if (TODAY.slates.get(date)?.token !== token || TODAY.season !== season) return;
    TODAY.slates.set(date, {status: 'ready', token, data, loadedAt: Date.now()});
  } catch (error) {
    if (TODAY.slates.get(date)?.token !== token) return;
    TODAY.slates.set(date, {status: 'error', token, data: null, error: error.message});
  }
  if (state.view === 'today') renderToday();
}

async function todayLoadSpecialist(slot, path, season, force){
  const known = TODAY[slot];
  if (known.status === 'loading' || (known.status === 'ready' && !force)) return;
  TODAY[slot] = {status: 'loading', data: known.data || null};
  try {
    const data = await todayFetchJson(`${path}?sport=basketball&season=${encodeURIComponent(season)}`);
    if (TODAY.season !== season) return;
    TODAY[slot] = {status: 'ready', data};
  } catch (error) {
    TODAY[slot] = {status: 'error', data: null, error: error.message};
  }
  if (state.view === 'today') renderToday();
}

function loadToday({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  todayResetIfSeasonChanged(season);
  for (const date of todayCurrentWindow().dates) void todayLoadSlate(date, season, force);
  void todayLoadSpecialist('threePm', '/api/agents/three-pm', season, force);
  void todayLoadSpecialist('evaluation', '/api/agents/three-pm/eval', season, force);
  startTodayTick();
}

/* ---- Rendering ---- */

// Number(null) is 0, so a missing value has to be ruled out before it is formatted as a number.
const todayNumber = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const todayPct = value => (todayNumber(value) === null ? 'n/a' : `${(todayNumber(value) * 100).toFixed(1)}%`);
const todayCount = value => (todayNumber(value) === null ? 'n/a' : String(todayNumber(value)));
const todaySkeleton = () => '<span class="skeleton today-skeleton" aria-hidden="true"></span><span class="sr-only">Loading</span>';

function todayWindowBar(win){
  const names = PSLTodayModel.WINDOW_NAMES;
  const buttons = PSLTodayModel.WINDOW_KINDS.map(kind => `<button type="button" data-today-window="${kind}" aria-pressed="${String(win.kind === kind)}">${names[kind]}</button>`).join('');
  const date = win.kind === 'custom' ? `<input type="date" class="field" id="todayDate" aria-label="Custom date" value="${esc(win.dates[0])}">` : '';
  return `<div class="today-controls"><div class="seg" role="group" aria-label="Day">${buttons}</div>${date}</div>`
    + `<p class="today-window"><strong>${esc(names[win.kind])}</strong> ${esc(PSLTodayModel.windowLabel(win))}</p>`;
}

function todaySources(win){
  const entries = win.dates.map(date => TODAY.slates.get(date));
  const games = entries.flatMap(entry => entry?.data?.games || []);
  const slateLoading = entries.some(entry => !entry || entry.status === 'loading');
  const slateError = entries.find(entry => entry?.status === 'error')?.error || null;
  const run = entries.find(entry => entry?.data?.run)?.data.run || null;
  const specialist = TODAY.threePm.data?.result || {};
  return {games, slateLoading, slateError, run, specialist, specialistStatus: TODAY.threePm.status, specialistRun: TODAY.threePm.data};
}

function todaySummary(win, src){
  const counts = PSLTodayModel.summarize({games: src.games, projections: src.specialist.projections, overCandidates: src.specialist.overCandidates, injuryExcluded: src.specialist.injuryExcluded}, win);
  const slate = value => (src.slateLoading ? todaySkeleton() : src.slateError ? 'n/a' : value);
  const spec = value => (src.specialistStatus === 'loading' || src.specialistStatus === 'idle' ? todaySkeleton() : src.specialistStatus === 'error' ? 'n/a' : value);
  const cells = [['Games', slate(counts.games)], ['Players projected', spec(counts.playersProjected)], ['3PM shortlist', spec(counts.shortlist)], ['Injury exclusions', spec(counts.injuryExcluded)]];
  const forecasts = PSLTodayModel.freshness(src.run?.generatedAt, Date.now());
  const specialistRun = PSLTodayModel.freshness(src.specialistRun?.completedAt, Date.now());
  const stale = flag => (flag.stale ? ' <span class="badge badge--caution">Stale</span>' : '');
  const notes = [];
  if (src.run) notes.push(`Forecasts generated ${forecasts.text}, at ${PSLTodayModel.timeWat(src.run.generatedAt)} WAT${stale(forecasts)}`);
  if (src.specialistRun?.completedAt) notes.push(`3PM specialist ran ${specialistRun.text}${stale(specialistRun)}`);
  const horizon = Number(src.specialist.horizonHours);
  const reach = Date.parse(src.specialist.asOf) + horizon * 3600000;
  if (Number.isFinite(reach) && win.end > reach) notes.push(`The 3PM specialist projects games up to ${horizon} hours after its last run, so counts for later games can be empty`);
  const retry = src.slateError || src.specialistStatus === 'error' ? ' <button type="button" class="btn btn-sm" data-today-retry>Retry</button>' : '';
  return `<section class="today-summary" aria-label="Summary for the selected window"><dl>${cells.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`
    + `<p class="today-fresh">${notes.length ? notes.join('. ') : 'Waiting for the latest run'}${retry}</p></section>`;
}

function todayFixture(row, teams, specialistStatus = 'ready'){
  const side = team => {
    const known = teams.get(team.id) || {name: team.name};
    const score = row.status === 'final' && todayNumber(team.score) !== null ? `<b class="fixture-score">${esc(todayNumber(team.score))}</b>` : '';
    return `<span class="fixture-team">${teamLogo(known, 'sm')}<span class="fixture-name">${esc(team.name)}</span>${score}</span>`;
  };
  const clock = PSLTodayModel.countdown(row.scheduledAt, row.status, Date.now());
  // Specialist-based facts are only stated once the specialist response has arrived. Until then they are loading or unavailable, never zero.
  const known = specialistStatus === 'ready';
  const pending = specialistStatus === 'error' ? 'unavailable' : 'loading';
  const injuries = [known && row.questionablePlayers && `${row.questionablePlayers} questionable`, known && row.excludedPlayers && `${row.excludedPlayers} excluded`, row.injuryReports && `${row.injuryReports} injury report${row.injuryReports === 1 ? '' : 's'}`].filter(Boolean);
  const projectedText = !known ? `3PM projections ${pending}` : row.projectedPlayers ? `${row.projectedPlayers} players projected for 3PM` : 'No 3PM projections';
  const injuryText = injuries.length ? injuries.join(', ') : known ? 'No injury reports' : `Injury status ${pending}`;
  return `<li class="fixture"><div class="fixture-time"><b>${PSLTodayModel.timeWat(row.scheduledAt)}</b>`
    + `<span data-countdown="${esc(row.scheduledAt)}" data-status="${esc(row.status)}">${esc(clock.text)}</span></div>`
    + `<div class="fixture-teams">${side(row.away)}${side(row.home)}</div>`
    + `<div class="fixture-facts"><span>${esc(PSLTodayModel.coverageText(row))}</span>`
    + `<span>${projectedText}</span><span>${injuryText}</span></div>`
    + `<button type="button" class="btn btn-sm" data-open-game="${esc(row.gameId)}">Open analysis</button></li>`;
}

function todayFixtures(win, src){
  const heading = '<h2 class="today-heading">Fixtures</h2>';
  if (src.slateError && !src.games.length) return `${heading}<div class="empty">Could not load fixtures: ${esc(src.slateError)} <button type="button" class="btn btn-sm" data-today-retry>Retry</button></div>`;
  if (src.slateLoading && !src.games.length) return `${heading}<div class="empty-state">${todaySkeleton()}<span class="skeleton today-skeleton"></span><span class="skeleton today-skeleton"></span></div>`;
  const rows = PSLTodayModel.fixtureRows({games: src.games, projections: src.specialist.projections, injuryExcluded: src.specialist.injuryExcluded}, win);
  if (!rows.length) return `${heading}<div class="empty-state"><strong>No games in this window</strong>Pick another day to see its fixtures.</div>`;
  const teams = new Map((TEAM_LIST.basketball || []).map(team => [team.id, team]));
  return `${heading}<ol class="fixture-list">${rows.map(row => todayFixture(row, teams, src.specialistStatus)).join('')}</ol>`;
}

function todayResults(){
  const heading = '<h2 class="today-heading">3PM specialist results to date</h2>';
  const evaluation = TODAY.evaluation;
  if (evaluation.status === 'error') return `${heading}<div class="empty">Could not load results: ${esc(evaluation.error)}</div>`;
  if (!evaluation.data) return `${heading}<div class="empty-state">${todaySkeleton()}</div>`;
  const data = evaluation.data;
  const line = (label, cohort) => (cohort?.count ? `<div><dt>${label}</dt><dd>${todayPct(cohort.observedRate)} observed against ${todayPct(cohort.meanPredicted)} predicted, from ${esc(cohort.count)} forecasts</dd></div>` : '');
  return `${heading}<section class="today-results"><dl>`
    + `<div><dt>Settled player games</dt><dd>${todayCount(data.settledPlayerGames)}</dd></div>`
    + `<div><dt>Frozen forecasts still pending</dt><dd>${todayCount(data.pendingPlayerGames)}</dd></div>`
    + line('All thresholds', data.byCohort?.all || data.overall) + line('Shortlisted players', data.byCohort?.shortlisted)
    + `</dl><p class="note">These are season to date results from frozen forecasts. <button type="button" class="btn btn-sm" data-shell-dest="performance">Open Performance</button></p></section>`;
}

function renderToday(){
  const host = document.getElementById('todayContent');
  if (!host) return;
  const win = todayCurrentWindow();
  const src = todaySources(win);
  host.innerHTML = todayWindowBar(win) + todaySummary(win, src) + watchTodayBlock() + todayFixtures(win, src) + todayResults();
}

/* ---- Countdown: refreshed every 30 seconds while Today is open ---- */

function startTodayTick(){
  if (TODAY.tick) return;
  TODAY.tick = setInterval(() => {
    if (state.view !== 'today') { clearInterval(TODAY.tick); TODAY.tick = null; return; }
    document.querySelectorAll('#todayContent [data-countdown]').forEach(node => {
      node.textContent = PSLTodayModel.countdown(node.dataset.countdown, node.dataset.status, Date.now()).text;
    });
  }, 30000);
}

/* ---- Events ---- */

function setTodayWindow(kind, date){
  state.todayWindow = kind === 'today' ? 'today' : kind;
  if (kind === 'custom') state.todayDate = date || state.todayDate || PSLTodayModel.lagosDate(Date.now());
  renderToday();
  loadToday();
  syncViewUrl({mode: 'push'});
}

document.addEventListener('click', event => {
  if (state.view !== 'today') return;
  const choice = event.target.closest('[data-today-window]');
  if (choice) { setTodayWindow(choice.dataset.todayWindow); return; }
  if (event.target.closest('[data-today-retry]')) loadToday({force: true});
});

document.addEventListener('change', event => {
  if (event.target.id !== 'todayDate' || !/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) return;
  setTodayWindow('custom', event.target.value);
});
