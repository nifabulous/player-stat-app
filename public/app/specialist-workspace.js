/* Shared specialist workspace for the 3PM and Personal Fouls specialists. Renders the section strip
   (Overview, Projections, Changes, Market comparison, Performance, Model information) and each section.
   The two specialists keep their own loaders and run buttons; renderThreePmSection() and renderPfSection()
   delegate here. Plan: docs/superpowers/plans/2026-12-20-ui-04-specialists.md */

const SPEC = {ui: {}, changes: {}, base: {}, picked: {}, shown: {}, adopted: null, bound: false};
const SPEC_SECTIONS = {
  'three-pm': [['overview', 'Overview'], ['projections', 'Projections'], ['changes', 'Changes'], ['market', 'Market comparison'], ['performance', 'Performance'], ['model', 'Model information']],
  pf: [['overview', 'Overview'], ['projections', 'Projections'], ['changes', 'Changes'], ['performance', 'Performance'], ['model', 'Model information']],
};
const SPEC_NAMES = {'three-pm': '3PM Specialist', pf: 'Personal Fouls Specialist'};

function specStore(){ try { return window.localStorage; } catch (error) { return null; } }

function specUi(agentKey){
  if (!SPEC.ui[agentKey]) {
    let saved = null;
    try { saved = JSON.parse(specStore()?.getItem(`psl-specialist-prefs:${agentKey}`) || 'null'); } catch (error) { saved = null; }
    SPEC.ui[agentKey] = {filter: 'all', query: '', sort: 'expected', dir: 'desc', expanded: new Set(), columnsOpen: false, prefs: PSLSpecialistModel.normalizePrefs(agentKey, saved)};
  }
  return SPEC.ui[agentKey];
}

// The URL is the source when it changes (a link, Back, a saved view). After that the table's own choices are written to it.
// Each specialist keeps its own choices, so moving between the two shows and links to the right ones.
function specAdoptUrl(agentKey){
  const M = PSLSpecialistModel;
  const ui = specUi(agentKey);
  if (state.specFilters && state.specFilters !== SPEC.adopted) {
    Object.assign(ui, M.normalizeView(agentKey, state.specFilters));
    // Sorting by a threshold only makes sense beside that threshold's column.
    if (/^p\d$/.test(ui.sort)) ui.prefs.threshold = Number(ui.sort.slice(1));
  }
  state.specFilters = SPEC.adopted = M.viewDifferences(ui);
}

function specViewChanged(agentKey){
  state.specFilters = SPEC.adopted = PSLSpecialistModel.viewDifferences(specUi(agentKey));
  syncViewUrl();
}

function specSavePrefs(agentKey){
  try { specStore()?.setItem(`psl-specialist-prefs:${agentKey}`, JSON.stringify(specUi(agentKey).prefs)); } catch (error) { /* storage is optional */ }
}

