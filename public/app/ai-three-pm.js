/* ---- AI Insights Over 3PM Specialist (Odds-Free): loaders and run action. The screen is the shared specialist workspace. ---- */

function renderThreePmSection(){
  return renderSpecialistWorkspace('three-pm');
}

async function loadAiThreePm({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const prev = state.aiThreePm || {};
  if (prev.loading && prev.season === season && !force) return;
  if (force || prev.season !== season) {
    state.aiThreePmAbortController?.abort();
    if (prev.season !== season) state.aiThreePmEval = null;
  }
  const controller = new AbortController();
  state.aiThreePmAbortController = controller;
  state.aiThreePm = {...prev, season, loading: true, error: null};
  renderAiInsights();
  try {
    if (typeof loadPlayerPhotos === 'function' && typeof PLAYER_PHOTOS === 'object' && !Object.keys(PLAYER_PHOTOS).length) {
      void loadPlayerPhotos();
    }
    const response = await fetch(`/api/agents/three-pm?sport=basketball&season=${encodeURIComponent(season)}`, {signal: controller.signal});
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (state.sport !== 'basketball' || state.aiThreePmAbortController !== controller) return;
    state.aiThreePm = {season, data: body, loading: false, running: false, error: null};
    fetch(`/api/agents/three-pm/eval?sport=basketball&season=${encodeURIComponent(season)}`, {signal: controller.signal})
      .then(r => (r.ok ? r.json() : null))
      .then(evalBody => {
        if (evalBody && state.sport === 'basketball' && state.aiThreePmAbortController === controller && evalBody.season === season) {
          state.aiThreePmEval = evalBody;
          renderAiInsights();
        }
      })
      .catch(() => {});
  } catch (error) {
    if (error.name === 'AbortError' || state.sport !== 'basketball') return;
    state.aiThreePm = {...(state.aiThreePm || {}), season, loading: false, running: false, error: error.message};
  }
  renderAiInsights();
}

async function runAiThreePm(){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  state.aiThreePm = {...(state.aiThreePm || {}), season, running: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch('/api/agents/three-pm', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({sport: 'basketball', season, horizonHours: 24}),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (state.sport !== 'basketball') return;
    state.aiThreePm = {season, data: body, loading: false, running: false, error: null};
  } catch (error) {
    if (state.sport !== 'basketball') return;
    state.aiThreePm = {...(state.aiThreePm || {}), season, running: false, error: error.message};
  }
  renderAiInsights();
}

function handleAiThreePmAction(d){
  if (d.insightsThreePmRun !== undefined) {
    void runAiThreePm();
    return true;
  }
  return false;
}
