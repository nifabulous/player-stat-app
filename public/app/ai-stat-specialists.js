/* ---- Points, Rebounds, Assists, Steals, Blocks and Turnovers specialists: one loader and run action for all six.
   What differs between them is in specialist-model.js. The screen is the shared specialist workspace. ---- */

const STAT_REQUESTS = {};
const STAT_REQUEST_EMPTY = Object.freeze({data: null, season: null, loading: false, running: false, error: null});

const isStatSpecialist = id => typeof PSLSpecialistModel === 'object' && Object.hasOwn(PSLSpecialistModel.AGENTS, id || '') && PSLSpecialistModel.AGENTS[id].kind === 'stat';
const statRequest = stat => STAT_REQUESTS[stat] || STAT_REQUEST_EMPTY;
const statSeason = () => (typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27');

async function requestStatReport(stat, {run = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = statSeason();
  const previous = statRequest(stat);
  // The last report stays on screen while a new one loads, unless it belongs to another season.
  const request = STAT_REQUESTS[stat] = {data: previous.season === season ? previous.data : null, season, loading: !run, running: run, error: null};
  renderAiInsights();
  let settled;
  try {
    const response = run
      ? await fetch('/api/agents/basketball-specialists', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({sport: 'basketball', stat, season, horizonHours: 24})})
      : await fetch(`/api/agents/basketball-specialists?sport=basketball&stat=${stat}&season=${encodeURIComponent(season)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    settled = {data: PSLSpecialistModel.normalizeReport(stat, body), error: null};
  } catch (error) {
    settled = {data: request.data, error: error.message};
  }
  if (STAT_REQUESTS[stat] !== request) return; // A newer request for this stat owns the screen.
  STAT_REQUESTS[stat] = {...settled, season, loading: false, running: false};
  renderAiInsights();
}

const statBusy = stat => (statRequest(stat).loading || statRequest(stat).running) && statRequest(stat).season === statSeason();

async function loadStatSpecialist(stat){
  if (statBusy(stat)) return;
  if (typeof loadPlayerPhotos === 'function' && typeof PLAYER_PHOTOS === 'object' && !Object.keys(PLAYER_PHOTOS).length) void loadPlayerPhotos();
  await requestStatReport(stat);
}

// A deep link has no click to start the load, and a page redraw must not start a second one.
async function ensureStatSpecialist(stat){
  const request = statRequest(stat);
  if (request.season !== statSeason() || (!request.data && !request.error)) await loadStatSpecialist(stat);
}

async function runStatSpecialist(stat){
  if (!statRequest(stat).running) await requestStatReport(stat, {run: true});
}

function handleStatSpecialistAction(d){
  if (!isStatSpecialist(d.insightsStatRun)) return false;
  void runStatSpecialist(d.insightsStatRun);
  return true;
}
