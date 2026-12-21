function resolvePredictionTeams(prediction){
  if (prediction.fixture?.homeTeamName && prediction.fixture?.awayTeamName) {
    return {homeTeam: prediction.fixture.homeTeamName, awayTeam: prediction.fixture.awayTeamName};
  }
  if (prediction.home?.name && prediction.away?.name) {
    return {homeTeam: prediction.home.name, awayTeam: prediction.away.name};
  }
  const homeAway = prediction.featureSnapshot?.opportunity?.homeAway;
  if (homeAway === 'away') {
    return {homeTeam: prediction.opponent?.name || null, awayTeam: prediction.team?.name || null};
  }
  return {homeTeam: prediction.team?.name || null, awayTeam: prediction.opponent?.name || null};
}

// Plain wording for the reason codes that server/pick-gate.js and server/ticket-plan.js return.
function pickReasonLabel(reason){
  return {
    'market-not-proven': 'this market has not beaten the bookmaker yet',
    'no-fair-price': 'only one side of the price is available',
    'competition-not-covered': 'the evidence covers league matches only',
    'price-not-verified': 'this price does not match a saved one',
    'whole-number-line': 'a whole-number line can push',
    'no-value-after-market-check': 'no value at this price',
    'stale-market': 'the price is out of date',
    'missing-price': 'no price',
    'missing-model-probability': 'no model probability',
    'missing-game': 'no game attached',
    'probability-below-floor': 'model probability is too low',
    'edge-below-floor': 'model gap is too small',
    'expected-value-below-floor': 'no expected value',
    'duplicate-id': 'duplicate selection',
    'robustness-pass': 'the pick is too fragile',
    'robustness-recheck': 'the model and bookmaker disagree too much',
  }[reason] || String(reason || 'not checked').replace(/-/g, ' ');
}

function footballTicketPlanLegs(){
  const rows = state.footballPredictions?.data?.predictions || [];
  return rows.flatMap(item => {
    const forecast = item.forecast || {};
    const oddsMeta = forecast.marketOdds || {};
    const homeTeam = item.fixture?.homeTeamName || forecast.fixture?.homeTeamName || null;
    const awayTeam = item.fixture?.awayTeamName || forecast.fixture?.awayTeamName || null;
    return (forecast.recommendations || []).filter(rec => rec.recommended).map((rec, index) => {
      const marketInfo = oddsMeta.markets?.[rec.market] || {};
      const provider = marketInfo.bookmaker || oddsMeta.bookmaker || marketInfo.source || oddsMeta.source || 'sportybet';
      const isTotal = rec.market === 'total25';
      const selectionLabel = rec.selection === 'over' ? 'Over' : rec.selection === 'under' ? 'Under'
        : rec.selection === 'home' ? 'Home' : rec.selection === 'away' ? 'Away' : 'Draw';
      return {
        id: `${item.id || item.matchId}:${rec.market}:${rec.selection}:${index}`,
        sport: 'football',
        competitionKind: item.competitionKind || null,
        gameId: item.matchId || forecast.fixture?.id || null,
        playerId: null,
        playerName: `${homeTeam || 'Home'} v ${awayTeam || 'Away'}`,
        market: rec.market,
        side: rec.selection,
        selection: rec.selection,
        line: isTotal ? 2.5 : null,
        odds: rec.odds,
        modelProbability: rec.probability,
        // Equal values mean the other prices were missing, so the margin is still included.
        marketProbability: rec.impliedProbability < rec.rawImpliedProbability ? rec.impliedProbability : null,
        edge: rec.edge,
        expectedValue: rec.expectedValue ?? (rec.odds && rec.probability ? Number((rec.probability * rec.odds - 1).toFixed(4)) : null),
        stale: Boolean(oddsMeta.stale),
        provider,
        eventId: oddsMeta.sourceEventId || null,
        homeTeam,
        awayTeam,
        fixture: `${homeTeam || 'Home'} v ${awayTeam || 'Away'}`,
        marketLabel: isTotal ? 'Over/Under' : '1X2',
        selectionLabel,
        capturedAt: marketInfo.capturedAt || oddsMeta.capturedAt || item.cutoffAt || null,
        group: 'football',
      };
    });
  });
}