const specRequest = agentKey => (agentKey === 'pf' ? state.aiPf : state.aiThreePm) || {};
const specRows = (agentKey, result) => PSLSpecialistModel.normalizeRows(agentKey, result, new Set((typeof PSLWatchlist === 'object' ? PSLWatchlist.list() : []).map(entry => entry.id)));
const specSeason = () => (typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27');

function specActiveSection(agentKey){
  const wanted = state.specialistSection || 'projections';
  if (SPEC_SECTIONS[agentKey].some(([id]) => id === wanted)) return wanted;
  // A section this specialist does not have (Market comparison for Personal Fouls) falls back to Projections, and the URL follows.
  state.specialistSection = 'projections';
  setTimeout(() => syncViewUrl(), 0);
  return 'projections';
}

/* ---- Sections ---- */

function specTabs(agentKey, active){
  return `<nav class="spec-tabs" aria-label="${esc(SPEC_NAMES[agentKey])} sections">${SPEC_SECTIONS[agentKey].map(([id, label]) => `<button type="button" data-spec-section="${id}"${id === active ? ' aria-current="page"' : ''}>${esc(label)}</button>`).join('')}</nav>`;
}

function specCoverageNote(result){
  const cov = result.coverage || {};
  return cov.historyRows ? ` PF history coverage: ${cov.foulRows || 0} of ${cov.historyRows} played rows.` : '';
}

function specPfPerformance(){
  const perf = state.aiPfPerformance;
  if (!perf) return '<section class="card"><div class="empty-state">Performance loads with the PF report.</div></section>';
  const M = PSLSpecialistModel;
  const int = value => (typeof insightInt === 'function' ? insightInt(value ?? 0) : String(value ?? 0));
  const versions = Object.entries(perf.byModelVersion || {});
  const rows = versions.length ? versions.map(([version, v]) => `<tr><td class="l">v${esc(version)}</td><td>${int(v.forecasts)}</td><td>${int(v.settled)}</td><td>${int(v.pending)}</td><td>${int(v.dnp)}</td><td>${int(v.injuryExcluded)}</td><td>${M.num(v.mae, 3)}</td><td>${M.num(v.thresholds?.p3Plus?.brier, 4)}</td><td>${M.num(v.thresholds?.p4Plus?.brier, 4)}</td></tr>`).join('') : '<tr><td colspan="9" class="empty">No settled PF forecasts recorded yet.</td></tr>';
  const truncated = perf.truncated ? ` (truncated at ${int(perf.evaluationLimit)} of ${int(perf.totalUnique)} unique forecasts)` : '';
  return `<section class="card"><div class="cardhead"><h3>Performance by version</h3><span class="dataset-meta">auto-settled</span></div>`
    + `<div class="spec-table-wrap"><table class="spec-table"><thead><tr><th class="l" scope="col">Version</th><th scope="col">Forecasts</th><th scope="col">Settled</th><th scope="col">Pending</th><th scope="col">DNP</th><th scope="col">Excluded</th><th scope="col">MAE</th><th scope="col">3+ Brier</th><th scope="col">4+ Brier</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + `<p class="note">Immutable forecast ledger settled against personal foul observations first, then box-score counts${esc(truncated)}.</p></section>`;
}

function specOverview(agentKey, report, result, req){
  const M = PSLSpecialistModel;
  const int = value => (typeof insightInt === 'function' ? insightInt(value ?? 0) : String(value ?? 0));
  // The run's own counts win; the candidate lists stand in when a count is missing.
  const count = (value, list) => value ?? (Array.isArray(list) ? list.length : 0);
  const tiles = agentKey === 'pf'
    ? [['Status', report?.status || 'never-run'], ['Games covered', int(result.gamesCount)], ['Players projected', int(count(result.analyzed, result.projections))], ['High-foul signals', int(count(result.highFoulCandidatesCount, result.highFoulCandidates))], ['Questionable', int(count(result.questionableCount, (result.projections || []).filter(item => item.injuryStatus === 'questionable')))], ['Excluded (out)', int(count(result.injuryExcludedCount, result.injuryExcluded))]]
    : [['Status', report?.status || 'never-run'], ['Games covered', int(result.gamesCount)], ['Players projected', int(count(result.analyzed, result.projections))], ['Top shooters', int(count(result.overCandidatesCount, result.overCandidates))], ['Hot-streak warnings', int(count(result.avoidHotStreaksCount, result.avoidHotStreaks))], ['Injury excluded', int(count(result.injuryExcludedCount, result.injuryExcluded))]];
  const ran = report?.completedAt ? `${insightTime(report.completedAt)}, ${M.ageText(report.completedAt, Date.now())}` : 'n/a';
  tiles.push(['Last run', ran]);
  const runAttr = agentKey === 'pf' ? 'data-insights-pf-run' : 'data-insights-three-pm-run';
  const busy = Boolean(req.running);
  const note = agentKey === 'pf'
    ? `Strict pre-cutoff history with minutes reconciliation, an opponent foul-drawing adjustment, a bounded six-foul distribution and descriptive signals. Minutes and fouls are conditional on playing, and questionable players are flagged.${specCoverageNote(result)} Research only, no bookmaker odds.`
    : 'A forecast without odds, using two-stage Beta-Binomial and Negative Binomial maths. It separates three-point attempt volume from short-term shooting luck. Player teams come from each player\'s most recent finalized NBA game before the run cutoff.';
  return `<section class="card"><div class="cardhead"><h3>${esc(SPEC_NAMES[agentKey])}, odds free and shadow only</h3><button class="btn" type="button" ${runAttr} ${busy ? 'disabled' : ''}>${busy ? 'Running…' : `Run ${esc(SPEC_NAMES[agentKey].replace(' Specialist', ''))} Specialist`}</button></div>`
    + `<div class="tiles">${tiles.map(([label, value]) => `<div class="tile"><div class="l">${esc(label)}</div><div class="v">${esc(value)}</div></div>`).join('')}</div>`
    + `<p class="note">${esc(note)}</p>${req.error ? `<p class="note">Could not update the specialist: ${esc(req.error)}.</p>` : ''}${result.reason === 'no-upcoming-games' ? '<p class="note">No upcoming scheduled NBA games were found in the next 24 hours.</p>' : ''}</section>`;
}

function specToolbar(agentKey, report, rows, ui){
  const M = PSLSpecialistModel;
  const counts = M.filterCounts(agentKey, rows);
  const filters = M.filtersFor(agentKey).map(filter => `<button type="button" data-spec-filter="${filter.id}" aria-pressed="${String(ui.filter === filter.id)}">${esc(filter.label)} <span class="spec-count">${counts[filter.id]}</span></button>`).join('');
  const thresholds = M.thresholdsFor(agentKey).map(value => `<button type="button" data-spec-threshold="${value}" aria-pressed="${String(ui.prefs.threshold === value)}">${value}+</button>`).join('');
  const hidden = new Set(ui.prefs.hidden);
  const columns = M.optionalColumns(agentKey).map(column => `<label><input type="checkbox" data-spec-col="${column.id}"${hidden.has(column.id) ? '' : ' checked'}> ${esc(column.label)}</label>`).join('');
  const density = ['comfortable', 'compact'].map(value => `<button type="button" data-spec-density="${value}" aria-pressed="${String(ui.prefs.density === value)}">${value === 'compact' ? 'Compact' : 'Comfortable'}</button>`).join('');
  return `<div class="spec-toolbar"><div class="spec-filters" role="group" aria-label="Player filter">${filters}</div>`
    + `<div class="spec-tools"><input class="field search" type="search" placeholder="Search players, teams, status or signals" value="${esc(ui.query)}" data-spec-search aria-label="Search ${esc(SPEC_NAMES[agentKey])} projections">`
    + `<div class="seg" role="group" aria-label="Probability threshold shown">${thresholds}</div>`
    + `<div class="seg" role="group" aria-label="Row density">${density}</div>`
    + `<details class="spec-columns" data-spec-columns${ui.columnsOpen ? ' open' : ''}><summary class="btn btn-sm">Columns</summary><div class="spec-columns-panel">${columns}</div></details></div></div>`;
}

function specProjectionsBody(agentKey, rows, ui){
  const M = PSLSpecialistModel;
  const view = M.applyView(rows, ui);
  const table = renderSpecialistTable(agentKey, view, M.columnsFor(agentKey, ui.prefs), ui);
  return {view, html: table};
}

function specProjections(agentKey, report, result){
  const ui = specUi(agentKey);
  const rows = specRows(agentKey, result);
  if (!rows.length) return `<section class="card"><div class="empty-state"><strong>${report?.hasRun ? 'No players in the latest run' : 'No run yet'}</strong>${report?.hasRun ? 'The latest run found no upcoming players.' : `Run the ${esc(SPEC_NAMES[agentKey])} from Overview to project every upcoming NBA player.`}</div></section>`;
  const {view, html} = specProjectionsBody(agentKey, rows, ui);
  return `<section class="spec-projections">${specToolbar(agentKey, report, rows, ui)}<p class="count" data-spec-count>${view.length === rows.length ? `${rows.length} players` : `${view.length} of ${rows.length} players`}</p><div data-spec-table>${html}</div></section>`;
}

function specRefreshTable(agentKey){
  const host = document.querySelector(`.spec-workspace[data-spec-agent="${agentKey}"]`);
  const ui = specUi(agentKey);
  const rows = specRows(agentKey, specRequest(agentKey).data?.result || {});
  if (!host || !rows.length) return;
  const {view, html} = specProjectionsBody(agentKey, rows, ui);
  host.querySelector('[data-spec-table]').innerHTML = html;
  host.querySelector('[data-spec-count]').textContent = view.length === rows.length ? `${rows.length} players` : `${view.length} of ${rows.length} players`;
}

/* ---- Changes between runs ---- */

function specBaseRunId(agentKey){
  if (!(agentKey in SPEC.base)) { try { SPEC.base[agentKey] = specStore()?.getItem(`psl-specialist-seen:${agentKey}`) || null; } catch (error) { SPEC.base[agentKey] = null; } }
  return SPEC.base[agentKey];
}

// A new specialist run makes a cached comparison stale. The entry remembers which report run it was loaded
// beside, so running the specialist again reloads the comparison the next time Changes is shown.
function specEnsureFreshChanges(agentKey){
  const entry = SPEC.changes[agentKey];
  if (!entry || entry.status === 'loading') return;
  const reportRunId = specRequest(agentKey).data?.runId || null;
  if (entry.season !== specSeason() || entry.reportRunId !== reportRunId) setTimeout(() => void loadSpecialistChanges(agentKey, {force: true}), 0);
}

async function loadSpecialistChanges(agentKey, {force = false} = {}){
  const known = SPEC.changes[agentKey];
  const season = specSeason();
  const reportRunId = specRequest(agentKey).data?.runId || null;
  // When a newer run has appeared since the comparison the user last saw, that comparison's run becomes the baseline.
  if (SPEC.shown[agentKey] && reportRunId && SPEC.shown[agentKey] !== reportRunId) { SPEC.base[agentKey] = SPEC.shown[agentKey]; SPEC.picked[agentKey] = false; }
  if (known && known.season === season && known.reportRunId === reportRunId && !force && (known.status === 'loading' || known.status === 'ready')) return;
  SPEC.changes[agentKey] = {status: 'loading', season, reportRunId, data: known?.data || null};
  if (state.view === 'insights') renderAiInsights();
  try {
    const params = new URLSearchParams({agent: agentKey, sport: 'basketball', season});
    if (specBaseRunId(agentKey)) params.set('baseRunId', specBaseRunId(agentKey));
    const response = await fetch(`/api/agents/specialist-changes?${params}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    SPEC.changes[agentKey] = {status: 'ready', season, reportRunId, data: body};
    if (body.latest?.runId) { SPEC.shown[agentKey] = body.latest.runId; }
    if (body.latest?.runId) { try { specStore()?.setItem(`psl-specialist-seen:${agentKey}`, body.latest.runId); } catch (error) { /* storage is optional */ } }
  } catch (error) {
    SPEC.changes[agentKey] = {status: 'error', season, reportRunId, error: error.message};
  }
  if (state.view === 'insights') renderAiInsights();
}

