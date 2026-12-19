const RANGE_BASIS_LABELS = {band50: '50% range', middle: 'Middle half', band80: '80% range'};
const RANGE_BASIS_NOTES = {
  band50: 'Half of games should land inside.',
  middle: 'Built from the last 10 games. One odd night moves it less.',
  band80: '8 in 10 games should land inside.',
};
const RANGE_TARGETS = {band50: 0.5, middle: 0.5, band80: 0.8};

function rangeBasis(){
  return RANGE_BASIS_LABELS[state.predictionRangeBasis] ? state.predictionRangeBasis : 'band50';
}

function rangeCoverage(metric){
  const basis = rangeBasis();
  return metric?.coverage?.[basis] ?? (basis === 'band80' ? metric?.intervalCoverage ?? null : null);
}

function rangeTargetText(){
  const basis = rangeBasis();
  return `${RANGE_BASIS_LABELS[basis]}: target hit rate ${Math.round(RANGE_TARGETS[basis] * 100)}%`;
}

function renderRangeSwitch(){
  const basis = rangeBasis();
  document.querySelectorAll('[data-range-basis]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.rangeBasis === basis)));
  const note = $('#rangeBasisNote');
  if (note) note.textContent = RANGE_BASIS_NOTES[basis];
}

// The estimate, with the picked range under it: "18.4" over "12.1 to 24.3". The middle half needs four recent
// games; with fewer, the 50% range stands in and says so.
function predictionRange(value){
  if (!value || !Number.isFinite(Number(value.estimate))) return 'n/a';
  const basis = rangeBasis();
  const bands = value.bands || {};
  let band = basis === 'band80' ? (bands.band80 || value) : bands[basis];
  let note = '';
  if (!band && basis === 'middle' && bands.band50) { band = bands.band50; note = ' title="Fewer than 4 recent games, so this is the 50% range"'; }
  if (!band) band = value;
  return `${predictionNumber(value.estimate)}<small class="forecast-band"${note}>${predictionNumber(band.lower)} to ${predictionNumber(band.upper)}</small>`;
}

// Confidence chips: colour by band so a strong forecast stands out. Same greens as the heat ramp.
function confidenceTone(value){
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'none';
  // Grade on the rounded percent the chip prints, so a chip reading 70% is never coloured as the 60s.
  const pct = Math.round(Number(value) * 100);
  return pct >= 80 ? 'top' : pct >= 70 ? 'high' : pct >= 60 ? 'mid' : 'low';
}

function confidenceChip(value, title = 'Model evidence score. It is not the chance of beating a line.'){
  return `<span class="conf-chip conf-${confidenceTone(value)}" title="${esc(title)}">${predictionPercent(value)}</span>`;
}

function confidenceLegend(){
  return '<span class="conf-legend" aria-label="Confidence colours">Confidence'
    + '<span class="conf-chip conf-low">under 60%</span><span class="conf-chip conf-mid">60s</span>'
    + '<span class="conf-chip conf-high">70s</span><span class="conf-chip conf-top">80%+</span></span>';
}

// Date strip, as on scores sites: one button per day that has data, arrows to step a day, the chosen day centred.
const CHEVRON_LEFT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const CHEVRON_RIGHT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

function localDayKey(offset = 0){
  const day = new Date();
  day.setDate(day.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

function dayTop(value){
  if (value === localDayKey(0)) return 'Today';
  if (value === localDayKey(-1)) return 'Yesterday';
  if (value === localDayKey(1)) return 'Tomorrow';
  return new Date(`${value}T12:00:00Z`).toLocaleDateString('en-GB', {weekday: 'short', timeZone: 'UTC'});
}

function dayBottom(value){
  return new Date(`${value}T12:00:00Z`).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'});
}

function dateStrip({name, label, dates, selected, allLabel = null}){
  const days = [...dates];
  if (!days.length) return '';
  const current = allLabel && (!selected || selected === 'ALL') ? 'ALL' : (days.includes(selected) ? selected : days[0]);
  const index = current === 'ALL' ? -1 : days.indexOf(current);
  const prev = index > 0 ? days[index - 1] : (index === 0 && allLabel ? 'ALL' : null);
  const next = index < days.length - 1 ? days[index + 1] : null;
  const step = (value, text, icon) => `<button type="button" class="date-step" data-date-pick="${name}" data-date-value="${esc(value || '')}" aria-label="${text}"${value ? '' : ' disabled'}>${icon}</button>`;
  const day = (value, top, bottom) => `<button type="button" class="date-day" data-date-pick="${name}" data-date-value="${esc(value)}" aria-pressed="${value === current}"><span>${esc(top)}</span><b>${esc(bottom)}</b></button>`;
  return `<div class="date-strip" role="group" aria-label="${esc(label)}">${step(prev, 'Previous day', CHEVRON_LEFT)}<div class="date-days">`
    + (allLabel ? day('ALL', allLabel, 'dates') : '')
    + days.map(value => day(value, dayTop(value), dayBottom(value))).join('')
    + `</div>${step(next, 'Next day', CHEVRON_RIGHT)}</div>`;
}

function centerSelectedDays(root){
  root?.querySelectorAll('.date-days').forEach(strip => {
    const on = strip.querySelector('.date-day[aria-pressed="true"]');
    if (on) strip.scrollLeft = on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2;
  });
}

function pickDate(name, value){
  if (!value) return;
  if (name === 'slate') { state.predictionSlateDate = value; syncViewUrl({mode:'push'}); void loadPredictionSlate({force:true}); return; }
  if (name === 'streaks') { state.predictionSlateDate = value; syncViewUrl({mode:'push'}); void loadPredictionStreaks({force:true}); return; }
  if (name === 'forecast') { state.predictionFilters.date = value; state.predictionPage = 0; renderPredictions(); syncViewUrl(); return; }
  if (name === 'football') { FOOTBALL.date = state.footballDate = value; syncViewUrl({mode:'push'}); renderFootballMatchCenter(); }
  if (name === 'basketball') { BASKETBALL_MATCH.date = state.basketballDate = value; syncViewUrl({mode:'push'}); renderBasketballMatchCenter(); }
}

function predictionPercent(value){
  if (value === null || value === undefined || value === '') return 'n/a';
  return Number.isFinite(Number(value)) ? `${Math.round(Number(value) * 100)}%` : 'n/a';
}

function predictionAvailabilityLabel(availability = {}){
  const status = availability?.assessment || availability?.status;
  if (!status || status === 'unknown') return 'Awaiting confirmation';
  if (status === 'not_listed') return 'Unlisted on ESPN';
  return status.replaceAll('_', ' ');
}

function predictionConfidence(prediction){
  const breakdown = prediction.featureSnapshot?.confidenceBreakdown || {};
  const availability = predictionAvailabilityLabel(prediction.featureSnapshot?.availability);
  const title = `Model evidence score: ${predictionPercent(prediction.probabilities?.confidence)}. Availability: ${availability}. Recent-sample: ${predictionPercent(breakdown.sampleScore)}; minutes stability: ${predictionPercent(breakdown.minutesStability)}; matchup coverage: ${predictionPercent(breakdown.teamContextScore)}; opponent-history evidence: ${predictionPercent(breakdown.opponentHistoryScore)}.`;
  return confidenceChip(prediction.probabilities?.confidence, title);
}

function predictionActual(actual){
  if (!actual) return 'n/a';
  if (actual.played === false || actual.status === 'did-not-play') {
    const reason = actual.reason ? `: ${actual.reason}` : '';
    return `<span class="actual-dnp" title="The player was listed in the box score but did not play${esc(reason)}">DNP${esc(reason)}</span>`;
  }
  const pra = actual.pra ?? ([actual.points, actual.rebounds, actual.assists].every(value => Number.isFinite(Number(value))) ? Number(actual.points) + Number(actual.rebounds) + Number(actual.assists) : null);
  const values = [['PTS', actual.points], ['REB', actual.rebounds], ['AST', actual.assists], ['3PM', actual.threes], ['TO', actual.turnovers], ['BLK', actual.blocks], ['P+R', actual.pointsRebounds], ['P+R+A', pra], ['A+R', actual.assistsRebounds], ['S+B', actual.stealsBlocks], ['Q1', actual.firstQuarterPoints], ['PF', actual.personalFouls]];
  return `<span title="Played: ${predictionNumber(actual.minutes)} minutes">${values.map(([label, value]) => `${label} ${predictionNumber(value)}`).join(', ')}</span>`;
}

// Settled actual with its position against the forecast midpoint. Above is olive, below is fig,
// and the sign is always printed, so colour is never the only signal.
function predictionActualUnder(actual, metric, forecast){
  if (!actual) return '';
  if (actual.played === false || actual.status === 'did-not-play') {
    const reason = actual.reason ? ` Reason: ${esc(actual.reason)}.` : '';
    return `<span class="actual-under actual-dnp" title="Listed in the box score but did not play.${reason}">Did not play</span>`;
  }
  const value = metric === 'minutes' ? actual.minutes : actual[metric];
  const delta = Number(value) - Number(forecast?.estimate);
  if (!Number.isFinite(delta)) return `<span class="actual-under">Actual ${predictionNumber(value)}</span>`;
  const side = delta > 0 ? 'above' : delta < 0 ? 'below' : 'level';
  const mark = delta > 0 ? '▲' : delta < 0 ? '▼' : '=';
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  return `<span class="actual-under actual-${side}" title="Actual minus the forecast midpoint. Played ${predictionNumber(actual.minutes)} minutes.">Actual ${predictionNumber(value)} ${mark} ${sign}${predictionNumber(Math.abs(delta))}</span>`;
}

function predictionForecastCell(forecast, actual, metric){
  return `<div class="forecast-cell"><span class="forecast-value">${predictionRange(forecast)}</span>${predictionActualUnder(actual, metric, forecast)}</div>`;
}

const predictionMetricLabels = {minutes:'Minutes', points:'PTS', rebounds:'REB', assists:'AST', threes:'3PM', turnovers:'TO', blocks:'BLK', pointsRebounds:'P+R', pra:'P+R+A', assistsRebounds:'A+R', stealsBlocks:'S+B', firstQuarterPoints:'Q1 PTS', personalFouls:'PF'};

function predictionMetricState(metric){
  if (!metric?.count) return 'Waiting for settled actuals';
  if (metric.intervalCoverage !== null && metric.intervalCoverage >= 0.7 && Math.abs(metric.bias || 0) <= 2) return 'Working well';
  if (Math.abs(metric.bias || 0) > 4) return metric.bias > 0 ? 'Under-predicting' : 'Over-predicting';
  return 'Needs review';
}

function predictionPerformanceNarrative(evaluation){
  const entries = Object.entries(evaluation.metrics || {}).filter(([key]) => predictionMetricLabels[key])
    .filter(([, metric]) => metric && metric.count)
    .map(([key, metric]) => ({key, metric, label: predictionMetricLabels[key] || key}))
    .sort((a, b) => a.metric.mae - b.metric.mae);
  if (!entries.length) return '<p class="note">What worked and what missed will appear after the first completed games are imported and settled.</p>';
  const best = entries[0];
  const worst = entries.at(-1);
  const bestText = `${best.label} has the lowest average error (${predictionNumber(best.metric.mae)})`;
  const worstText = `${worst.label} has the highest average error (${predictionNumber(worst.metric.mae)})`;
  return `<p class="note"><strong>What worked:</strong> ${esc(bestText)}. <strong>What missed:</strong> ${esc(worstText)}.</p>`;
}

function predictionMatchup(prediction){
  const context = prediction.featureSnapshot?.teamContext || {};
  const team = context.team || {};
  const opponent = context.opponent || {};
  const title = `Attack and defence ranks. ${prediction.team.name}: ${team.attackRank ?? 'n/a'} / ${team.defenseRank ?? 'n/a'}; ${prediction.opponent.name}: ${opponent.attackRank ?? 'n/a'} / ${opponent.defenseRank ?? 'n/a'}. Ratings use season-to-date points-per-game and points-allowed-per-game proxies.`;
  const rankLabel = `#${team.attackRank ?? 'n/a'} atk, #${team.defenseRank ?? 'n/a'} def v #${opponent.attackRank ?? 'n/a'} atk, #${opponent.defenseRank ?? 'n/a'} def`;
  return `<span title="${esc(title)}">${esc(prediction.team.name)} v ${esc(prediction.opponent.name)}<small class="matchup-meta">${esc(rankLabel)}</small></span>`;
}

function predictionDateKey(value){
  return value ? new Date(value).toISOString().slice(0, 10) : '';
}

function predictionDateLabel(value){
  if (!value) return 'n/a';
  return new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', {dateStyle:'medium', timeZone:'UTC'});
}

function predictionFixtureLabel(prediction){
  return `${healthDate(prediction.scheduledAt)}, ${prediction.team.name} v ${prediction.opponent.name}`;
}

function setPredictionOptions(id, values, label){
  const select = document.getElementById(id);
  if (!select) return;
  const current = select.value;
  select.innerHTML = `<option value="ALL">${esc(label)}</option>` + values.map(value => `<option value="${esc(value.value)}">${esc(value.label)}</option>`).join('');
  select.value = values.some(value => value.value === current) ? current : 'ALL';
}

function renderPredictionFilters(predictions){
  const fixtures = [...new Map(predictions.map(prediction => [prediction.gameId, {value:prediction.gameId, label:predictionFixtureLabel(prediction)}])).values()];
  const teams = [...new Map(predictions.flatMap(prediction => [prediction.team, prediction.opponent]).map(team => [team.id, {value:team.id, label:team.name}])).values()]
    .sort((a, b) => a.label.localeCompare(b.label));
  const dates = [...new Set(predictions.map(prediction => predictionDateKey(prediction.scheduledAt)).filter(Boolean))]
    .sort().map(value => ({value, label:predictionDateLabel(value)}));
  setPredictionOptions('predictionFixture', fixtures, 'All fixtures');
  setPredictionOptions('predictionTeam', teams, 'All teams');
  $('#predictionDate').innerHTML = dateStrip({name: 'forecast', label: 'Forecast date', dates: dates.map(date => date.value), selected: state.predictionFilters.date, allLabel: 'All'});
  centerSelectedDays($('#predictionDate'));
  const f = state.predictionFilters;
  $('#predictionQ').value = f.q;
  $('#predictionStatus').value = f.status;
  $('#predictionMinMinutes').value = String(f.minMinutes);
  $('#predictionMinMinutesOut').textContent = String(f.minMinutes);
  $('#predictionFixture').value = f.fixture;
  $('#predictionTeam').value = f.team;
}

function filteredPredictions(predictions){
  const f = state.predictionFilters;
  const query = f.q.trim().toLowerCase();
  return predictions.filter(prediction => {
    const searchable = [prediction.playerName, prediction.team.name, prediction.opponent.name].join(' ').toLowerCase();
    const actualState = prediction.actual ? 'settled' : 'pending';
    return (!query || searchable.includes(query))
      && (f.fixture === 'ALL' || prediction.gameId === f.fixture)
      && (f.team === 'ALL' || prediction.team.id === f.team || prediction.opponent.id === f.team)
      && (f.date === 'ALL' || predictionDateKey(prediction.scheduledAt) === f.date)
      && (f.status === 'ALL' || actualState === f.status)
      && (Number(prediction.minutes?.estimate) || 0) >= f.minMinutes;
  });
}

function predictionSortTh(key, label, cls = ''){
  const on = state.predictionSort.key === key;
  const dir = state.predictionSort.dir;
  const aria = on ? (dir > 0 ? 'ascending' : 'descending') : 'none';
  const arrow = on ? (dir > 0 ? ' ↑' : ' ↓') : ' ↕';
  const nextDirection = on && dir > 0 ? 'descending' : 'ascending';
  return `<th class="${cls}" aria-sort="${aria}"><button class="sortbtn" type="button" data-pred-sort="${key}" aria-label="Sort by ${esc(label)} ${nextDirection}">${esc(label)}<span aria-hidden="true">${arrow}</span></button></th>`;
}

function sortPredictionsBy(key){
  if (state.predictionSort.key === key) state.predictionSort.dir *= -1;
  else state.predictionSort = {key, dir: ['scheduledAt','playerName','matchup'].includes(key) ? 1 : -1};
}

function evaluationMetricLabel(metric){
  if (!metric || !metric.count) return 'No settled actuals';
  const coverage = rangeCoverage(metric);
  const interval = coverage === null || coverage === undefined ? 'range n/a' : `${RANGE_BASIS_LABELS[state.predictionRangeBasis]} hit ${predictionPercent(coverage)}`;
  return `${predictionNumber(metric.mae)} MAE, ${interval}`;
}

function renderPredictionEvaluationFilters(evaluation){
  const f = state.predictionEvaluationFilters;
  const players = (evaluation.availablePlayers || []).map(player => `<option value="${esc(player.id)}">${esc(player.name)}</option>`).join('');
  const models = (evaluation.models || []).map(model => `<option value="${esc(model.version)}">${esc(model.name)} v${esc(model.version)}</option>`).join('');
  const bands = ['<50%', '50 to 59%', '60 to 69%', '70 to 79%', '80%+'].map(band => `<option value="${esc(band)}">${esc(band)}</option>`).join('');
  return `<div class="filters prediction-evaluation-filters" aria-label="Prediction performance filters">`
    + `<select id="predictionEvalPlayer" class="field" aria-label="Evaluation player"><option value="ALL">All players</option>${players}</select>`
    + `<select id="predictionEvalModel" class="field" aria-label="Evaluation model"><option value="ALL">All model versions</option>${models}</select>`
    + `<select id="predictionEvalConfidence" class="field" aria-label="Evaluation confidence band"><option value="ALL">All confidence bands</option>${bands}</select>`
    + `<select id="predictionEvalStatus" class="field" aria-label="Evaluation settlement status"><option value="all">All outcomes</option><option value="settled">Settled only</option><option value="unsettled">Unsettled only</option></select>`
    + `<div id="predictionEvalDateRange" class="range-picker-host" data-range-picker data-from="${esc(f.from)}" data-to="${esc(f.to)}" aria-label="Evaluation date range"></div>`
    + `<button type="button" class="btn" data-prediction-evaluation-clear>Reset performance filters</button></div>`;
}

// Predictions sections: one tab row, one panel per section. Only the selected panel is shown.


function slateAvailability(forecast){
  const status = forecast.availability?.status;
  if (status === 'not_listed') return '<span class="health-status" title="Played last three recorded games. Participation unconfirmed.">Unlisted on ESPN</span>';
  if (status === 'awaiting_report') return '<span class="health-status warn">Awaiting report</span>';
  if (status === 'presumed_available') return '<span class="health-status">Presumed available</span>';
  if (status === 'needs_review') return '<span class="health-status warn">Availability review</span>';
  if (status === 'out') return '<span class="health-status bad">Out</span>';
  if (status === 'questionable') return '<span class="health-status warn">Questionable</span>';
  return '';
}