function footballPropTicketLegs(){
  const rows = state.footballPlayerProps?.data?.recommendations || [];
  return rows.map((prop, index) => ({
    id: `fbp:${prop.matchId}:${prop.playerId}:${prop.market}:${prop.threshold}:${index}`,
    sport: 'football',
    gameId: prop.matchId,
    playerId: prop.playerId,
    playerName: prop.playerName,
    market: prop.market,
    side: prop.side || 'over',
    selection: `${prop.threshold}+`,
    line: prop.threshold,
    odds: prop.odds,
    modelProbability: prop.modelProbability,
    edge: prop.edge,
    expectedValue: prop.expectedValue,
    stale: false,
    provider: prop.bookmaker || 'sportybet',
    homeTeam: prop.homeTeamName,
    awayTeam: prop.awayTeamName,
    fixture: `${prop.homeTeamName || 'Home'} v ${prop.awayTeamName || 'Away'}`,
    marketLabel: `${prop.playerName} ${marketDisplayLabel(prop.market)}`,
    selectionLabel: `${prop.threshold}+`,
    capturedAt: prop.capturedAt || null,
    group: 'football',
  }));
}

function predictionTicketPlanLegs(){
  const rows = state.predictions.data?.predictions || [];
  const nbaLegs = rows.flatMap(prediction => (prediction.featureSnapshot?.recommendedMarkets || []).map((leg, index) => {
    const comparison = prediction.featureSnapshot?.markets?.[leg.market] || {};
    const priced = [comparison, ...(comparison.alternatives || [])]
      .find(option => option.line === leg.line && option[leg.side]?.odds === leg.odds) || comparison;
    const quote = priced[leg.side] || {};
    const twoSided = priced.over?.odds > 1 && priced.under?.odds > 1 && quote.odds === leg.odds;
    const {homeTeam, awayTeam} = resolvePredictionTeams(prediction);
    const labelPrefix = prediction.playerName ? `${prediction.playerName} ` : '';
    return {
      ...leg,
      id: `${prediction.id}:${leg.market || 'market'}:${leg.side || 'side'}:${leg.line ?? index}`,
      sport: 'basketball',
      marketProbability: twoSided ? quote.impliedProbability : null,
      gameId: prediction.gameId,
      playerId: prediction.playerId,
      playerName: prediction.playerName,
      teamId: prediction.team?.id || null,
      teamName: prediction.team?.name || null,
      provider: leg.provider || comparison.provider || quote.provider || 'stake',
      eventId: leg.eventId || comparison.sourceEventId || quote.sourceEventId || prediction.gameId || null,
      sourceUrl: leg.sourceUrl || comparison.sourceUrl || quote.sourceUrl || null,
      homeTeam,
      awayTeam,
      fixture: `${homeTeam || 'Home'} v ${awayTeam || 'Away'}`,
      marketLabel: leg.marketLabel || `${labelPrefix}${marketDisplayLabel(leg.market)}`,
      selectionLabel: leg.selectionLabel || (leg.side === 'over' ? 'Over' : leg.side === 'under' ? 'Under' : leg.side),
      capturedAt: leg.capturedAt || comparison.capturedAt || null,
      group: 'basketball',
    };
  }));
  return [...footballTicketPlanLegs(), ...footballPropTicketLegs(), ...nbaLegs]
    .sort((a, b) => Number(b.edge || 0) - Number(a.edge || 0))
    .slice(0, 100);
}

function marketDisplayLabel(market){
  const labels = {
    points:'Points', rebounds:'Rebounds', assists:'Assists', threes:'Three Made',
    steals:'Steals', blocks:'Blocks', turnovers:'Turnovers', personalFouls:'Personal Fouls',
    pointsRebounds:'Points + Rebounds', pra:'Points + Rebounds + Assists',
    assistsRebounds:'Assists + Rebounds', stealsBlocks:'Steals + Blocks', firstQuarterPoints:'First Quarter Points',
  };
  return labels[market] || String(market || 'Market').replace(/[_.]+/g, ' ').replace(/\b\w/g, value => value.toUpperCase());
}

function legQuarterKellyUnits(leg){
  const p = Number(leg?.betProbability);
  const o = Number(leg?.odds);
  if (!Number.isFinite(p) || !Number.isFinite(o) || o <= 1 || p <= 0 || p >= 1) return null;
  const b = o - 1;
  const f = Math.min(0.05, Math.max(0, 0.25 * ((b * p - (1 - p)) / b)));
  return Number((f * 100).toFixed(2));
}