const specDelta = (from, to, digits, asPct) => {
  const M = PSLSpecialistModel;
  const show = value => (asPct ? M.pct(value) : M.num(value, digits));
  if (from === null || from === undefined || to === null || to === undefined) return `${show(from)} to ${show(to)}`;
  const marker = to > from ? '<span class="delta-up">▲</span>' : to < from ? '<span class="delta-down">▼</span>' : '';
  return `${show(from)} to <b>${show(to)}</b> ${marker}`;
};

function specChangeRow(change){
  const M = PSLSpecialistModel;
  const moved = new Set(change.moved || []);
  const probabilities = Object.entries(change.probabilities || {}).map(([name, p]) => `<div>${esc(name.replace('p', '').replace('Plus', '+'))}: ${specDelta(p.from, p.to, 1, true)}</div>`).join('');
  const availability = change.availability ? `${esc(M.availabilityBadge(change.availability.from)?.label || 'Available')} to <b>${esc(M.availabilityBadge(change.availability.to)?.label || 'Available')}</b>` : '';
  return `<tr><td class="l"><strong>${esc(change.playerName)}</strong><small>${esc(change.matchup || '')}</small></td>`
    + `<td class="${moved.has('minutes') ? 'is-moved' : ''}">${specDelta(change.minutes.from, change.minutes.to, 1, false)}</td>`
    + `<td class="${moved.has('expected') ? 'is-moved' : ''}">${specDelta(change.expected.from, change.expected.to, 2, false)}</td>`
    + `<td class="l">${probabilities || 'n/a'}</td><td class="l">${availability || 'No change'}</td></tr>`;
}

