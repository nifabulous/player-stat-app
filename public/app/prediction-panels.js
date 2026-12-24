const PREDICTION_SECTIONS = ['today', 'forecasts', 'accuracy', 'health', 'streaks'];
function predictionSkeleton(title, rows = 5){
  const cells = Array.from({length: rows}, () => '<span class="prediction-skeleton-line"></span>').join('');
  return `<section class="card prediction-skeleton" aria-busy="true"><div class="cardhead"><h3>${esc(title)}</h3><span class="prediction-skeleton-pulse"></span></div><div class="prediction-skeleton-grid">${cells}</div></section>`;
}
async function loadPredictionDetail(predictionId, panel){
  if (!predictionId || !panel) return;
  if (panel.dataset.loaded === 'true') {
    panel.hidden = !panel.hidden;
    return;
  }
  panel.hidden = false;
  panel.innerHTML = '<span class="note">Loading model evidence…</span>';
  try {
    const season = seasonFor('basketball');
    const response = await fetch(`/api/predictions/detail?sport=basketball&season=${encodeURIComponent(season)}&predictionId=${encodeURIComponent(predictionId)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    const snapshot = body.featureSnapshot || {};
    const team = snapshot.teamContext?.team || {};
    const opponent = snapshot.teamContext?.opponent || {};
    const opportunity = snapshot.opportunity || {};
    const prior = snapshot.historicalPrior || {};
    const availability = snapshot.availability || {};
    const recent = Array.isArray(snapshot.recent) ? snapshot.recent : [];
    const average = key => {
      const values = recent.map(row => Number(row?.[key])).filter(Number.isFinite);
      return values.length ? predictionNumber(values.reduce((sum, value) => sum + value, 0) / values.length) : 'n/a';
    };
    const matchupAdjustment = snapshot.teamContext?.adjustment || {};
    const adjustmentText = matchupAdjustment.points == null ? 'n/a' : `${matchupAdjustment.points > 1 ? '+' : ''}${predictionNumber((matchupAdjustment.points - 1) * 100)}%`;
    const guard = snapshot.recommendationGuard;
    const guardReasonLabel = {'explicit-out':'player is listed out','low-play-probability':'play probability is below the safety threshold','zero-heavy-recent-log':'recent participation is too DNP-heavy','market-unavailable':'no fresh player prop line is attached'}[guard?.reason] || 'the evidence quality gate did not pass';
    const guardReadout = guard && !guard.allowed
      ? `<p class="note market-readout">Model candidates blocked: ${esc(guardReasonLabel)}.</p>`
      : '';
    panel.innerHTML = `<div class="prediction-evidence-summary"><strong>Why this forecast</strong><span>Rolling form, minutes opportunity, prior-season evidence, opponent history and pre-game team strength are blended before ranges are calculated.</span></div><div class="prediction-why-grid"><span><b>Recent form</b>${fmtInt(snapshot.recentGames || 0)} games, ${average('points')} PTS, ${average('rebounds')} REB, ${average('assists')} AST</span><span><b>Matchup</b>${team.attackRank ? `#${team.attackRank} attack` : 'n/a'} vs ${opponent.defenseRank ? `#${opponent.defenseRank} defence` : 'n/a'}, ${adjustmentText} scoring context</span><span><b>Opportunity</b>${opportunity.homeAway || 'n/a'}, ${opportunity.daysRest == null ? 'rest n/a' : `${predictionNumber(opportunity.daysRest)}d rest`}, ${body.minutes?.estimate == null ? 'n/a' : `${predictionNumber(body.minutes.estimate)} projected MIN`}</span><span><b>Availability</b>${esc(predictionAvailabilityLabel(availability))}${availability.starterStatus && availability.starterStatus !== 'unknown' ? `, ${esc(availability.starterStatus)}` : ''}</span><span><b>Prior season</b>${prior.matched ? `${esc(prior.season || 'prior')}, ${predictionPercent(prior.weight)} weight` : 'not matched'}</span><span><b>Opponent history</b>${snapshot.opponentHistory?.games ? `${fmtInt(snapshot.opponentHistory.games)} game${snapshot.opponentHistory.games === 1 ? '' : 's'}, ${predictionPercent(snapshot.opponentHistory.weight)} blend` : 'not matched'} </span><span><b>Evidence score</b>${predictionPercent(body.probabilities?.confidence)}</span></div>${guardReadout}${predictionMarketReadout(snapshot.markets, snapshot.recommendedMarkets, snapshot.marketCoverage)}${predictionScopedMarketReadout(snapshot.gameMarkets, snapshot.teamMarkets)}`;
    panel.dataset.loaded = 'true';
  } catch (error) {
    panel.innerHTML = `<span class="note">Could not load model evidence. ${esc(error.message)}</span>`;
  }
}
function marketNameLabel(name){
  return String(name || '').replace(/[_.+]+/g, ' ').replace(/\b\w/g, value => value.toUpperCase());
}
function predictionMarketReadout(markets, recommendations = [], coverage = null){
  const entries = Object.entries(markets || {}).filter(([, value]) => value && value.line !== null && value.line !== undefined);
  if (!entries.length) {
    if (coverage?.status === 'stale') return '<p class="note market-readout">Market value is unavailable because the imported pre-game lines are stale.</p>';
    return '<p class="note market-readout">No player prop line was captured in this snapshot. Team and game market context is shown separately when available.</p>';
  }
  const recommendationKeys = new Set((Array.isArray(recommendations) ? recommendations : [])
    .map(selection => `${selection.market}:${selection.side}`));
  const rows = entries.map(([name, market]) => {
    const side = market.over?.edge !== null && market.over?.edge !== undefined && Number(market.over.edge) >= Number(market.under?.edge ?? -Infinity) ? market.over : market.under;
    const sideKey = side === market.over ? 'over' : 'under';
    const sideName = sideKey === 'over' ? 'Over' : 'Under';
    const probability = side?.modelProbability == null ? 'n/a' : predictionPercent(side.modelProbability);
    const edge = side?.edge == null ? 'n/a' : predictionPercent(side.edge);
    const breakEven = side?.odds > 1 ? predictionPercent(1 / side.odds) : 'n/a';
    const odds = side?.odds == null ? 'n/a' : predictionNumber(side.odds);
    const status = recommendationKeys.has(`${name}:${sideKey}`) ? 'Model candidate' : 'Context only';
    return `<tr><td class="l">${esc(marketNameLabel(name))}</td><td>${predictionNumber(market.line)}</td><td>${sideName}</td><td>${odds}</td><td>${probability}</td><td>${edge}</td><td>${breakEven}</td><td>${status}</td></tr>`;
  }).join('');
  const coverageText = coverage?.status === 'available' ? `${coverage.freshLines} fresh line${coverage.freshLines === 1 ? '' : 's'}` : coverage?.status === 'stale' ? 'stale line context' : 'line context';
  return `<details class="prediction-method market-readout"><summary>Market value</summary><p class="note">Model edge is compared with the latest pre-cutoff two-way line after removing the bookmaker overround. This snapshot has ${coverageText}. A model candidate passes the probability, edge, expected-value and freshness checks. It is not a bet until the Edge screener approves it. Break-even is the win rate needed at these odds, excluding pushes. Model probabilities are unvalidated.</p><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Market</th><th>Line</th><th>Model side</th><th>Odds</th><th>Model probability</th><th>Edge</th><th>Break-even probability</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
}
function predictionScopedMarketReadout(gameMarkets, teamMarkets){
  const rows = [];
  if (gameMarkets?.home?.odds != null) rows.push(`<tr><td class="l">Game moneyline (home)</td><td>${predictionNumber(gameMarkets.home.odds)}</td><td>${predictionPercent(gameMarkets.home.fairProbability)}</td><td>${esc(gameMarkets.home.provider || 'n/a')}</td></tr>`);
  if (gameMarkets?.away?.odds != null) rows.push(`<tr><td class="l">Game moneyline (away)</td><td>${predictionNumber(gameMarkets.away.odds)}</td><td>${predictionPercent(gameMarkets.away.fairProbability)}</td><td>${esc(gameMarkets.away.provider || 'n/a')}</td></tr>`);
  if (gameMarkets?.total?.line != null) rows.push(`<tr><td class="l">Game total ${predictionNumber(gameMarkets.total.line)}</td><td>${predictionNumber(gameMarkets.total.over?.odds)}</td><td>${predictionNumber(gameMarkets.total.under?.odds)}</td><td>${esc(gameMarkets.total.provider || 'n/a')}</td></tr>`);
  if (teamMarkets?.line != null) rows.push(`<tr><td class="l">Team total ${predictionNumber(teamMarkets.line)}</td><td>${predictionNumber(teamMarkets.over?.odds)}</td><td>${predictionNumber(teamMarkets.under?.odds)}</td><td>${esc(teamMarkets.provider || 'n/a')}</td></tr>`);
  if (!rows.length) return '';
  return `<details class="prediction-method market-readout"><summary>Team and game market context</summary><p class="note">These are imported pre-cutoff sportsbook lines. They are baselines for comparison, not guarantees or automatic bets.</p><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Scope / market</th><th>Price / over</th><th>Fair probability / under</th><th>Provider</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></details>`;
}
function renderPredictionSections(){
  if (!PREDICTION_SECTIONS.includes(state.predictionSection)) state.predictionSection = 'today';
  document.querySelectorAll('[data-prediction-section]').forEach(button => {
    button.setAttribute('aria-selected', String(button.dataset.predictionSection === state.predictionSection));
  });
  document.querySelectorAll('[data-prediction-panel]').forEach(panel => {
    panel.hidden = panel.dataset.predictionPanel !== state.predictionSection;
  });
}
const STREAK_METRIC_OPTIONS = [
  ['points', 'PTS'], ['rebounds', 'REB'], ['assists', 'AST'], ['threes', '3PM'],
  ['pointsRebounds', 'P+R'], ['pointsAssists', 'P+A'], ['pra', 'P+R+A'], ['assistsRebounds', 'A+R'],
  ['turnovers', 'TO'], ['blocks', 'BLK'], ['firstQuarterPoints', 'Q1 Points'], ['personalFouls', 'PF'],
];
const STREAK_MODE_OPTIONS = [['perfect', '100% only'], ['strong', 'Strong streaks'], ['all', 'All qualified']];
const STREAK_BASIS_OPTIONS = [['relative', 'Player floor'], ['canonical', 'Fixed threshold']];
function streakMetricLabel(metric){
  return STREAK_METRIC_OPTIONS.find(([key]) => key === metric)?.[1] || metric || 'Metric';
}
function streakStatusLabel(row){
  if (row.currentLineStatus === 'unavailable') return 'Stake line unavailable';
  if (row.currentLineStatus === 'stale') return 'Stake line stale';
  if (!row.currentLine) return 'Stake line unavailable';
  return `Stake ${predictionNumber(row.currentLine.line)}, Over ${predictionNumber(row.currentLine.overOdds)} / Under ${predictionNumber(row.currentLine.underOdds)}`;
}
function streakRowMarkup(row){
  const entity = row.scope === 'player'
    ? `<span class="streak-entity">${playerPic(row.playerId, row.playerName, '', 'xs')}<button type="button" class="pname" data-open="${esc(row.playerId)}">${esc(row.playerName)}</button></span>`
    : `<span class="streak-entity">${teamLogo({id:row.teamId, name:row.teamName}, 'xs')}<button type="button" class="pname" data-streak-team="${esc(row.teamId)}">${esc(row.teamName)}</button></span>`;
  const flags = (row.cautionFlags || []).map(flag => `<span class="streak-flag">${esc(flag.replaceAll('-', ' '))}</span>`).join('');
  const model = row.modelEstimate == null ? 'Model n/a' : `Model ${predictionNumber(row.modelEstimate)} ${confidenceChip(row.modelConfidence, 'Model confidence evidence. It is not the chance of beating a line.')}`;
  const market = row.currentLineStatus === 'fresh' && row.currentLine
    ? `<span class="streak-market-line">${esc(streakStatusLabel(row))}</span>`
    : `<span class="streak-market-line streak-muted">${esc(streakStatusLabel(row))}</span>`;
  const history = row.lineHistoryStatus === 'ready'
    ? `<span>Line over ${predictionPercent(row.lineHitRate)} (${fmtInt(row.lineHits)}/${fmtInt(row.lineDecisionSample || row.lineSample)} decisions, ${fmtInt(row.linePushes || 0)} pushes excluded)</span>`
    : '<span class="streak-muted">insufficient line history</span>';
  const game = row.currentGameId ? `<button type="button" class="streak-context" data-open-game="${esc(row.currentGameId)}">Match context</button>` : '';
  return `<article class="streak-row"><div class="streak-row-main"><div class="streak-identity">${entity}<small>${esc(row.teamName || '')}</small></div><div class="streak-stat"><strong>${esc(streakMetricLabel(row.metric))} ${predictionNumber(row.threshold)}+</strong><span>${fmtInt(row.hits)}/${fmtInt(row.sample)} games, ${predictionPercent(row.hitRate)}</span><small>Recent: ${row.recentValues.map(predictionNumber).join(' / ')}</small></div><div class="streak-evidence"><span>${esc(model)}</span>${market}${history}</div></div><div class="streak-row-foot"><span>${flags || 'Canonical threshold evidence'}</span>${game}</div></article>`;
}
function renderPredictionStreaks(){
  const el = $('#predictionStreaks');
  if (!el) return;
  const data = state.predictionStreaks;
  if (data.loading) { el.innerHTML = predictionSkeleton('Prediction streaks', 6); return; }
  if (data.error) {
    el.innerHTML = `<section class="card streak-panel"><h3>Prediction streaks</h3><p class="note">Could not load prediction streaks. ${esc(data.error)}</p><button class="btn" type="button" data-prediction-streaks-retry>Retry</button></section>`;
    return;
  }
  if (!data.data) { el.innerHTML = '<div class="empty">Open this tab to load prediction streaks.</div>'; return; }
  const body = data.data;
  if (body.unsupported && body.unsupported.supported === false) {
    el.innerHTML = `<section class="card streak-panel"><div class="cardhead"><div><h3>Prediction streaks</h3><p class="note">${esc(body.unsupported.reason)}</p></div></div><div class="empty">This team metric needs a reliable team-level aggregate before it can be ranked.</div></section>`;
    return;
  }
  const filters = state.predictionStreaks;
  const selectedDate = state.predictionSlateDate || body.date || body.availableDates?.[0] || '';
  const metricOptions = STREAK_METRIC_OPTIONS.map(([k, l]) => `<option value="${k}"${k === filters.metric ? ' selected' : ''}>${l}</option>`).join('');
  const modeOptions = STREAK_MODE_OPTIONS.map(([k, l]) => `<option value="${k}"${k === filters.mode ? ' selected' : ''}>${l}</option>`).join('');
  const basis = filters.scope === 'team' ? 'canonical' : (filters.basis || 'relative');
  const basisControl = filters.scope === 'team' ? '' : `<label>Threshold<select class="field" data-streak-filter="basis" aria-label="Streak threshold basis">${STREAK_BASIS_OPTIONS.map(([k, l]) => `<option value="${k}"${k === basis ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
  const rows = (body.rows || []).map(streakRowMarkup).join('');
  const tiles = `<div class="tiles streak-summary"><div class="tile"><div class="l">Qualified rows</div><div class="v">${fmtInt(body.totals?.qualified || 0)}</div></div><div class="tile"><div class="l">Perfect streaks</div><div class="v">${fmtInt(body.totals?.perfect || 0)}</div></div><div class="tile"><div class="l">Market aligned</div><div class="v">${fmtInt(body.totals?.marketAligned || 0)}</div></div><div class="tile"><div class="l">Caution flags</div><div class="v">${fmtInt(body.totals?.cautionFlags || 0)}</div></div></div>`;
  const note = basis === 'relative' ? "Each player's last 10 games are graded against an earlier baseline floor; with fewer than 5 baseline games, the fixed canonical threshold is used. Stake line status is separate." : 'Fixed canonical thresholds show repeatable production; Stake line status is separate.';
  const modeLabel = body.mode === 'perfect' ? '100% only' : body.mode === 'strong' ? 'Strong streaks' : 'All qualified';
  el.innerHTML = `<section class="card streak-panel"><div class="cardhead"><div><h3>Prediction streaks</h3><p class="note">${note}</p></div><span class="dataset-meta">${esc(modeLabel)}</span></div>${dateStrip({name:'streaks', label:'Streak date', dates:body.availableDates || [], selected:selectedDate})}<div class="filters streak-filters"><label>Scope<select class="field" data-streak-filter="scope" aria-label="Streak scope"><option value="player"${filters.scope === 'player' ? ' selected' : ''}>Players</option><option value="team"${filters.scope === 'team' ? ' selected' : ''}>Teams</option></select></label><label>Metric<select class="field" data-streak-filter="metric" aria-label="Streak metric">${metricOptions}</select></label><label>Mode<select class="field" data-streak-filter="mode" aria-label="Streak mode">${modeOptions}</select></label>${basisControl}</div>${tiles}<div class="streak-list">${rows || '<div class="empty">No qualified streaks for this date and filter.</div>'}</div></section>`;
  centerSelectedDays(el);
}
async function loadPredictionStreaks({force = false} = {}){
  if (state.predictionStreaks.loading && !force) return;
  if (force) state.predictionStreaksAbortController?.abort();
  state.predictionStreaksRequestToken++;
  const token = state.predictionStreaksRequestToken;
  state.predictionStreaksAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  const filters = state.predictionStreaks;
  const basis = filters.scope === 'team' ? 'canonical' : (filters.basis || 'relative');
  state.predictionStreaks = {data:null, loading:true, error:null, scope:filters.scope, metric:filters.metric, mode:filters.mode, basis};
  renderPredictionStreaks();
  try {
    const season = seasonFor('basketball');
    const params = new URLSearchParams({sport:'basketball', season, scope:filters.scope, metric:filters.metric, mode:filters.mode, basis, limit:'200'});
    if (state.predictionSlateDate) params.set('date', state.predictionSlateDate);
    const response = await fetch(`/api/predictions/streaks?${params.toString()}`, {signal: state.predictionStreaksAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionStreaksRequestToken) return;
    state.predictionSlateDate = body.date || state.predictionSlateDate || '';
    state.predictionStreaks = {data:body, loading:false, error:null, scope:filters.scope, metric:filters.metric, mode:filters.mode, basis};
    renderPredictionStreaks();
  } catch (error) {
    if (token !== state.predictionStreaksRequestToken || error.name === 'AbortError') return;
    state.predictionStreaks = {data:null, loading:false, error:error.message, scope:filters.scope, metric:filters.metric, mode:filters.mode, basis};
    renderPredictionStreaks();
  }
}
// ML readiness is fetched with the performance data but shown under Model health.
function renderPredictionReadinessCard(){ const el = $('#predictionReadiness'); if (el) el.innerHTML = renderPredictionReadiness(); }
function renderPredictionReadiness(){
  const data = state.predictionReadiness;
  if (data.loading) return '<section class="card prediction-readiness"><h3>ML readiness</h3><p class="note">Checking settled training outcomes…</p></section>';
  if (data.error) return '<section class="card prediction-readiness"><h3>ML readiness</h3><p class="note">Readiness is temporarily unavailable; the baseline evaluation remains usable.</p></section>';
  if (!data.data) return '';
  const r = data.data;
  return `<section class="card prediction-readiness"><div class="cardhead"><h3>ML readiness</h3><span class="dataset-meta">${r.readyForTraining ? 'Gate passed' : 'Gate not reached'}</span></div>`
    + `<div class="tiles"><div class="tile"><div class="l">Settled rows</div><div class="v">${fmtInt(r.settledRows)}</div></div><div class="tile"><div class="l">Minimum target</div><div class="v">${fmtInt(r.threshold.minimumRows)}</div></div><div class="tile"><div class="l">Rows remaining</div><div class="v">${fmtInt(r.missingRows)}</div></div><div class="tile"><div class="l">Preferred target</div><div class="v">${fmtInt(r.threshold.preferredRows)}</div></div></div>`
    + `<p class="note">${esc(r.nextStep)}</p></section>`;
}
function renderPredictionEvaluation(){
  renderPredictionReadinessCard();
  const el = $('#predictionEvaluation');
  if (!el) return;
  const data = state.predictionEvaluation;
  if (data.loading) { el.innerHTML = predictionSkeleton('Prediction performance', 5); return; }
  if (data.error) {
    el.innerHTML = `<div class="empty">Could not load prediction performance. ${esc(data.error)} <button class="btn" type="button" data-prediction-evaluation-retry>Retry</button></div>`;
    return;
  }
  if (!data.data) { el.innerHTML = '<div class="empty">Open this tab to load prediction performance.</div>'; return; }
  const evaluation = data.data;
  if (!evaluation.run) {
    el.innerHTML = '<section class="card prediction-evaluation"><h3>Prediction performance</h3><p class="note">No forecast run has been scored yet. Results appear here once games are completed and settled.</p></section>';
    return;
  }
  const totals = evaluation.totals;
  const points = evaluation.metrics.points;
  const metricEntries = Object.entries(predictionMetricLabels);
  const measured = metricEntries.filter(([key]) => evaluation.metrics[key]?.count);
  const bestMetric = measured.length ? measured.reduce((best, entry) => evaluation.metrics[entry[0]].mae < evaluation.metrics[best[0]].mae ? entry : best) : null;
  const worstMetric = measured.length ? measured.reduce((worst, entry) => evaluation.metrics[entry[0]].mae > evaluation.metrics[worst[0]].mae ? entry : worst) : null;
  const scorecardRows = metricEntries.map(([key, label]) => {
    const metric = evaluation.metrics[key] || {};
    const marker = bestMetric?.[0] === key ? ' best' : worstMetric?.[0] === key ? ' worst' : '';
    const bias = metric.bias === null || metric.bias === undefined ? 'n/a' : `${metric.bias > 0 ? '+' : ''}${predictionNumber(metric.bias)}`;
    return `<tr class="${marker.trim()}"><td class="l">${label}</td><td>${fmtInt(metric.count || 0)}</td><td>${predictionNumber(metric.mae)}</td><td>${bias}</td><td>${predictionPercent(rangeCoverage(metric))}</td><td class="l">${esc(predictionMetricState(metric))}</td></tr>`;
  }).join('');
  const calibrationRows = evaluation.calibration.length
    ? evaluation.calibration.map(row => `<tr><td class="l">${esc(row.band)}</td><td>${row.predictions}</td><td>${row.settled}</td><td>${predictionPercent(row.coverage)}</td><td>${predictionNumber(row.pointsMae)}</td></tr>`).join('')
    : '<tr><td colspan="5" class="l">No confidence bands have forecasts yet.</td></tr>';
  const segmentLabels = {all:'All forecasts', starter:'Starter role', bench:'Bench role', available:'Available report', questionable:'Questionable report', unknown:'No availability report'};
  const segmentRows = Object.entries(evaluation.segments || {}).filter(([, segment]) => segment.predictions).map(([key, segment]) => `<tr><td class="l">${esc(segmentLabels[key] || key)}</td><td>${fmtInt(segment.predictions)}</td><td>${fmtInt(segment.played)}</td><td>${segment.points.count ? predictionNumber(segment.points.mae) : 'n/a'}</td><td>${segment.pra.count ? predictionNumber(segment.pra.mae) : 'n/a'}</td></tr>`).join('') || '<tr><td colspan="5" class="l">Segment readouts appear after results settle.</td></tr>';
  const runCount = Number(evaluation.runs || 1);
  const scopeLabel = evaluation.scope === 'season' ? `Season cumulative, ${fmtInt(runCount)} run${runCount === 1 ? '' : 's'}` : 'Latest forecast run';
  const f = state.predictionEvaluationFilters;
  const metricTiles = metricEntries.map(([key, label]) => {
    const metric = evaluation.metrics[key] || {};
    const hit = rangeCoverage(metric);
    const bias = metric.bias === null || metric.bias === undefined ? 'n/a' : `${metric.bias > 0 ? '+' : ''}${predictionNumber(metric.bias)}`;
    return `<article class="prediction-metric-card"><div class="prediction-metric-card-head"><b>${esc(label)}</b><span class="readout ${metric.count ? 'good' : 'muted'}">${metric.count ? 'Measured' : 'Waiting'}</span></div><strong>${metric.count ? predictionNumber(metric.mae) : 'n/a'}</strong><small>MAE across ${fmtInt(metric.count || 0)} played</small><div class="prediction-metric-card-foot"><span>Bias ${esc(bias)}</span><span>Range ${predictionPercent(hit)}</span></div></article>`;
  }).join('');
  const marketFamilyRows = Object.entries(evaluation.marketFamilyPerformance || {}).map(([family, sides]) => `<tr><td class="l">${esc(family)}</td><td>${fmtInt(sides.over?.played || 0)}</td><td>${predictionPercent(sides.over?.hitRate)}</td><td>${predictionPercent(sides.under?.hitRate)}</td><td>${predictionPercent(sides.over?.averageEdge)}</td><td>${predictionPercent(sides.over?.averageExpectedValue)}</td></tr>`).join('') || '<tr><td colspan="6" class="l">Market-family calibration appears after market lines and results settle.</td></tr>';
  const marketFamilyReadout = `<details class="card prediction-method"><summary>Market-family calibration</summary><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Family</th><th>Played</th><th>Over hit rate</th><th>Under hit rate</th><th>Average edge</th><th>Average EV</th></tr></thead><tbody>${marketFamilyRows}</tbody></table></div><p class="note">Use settled family results to tune thresholds. This report does not change thresholds automatically.</p></details>`;
  const modelComparisonRows = (evaluation.modelComparison || []).map(model => `<tr><td class="l">${esc(model.name)} v${esc(model.version)}</td><td>${fmtInt(model.played || 0)}</td><td>${predictionNumber(model.points?.mae)}</td><td>${predictionNumber(model.pra?.mae)}</td><td>${predictionNumber(model.rebounds?.mae)}</td><td>${predictionNumber(model.assists?.mae)}</td></tr>`).join('') || '<tr><td colspan="6" class="l">Model comparison appears once the cumulative season has settled outcomes.</td></tr>';
  const modelComparisonReadout = `<details class="card prediction-method"><summary>Champion vs challenger</summary><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Model</th><th>Played</th><th>PTS MAE</th><th>PRA MAE</th><th>REB MAE</th><th>AST MAE</th></tr></thead><tbody>${modelComparisonRows}</tbody></table></div><p class="note">Lower error is better. Promotion remains gated by out-of-sample results; this table never promotes a model by itself.</p></details>`;
  el.innerHTML = renderPredictionEvaluationFilters(evaluation)
    + `<section class="card prediction-evaluation"><div class="cardhead"><h3>Prediction performance</h3><span class="dataset-meta">${esc(evaluation.run.modelName)} v${esc(evaluation.run.modelVersion)}, ${esc(scopeLabel)}</span></div>`
    + `<div class="tiles"><div class="tile"><div class="l">Forecasts</div><div class="v">${fmtInt(totals.predictions)}</div></div><div class="tile"><div class="l">Settled / played</div><div class="v">${fmtInt(totals.settled)} / ${fmtInt(totals.played || 0)}</div></div><div class="tile"><div class="l">Did not play</div><div class="v">${fmtInt(totals.didNotPlay || 0)}</div></div><div class="tile"><div class="l">Outcome coverage</div><div class="v">${predictionPercent(totals.coverage)}</div></div><div class="tile"><div class="l">Points MAE</div><div class="v">${points.count ? predictionNumber(points.mae) : 'n/a'}</div></div></div>`
    + (totals.settled
      ? ''
      : '<p class="note">No settled games yet. Accuracy appears once completed games are imported and settled.</p>')
    + `<section class="card prediction-scorecard"><div class="cardhead"><h3>Metric readout</h3><span class="dataset-meta">Each stat is scored separately. Lower MAE is better.</span></div><div class="prediction-metric-cards">${metricTiles}</div>${predictionPerformanceNarrative(evaluation)}<div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Stat</th><th>Played</th><th>MAE</th><th>Bias</th><th>Range hit rate</th><th class="l">Readout</th></tr></thead><tbody>${scorecardRows}</tbody></table></div><p class="note">Bias above zero means players beat the forecast. Did-not-play games are left out.</p></section>`
    + `<details class="card prediction-method"><summary>Confidence calibration</summary><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Confidence band</th><th>Forecasts</th><th>Settled</th><th>Settled share</th><th>Points MAE</th></tr></thead><tbody>${calibrationRows}</tbody></table></div><p class="note">Shows whether higher-confidence forecasts miss less.</p></details><details class="card prediction-method"><summary>Where the model works best</summary><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Segment</th><th>Forecasts</th><th>Played</th><th>PTS MAE</th><th>PRA MAE</th></tr></thead><tbody>${segmentRows}</tbody></table></div><p class="note">Segments help separate opportunity and availability effects from pure stat error.</p></details>${modelComparisonReadout}${marketFamilyReadout}${renderPredictionLedgerReadout()}${renderPredictionTicketPlan()}${renderPredictionTicketExport()}</section>`;
  $('#predictionEvalPlayer').value = f.playerId;
  $('#predictionEvalModel').value = f.modelVersion;
  $('#predictionEvalConfidence').value = f.confidenceBand;
  $('#predictionEvalStatus').value = f.status;
  window.PSLControls?.refresh();
}
function renderPredictionInjuries(){
  const el = $('#predictionInjuries');
  if (!el) return;
  const data = state.predictionInjuries;
  if (data.loading) { el.innerHTML = predictionSkeleton('Today’s ESPN injury report', 4); return; }
  if (data.error) { el.innerHTML = `<section class="card"><h3>Today’s ESPN injury report</h3><p class="note">Could not load the injury snapshot. ${esc(data.error)}</p></section>`; return; }
  if (!data.data) { el.innerHTML = '<div class="empty">Open this tab to load today’s ESPN injury report.</div>'; return; }
  const injuries = data.data.injuries || [];
  if (!injuries.length) { el.innerHTML = '<section class="card"><h3>Today’s ESPN injury report</h3><p class="note">No ESPN injury rows were returned for this season.</p></section>'; return; }
  const rows = injuries.slice(0, 150).map(injury => `<tr><td class="l"><span class="pcell">${playerPic(injury.playerId, injury.playerName, slatePlayerPosition(injury.playerId))}${esc(injury.playerName)}</span></td><td class="l">${esc(injury.teamName || 'n/a')}</td><td><span class="health-status ${injury.availabilityStatus === 'out' ? 'bad' : 'warn'}">${esc(predictionAvailabilityLabel({status: injury.reportedStatus}))}</span></td><td class="l">${esc(injury.detail || injury.shortComment || 'n/a')}</td><td>${injury.returnDate ? esc(window.PlayerViews?.formatCalendarDate ? window.PlayerViews.formatCalendarDate(injury.returnDate) : injury.returnDate) : 'n/a'}</td></tr>`).join('');
  el.innerHTML = `<section class="card"><div class="cardhead"><h3>Today’s ESPN injury report</h3><span class="dataset-meta">${fmtInt(injuries.length)} rows, observed ${healthDate(injuries[0].observedAt)}</span></div><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Player</th><th class="l">Team</th><th>Status</th><th class="l">Detail</th><th>Return</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

async function loadPredictionInjuries({force = false} = {}){
  if (state.predictionInjuries.loading && !force) return;
  if (force) state.predictionInjuriesAbortController?.abort();
  state.predictionInjuriesRequestToken++;
  const token = state.predictionInjuriesRequestToken;
  state.predictionInjuriesAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictionInjuries = {data:null, loading:true, error:null};
  renderPredictionInjuries();
  try {
    const season = seasonFor('basketball');
    const response = await fetch(`/api/injuries?season=${encodeURIComponent(season)}&limit=300`, {signal: state.predictionInjuriesAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionInjuriesRequestToken) return;
    state.predictionInjuries = {data: body, loading:false, error:null};
    renderPredictionInjuries();
  } catch (error) {
    if (token !== state.predictionInjuriesRequestToken || error.name === 'AbortError') return;
    state.predictionInjuries = {data:null, loading:false, error:error.message};
    renderPredictionInjuries();
  }
}

function predictionHealthTone(status){
  return status === 'healthy' ? 'good' : status === 'blocked' ? 'bad' : 'warn';
}

function renderPredictionHealth(){
  const el = $('#predictionHealth');
  if (!el) return;
  const data = state.predictionHealth;
  if (data.loading) { el.innerHTML = predictionSkeleton('Model health', 5); return; }
  if (data.error) { el.innerHTML = `<section class="card prediction-health"><h3>Model health</h3><p class="note">Could not load model health. ${esc(data.error)} <button class="btn" type="button" data-prediction-health-retry>Retry</button></p></section>`; return; }
  if (!data.data) { el.innerHTML = '<div class="empty">Open this tab to load model health.</div>'; return; }
  const health = data.data;
  const status = health.status || 'waiting';
  const champion = health.champion;
  const reasons = (health.reasons || []).slice(0, 6).map(reason => `<li>${esc(reason)}</li>`).join('');
  const readiness = health.readiness || {};
  const warmup = health.calibrationWarmup || {ready:false, readyMetrics:0, requiredMetrics:4, minimumSamples:50, progress:0};
  const warmupNote = warmup.ready
    ? `v7 calibration warmup is ready across the core metrics (${fmtInt(warmup.minimumSamples)} settled rows each).`
    : `v7 calibration warmup: ${fmtInt(warmup.readyMetrics || 0)}/${fmtInt(warmup.requiredMetrics || 4)} core metrics have ${fmtInt(warmup.minimumSamples || 50)} settled rows; interval corrections remain conservative while this fills. `;
  const challenger = health.challenger;
  const challengerCard = challenger
    ? `<div class="prediction-challenger"><div class="cardhead"><h4>Challenger</h4><span class="health-status ${challenger.promotion?.eligible ? 'good' : 'warn'}">${challenger.promotion?.eligible ? 'Eligible for review' : 'Not promoted'}</span></div><p class="note">${esc(challenger.model?.name || 'n/a')} v${esc(challenger.model?.version || 'n/a')}, ${fmtInt(challenger.rows || 0)} settled training rows.</p>${challenger.promotion?.reasons?.length ? `<p class="note">Gate readout: ${esc(challenger.promotion.reasons.slice(0, 3).join(', '))}</p>` : ''}</div>`
    : '<div class="prediction-challenger"><h4>Challenger</h4><p class="note">No challenger report has been generated yet.</p></div>';
  if (!champion) {
    el.innerHTML = `<section class="card prediction-health"><div class="cardhead"><h3>Model health</h3><span class="health-status ${predictionHealthTone(status)}">${esc(status)}</span></div><p class="note">No Champion run is available for this season. Settled rows: ${fmtInt(readiness.settledRows || 0)}, rows needed for the minimum gate: ${fmtInt(readiness.missingRows || 0)}.</p><p class="note">${esc(warmupNote)}</p>${reasons ? `<ul class="prediction-health-reasons">${reasons}</ul>` : ''}${challengerCard}</section>`;
    return;
  }
  const metricRows = Object.entries(champion.metrics || {}).filter(([key]) => predictionMetricLabels[key]).map(([key, metric]) => {
    const recent = champion.recent?.metrics?.[key] || {};
    const watch = metric.count && ((metric.intervalCoverage !== null && metric.intervalCoverage < 0.7) || Math.abs(metric.bias || 0) > 4);
    return `<tr><td class="l">${esc(predictionMetricLabels[key] || key)}</td><td>${fmtInt(metric.count || 0)}</td><td>${metric.mae === null ? 'n/a' : predictionNumber(metric.mae)}</td><td>${metric.bias === null ? 'n/a' : `${metric.bias > 0 ? '+' : ''}${predictionNumber(metric.bias)}`}</td><td>${predictionPercent(metric.coverage?.band80 ?? metric.intervalCoverage)}</td><td>${recent.mae === null || recent.mae === undefined ? 'n/a' : predictionNumber(recent.mae)}</td><td><span class="readout ${watch ? 'warn' : metric.count ? 'good' : 'muted'}">${watch ? 'Watch' : metric.count ? 'Measured' : 'Waiting'}</span></td></tr>`;
  }).join('');
  const settlement = health.settlement?.currentRun;
  const settlementNote = settlement
    ? `Current run: ${fmtInt(settlement.settled)} settled, ${fmtInt(settlement.unsettled)} awaiting results. Historical training rows: ${fmtInt(health.settlement?.historicalTrainingRows || 0)}.`
    : `Historical training rows: ${fmtInt(health.settlement?.historicalTrainingRows || 0)}.`;
  el.innerHTML = `<section class="card prediction-health"><div class="cardhead"><div><h3>Model health</h3></div><span class="health-status ${predictionHealthTone(status)}">${esc(status)}</span></div><div class="tiles"><div class="tile"><div class="l">Champion</div><div class="v v-text">${esc(champion.model.name)} v${esc(champion.model.version)}</div></div><div class="tile"><div class="l">Settled rows</div><div class="v">${fmtInt(champion.totals.settled || 0)}</div></div><div class="tile"><div class="l">Outcome coverage</div><div class="v">${predictionPercent(champion.totals.coverage)}</div></div><div class="tile"><div class="l">Current pending</div><div class="v">${fmtInt(settlement?.unsettled || 0)}</div></div></div><p class="note">${esc(settlementNote)}</p><p class="note">${esc(warmupNote)}</p>${reasons ? `<ul class="prediction-health-reasons">${reasons}</ul>` : '<p class="note">No health warnings are currently recorded.</p>'}<div class="cardhead"><h4>Calibration and recent error</h4><span class="dataset-meta">Last ${fmtInt(champion.recent?.window || 10)} settled rows</span></div><div class="tableWrap"><table class="grid-table prediction-health-table"><thead><tr><th class="l">Stat</th><th>Played rows</th><th>MAE</th><th>Bias</th><th>80% range hit rate</th><th>Recent MAE</th><th class="l">Readout</th></tr></thead><tbody>${metricRows}</tbody></table></div>${challengerCard}</section>`;
}

async function loadPredictionHealth({force = false} = {}){
  if (state.predictionHealth.loading && !force) return;
  if (force) state.predictionHealthAbortController?.abort();
  state.predictionHealthRequestToken++;
  const token = state.predictionHealthRequestToken;
  state.predictionHealthAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictionHealth = {data:null, loading:true, error:null};
  renderPredictionHealth();
  try {
    const season = seasonFor('basketball');
    const response = await fetch(`/api/predictions/health?sport=basketball&season=${encodeURIComponent(season)}`, {signal: state.predictionHealthAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionHealthRequestToken) return;
    state.predictionHealth = {data: body, loading:false, error:null};
    renderPredictionHealth();
  } catch (error) {
    if (token !== state.predictionHealthRequestToken || error.name === 'AbortError') return;
    state.predictionHealth = {data:null, loading:false, error:error.message};
    renderPredictionHealth();
  }
}

// Team context for the slate. Missing parts are left out rather than shown as blanks.
function slateContextText(context){
  const ranks = [
    context?.attackRank != null ? `attack #${context.attackRank}` : null,
    context?.defenseRank != null ? `defence #${context.defenseRank}` : null,
  ].filter(Boolean);
  const scoring = context?.pointsPerGame != null && context?.pointsAllowedPerGame != null
    ? `${predictionNumber(context.pointsPerGame)} scored, ${predictionNumber(context.pointsAllowedPerGame)} allowed`
    : null;
  const text = [ranks.join(', '), scoring].filter(Boolean).join('. ');
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}.` : 'No team context yet.';
}

// Only a reported injury status is shown. "Unknown" is the absence of a report, so it shows nothing.
// Slate: one card per game. Each team shows its players with the most projected minutes, so both sides appear.
// The Forecasts section lists everyone and can be filtered to a game.
const SLATE_PLAYERS_PER_TEAM = 8;

function slatePlayerPosition(playerId){
  return (DATA?.basketball || []).find(player => player.id === playerId)?.pos;
}

function slateTeamGroup(game, team){
  const side = team.id === game.home.id ? 'home' : 'away';
  const forecasts = (game.forecasts || []).filter(forecast => forecast.team?.id === team.id);
  const ranked = [...forecasts].sort((a, b) => (b.minutes?.estimate || 0) - (a.minutes?.estimate || 0)
    || (b.production?.points?.estimate || 0) - (a.production?.points?.estimate || 0)
    || a.playerName.localeCompare(b.playerName));
  const shown = ranked.slice(0, SLATE_PLAYERS_PER_TEAM);
  const count = shown.length === forecasts.length
    ? `${fmtInt(forecasts.length)} players`
    : `${shown.length} of ${fmtInt(forecasts.length)} shown`;
  const head = `<tr class="slate-team-row"><th colspan="15" class="l"><span class="slate-team-name">${esc(team.name)}</span>`
    + `<small>${count}. ${esc(slateContextText(game.teamContext?.[side]))}</small></th></tr>`;
  const rows = shown.map(forecast => `<tr>`
    + `<td class="l"><span class="pcell">${playerPic(forecast.playerId, forecast.playerName, slatePlayerPosition(forecast.playerId))}`
    + `<span class="slate-player"><button class="pname" type="button" data-open="${esc(forecast.playerId)}">${esc(forecast.playerName)}</button>${slateAvailability(forecast)}</span></span></td>`
    + `<td data-label="Min">${predictionForecastCell(forecast.minutes, forecast.actual, 'minutes')}</td>`
    + `<td data-label="PTS">${predictionForecastCell(forecast.production?.points, forecast.actual, 'points')}</td>`
    + `<td data-label="REB">${predictionForecastCell(forecast.production?.rebounds, forecast.actual, 'rebounds')}</td>`
    + `<td data-label="AST">${predictionForecastCell(forecast.production?.assists, forecast.actual, 'assists')}</td>`
    + `<td data-label="3PM">${predictionForecastCell(forecast.production?.threes, forecast.actual, 'threes')}</td>`
    + `<td data-label="TO">${predictionForecastCell(forecast.production?.turnovers, forecast.actual, 'turnovers')}</td><td data-label="BLK">${predictionForecastCell(forecast.production?.blocks, forecast.actual, 'blocks')}</td><td data-label="P+R">${predictionForecastCell(forecast.production?.pointsRebounds, forecast.actual, 'pointsRebounds')}</td><td data-label="P+R+A">${predictionForecastCell(forecast.production?.pra, forecast.actual, 'pra')}</td><td data-label="A+R">${predictionForecastCell(forecast.production?.assistsRebounds, forecast.actual, 'assistsRebounds')}</td><td data-label="S+B">${predictionForecastCell(forecast.production?.stealsBlocks, forecast.actual, 'stealsBlocks')}</td><td data-label="Q1">${predictionForecastCell(forecast.production?.firstQuarterPoints, forecast.actual, 'firstQuarterPoints')}</td><td data-label="PF">${predictionForecastCell(forecast.production?.personalFouls, forecast.actual, 'personalFouls')}</td><td data-label="Confidence" class="slate-conf">${confidenceChip(forecast.confidence)}</td>`
    + `</tr>`).join('');
  return head + (rows || '<tr><td colspan="15" class="l">No forecasts for this team.</td></tr>');
}

function slateGameCard(game){
  const hasScore = game.home.score !== null && game.home.score !== undefined && game.away.score !== null && game.away.score !== undefined;
  const score = hasScore ? `, ${fmtInt(game.home.score)}-${fmtInt(game.away.score)}` : '';
  const coverage = game.predictionAvailable
    ? 'Forecasted'
    : game.coverageReason === 'no-eligible-player-history' ? 'No player forecast yet' : 'Excluded from forecasts';
  return `<details class="card prediction-slate-game" data-slate-card="${esc(game.gameId)}">`
    + `<summary class="cardhead slate-game-summary"><div><h4>${esc(game.home.name)} vs ${esc(game.away.name)}</h4>`
    + `<span class="dataset-meta">${healthDate(game.scheduledAt)}, ${esc(game.status || 'scheduled')}${score}, ${coverage}</span></div>`
    + `<span class="dataset-meta slate-game-count">${fmtInt(game.forecastCount || 0)} forecasts</span></summary>`
    + `<div class="slate-game-body"><p class="note">Open to see the top ${SLATE_PLAYERS_PER_TEAM} projected players for each team.</p>${teamProjectionReadout(game.teamProjection)}</div>`
    + `</details>`;
}

function teamProjectionReadout(projection){
  if (!projection?.home || !projection?.away) return '<p class="note team-projection-readout">Team/match projection is waiting for historical team evidence.</p>';
  const side = (team, label) => `<span><b>${esc(label)}</b>${team.points?.estimate == null ? 'n/a' : `${predictionNumber(team.points.estimate)} PTS`}, ${team.threes?.estimate == null ? 'n/a' : `${predictionNumber(team.threes.estimate)} 3PM`}, ${team.turnovers?.estimate == null ? 'n/a' : `${predictionNumber(team.turnovers.estimate)} TO`}</span>`;
  const match = projection.match?.points?.estimate == null ? 'n/a' : `${predictionNumber(projection.match.points.estimate)} total PTS`;
  return `<details class="prediction-method team-projection-readout"><summary>Team/match projection</summary><div class="prediction-why-grid">${side(projection.home, projection.home.teamName || 'Home')}${side(projection.away, projection.away.teamName || 'Away')}<span><b>Match</b>${match}</span></div><p class="note">Same Game Multi scenarios are available through the research-only simulator; correlate legs conservatively.</p></details>`;
}

function hydrateSlateGameCard(card, game){
  if (card.dataset.hydrated === 'true') return;
  const body = card.querySelector('.slate-game-body');
  if (!body) return;
  body.innerHTML = `<div class="tableWrap"><table class="grid-table slate-table"><thead><tr><th class="l">Player</th><th>Min</th><th>PTS</th><th>REB</th><th>AST</th><th>3PM</th><th>PRA</th><th>Confidence</th></tr></thead>`
    + `<tbody>${slateTeamGroup(game, game.home)}${slateTeamGroup(game, game.away)}</tbody></table></div>`
    + `<div class="slate-foot"><span class="dataset-meta">${fmtInt(game.settledCount || 0)} settled, ${fmtInt(game.pendingCount || 0)} awaiting result</span>`
    + `<button class="btn" type="button" data-slate-game="${esc(game.gameId)}">All ${fmtInt(game.forecastCount || 0)} forecasts for this game</button></div>`;
  card.dataset.hydrated = 'true';
}

function renderPredictionSlate(){
  const el = $('#predictionSlate');
  if (!el) return;
  const data = state.predictionSlate;
  if (data.loading) { el.innerHTML = predictionSkeleton('Daily research slate', 7); return; }
  if (data.error) { el.innerHTML = `<section class="card prediction-slate"><h3>Daily research slate</h3><p class="note">Could not load the daily slate. ${esc(data.error)}</p><button class="btn" type="button" data-prediction-slate-retry>Retry</button></section>`; return; }
  if (!data.data) { el.innerHTML = '<div class="empty">Open this tab to load the daily research slate.</div>'; return; }
  const slate = data.data;
  const selectedDate = state.predictionSlateDate || slate.date || slate.availableDates?.[0] || '';
  const gameCards = (slate.games || []).map(slateGameCard).join('');
  const fixtureCoverage = slate.totals?.fixtures
    ? `${fmtInt(slate.totals.gamesWithForecasts || 0)} of ${fmtInt(slate.totals.fixtures)} (${predictionPercent(slate.totals.coverage)})`
    : 'n/a';
  el.innerHTML = `<section class="card prediction-slate"><div class="cardhead"><div><h3>Daily research slate</h3>`
    + `<p class="note">Eight players per team, by projected minutes.</p></div>${confidenceLegend()}</div>`
    + dateStrip({name: 'slate', label: 'Slate date', dates: slate.availableDates || [], selected: selectedDate})
    + `<div class="tiles"><div class="tile"><div class="l">Games</div><div class="v">${fmtInt(slate.totals?.games || 0)}</div></div>`
    + `<div class="tile"><div class="l">Fixture coverage</div><div class="v">${fixtureCoverage}</div></div>`
    + `<div class="tile"><div class="l">Player forecasts</div><div class="v">${fmtInt(slate.totals?.forecastRows || 0)}</div></div>`
    + `<div class="tile"><div class="l">Settled</div><div class="v">${fmtInt(slate.totals?.settledRows || 0)}</div></div>`
    + `<div class="tile"><div class="l">Awaiting result</div><div class="v">${fmtInt(slate.totals?.pendingRows || 0)}</div></div></div>`
    + `${gameCards || '<div class="empty">No games with forecasts on this date.</div>'}</section>`;
  el.querySelectorAll('[data-slate-card]').forEach(card => card.addEventListener('toggle', () => {
    if (!card.open) return;
    const game = (slate.games || []).find(item => String(item.gameId) === String(card.dataset.slateCard));
    if (game) hydrateSlateGameCard(card, game);
  }));
  centerSelectedDays(el);
}

async function loadPredictionSlate({force = false} = {}){
  if (state.predictionSlate.loading && !force) return;
  if (force) state.predictionSlateAbortController?.abort();
  state.predictionSlateRequestToken++;
  const token = state.predictionSlateRequestToken;
  state.predictionSlateAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictionSlate = {data:null, loading:true, error:null};
  renderPredictionSlate();
  try {
    const season = seasonFor('basketball');
    const params = new URLSearchParams({sport:'basketball', season, limit:'100'});
    if (state.predictionSlateDate) params.set('date', state.predictionSlateDate);
    const response = await fetch(`/api/slate?${params.toString()}`, {signal: state.predictionSlateAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionSlateRequestToken) return;
    state.predictionSlateDate = body.date || state.predictionSlateDate || '';
    state.predictionSlate = {data: body, loading:false, error:null};
    renderPredictionSlate();
  } catch (error) {
    if (token !== state.predictionSlateRequestToken || error.name === 'AbortError') return;
    state.predictionSlate = {data:null, loading:false, error:error.message};
    renderPredictionSlate();
  }
}

function renderPredictions(){
  const el = $('#predictions');
  if (!el) return;
  const data = state.predictions;
  if (data.loading) { el.innerHTML = predictionSkeleton('Player forecasts', 6); return; }
  if (data.error) { el.innerHTML = `<div class="empty">Could not load player forecasts. ${esc(data.error)}<button class="btn" type="button" data-predictions-retry>Retry</button></div>`; return; }
  if (!data.data) { el.innerHTML = '<div class="empty">Open this tab to load player forecasts.</div>'; return; }
  if (!data.data.run) {
    el.innerHTML = '<div class="empty">No forecasts stored yet. Import upcoming Basketball fixtures, then run <code>npm run predict -- --sport basketball --season 2026/27 --date YYYY-MM-DD</code> for a complete daily slate and refresh this view.</div>';
    return;
  }
  const {run, predictions} = data.data;
  const serverTotal = Number(data.data.pagination?.total || predictions.length);
  renderPredictionFilters(predictions);
  if (!predictions.length) {
    el.innerHTML = `<div class="empty">The ${esc(run.modelName)} v${esc(run.modelVersion)} run has no player forecasts for the selected horizon. This usually means no scheduled fixtures or no recent canonical player lines.</div>`;
    return;
  }
  const visible = sortPredictionRows(filteredPredictions(predictions), state.predictionSort);
  const pageSize = 50;
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  state.predictionPage = Math.min(Math.max(0, Number(state.predictionPage) || 0), pageCount - 1);
  const pageRows = visible.slice(state.predictionPage * pageSize, (state.predictionPage + 1) * pageSize);
  const rows = pageRows.map(prediction => {
    const actual = prediction.actual;
    const p = prediction.production || {};
    return `<tr><td class="l">${healthDate(prediction.scheduledAt)}</td><td class="l"><span class="pcell">${playerPic(prediction.playerId, prediction.playerName, slatePlayerPosition(prediction.playerId))}<button class="pname" type="button" data-open="${esc(prediction.playerId)}">${esc(prediction.playerName)}</button></span></td><td class="l">${predictionMatchup(prediction)}</td><td class="range">${predictionForecastCell(prediction.minutes, actual, 'minutes')}</td><td>${predictionForecastCell(p.points, actual, 'points')}</td><td>${predictionForecastCell(p.rebounds, actual, 'rebounds')}</td><td>${predictionForecastCell(p.assists, actual, 'assists')}</td><td>${predictionForecastCell(p.threes, actual, 'threes')}</td><td>${predictionForecastCell(p.turnovers, actual, 'turnovers')}</td><td>${predictionForecastCell(p.blocks, actual, 'blocks')}</td><td>${predictionForecastCell(p.pointsRebounds, actual, 'pointsRebounds')}</td><td>${predictionForecastCell(p.pra, actual, 'pra')}</td><td>${predictionForecastCell(p.assistsRebounds, actual, 'assistsRebounds')}</td><td>${predictionForecastCell(p.stealsBlocks, actual, 'stealsBlocks')}</td><td>${predictionForecastCell(p.firstQuarterPoints, actual, 'firstQuarterPoints')}</td><td>${predictionForecastCell(p.personalFouls, actual, 'personalFouls')}</td><td class="confidence">${predictionConfidence(prediction)}<button class="why-btn" type="button" data-prediction-detail="${esc(prediction.id)}" aria-expanded="false">Why?</button><button class="why-btn forecast-more" type="button" data-forecast-more aria-expanded="false">All markets</button><div class="prediction-why" data-prediction-detail-panel="${esc(prediction.id)}" hidden></div></td></tr>`;
  }).join('');
  const first = visible.length ? state.predictionPage * pageSize + 1 : 0;
  const last = Math.min(visible.length, (state.predictionPage + 1) * pageSize);
  const serverHasMore = Boolean(data.data.pagination?.hasMore);
  const localPaging = visible.length > pageSize
    ? `<button class="btn" type="button" data-pred-page="-1"${state.predictionPage === 0 ? ' disabled' : ''}>Previous</button><span class="dataset-meta">${first.toLocaleString('en-GB')} to ${last.toLocaleString('en-GB')} loaded</span><button class="btn" type="button" data-pred-page="1"${state.predictionPage >= pageCount - 1 && !serverHasMore ? ' disabled' : ''}>Next</button>`
    : '';
  const loadMore = serverHasMore
    ? `<button class="btn btn-quiet" type="button" data-pred-load-more${state.predictionLoadingMore ? ' disabled aria-busy="true"' : ''}>${state.predictionLoadingMore ? 'Loading more…' : 'Load more forecasts'}</button>`
    : '';
  const paging = localPaging || loadMore ? `<div class="prediction-pagination">${localPaging}${loadMore}</div>` : '';
  const loadMoreError = state.predictionLoadMoreError ? `<p class="note">Could not load more forecasts. ${esc(state.predictionLoadMoreError)} <button class="btn btn-quiet" type="button" data-pred-load-more>Retry</button></p>` : '';
  const density = state.predictionDensity === 'compact' ? 'compact' : 'comfortable';
  el.innerHTML = `<p class="count">Showing ${first.toLocaleString('en-GB')} to ${last.toLocaleString('en-GB')} of ${serverTotal.toLocaleString('en-GB')} forecasts</p>`
    + `<div class="prediction-table-tools"><p class="note">${esc(run.modelName)} v${esc(run.modelVersion)}, generated ${healthDate(run.generatedAt)}.</p><button class="btn btn-quiet" type="button" data-prediction-density aria-pressed="${density === 'compact'}">${density === 'compact' ? 'Comfortable rows' : 'Compact rows'}</button></div>`
    + `<details class="card prediction-method"><summary>How forecasts and ranges are calculated</summary><p class="note">Each player’s last 10 completed games are used, with recent games weighted more. Per-minute rates are projected for PTS, REB, AST, 3PM, TO and BLK; composite markets are sums of those component forecasts. Where the provider supplies them, first-quarter points and personal fouls are projected too. If the player has faced this opponent before, that history is blended in with a weight capped at 25%, so one or two meetings cannot dominate. Team context is season points scored and allowed per game, ranked across teams. It is a box-score proxy, not possession-adjusted ratings. The Range switch picks one of three ranges; the stored 80% band uses estimate ± 1.25 deviations, while the displayed ranges are calibrated from the recent spread. Confidence is an evidence score, not the chance of beating a betting line.</p></details>`
    + `<div class="tableWrap prediction-table-surface ${density === 'compact' ? 'is-compact' : ''}">${visible.length ? `<table class="grid-table prediction-table" data-cards-layout="forecast"><thead><tr>${predictionSortTh('scheduledAt', 'Fixture', 'l')}${predictionSortTh('playerName', 'Player', 'l')}${predictionSortTh('matchup', 'Matchup', 'l')}${predictionSortTh('minutes', 'Min')}${predictionSortTh('points', 'PTS')}${predictionSortTh('rebounds', 'REB')}${predictionSortTh('assists', 'AST')}${predictionSortTh('threes', '3PM')}${predictionSortTh('turnovers', 'TO')}${predictionSortTh('blocks', 'BLK')}${predictionSortTh('pointsRebounds', 'P+R')}${predictionSortTh('pra', 'P+R+A')}${predictionSortTh('assistsRebounds', 'A+R')}${predictionSortTh('stealsBlocks', 'S+B')}${predictionSortTh('firstQuarterPoints', 'Q1')}${predictionSortTh('personalFouls', 'PF')}${predictionSortTh('confidence', 'Model confidence')}</tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">No forecasts match these filters.</div>'}</div>`
    + paging
    + loadMoreError
    + '<p class="note">Click any column heading to sort ascending or descending. Each forecast cell shows its Actual directly underneath; pending, played, and DNP outcomes stay distinct. Hover a matchup for attack/defence ranks and hover confidence for its evidence breakdown.</p>';
}

async function loadPredictions({force = false} = {}){
  if (state.predictions.loading && !force) return;
  if (force) state.predictionAbortController?.abort();
  state.predictionRequestToken++;
  const token = state.predictionRequestToken;
  state.predictionAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictions = {data: null, loading: true, error: null};
  renderPredictions();
  try {
    const season = seasonFor('basketball');
    // Keep the first paint bounded.  Filters and the compact table operate on
    // this page; the API returns pagination metadata for an explicit “load
    // more” affordance when a slate grows beyond the first 100 rows.
    const response = await fetch(`/api/predictions?sport=basketball&season=${encodeURIComponent(season)}&limit=100&offset=0`, {signal: state.predictionAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionRequestToken) return;
    state.predictions = {data: body, loading: false, error: null};
    state.predictionLoadingMore = false;
    state.predictionLoadMoreError = null;
    renderPredictions();
    void loadPredictionTicketPlan({force:true});
  } catch (error) {
    if (token !== state.predictionRequestToken || error.name === 'AbortError') return;
    state.predictions = {data: null, loading: false, error: error.message};
    renderPredictions();
  }
}

async function loadMorePredictions({advance = false} = {}){
  const current = state.predictions.data;
  if (!current?.run || !current.pagination?.hasMore || state.predictionLoadingMore) return;
  const season = seasonFor('basketball');
  const pagination = current.pagination;
  const offset = Number(pagination.offset || 0) + Number(pagination.limit || 100);
  state.predictionLoadingMore = true;
  state.predictionLoadMoreError = null;
  renderPredictions();
  try {
    const response = await fetch(`/api/predictions?sport=basketball&season=${encodeURIComponent(season)}&limit=${encodeURIComponent(pagination.limit || 100)}&offset=${encodeURIComponent(offset)}&detail=compact`, {signal: state.predictionAbortController?.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (state.predictions.data !== current) return;
    const rows = new Map((current.predictions || []).map(row => [String(row.id), row]));
    for (const row of body.predictions || []) rows.set(String(row.id), row);
    current.predictions = [...rows.values()];
    current.pagination = body.pagination;
    if (advance) state.predictionPage += 1;
    state.predictionLoadingMore = false;
    renderPredictions();
    void loadPredictionTicketPlan({force:true});
  } catch (error) {
    if (error.name === 'AbortError') return;
    state.predictionLoadingMore = false;
    state.predictionLoadMoreError = error.message;
    renderPredictions();
  }
}

async function loadPredictionEvaluation({force = false} = {}){
  if (state.predictionEvaluation.loading && !force) return;
  if (force) state.predictionEvaluationAbortController?.abort();
  state.predictionEvaluationRequestToken++;
  const token = state.predictionEvaluationRequestToken;
  state.predictionEvaluationAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictionEvaluation = {data: null, loading: true, error: null};
  state.predictionLedger = {data: null, loading: true, error: null};
  state.predictionReadiness = {data: null, loading: true, error: null};
  renderPredictionEvaluation();
  try {
    const season = seasonFor('basketball');
    const f = state.predictionEvaluationFilters;
    const params = new URLSearchParams({sport:'basketball', season, scope:'season'});
    if (f.playerId !== 'ALL') params.set('playerId', f.playerId);
    if (f.modelVersion !== 'ALL') params.set('modelVersion', f.modelVersion);
    if (f.confidenceBand !== 'ALL') params.set('confidenceBand', f.confidenceBand);
    if (f.status !== 'all') params.set('status', f.status);
    if (f.from) params.set('from', f.from);
    if (f.to) params.set('to', f.to);
    const [response, readinessResponse] = await Promise.all([
      fetch(`/api/predictions/evaluation?${params.toString()}`, {signal: state.predictionEvaluationAbortController?.signal}),
      fetch(`/api/predictions/training-readiness?sport=basketball&season=${encodeURIComponent(season)}`, {signal: state.predictionEvaluationAbortController?.signal}),
    ]);
    const body = await response.json();
    const readinessBody = await readinessResponse.json();
    let ledgerBody = {};
    let ledgerOk = false;
    try {
      const ledgerResponse = await fetch(`/api/predictions/ledger?sport=basketball&season=${encodeURIComponent(season)}&limit=25`, {signal: state.predictionEvaluationAbortController?.signal});
      ledgerBody = await ledgerResponse.json();
      ledgerOk = ledgerResponse.ok;
    } catch (ledgerError) {
      if (ledgerError.name === 'AbortError') throw ledgerError;
      ledgerBody = {error: ledgerError.message};
    }
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionEvaluationRequestToken) return;
    state.predictionEvaluation = {data: body, loading: false, error: null};
    state.predictionReadiness = readinessResponse.ok
      ? {data: readinessBody, loading: false, error: null}
      : {data: null, loading: false, error: readinessBody.error || `request failed (${readinessResponse.status})`};
    state.predictionLedger = ledgerOk
      ? {data: ledgerBody, loading: false, error: null}
      : {data: null, loading: false, error: ledgerBody.error || 'ledger request failed'};
    renderPredictionEvaluation();
  } catch (error) {
    if (token !== state.predictionEvaluationRequestToken || error.name === 'AbortError') return;
    state.predictionEvaluation = {data: null, loading: false, error: error.message};
    state.predictionReadiness = {data: null, loading: false, error: error.message};
    state.predictionLedger = {data: null, loading: false, error: error.message};
    renderPredictionEvaluation();
  }
}

// Opponent filter. 'ALL' is the full season; a team id such as 'fbt-2' limits matches to that opponent.

