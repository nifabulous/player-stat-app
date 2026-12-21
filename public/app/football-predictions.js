function footballPredictionPercent(value){
  return Number.isFinite(Number(value)) ? `${(Number(value) * 100).toFixed(1)}%` : 'n/a';
}

function footballPredictionOddsLabel(forecast){
  const odds = forecast?.marketOdds || {};
  const bookmaker = odds.bookmaker || odds.source;
  return bookmaker ? String(bookmaker) : 'No imported line';
}

function footballRecommendedMarkets(forecast){
  return (forecast?.recommendations || []).filter(item => item.recommended).map(item => {
    const side = item.selection === 'over' ? 'Over 2.5' : item.selection === 'under' ? 'Under 2.5' : item.selection === 'home' ? 'Home' : item.selection === 'away' ? 'Away' : 'Draw';
    return `${side} ${item.odds == null ? '' : `@ ${predictionNumber(item.odds)}`} (${footballPredictionPercent(item.probability)} model)`;
  });
}

function renderFootballBacktest(){
  const data = state.footballEvaluation;
  if (data.loading) return '<section class="card football-backtest"><h3>Market-family backtest</h3><p class="note">Loading settled performance and calibration...</p></section>';
  if (data.error) return `<section class="card football-backtest"><h3>Market-family backtest</h3><p class="note">Backtest unavailable: ${esc(data.error)}</p></section>`;
  if (!data.data) return '';
  const prediction = data.data.prediction || {};
  const markets = prediction.markets || {};
  const calibration = prediction.calibration || {};
  const rows = Object.entries(markets).map(([key, value]) => `<tr><td class="l">${esc(key)}</td><td>${fmtInt(value.settled || 0)}</td><td>${footballPredictionPercent(value.hitRate)}</td><td>${predictionNumber(value.brier)}</td></tr>`).join('') || '<tr><td colspan="4" class="l">No settled model outcomes yet.</td></tr>';
  const quoteRows = Object.entries(data.data.marketFamilies || {}).filter(([, value]) => (value.settled || 0) > 0)
    .map(([key, value]) => `<tr><td class="l">${esc(key)}</td><td>${fmtInt(value.settled || 0)}</td><td>${footballPredictionPercent(value.hitRate)}</td><td>${predictionNumber(value.roi)}</td><td>${predictionNumber(value.clv?.average)}</td></tr>`).join('') || '<tr><td colspan="5" class="l">No settled quote families yet.</td></tr>';
  const modelRows = Object.entries(data.data.modelSelected?.families || {}).filter(([, value]) => (value.selected || 0) > 0)
    .map(([key, value]) => `<tr><td class="l">${esc(key)}</td><td>${fmtInt(value.selected || 0)}</td><td>${footballPredictionPercent(value.hitRate)}</td><td>${predictionNumber(value.roi)}</td><td>${footballPredictionPercent(value.averageEdge)}</td><td>${predictionNumber(value.clv?.average)}</td></tr>`).join('') || '<tr><td colspan="6" class="l">No model-selected picks cleared the edge gate yet.</td></tr>';
  const ready = Object.values(calibration.thresholdReadiness || {}).filter(item => item.ready).length;
  return `<section class="card football-backtest"><div class="cardhead"><div><h3>Market-family backtest</h3><p class="note">Settled outcomes only. Thresholds remain unchanged until the sample gate is ready.</p></div><span class="dataset-meta">${fmtInt(ready)} calibration families ready</span></div><details open><summary>Model calibration</summary><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Market</th><th>Settled</th><th>Hit rate</th><th>Brier</th></tr></thead><tbody>${rows}</tbody></table></div></details><details open><summary>Model-selected quote backtest</summary><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Family</th><th>Picks</th><th>Hit rate</th><th>ROI</th><th>Avg edge</th><th>CLV</th></tr></thead><tbody>${modelRows}</tbody></table></div></details><details><summary>Captured quote families (all sides)</summary><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Family</th><th>Settled</th><th>Hit rate</th><th>ROI</th><th>CLV</th></tr></thead><tbody>${quoteRows}</tbody></table></div></details></section>`;
}