function omittedText(omitted = {}){
  const parts = [[omitted.changed, 'changed'], [omitted.added, 'new'], [omitted.removed, 'no longer projected']].filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
  return parts.length ? parts.join(', ') : 'none';
}

function specRunPicker(data){
  if ((data.runs || []).length < 2) return '';
  const when = iso => { const at = new Date(Date.parse(iso) + 3600000); return `${at.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][at.getUTCMonth()]}, ${PSLSpecialistModel.timeWat(iso)} WAT`; };
  return `<div class="spec-run"><span aria-hidden="true">Compare with the run at</span><select class="field" data-spec-base aria-label="Compare with the run at">${data.runs.map(run => `<option value="${esc(run.runId)}"${run.runId === data.baseline.runId ? ' selected' : ''}>${esc(when(run.completedAt))}</option>`).join('')}</select></div>`;
}

function specChanges(agentKey){
  const entry = SPEC.changes[agentKey];
  if (!entry || entry.status === 'loading' && !entry.data) return '<section class="card"><div class="empty-state">Loading changes</div></section>';
  if (entry.status === 'error') return `<section class="card"><div class="empty">Could not load changes: ${esc(entry.error)} <button type="button" class="btn btn-sm" data-spec-changes-retry>Retry</button></div></section>`;
  const data = entry.data;
  const M = PSLSpecialistModel;
  if (data.status === 'no-runs') return '<section class="card"><div class="empty-state"><strong>No runs yet</strong>Run the specialist to start recording changes.</div></section>';
  if (data.status === 'no-baseline') {
    const why = data.reason === 'version-changed' ? `The model moved to version ${esc(data.latest.agentVersion)}, so runs of version ${esc(data.previousVersion)} are not comparable. Changes appear after the next run of this version.` : 'There is only one run so far. Changes appear after the next run.';
    return `<section class="card"><div class="empty-state"><strong>Nothing to compare yet</strong>${why}</div></section>`;
  }
  if (data.status === 'up-to-date') return '<section class="card"><div class="empty-state"><strong>No new run since your last visit</strong>The projections you saw are still the latest. <button type="button" class="btn btn-sm" data-spec-compare-previous>Compare with the previous run</button></div></section>';
  const since = data.baseline.source !== 'requested' ? 'the previous run' : SPEC.picked[agentKey] ? 'the run you chose' : 'your last visit';
  const t = data.thresholds;
  const changed = data.changes.filter(change => change.kind === 'changed');
  const named = kind => data.changes.filter(change => change.kind === kind).map(change => esc(change.playerName)).join(', ');
  const counts = [['Changed', data.counts.changed], ['New in this run', data.counts.added], ['No longer projected', data.counts.removed], ['Availability changes', data.counts.availability]];
  return `<section class="card">${specRunPicker(data)}<p>Compared with ${since}: the run at ${esc(M.timeWat(data.baseline.completedAt))} WAT, ${esc(M.ageText(data.baseline.completedAt, Date.now()))}, model version ${esc(data.latest.agentVersion)}.</p>`
    + `<div class="tiles">${counts.map(([label, value]) => `<div class="tile"><div class="l">${label}</div><div class="v">${value}</div></div>`).join('')}</div>`
    + `<p class="note">A change is listed when minutes move by ${t.minutes} or more, the expected value by ${t.expected} or more, a threshold probability by ${Math.round(t.probability * 100)} points or more, or availability changes.${data.truncated ? ` Not shown: ${omittedText(data.omitted)}. The largest changes come first.` : ''}</p></section>`
    + (changed.length ? `<section class="card gap"><div class="spec-table-wrap"><table class="spec-table"><thead><tr><th class="l" scope="col">Player</th><th scope="col">Minutes</th><th scope="col">Expected</th><th class="l" scope="col">Probabilities</th><th class="l" scope="col">Availability</th></tr></thead><tbody>${changed.map(specChangeRow).join('')}</tbody></table></div></section>` : `<section class="card gap"><div class="empty-state">${data.counts.shared === 0 ? '<strong>These runs cover different games</strong>Each run projects the next 24 hours, so only runs close together share games. Choose a later run.' : '<strong>No projection moved past those limits</strong>'}</div></section>`)
    + (data.counts.added ? `<details class="card gap spec-list"><summary>New in this run (${data.counts.added})</summary><p>${named('added')}</p></details>` : '')
    + (data.counts.removed ? `<details class="card gap spec-list"><summary>No longer projected (${data.counts.removed})</summary><p>${named('removed')}</p></details>` : '');
}