function renderPredictionTicketPlan(){
  const data = state.predictionTicketPlan;
  if (data.loading) return '<section class="card prediction-ticket-plan"><h3>Ticket planner</h3><p class="note">Checking fresh, bounded ticket candidates…</p></section>';
  if (data.error) return `<section class="card prediction-ticket-plan"><h3>Ticket planner</h3><p class="note">Could not build the research ticket plan. ${esc(data.error)} <button class="btn btn-quiet" type="button" data-ticket-plan-refresh>Retry</button></p></section>`;
  if (!data.data) return '<section class="card prediction-ticket-plan"><h3>Ticket planner</h3><p class="note">No fresh model candidates are available for ticket planning.</p></section>';
  if (data.data.empty) return '<section class="card prediction-ticket-plan"><h3>Ticket planner</h3><p class="note">No bet. There are no model candidates to check right now.</p></section>';
  const plan = data.data.plan || {};
  const rejected = plan.rejected || [];
  if (!plan.eligible?.length) {
    const reasons = Object.entries(Object.groupBy(rejected, leg => leg.reasons?.[0]))
      .sort((a, b) => b[1].length - a[1].length)
      .map(([reason, group]) => `<li>${fmtInt(group.length)}: ${esc(pickReasonLabel(reason))}</li>`).join('');
    return `<section class="card prediction-ticket-plan"><div class="cardhead"><h3>Ticket planner</h3><button class="btn btn-quiet" type="button" data-ticket-plan-refresh>Refresh plan</button></div><p><strong>No bet.</strong> ${fmtInt(rejected.length)} model candidate${rejected.length === 1 ? '' : 's'} checked and none approved, so there are no singles or combinations.</p><ul class="prediction-ticket-candidates">${reasons}</ul></section>`;
  }
  const sameGame = plan.sameGameMultis || [];
  const singles = plan.singles || [];
  const shortCombos = plan.shortCombos || {};
  const candidates = (plan.eligible || []).slice(0, 6).map(leg => {
    const units = legQuarterKellyUnits(leg);
    const unitTag = units == null ? '' : `, 0.25K ${units}u`;
    return `<li>${esc(leg.playerName || leg.playerId || 'Player')} ${esc(leg.market || '')} ${esc(leg.side || '')} ${leg.line ?? 'n/a'} <span class="dataset-meta">EV ${predictionPercent(leg.betExpectedValue)}${esc(unitTag)}</span></li>`;
  }).join('') || '<li>No eligible legs.</li>';
  const sgmItems = sameGame.map(group => {
    const sim = group.simulation;
    const simMeta = sim ? `joint ${predictionPercent(sim.jointProbability)}, fair ${predictionNumber(sim.fairOdds)}, ${esc(sim.correlationSource || 'copula')}` : 'unsimulated';
    return `<li>${esc(group.legs?.[0]?.fixture || group.gameId)}: ${fmtInt((group.legs || []).length)} legs (${simMeta})</li>`;
  }).join('');
  const sgmSummary = sameGame.length ? `<details open><summary>Same-game multi simulations (${fmtInt(sameGame.length)})</summary><ul>${sgmItems}</ul></details>` : '';
  return `<section class="card prediction-ticket-plan"><div class="cardhead"><h3>Ticket planner</h3><button class="btn btn-quiet" type="button" data-ticket-plan-refresh>Refresh plan</button></div><p class="note">Only legs from markets that have beaten the bookmaker appear here. Singles come first; combinations are capped at ${fmtInt(plan.risk?.maxComboLegs || plan.limits?.maxLegs || 3)} legs. No stale or negative-EV prices.</p><div class="tiles"><div class="tile"><div class="l">Eligible legs</div><div class="v">${fmtInt(plan.eligible?.length || 0)}</div></div><div class="tile"><div class="l">Singles</div><div class="v">${fmtInt(singles.length)}</div></div><div class="tile"><div class="l">2-leg combo</div><div class="v">${fmtInt(shortCombos.twoLeg?.legs?.length || 0)}</div></div><div class="tile"><div class="l">3-leg combo</div><div class="v">${fmtInt(shortCombos.threeLeg?.legs?.length || 0)}</div></div><div class="tile"><div class="l">Rejected</div><div class="v">${fmtInt(rejected.length)}</div></div><div class="tile"><div class="l">Same-game groups</div><div class="v">${fmtInt(sameGame.length)}</div></div></div><ul class="prediction-ticket-candidates">${candidates}</ul>${sgmSummary}<p class="note">Flat-stake and quarter-Kelly research output only. Review each current line before making any decision.</p></section>`;
}

async function loadPredictionTicketPlan({force = false} = {}){
  if (state.predictionTicketPlan.loading && !force) return;
  const legs = predictionTicketPlanLegs();
  if (!legs.length) {
    state.predictionTicketPlan = {data:{empty:true}, loading:false, error:null};
    state.predictionTicketExport = {data:{empty:true}, loading:false, error:null};
    renderPredictionEvaluation();
    return;
  }
  if (force) state.predictionTicketPlanAbortController?.abort();
  state.predictionTicketPlanRequestToken++;
  const token = state.predictionTicketPlanRequestToken;
  state.predictionTicketPlanAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictionTicketPlan = {data:null, loading:true, error:null};
  renderPredictionEvaluation();
  try {
    const response = await fetch('/api/ticket-plan', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({legs}),
      signal: state.predictionTicketPlanAbortController?.signal,
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionTicketPlanRequestToken) return;
    state.predictionTicketPlan = {data: body, loading:false, error:null};
    renderPredictionEvaluation();
    void loadPredictionTicketExport({force:true});
  } catch (error) {
    if (token !== state.predictionTicketPlanRequestToken || error.name === 'AbortError') return;
    state.predictionTicketPlan = {data:null, loading:false, error:error.message};
    renderPredictionEvaluation();
  }
}