function footballPropMarketLabel(market){
  return String(market || '').replace(/^player_/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function renderFootballPlayerProps(){
  const propsState = state.footballPlayerProps;
  if (propsState?.loading) return '<section class="card gap"><h3>Football player props</h3><p class="note">Loading player props...</p></section>';
  if (!propsState || propsState.error) return '';
  const body = propsState.data;
  const rows = body?.recommendations || [];
  if (!rows.length) {
    return `<section class="card gap"><h3>Football player props</h3><p class="note">No player props passed the starter, sample, and value checks for this competition yet.</p></section>`;
  }
  const html = rows.slice(0, 30).map(item => `<tr><td class="l">${esc(item.playerName || 'n/a')}<small>${esc(item.homeTeamName)} v ${esc(item.awayTeamName)}</small></td><td>${esc(footballPropMarketLabel(item.market))} ${fmtInt(item.threshold)}+</td><td>${predictionNumber(item.odds)}</td><td>${footballPredictionPercent(item.modelProbability)}</td><td>${footballPredictionPercent(item.edge)}</td><td>${footballPredictionPercent(item.expectedValue)}</td><td>${predictionNumber(item.expectedMinutes)} min, ${esc(item.lineupRole || 'projected')}</td></tr>`).join('');
  return `<section class="card gap"><div class="cardhead"><div><h3>Football player props</h3><p class="note">Model candidates for research, not bets. SportyBet prices one side only here, so its margin cannot be removed.</p></div><span class="dataset-meta">${fmtInt(rows.length)} candidates</span></div><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Player</th><th>Market</th><th>Odds</th><th>Model prob</th><th>Edge</th><th>EV</th><th>Minutes role</th></tr></thead><tbody>${html}</tbody></table></div></section>`;
}

function renderFootballPredictions(){
  const el = $('#footballPredictions');
  if (!el) return;
  const data = state.footballPredictions;
  if (data.loading) { el.innerHTML = predictionSkeleton('Football predictions', 5); return; }
  if (data.error) {
    el.innerHTML = `<section class="card"><h3>Football predictions</h3><p class="note">Could not load football forecasts. ${esc(data.error)}</p><button class="btn" type="button" data-football-predictions-retry>Retry</button></section>`;
    return;
  }
  const body = data.data;
  const predictions = body?.predictions || [];
  const dataset = FOOTBALL.datasets.find(item => String(item.id) === String(FOOTBALL.datasetId)) || FOOTBALL.datasets[0];
  if (!predictions.length) {
    el.innerHTML = `<section class="card"><div class="cardhead"><div><h3>Football predictions</h3><p class="note">${dataset ? `${esc(dataset.competition)} ${esc(historySeasonLabel(dataset.season))}` : 'Selected football dataset'}</p></div><span class="dataset-meta">0 fixtures</span></div><div class="empty">No football forecasts have been generated for this competition and season yet. Run <code>npm run predict-football</code> after the fixture import and odds capture.</div><p class="note">SportyBet is preferred when its saved capture is available; Stake is used only as a fallback.</p></section>${renderFootballPlayerProps()}${renderFootballBacktest()}`;
    return;
  }
  const rows = predictions.map(item => {
    const forecast = item.forecast || {};
    const probabilities = forecast.probabilities || {};
    const result = [['home', probabilities.homeWin], ['draw', probabilities.draw], ['away', probabilities.awayWin]]
      .sort((a, b) => Number(b[1]) - Number(a[1]))[0];
    const resultLabel = result?.[0] === 'home' ? item.fixture?.homeTeamName : result?.[0] === 'away' ? item.fixture?.awayTeamName : 'Draw';
    const totalLabel = Number(probabilities.over25) >= Number(probabilities.under25) ? `Over 2.5 ${footballPredictionPercent(probabilities.over25)}` : `Under 2.5 ${footballPredictionPercent(probabilities.under25)}`;
    const recommendations = footballRecommendedMarkets(forecast);
    return `<tr><td class="l">${esc(item.fixture?.homeTeamName || 'n/a')} v ${esc(item.fixture?.awayTeamName || 'n/a')}<small>${healthDate(item.fixture?.scheduledAt)}</small></td><td>${esc(resultLabel || 'n/a')} <small>${footballPredictionPercent(result?.[1])}</small></td><td>${totalLabel}</td><td>${footballPredictionPercent(probabilities.bttsYes)}</td><td>${predictionNumber(forecast.expectedGoals?.total)}</td><td>${recommendations.length ? esc(recommendations.join(', ')) : '<span class="na">No positive edge</span>'}</td><td>${esc(footballPredictionOddsLabel(forecast))}</td></tr>`;
  }).join('');
  el.innerHTML = `<section class="card gap"><div class="cardhead"><div><h3>Football predictions</h3><p class="note">Dixon-Coles xG model; probabilities are research outputs, not automatic bets. SportyBet is preferred when imported, with Stake as fallback.</p></div><span class="dataset-meta">${predictions.length.toLocaleString('en-GB')} fixtures</span></div><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Fixture</th><th>Most likely result</th><th>Goals 2.5</th><th>BTTS yes</th><th>Expected goals</th><th>Model candidates</th><th>Odds source</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">A model candidate is a gap between the model and the imported line. It is not a bet. The Edge screener shows the bet decision.</p></section>${renderFootballPlayerProps()}${renderFootballBacktest()}`;
}

// Never rejects, so one failed part cannot hide the others.
async function footballJson(url, options){
  try {
    const response = await fetch(url, options);
    const body = await response.json();
    return response.ok ? {body, error: null} : {body: null, error: body.error || `request failed (${response.status})`};
  } catch (error) {
    return {body: null, error: error.message};
  }
}

async function loadFootballPredictions({force = false} = {}){
  if (state.footballPredictions.loading && !force) return;
  if (force) state.footballPredictionsAbortController?.abort();
  if (force) state.footballEvaluationAbortController?.abort();
  state.footballPredictionsRequestToken++;
  const token = state.footballPredictionsRequestToken;
  state.footballPredictionsAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.footballPredictions = {data: null, loading: true, error: null};
  state.footballPlayerProps = {data: null, loading: true, error: null};
  state.footballEvaluation = {data: null, loading: true, error: null};
  renderFootballPredictions();
  try {
    const dataset = FOOTBALL.datasets.find(item => String(item.id) === String(FOOTBALL.datasetId)) || FOOTBALL.datasets[0];
    if (!dataset) throw new Error('No football competition dataset is available');
    const params = new URLSearchParams({competition: dataset.competition, season: dataset.season, limit: '200'});
    const evaluationParams = new URLSearchParams({competition: dataset.competition, season: dataset.season, status: 'settled'});
    const marketParams = new URLSearchParams({competition: dataset.competition, season: dataset.season});
    const propParams = new URLSearchParams({competition: dataset.competition, season: dataset.season, limit: '60'});
    state.footballEvaluationAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
    const evaluationOptions = {signal: state.footballEvaluationAbortController?.signal};
    const {body, error} = await footballJson(`/api/football/predictions?${params.toString()}`, {signal: state.footballPredictionsAbortController?.signal});
    if (token !== state.footballPredictionsRequestToken) return;
    if (error) throw new Error(error);
    state.footballPredictions = {data: body, loading: false, error: null};
    renderFootballPredictions();
    // The server handles one request at a time, so the slower parts wait until the forecasts are on screen.
    void Promise.all([
      footballJson(`/api/football/predictions/evaluation?${evaluationParams.toString()}`, evaluationOptions),
      footballJson(`/api/football/market-evaluation?${marketParams.toString()}`, evaluationOptions),
    ]).then(([evaluation, market]) => {
      if (token !== state.footballPredictionsRequestToken) return;
      state.footballEvaluation = {
        data: {prediction: evaluation.body, marketFamilies: market.body?.families || {}, modelSelected: market.body?.modelSelected || null},
        loading: false,
        error: evaluation.error || market.error,
      };
      renderFootballPredictions();
    });
    void footballJson(`/api/football/player-props?${propParams.toString()}`, evaluationOptions).then(props => {
      if (token !== state.footballPredictionsRequestToken) return;
      state.footballPlayerProps = {data: props.body, loading: false, error: props.error};
      renderFootballPredictions();
    });
  } catch (error) {
    if (token !== state.footballPredictionsRequestToken) return;
    state.footballPredictions = {data: null, loading: false, error: error.message};
    state.footballPlayerProps = {data: null, loading: false, error: error.message};
    state.footballEvaluation = {data: null, loading: false, error: error.message};
    renderFootballPredictions();
  }
}