/* ---- Market, performance and model information (3PM data from the frozen evaluation) ---- */

function specMarket(){
  const evaluation = state.aiThreePmEval;
  if (!evaluation) return '<section class="card"><div class="empty-state">Market comparison loads with the 3PM report.</div></section>';
  const market = evaluation.market || {};
  const M = PSLSpecialistModel;
  const row = (label, group, hasRoi) => `<tr><td class="l">${label}</td><td>${typeof insightInt === 'function' ? insightInt(group?.count ?? 0) : (group?.count ?? 0)}</td><td>${M.num(group?.marketLogLoss, 4)}</td><td>${M.num(group?.frozenLogLoss, 4)}</td><td>${hasRoi ? M.pct(group?.overSimulatedRoi) : 'n/a'}</td></tr>`;
  const settled = (market.standalone?.count || 0) + (market.unspecified?.count || 0) + (market.sgm?.count || 0);
  return `<section class="card"><div class="cardhead"><h3>Frozen forecasts against the closing market</h3></div>`
    + (settled ? '' : '<p class="note">No settled quotes yet, so there is nothing to compare.</p>')
    + `<div class="spec-table-wrap"><table class="spec-table"><thead><tr><th class="l" scope="col">Quote group</th><th scope="col">Settled</th><th scope="col">Market log loss</th><th scope="col">Frozen log loss</th><th scope="col">Simulated over ROI</th></tr></thead><tbody>`
    + row('Verified standalone', market.standalone, true) + row('Unclassified product', market.unspecified, false) + row('Same game multi, tracked separately', market.sgm, false)
    + `</tbody></table></div><p class="note">Lower log loss is better. Pending quotes: ${M.num(market.pendingQuotes ?? 0, 0)}. Verified standalone quotes are the primary comparison; the other groups are shown so they are never mixed in.</p></section>`;
}

