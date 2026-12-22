/* Performance overview (NBA). Fetches GET /api/performance/report for the chosen filters and renders it into
   #performanceContent. Wording, formats and charts live in performance-charts.js.
   Plan: docs/superpowers/plans/2026-12-22-ui-06-performance.md */
const PERF = {status: 'idle', data: null, error: null, query: null, token: 0, loadedAt: 0, open: new Set(), toList: false, drawnWidth: 0, dataQuery: null, heldFocus: null};
const PERF_FRESH_MS = 5 * 60 * 1000;
const PERF_KEYS = ['from', 'to', 'market', 'side', 'provider', 'model', 'price', 'day', 'band'];
const PERF_RESULTS = {win: 'Won', loss: 'Lost', push: 'Push', void: 'Void', pending: 'Pending', missing: 'No stat line'};

const perfFilters = () => (state.perfFilters ||= {});

function perfQuery(){
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const params = new URLSearchParams({sport: 'basketball', season});
  for (const key of PERF_KEYS) if (perfFilters()[key]) params.set(key, perfFilters()[key]);
  return params.toString();
}

async function loadPerformanceView({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const query = perfQuery();
  const fresh = PERF.status === 'ready' && Date.now() - PERF.loadedAt < PERF_FRESH_MS;
  if (!force && PERF.query === query && (PERF.status === 'loading' || fresh)) return;
  const token = ++PERF.token;
  Object.assign(PERF, {status: 'loading', query, error: null});
  renderPerformance();
  try {
    const response = await fetch(`/api/performance/report?${query}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== PERF.token) return; // A newer filter change has taken over.
    Object.assign(PERF, {status: 'ready', data: body, dataQuery: query, loadedAt: Date.now()});
  } catch (error) {
    if (token !== PERF.token) return;
    Object.assign(PERF, {status: 'error', data: null, error: error.message});
  }
  renderPerformance();
}

/* ---- Rendering ---- */

function perfSelect(name, label, options, value, size = ''){
  const items = options.map(([id, text]) => `<option value="${esc(id)}"${String(id) === String(value ?? '') ? ' selected' : ''}>${esc(text)}</option>`).join('');
  // Not a <label>: the app's dropdown adds buttons here, and a label would forward stray clicks to them.
  return `<div class="perf-field${size}"><span aria-hidden="true">${label}</span><select class="field" aria-label="${label}" data-perf-filter="${name}" data-focus="filter-${name}">${items}</select></div>`;
}

function perfFilterBar(data){
  const C = PSLPerfCharts;
  const filters = perfFilters();
  const {options} = data;
  const date = (name, label) => `<label class="perf-field"><span>${label}</span><input type="date" class="field" data-perf-filter="${name}" data-focus="filter-${name}" min="${esc(options.days[0] || '')}" max="${esc(options.days.at(-1) || '')}" value="${esc(filters[name] || '')}"></label>`;
  return `<form class="perf-filters" aria-label="Filters">`
    + date('from', 'From') + date('to', 'To')
    + perfSelect('market', 'Market', [['', 'All markets'], ...options.markets.map(id => [id, C.marketName(id)])], filters.market)
    + perfSelect('side', 'Over or under', [['', 'Both'], ['over', 'Over'], ['under', 'Under']], filters.side)
    + perfSelect('provider', 'Bookmaker', [['', 'All bookmakers'], ...options.providers.map(id => [id, C.bookName(id)])], filters.provider)
    + perfSelect('model', 'Model version', [['', 'All versions'], ...options.models.map(id => [id, `Version ${id}`])], filters.model)
    + perfSelect('price', 'Price type', options.prices.map(row => [row.id, `${C.priceName(row.id)} (${C.count(row.count)})`]), filters.price || 'not-standalone', ' is-wide')
    + `<button type="button" class="btn btn-sm perf-reset" data-perf-reset data-focus="reset">Reset filters</button></form>`;
}

function perfCoverage(data){
  const C = PSLPerfCharts;
  const {coverage} = data;
  const passed = data.evidence.rows.filter(row => row.status === 'proven').length;
  const span = coverage.selections
    ? `${C.count(coverage.selections)} selections from ${C.count(coverage.games)} games on ${C.count(coverage.days)} game days, ${C.shortDay(coverage.firstDay)} to ${C.shortDay(coverage.lastDay)}.`
    : 'No selections match these filters.';
  const check = passed ? `${passed} market price types have passed the market check.` : 'No market has passed the market check.';
  return `<p class="perf-coverage"><strong>${esc(span)}</strong> Each is simulated as one unit at the saved price. These are model candidates, not bets. ${esc(check)}</p>`;
}

function perfTiles(summary){
  const C = PSLPerfCharts;
  const tile = (label, value, sub) => `<div class="tile"><div class="l">${label}</div><div class="v">${esc(value)}</div><div class="perf-sub">${esc(sub)}</div></div>`;
  return `<div class="tiles perf-tiles">`
    + tile('Return per unit', C.percent(summary.roi), C.known(summary.roiError) ? `one standard error ${C.number(summary.roiError * 100)} points` : 'too few games to measure the spread')
    + tile('Profit in units', C.number(summary.profit), `${C.count(summary.units)} units settled`)
    + tile('Hit rate', C.percent(summary.hitRate), `${C.count(summary.wins)} won, ${C.count(summary.losses)} lost`)
    + tile('Deepest fall', C.number(summary.maxDrawdown), 'units below the best point')
    + '</div>';
}

const perfTable = (head, rows) => `<div class="tableWrap"><table class="grid-table perf-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
const perfCard = (title, note, body, id = '') => `<section class="card gap perf-card"${id ? ` id="${id}"` : ''}><h3>${title}</h3>${note ? `<p class="note">${note}</p>` : ''}${body}</section>`;
const perfDetails = (key, summary, body) => `<details data-perf-open="${key}"${PERF.open.has(key) ? ' open' : ''}><summary data-focus="summary-${key}">${summary}</summary>${body}</details>`;

function perfProfit(data, width){
  const C = PSLPerfCharts;
  if (!data.byDay.length) return '';
  const day = perfFilters().day;
  const rows = data.byDay.map(row => `<tr><td class="l"><button type="button" class="perf-link" data-perf-day="${esc(row.day)}" data-focus="row-${esc(row.day)}">${esc(C.shortDay(row.day))}</button></td>`
    + `<td>${C.count(row.units)}</td><td>${C.number(row.profit)}</td><td>${C.number(row.cumulative)}</td><td>${C.number(row.drawdown)}</td></tr>`).join('');
  return perfCard('Running simulated profit', 'Total units won or lost, by game day in Lagos time. Choose a day to list its selections.',
    C.profitChart(data.byDay, width, day)
    + '<h4>Fall from the best point</h4>' + C.drawdownChart(data.byDay, width, day)
    + perfDetails('days', 'Show as a table', perfTable('<th class="l">Day</th><th>Settled</th><th>Profit that day</th><th>Total</th><th>Below best</th>', rows)));
}

function perfCalibration(data, width){
  const C = PSLPerfCharts;
  const {bands, scores} = data;
  if (!bands.length) return '';
  const legend = '<ul class="perf-legend"><li><i class="is-model"></i>Model</li><li><i class="is-book"></i>Bookmaker, margin removed</li><li><i class="is-ideal"></i>Exactly right</li></ul>';
  const rows = bands.map(band => `<tr><td class="l"><button type="button" class="perf-link" data-perf-band="${band.low}" data-focus="band-${band.low}">${C.percent(band.low, 0)} to ${C.percent(band.high, 0)}</button></td>`
    + `<td>${C.count(band.count)}</td><td>${C.percent(band.predicted)}</td><td>${C.percent(band.observed)}</td><td>${C.percent(band.bookmaker)}</td><td>${C.percent(band.bookmakerObserved)}</td><td>${C.percent(band.roi)}</td></tr>`).join('');
  const score = (label, key) => `<tr><td class="l">${label}</td><td>${C.number(scores.model[key], 3)}</td><td>${C.number(scores.bookmaker[key], 3)}</td></tr>`;
  const verdict = !scores.count ? '' : scores.model.brier > scores.bookmaker.brier
    ? 'The bookmaker’s prices were closer to the results than the model.' : 'The model was closer to the results than the bookmaker’s prices.';
  return perfCard('Did the stated chance come true?', 'Each point is a 10 point band of stated chance, on settled half point lines. A point under the dashed line was stated too high. Choose a model point to list its selections.',
    legend + C.calibrationChart(bands, width, perfFilters().band)
    + perfDetails('bands', 'Show as a table', perfTable('<th class="l">Band</th><th>Selections</th><th>Model said</th><th>Happened</th><th>Bookmaker said</th><th>Happened where priced</th><th>Return</th>', rows))
    + `<h4>Scoring error, lower is better</h4>`
    + perfTable('<th class="l">Measure</th><th>Model</th><th>Bookmaker</th>', score('Brier score', 'brier') + score('Log loss', 'logLoss'))
    + `<p class="note">The same ${C.count(scores.count)} settled selections for both. ${verdict}</p>`);
}

function perfMarkets(data){
  const C = PSLPerfCharts;
  if (!data.markets.length) return '';
  const cell = (market, side, value) => {
    if (!value.units) return '<td><span class="perf-none">none</span></td>';
    const {tone, strength} = C.heat(value.roi, value.units);
    const label = `${C.marketName(market)} ${side || 'over and under'}: return ${C.percent(value.roi)} from ${C.count(value.units)} settled`;
    return `<td><button type="button" class="perf-heat is-${tone}" style="--strength:${strength}%" data-perf-market="${esc(market)}" data-perf-side="${side}" data-focus="cell-${esc(market)}-${side}" aria-label="${esc(label)}">`
      + `<b>${C.percent(value.roi)}</b><span>${C.count(value.units)}</span></button></td>`;
  };
  const rows = data.markets.map(row => `<tr><th class="l" scope="row">${esc(C.marketName(row.market))}</th>${cell(row.market, 'over', row.over)}${cell(row.market, 'under', row.under)}${cell(row.market, '', row.all)}</tr>`).join('');
  return perfCard('Return by market and side', `Blue made money in simulation, orange lost it. The small figure is the number of settled selections; under ${C.HEAT_FLOOR} is not shaded. Choose a cell to filter the page.`,
    perfTable('<th class="l">Market</th><th>Over</th><th>Under</th><th>Both</th>', rows));
}

function perfProjection(data){
  const C = PSLPerfCharts;
  if (!data.projection.length) return '';
  const rows = data.projection.map(row => `<tr><td class="l">${esc(C.marketName(row.market))}</td><td>${C.count(row.count)}</td><td>${C.number(row.meanError, 2)}</td>`
    + `<td>${C.number(row.bias, 2)}</td><td class="l">${C.biasReading(row.bias)}</td></tr>`).join('');
  return perfCard('Expected against actual', 'In each market’s own units. Bias is the actual figure less the expected one, on average.',
    perfTable('<th class="l">Market</th><th>Selections</th><th>Average miss</th><th>Bias</th><th class="l">Reading</th>', rows));
}

function perfClosing({closing}){
  const C = PSLPerfCharts;
  const text = !closing.laterPrice
    ? 'None of these selections has a later price of the same type captured before tip-off, so movement cannot be measured yet.'
    : `${C.count(closing.laterPrice)} of ${C.count(closing.selections)} have a later price. The market moved toward the pick in ${C.count(closing.toward)}, away from it in ${C.count(closing.away)}, and not at all in ${C.count(closing.unchanged)}.`;
  return perfCard('Closing-line movement', '', `<p>${text}</p>`);
}

function perfCheck({evidence}){
  const C = PSLPerfCharts;
  if (!evidence.rows.length) return perfCard('Market check', '', '<p>No market has settled selections for the current model version yet.</p>');
  const counts = evidence.rows.reduce((seen, row) => seen.set(row.status, (seen.get(row.status) || 0) + 1), new Map());
  const tally = [...counts].map(([status, total]) => `${total} ${C.statusName(status).toLowerCase()}`).join(', ');
  const rows = evidence.rows.map(row => `<tr><td class="l">${esc(C.marketName(row.market))}</td><td class="l">${esc(C.priceName(row.price))}</td><td class="l">${esc(C.statusName(row.status))}</td>`
    + `<td>${C.count(row.settled)}</td><td>${C.count(row.days)}</td></tr>`).join('');
  return perfCard('Market check', `Model version ${esc(evidence.modelVersion)}, all dates. The filters above do not change this.`,
    `<p>${C.count(evidence.rows.length)} market and price type pairs: ${esc(tally)}.</p>`
    + perfDetails('check', 'Show each market', perfTable('<th class="l">Market</th><th class="l">Price type</th><th class="l">Status</th><th>Settled</th><th>Game days</th>', rows)));
}

function perfSelections({selections}){
  const C = PSLPerfCharts;
  const filters = perfFilters();
  const chip = (key, text) => `<button type="button" class="chip" data-perf-clear="${key}" data-focus="clear-${key}">${esc(text)} <span aria-hidden="true">×</span><span class="sr-only">, remove</span></button>`;
  const chips = (filters.day ? chip('day', `Day: ${C.shortDay(filters.day)}`) : '')
    + (filters.band ? chip('band', `Stated chance from ${C.percent(Number(filters.band), 0)}`) : '');
  const when = iso => new Date(iso).toLocaleString('en-GB', {timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
  const rows = selections.rows.map(row => `<tr><td class="l perf-who"><button type="button" class="perf-link" data-open="${esc(row.playerId)}">${esc(row.player || 'n/a')}</button>`
    + `<span>${esc(row.game || 'n/a')}, ${esc(when(row.scheduledAt))}</span></td>`
    + `<td class="l perf-pick">${esc(row.side === 'over' ? 'Over' : 'Under')} ${C.number(row.line)} ${esc(C.marketName(row.market).toLowerCase())}</td>`
    + `<td class="l">${esc(PERF_RESULTS[row.result] || row.result)}</td><td>${C.number(row.actual, 0)}</td><td>${C.number(row.expected)}</td>`
    + `<td>${C.number(row.odds, 2)}</td><td>${C.percent(row.modelProbability, 0)}</td><td>${C.percent(row.marketProbability, 0)}</td></tr>`).join('');
  const note = `Newest first. Showing ${C.count(selections.rows.length)} of ${C.count(selections.total)}. Times are WAT.`;
  const body = selections.rows.length
    ? perfTable('<th class="l">Player and game</th><th class="l">Selection</th><th class="l">Result</th><th>Actual</th><th>Expected</th><th>Price</th><th>Model</th><th>Bookmaker</th>', rows)
    : '<div class="empty">No selections match.</div>';
  return perfCard('Selections behind these numbers', note, (chips ? `<div class="perf-chips">${chips}</div>` : '') + body, 'perfSelections');
}

function perfSpecialists(){
  const button = (id, label) => `<button type="button" class="btn btn-sm" data-perf-specialist="${id}" data-focus="specialist-${id}">${label}</button>`;
  return `<p class="perf-specialists">Specialists keep their own records. ${button('three-pm', '3PM record')} ${button('pf', 'Personal fouls record')}</p>`;
}

// The app replaces each select with its own trigger button, so focus is remembered and restored by the select's key.
function perfFocusKey(host){
  const active = document.activeElement;
  if (!host.contains(active)) return null;
  return (active.getAttribute('data-focus') || active.closest('.select-shell')?.querySelector('select')?.getAttribute('data-focus')) ?? null;
}

function perfRestoreFocus(host, key){
  window.PSLControls?.refresh(); // Builds the dropdown triggers now, so moving a select cannot drop focus later.
  const target = key && host.querySelector(`[data-focus="${CSS.escape(key)}"]`);
  if (!target) return;
  const shown = target.tagName === 'SELECT' ? target.closest('.select-shell')?.querySelector('.select-trigger') || target : target;
  shown.focus({preventScroll: true});
}

function renderPerformance(){
  const host = document.getElementById('performanceContent');
  if (!host || state.view !== 'performance') return;
  // A control inside an outdated report cannot hold focus, so it is kept until the matching report arrives.
  const focused = perfFocusKey(host) ?? (document.activeElement === document.body ? PERF.heldFocus : null);
  host.querySelectorAll('details[data-perf-open]').forEach(node => { if (node.open) PERF.open.add(node.dataset.perfOpen); else PERF.open.delete(node.dataset.perfOpen); });
  const data = PERF.data;
  const width = Math.max(260, (host.clientWidth || 720) - 42);
  PERF.drawnWidth = host.clientWidth;
  if (!data) {
    host.innerHTML = PERF.status === 'error'
      ? `<div class="empty">Could not load performance: ${esc(PERF.error)} <button type="button" class="btn btn-sm" data-perf-retry>Retry</button> <button type="button" class="btn btn-sm" data-perf-reset>Reset filters</button></div>`
      : '<div class="empty" role="status">Loading performance. The first load can take a few seconds.</div>';
    return;
  }
  host.setAttribute('aria-busy', String(PERF.status === 'loading'));
  // Results for earlier filters stay on screen while the new ones load, marked as old and not usable.
  const stale = PERF.dataQuery !== PERF.query;
  host.innerHTML = perfFilterBar(data)
    + (stale ? '<p class="perf-updating" role="status">Loading these filters. The figures below are for the previous choice.</p>' : '')
    + `<div class="perf-report"${stale ? ' inert' : ''}>` + perfCoverage(data) + perfTiles(data.summary) + perfProfit(data, width)
    + perfCalibration(data, width) + perfMarkets(data) + perfProjection(data) + perfClosing(data) + perfCheck(data)
    + perfSelections(data) + '</div>' + perfSpecialists();
  PERF.heldFocus = stale ? focused : null;
  perfRestoreFocus(host, focused);
  if (PERF.toList && PERF.status === 'ready') {
    PERF.toList = false;
    document.getElementById('perfSelections')?.scrollIntoView({block: 'start'});
  }
}

/* ---- Events ---- */

function perfApply(){
  syncViewUrl();
  void loadPerformanceView();
}

function perfToggle(key, value){
  const filters = perfFilters();
  if (filters[key] === value) delete filters[key];
  else { filters[key] = value; PERF.toList = true; }
}

document.addEventListener('click', event => {
  const target = event.target.closest('#performanceContent [data-perf-day], #performanceContent [data-perf-band], #performanceContent [data-perf-market], #performanceContent [data-perf-clear], #performanceContent [data-perf-reset], #performanceContent [data-perf-retry], #performanceContent [data-perf-specialist]');
  if (!target) return;
  const d = target.dataset;
  const filters = perfFilters();
  if (d.perfRetry !== undefined) { void loadPerformanceView({force: true}); return; }
  if (d.perfSpecialist) { state.specialistSection = 'performance'; void window.PSLShell?.go('specialists', d.perfSpecialist); return; }
  if (d.perfReset !== undefined) state.perfFilters = {};
  else if (d.perfClear) delete filters[d.perfClear];
  else if (d.perfDay) perfToggle('day', d.perfDay);
  else if (d.perfBand !== undefined) perfToggle('band', d.perfBand);
  else {
    const same = filters.market === d.perfMarket && (filters.side || '') === d.perfSide;
    delete filters.market;
    delete filters.side;
    delete filters.day;
    delete filters.band;
    if (!same) { filters.market = d.perfMarket; if (d.perfSide) filters.side = d.perfSide; }
  }
  perfApply();
});

document.addEventListener('change', event => {
  const control = event.target.closest('#performanceContent [data-perf-filter]');
  if (!control) return;
  const filters = perfFilters();
  const name = control.dataset.perfFilter;
  if (control.value && !(name === 'price' && control.value === 'not-standalone')) filters[name] = control.value;
  else delete filters[name];
  // A start after the end would be refused, so the other date moves with it.
  if (filters.from && filters.to && filters.from > filters.to) filters[name === 'from' ? 'to' : 'from'] = filters[name];
  delete filters.day;
  delete filters.band;
  perfApply();
});

// Chart marks are SVG, so they need the keyboard behaviour a button has.
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const mark = event.target.closest('#performanceContent .perf-hit');
  if (!mark) return;
  event.preventDefault();
  mark.dispatchEvent(new MouseEvent('click', {bubbles: true}));
});

function perfTip(mark){
  let tip = document.getElementById('perfTip');
  if (!mark) { if (tip) tip.hidden = true; return; }
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'perfTip';
    tip.className = 'perf-tip';
    tip.setAttribute('aria-hidden', 'true');
    document.body.appendChild(tip);
  }
  tip.textContent = mark.dataset.tip;
  tip.hidden = false;
  const box = mark.getBoundingClientRect();
  const left = Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, box.left + box.width / 2 - tip.offsetWidth / 2));
  const above = box.top - tip.offsetHeight - 6;
  tip.style.left = `${left + window.scrollX}px`;
  tip.style.top = `${(above < 8 ? box.bottom + 6 : above) + window.scrollY}px`;
}

for (const [on, off] of [['pointerover', 'pointerout'], ['focusin', 'focusout']]) {
  document.addEventListener(on, event => { const mark = event.target.closest?.('#performanceContent [data-tip]'); if (mark) perfTip(mark); });
  document.addEventListener(off, event => { if (event.target.closest?.('#performanceContent [data-tip]')) perfTip(null); });
}

// Charts are drawn to the page width. A height change, such as a phone's address bar, must not redraw and close an open menu.
let perfResize = 0;
window.addEventListener('resize', () => {
  clearTimeout(perfResize);
  perfResize = setTimeout(() => {
    const host = document.getElementById('performanceContent');
    if (host && host.clientWidth !== PERF.drawnWidth) renderPerformance();
  }, 150);
});