function predictionTicketExportLegs(){
  return state.predictionTicketPlan.data?.plan?.eligible || [];
}

function ticketCopyText(leg){
  const line = leg.line === null || leg.line === undefined ? '' : ` ${leg.line}`;
  return `${leg.fixture}: ${leg.marketLabel} ${leg.selectionLabel}${line} @ ${leg.odds ?? 'n/a'}`;
}

function renderPredictionTicketExport(){
  const data = state.predictionTicketExport;
  if (data.loading) return '<section class="card prediction-ticket-export"><h3>SportyBet ticket</h3><p class="note">Preparing direct event links and exact market instructions...</p></section>';
  if (data.error) return `<section class="card prediction-ticket-export"><h3>SportyBet ticket</h3><p class="note">Could not prepare the SportyBet checklist. ${esc(data.error)}</p><button class="btn btn-quiet" type="button" data-ticket-export-refresh>Retry</button></section>`;
  if (!data.data || data.data.empty) return '<section class="card prediction-ticket-export"><h3>SportyBet ticket</h3><p class="note">Refresh the ticket planner to prepare a SportyBet checklist.</p></section>';
  const exported = data.data.export || data.data;
  if (data.data.researchOnly !== true && exported.researchOnly !== true) return '<section class="card prediction-ticket-export"><h3>SportyBet ticket</h3><p class="note">The checklist response was not marked research-only, so it was not rendered.</p></section>';
  const groups = (exported.groups || []).map(group => `<div class="prediction-ticket-group"><h4>${esc(group.name)}</h4><ul>${(group.legs || []).map(leg => `<li><a href="${esc(leg.eventUrl)}" target="_blank" rel="noreferrer">${esc(leg.fixture)}</a><span>${esc(leg.marketLabel)} ${esc(leg.selectionLabel)}${leg.line == null ? '' : ` ${esc(leg.line)}`} @ ${predictionNumber(leg.odds)}</span><button class="btn btn-quiet" type="button" data-ticket-copy="${esc(ticketCopyText(leg))}">Copy</button></li>`).join('')}</ul></div>`).join('') || '<p class="note">No safe SportyBet legs are available.</p>';
  const rejected = (exported.rejected || []).map(leg => `<li>${esc(leg.id)}: ${esc((leg.reasons || []).join(', '))}</li>`).join('') || '<li>None</li>';
  return `<section class="card prediction-ticket-export"><div class="cardhead"><div><h3>SportyBet ticket</h3><p class="note">Direct event links and exact market instructions. Manchester United legs are removed before export.</p></div><button class="btn btn-quiet" type="button" data-ticket-export-refresh>Refresh checklist</button></div><div class="prediction-ticket-export-groups">${groups}</div><details><summary>Rejected legs (${fmtInt((exported.rejected || []).length)})</summary><ul>${rejected}</ul></details><p class="note">Analysis only. Verify the current line before using Book Bet. No stake placed.</p></section>`;
}

async function loadPredictionTicketExport({force = false} = {}){
  if (state.predictionTicketExport.loading && !force) return;
  const legs = predictionTicketExportLegs();
  if (!legs.length) {
    state.predictionTicketExport = {data:{empty:true}, loading:false, error:null};
    renderPredictionEvaluation();
    return;
  }
  if (force) state.predictionTicketExportAbortController?.abort();
  state.predictionTicketExportRequestToken++;
  const token = state.predictionTicketExportRequestToken;
  state.predictionTicketExportAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  state.predictionTicketExport = {data:null, loading:true, error:null};
  renderPredictionEvaluation();
  try {
    const response = await fetch('/api/ticket-export', {
      method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({provider: 'auto', legs}),
      signal: state.predictionTicketExportAbortController?.signal,
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (token !== state.predictionTicketExportRequestToken) return;
    state.predictionTicketExport = {data: body, loading:false, error:null};
    renderPredictionEvaluation();
  } catch (error) {
    if (token !== state.predictionTicketExportRequestToken || error.name === 'AbortError') return;
    state.predictionTicketExport = {data:null, loading:false, error:error.message};
    renderPredictionEvaluation();
  }
}