function specPerformance(agentKey){
  if (agentKey === 'pf') return specPfPerformance();
  const evaluation = state.aiThreePmEval;
  if (!evaluation) return '<section class="card"><div class="empty-state">Performance loads with the 3PM report.</div></section>';
  const M = PSLSpecialistModel;
  const int = value => (typeof insightInt === 'function' ? insightInt(value ?? 0) : String(value ?? 0));
  const versions = Object.entries(evaluation.byVersion || {});
  const rows = versions.length ? versions.map(([version, v]) => `<tr><td class="l">v${esc(version)}</td><td>${int(v.settledPlayerGames)}</td><td>${int(v.pendingPlayerGames)}</td><td>${int(v.uniqueGames)} / ${int(v.uniqueGameDays)}</td><td>${int(v.exclusions?.confirmedDnp)}</td><td>${int(v.exclusions?.missingPlayerGameRecord)}</td><td>${M.pct(v.overall?.observedRate)}</td><td>${M.pct(v.overall?.meanPredicted)}</td><td>${M.num(v.overall?.logLoss, 4)}</td></tr>`).join('') : '<tr><td colspan="9" class="empty">No frozen runs recorded yet.</td></tr>';
  const cohort = (label, c) => (c?.count ? `<div><dt>${label}</dt><dd>${M.pct(c.observedRate)} observed against ${M.pct(c.meanPredicted)} predicted, from ${int(c.count)} forecasts</dd></div>` : '');
  return `<section class="card"><div class="cardhead"><h3>Frozen performance by version</h3><span class="dataset-meta">auto-evaluated</span></div>`
    + `<dl class="spec-facts">${cohort('All thresholds', evaluation.byCohort?.all || evaluation.overall)}${cohort('Shortlisted players', evaluation.byCohort?.shortlisted)}</dl>`
    + `<div class="spec-table-wrap"><table class="spec-table"><thead><tr><th class="l" scope="col">Version</th><th scope="col">Settled</th><th scope="col">Pending</th><th scope="col">Games and days</th><th scope="col">DNP</th><th scope="col">Missing row</th><th scope="col">Observed</th><th scope="col">Predicted</th><th scope="col">Log loss</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

function specModel(agentKey, report, result){
  const M = PSLSpecialistModel;
  const fact = (label, value) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  const version = report?.agentVersion || result.modelVersion;
  const facts = [
    ['Mode', result.shadowOnly === false ? 'Live' : 'Shadow only: forecasts are recorded for evaluation and place no bets'],
    ['Bookmaker odds', result.oddsFree === false ? 'Used' : 'Not used by the model'],
    ['Injury reports', result.injuryAware === false ? 'Not used' : 'Used, with questionable players flagged'],
    ['Roster source', result.rosterSource === 'latest-pre-cutoff-game' ? 'Each player\'s most recent finalized game before the cutoff' : (result.rosterSource || 'n/a')],
    ['Data as of', result.asOf ? `${M.timeWat(result.asOf)} WAT, ${M.ageText(result.asOf, Date.now())}` : 'n/a'],
    ['Forecast horizon', result.horizonHours ? `${result.horizonHours} hours after the run` : 'n/a'],
    ['Run', report?.runId ? String(report.runId).slice(0, 8) : 'n/a'],
  ];
  if (version) facts.push(['Model version', String(version)]);
  if (agentKey === 'pf' && result.coverage?.historyRows) facts.push(['Foul history coverage', `${result.coverage.foulRows || 0} of ${result.coverage.historyRows} played rows`]);
  const reading = agentKey === 'pf'
    ? 'A threshold such as 4+ means at least four personal fouls. Minutes and fouls are conditional on playing, so check the availability next to each name.'
    : 'A threshold such as 3+ means at least three made threes. Each probability is the model\'s own estimate, so read it beside the Performance section before relying on it.';
  return `<section class="card"><div class="cardhead"><h3>Model information</h3></div><dl class="spec-facts">${facts.map(([label, value]) => fact(label, value)).join('')}</dl><p class="note">${esc(reading)}</p></section>`;
}

/* ---- Entry point used by renderThreePmSection() and renderPfSection() ---- */

function renderSpecialistWorkspace(agentKey){
  if (state.sport !== 'basketball') return `<div class="empty">The ${esc(SPEC_NAMES[agentKey])} currently supports basketball only. Switch to Basketball to view projections.</div>`;
  const req = specRequest(agentKey);
  if (req.loading && !req.data) return `<div class="empty">Loading ${esc(SPEC_NAMES[agentKey])} report…</div>`;
  if (req.error && !req.data) return `<div class="empty">Could not load ${esc(SPEC_NAMES[agentKey])}: ${esc(req.error)} <button class="btn" type="button" data-insights-retry>Retry</button></div>`;
  const report = req.data;
  const result = report?.result || {};
  const section = specActiveSection(agentKey);
  specAdoptUrl(agentKey);
  if (section === 'changes') specEnsureFreshChanges(agentKey);
  const body = section === 'overview' ? specOverview(agentKey, report, result, req)
    : section === 'changes' ? specChanges(agentKey)
    : section === 'market' ? specMarket()
    : section === 'performance' ? specPerformance(agentKey)
    : section === 'model' ? specModel(agentKey, report, result)
    : specProjections(agentKey, report, result);
  return `<div class="spec-workspace" data-spec-agent="${agentKey}">${specTabs(agentKey, section)}${body}</div>`;
}

/* ---- Events ---- */

function specAgentOf(target){ return target.closest('.spec-workspace')?.dataset.specAgent || null; }

if (typeof document !== 'undefined' && !SPEC.bound) {
  SPEC.bound = true;
  document.addEventListener('click', event => {
    const agentKey = specAgentOf(event.target);
    if (!agentKey) return;
    const ui = specUi(agentKey);
    const hit = selector => event.target.closest(selector);
    let node;
    if ((node = hit('[data-spec-section]'))) {
      state.specialistSection = node.dataset.specSection;
      renderAiInsights();
      if (state.specialistSection === 'changes') void loadSpecialistChanges(agentKey);
      syncViewUrl({mode: 'push'});
    } else if ((node = hit('[data-spec-filter]'))) { ui.filter = node.dataset.specFilter; specViewChanged(agentKey); renderAiInsights(); }
    else if ((node = hit('[data-spec-sort]'))) {
      const key = node.dataset.specSort;
      ui.dir = ui.sort === key && ui.dir === 'desc' ? 'asc' : (ui.sort === key ? 'desc' : (key === 'player' || key === 'opponent' ? 'asc' : 'desc'));
      ui.sort = key;
      specViewChanged(agentKey);
      specRefreshTable(agentKey);
    } else if ((node = hit('[data-spec-row]'))) {
      const key = node.dataset.specRow;
      if (ui.expanded.has(key)) ui.expanded.delete(key); else ui.expanded.add(key);
      specRefreshTable(agentKey);
    } else if ((node = hit('[data-spec-density]'))) { ui.prefs.density = node.dataset.specDensity; specSavePrefs(agentKey); renderAiInsights(); }
    else if ((node = hit('[data-spec-threshold]'))) {
      ui.prefs.threshold = Number(node.dataset.specThreshold);
      if (/^p\d$/.test(ui.sort)) { ui.sort = `p${ui.prefs.threshold}`; specViewChanged(agentKey); }
      specSavePrefs(agentKey);
      renderAiInsights();
    } else if (hit('[data-spec-changes-retry]')) void loadSpecialistChanges(agentKey, {force: true});
    else if (hit('[data-spec-compare-previous]')) { SPEC.base[agentKey] = null; SPEC.picked[agentKey] = false; void loadSpecialistChanges(agentKey, {force: true}); }
  });
  document.addEventListener('change', event => {
    const picker = event.target.closest?.('select[data-spec-base]');
    if (picker) {
      const agent = specAgentOf(picker);
      SPEC.base[agent] = picker.value;
      SPEC.picked[agent] = true;
      void loadSpecialistChanges(agent, {force: true}).then(() => document.querySelector('.spec-run .select-trigger, .spec-run select')?.focus({preventScroll: true}));
      return;
    }
    const box = event.target.closest?.('input[data-spec-col]');
    const agentKey = box && specAgentOf(box);
    if (!agentKey) return;
    const ui = specUi(agentKey);
    const hidden = new Set(ui.prefs.hidden);
    if (box.checked) hidden.delete(box.dataset.specCol); else hidden.add(box.dataset.specCol);
    ui.prefs.hidden = [...hidden];
    ui.columnsOpen = true;
    specSavePrefs(agentKey);
    renderAiInsights();
  });
  document.addEventListener('input', event => {
    const field = event.target.closest?.('[data-spec-search]');
    const agentKey = field && specAgentOf(field);
    if (!agentKey) return;
    specUi(agentKey).query = field.value;
    specViewChanged(agentKey);
    specRefreshTable(agentKey);
  });
  // Following a player changes the Watchlist filter's count, and its rows when that filter is on.
  document.addEventListener('psl-watchlist', event => {
    const agentKey = event.detail.reason === 'list' && document.querySelector('.spec-workspace')?.dataset.specAgent;
    const chip = agentKey && document.querySelector('[data-spec-filter="watch"]');
    if (!chip) return;
    chip.querySelector('.spec-count').textContent = specRows(agentKey, specRequest(agentKey).data?.result || {}).filter(row => row.flags.watch).length;
    if (specUi(agentKey).filter !== 'watch') return;
    specRefreshTable(agentKey);
    if (document.activeElement === document.body) chip.focus({preventScroll: true});
  });
  document.addEventListener('toggle', event => {
    const details = event.target;
    const agentKey = details?.matches?.('[data-spec-columns]') && specAgentOf(details);
    if (agentKey) specUi(agentKey).columnsOpen = details.open;
  }, true);
}
