"use strict";
const INTERACTIONS = window.PSLInteractions;
const MOTION = window.PSLMotion;
const safeRate = window.PlayerViews?.safeRate || ((numerator, denominator, multiplier = 1) => Number.isFinite(numerator) && Number.isFinite(denominator) && denominator > 0 ? numerator / denominator * multiplier : null);
const safeDifference = window.PlayerViews?.safeDifference || ((left, right) => Number.isFinite(left) && Number.isFinite(right) ? left - right : null);
const percentOf = window.PlayerViews?.percentOf || ((made, attempts) => { const rate = safeRate(made, attempts, 100); return rate === null ? null : Math.round(rate * 10) / 10; });

/* ==== DATA (pure) ==== */

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtInt = v => Math.round(v).toLocaleString('en-GB');
const fmt1 = v => v.toFixed(1);
const fmt2 = v => v.toFixed(2);
const fmtPct = v => v.toFixed(1) + '%';
const fmtSigned = v => (v > 0 ? '+' : '') + v.toFixed(1);
function ordinalSuffix(value){
  const n = Math.abs(Math.round(Number(value)));
  if (n % 100 >= 11 && n % 100 <= 13) return 'th';
  return ({1:'st', 2:'nd', 3:'rd'})[n % 10] || 'th';
}
// Missing values (null, or NaN from a division by zero) print as a dash.
const nullable = f => v => (Number.isFinite(v) ? f(v) : 'n/a');

const SEASONS = ['20/21','21/22','22/23','23/24','24/25','25/26'];
const FB_POS = ['GK','DF','MF','FW'];
const BB_POS = ['PG','SG','SF','PF','C'];
const ROLE_NAME = {GK:'Goalkeeper', DF:'Defender', MF:'Midfielder', FW:'Forward',
  PG:'Point guard', SG:'Shooting guard', SF:'Small forward', PF:'Power forward', C:'Centre', UN:'No position listed'};
const SPORT_NAME = {football:'Football', basketball:'Basketball'};
// Prefer a provider's authoritative PTS total when available. Older/sample
// datasets do not carry it, so keep the count-based fallback.
const pts = p => Number.isFinite(p.points) ? p.points : 2 * p.fgm + p.tpm + p.ftm;

// Football percentages and xG / xA come from the raw counts. A missing count gives a missing value, never a wrong one.
function finishFB(v){
  v.pc = percentOf(v.pcomp, v.pa);
  v.aw = percentOf(v.awon, v.awatt);
  v.svp = percentOf(v.sv, v.sotf);
  v.xg = v.xgT == null ? null : v.xgT / 10;
  v.xa = v.xaT == null ? null : v.xaT / 10;
  return v;
}

/* ---- Player metrics ---- */

const FBR = {ALL:['FW','MF','DF','GK'], OUT:['FW','MF','DF'], GK:['GK']};
const BBR = [...BB_POS, 'UN'];
const fbm = (key, label, col, roles, tier, get, fmt, hi = true) => ({key, label, col, roles, tier, get, fmt: nullable(fmt), hi});
const bbm = (key, label, col, tier, get, fmt, hi = true) => ({key, label, col, roles: BBR, tier, get, fmt: nullable(fmt), hi});

const METRICS = {
  football: [
    fbm('min',  'Minutes', 'Min', FBR.ALL, 'core', p => p.min, fmtInt),
    fbm('apps', 'Matches', 'Matches', FBR.ALL, 'core', p => p.apps, fmtInt),
    fbm('g',    'Goals', 'Goals', FBR.OUT, 'core', p => p.g, fmtInt),
    fbm('a',    'Assists', 'Assists', FBR.OUT, 'core', p => p.a, fmtInt),
    fbm('sh',   'Shots', 'Shots', FBR.OUT, 'core', p => p.sh, fmtInt),
    fbm('sot',  'Shots on target', 'SOT', FBR.OUT, 'core', p => p.sot, fmtInt),
    fbm('sob',  'Shots from outside the box', 'Outside box', FBR.OUT, 'core', p => p.sob, fmtInt),
    fbm('kp',   'Key passes', 'Key passes', FBR.OUT, 'core', p => p.kp, fmtInt),
    fbm('pa',   'Passes attempted', 'Passes', FBR.ALL, 'core', p => p.pa, fmtInt),
    fbm('pc',   'Pass completion', 'Pass %', FBR.ALL, 'core', p => p.pc, fmtPct),
    fbm('tk',   'Tackles', 'Tackles', FBR.OUT, 'core', p => p.tk, fmtInt),
    fbm('ic',   'Interceptions', 'Intercept.', FBR.OUT, 'core', p => p.ic, fmtInt),
    fbm('aw',   'Aerial duels won', 'Aerial %', FBR.OUT, 'core', p => p.aw, fmtPct),
    fbm('fo',   'Fouls committed', 'Fouls', FBR.ALL, 'core', p => p.fo, fmtInt, false),
    fbm('off',  'Offsides', 'Offsides', FBR.OUT, 'core', p => p.off, fmtInt),
    fbm('yc',   'Yellow cards', 'Yellow', FBR.ALL, 'core', p => p.yc, fmtInt, false),
    fbm('rc',   'Red cards', 'Red', FBR.ALL, 'core', p => p.rc, fmtInt, false),
    fbm('sv',   'Saves', 'Saves', FBR.GK, 'core', p => p.sv, fmtInt),
    fbm('svp',  'Save %', 'Save %', FBR.GK, 'core', p => p.svp, fmtPct),
    fbm('ga90', 'Goals + assists per 90', 'G+A/90', FBR.OUT, 'adv', p => safeRate(p.g + p.a, p.min, 90), fmt2),
    fbm('xg90', 'Expected goals (xG) per 90', 'xG/90', FBR.OUT, 'adv', p => safeRate(p.xg, p.min, 90), fmt2),
    fbm('xa90', 'Expected assists (xA) per 90', 'xA/90', FBR.OUT, 'adv', p => safeRate(p.xa, p.min, 90), fmt2),
    fbm('sh90', 'Shots per 90', 'Shots/90', FBR.OUT, 'adv', p => safeRate(p.sh, p.min, 90), fmt1),
    fbm('sot90','Shots on target per 90', 'SOT/90', FBR.OUT, 'adv', p => safeRate(p.sot, p.min, 90), fmt2),
    fbm('kp90', 'Key passes per 90', 'KP/90', FBR.OUT, 'adv', p => safeRate(p.kp, p.min, 90), fmt2),
    fbm('pa90', 'Passes per 90', 'Passes/90', FBR.ALL, 'adv', p => safeRate(p.pa, p.min, 90), fmt1),
    fbm('tk90', 'Tackles per 90', 'Tackles/90', FBR.OUT, 'adv', p => safeRate(p.tk, p.min, 90), fmt2),
    fbm('ic90', 'Interceptions per 90', 'Intercept./90', FBR.OUT, 'adv', p => safeRate(p.ic, p.min, 90), fmt2),
    fbm('fo90', 'Fouls per 90 (fewer is better)', 'Fouls/90', FBR.ALL, 'adv', p => safeRate(p.fo, p.min, 90), fmt2, false),
    fbm('sv90', 'Saves per 90', 'Saves/90', FBR.GK, 'adv', p => safeRate(p.sv, p.min, 90), fmt1),
    fbm('gxg',  'Goals minus xG', 'G - xG', FBR.OUT, 'adv', p => safeDifference(p.g, p.xg), fmtSigned),
  ],
  basketball: [
    bbm('mpg',  'Minutes per game', 'MPG', 'core', p => safeRate(p.min, p.gp), fmt1),
    bbm('gp',   'Games played', 'Games', 'core', p => p.gp, fmtInt),
    bbm('ppg',  'Points per game', 'PPG', 'core', p => safeRate(pts(p), p.gp), fmt1),
    bbm('rpg',  'Rebounds per game', 'RPG', 'core', p => safeRate(p.reb, p.gp), fmt1),
    bbm('apg',  'Assists per game', 'APG', 'core', p => safeRate(p.ast, p.gp), fmt1),
    bbm('tpmg', '3-pointers made per game', '3PM/G', 'core', p => safeRate(p.tpm, p.gp), fmt1),
    bbm('fgp',  'Field goal %', 'FG %', 'core', p => safeRate(p.fgm, p.fga, 100), fmtPct),
    bbm('tpp',  '3-point %', '3P %', 'core', p => safeRate(p.tpm, p.tpa, 100), fmtPct),
    bbm('ftp',  'Free throw %', 'FT %', 'core', p => safeRate(p.ftm, p.fta, 100), fmtPct),
    bbm('spg',  'Steals per game', 'SPG', 'core', p => safeRate(p.stl, p.gp), fmt1),
    bbm('bpg',  'Blocks per game', 'BPG', 'core', p => safeRate(p.blk, p.gp), fmt1),
    bbm('tovg', 'Turnovers per game (fewer is better)', 'TOPG', 'core', p => safeRate(p.tov, p.gp), fmt1, false),
    bbm('pfpg', 'Personal fouls per game', 'PF/G', 'core', p => safeRate(p.pf, p.gp), fmt1, false),
    bbm('q1ppg','First-quarter points per game', 'Q1 PPG', 'core', p => safeRate(p.q1pts, p.gp), fmt1),
    bbm('prpg', 'Points + rebounds per game', 'P+R/G', 'core', p => safeRate(pts(p) + p.reb, p.gp), fmt1),
    bbm('prapg','Points + rebounds + assists per game', 'P+R+A/G', 'core', p => safeRate(pts(p) + p.reb + p.ast, p.gp), fmt1),
    bbm('arpg', 'Assists + rebounds per game', 'A+R/G', 'core', p => safeRate(p.ast + p.reb, p.gp), fmt1),
    bbm('sbpg', 'Steals + blocks per game', 'S+B/G', 'core', p => safeRate(p.stl + p.blk, p.gp), fmt1),
    bbm('ts',   'True shooting %', 'TS %', 'adv', p => safeRate(pts(p), 2 * (p.fga + 0.44 * p.fta), 100), fmtPct),
    bbm('efg',  'Effective field goal %', 'eFG %', 'adv', p => safeRate(p.fgm + 0.5 * p.tpm, p.fga, 100), fmtPct),
    bbm('pts36','Points per 36 minutes', 'Pts/36', 'adv', p => safeRate(pts(p), p.min, 36), fmt1),
    bbm('reb36','Rebounds per 36 minutes', 'Reb/36', 'adv', p => safeRate(p.reb, p.min, 36), fmt1),
    bbm('ast36','Assists per 36 minutes', 'Ast/36', 'adv', p => safeRate(p.ast, p.min, 36), fmt1),
    bbm('sb36', 'Steals + blocks per 36 minutes', 'Stl+Blk/36', 'adv', p => safeRate(p.stl + p.blk, p.min, 36), fmt1),
    bbm('tov36','Turnovers per 36 minutes (fewer is better)', 'TO/36', 'adv', p => safeRate(p.tov, p.min, 36), fmt1, false),
  ],
};

const MK = {};
for (const s of ['football','basketball']) MK[s] = Object.fromEntries(METRICS[s].map(m => [m.key, m]));

// Explore stat groups: core columns always, advanced columns when the toggle is on.
const GROUPS = {
  football: [
    {id:'overview',   label:'Overview',     cols:['min','apps','g','a','sh','sot','pa','pc'], adv:['ga90','xg90','sh90']},
    {id:'attack',     label:'Attack',       cols:['g','a','sh','sot','sob','off'],           adv:['xg90','xa90','sot90','gxg']},
    {id:'passing',    label:'Passing',      cols:['pa','pc','kp','a'],                      adv:['pa90','kp90']},
    {id:'defence',    label:'Defence',      cols:['tk','ic','aw','fo'],                     adv:['tk90','ic90']},
    {id:'discipline', label:'Discipline',   cols:['fo','off','yc','rc'],                    adv:['fo90']},
    {id:'gk',         label:'Goalkeeping',  cols:['sv','svp','pa','pc'],                    adv:['sv90']},
  ],
  basketball: [
    {id:'overview', label:'Overview',           cols:['mpg','gp','ppg','rpg','apg','tpmg','fgp','prapg'], adv:['ts','pts36']},
    {id:'scoring',  label:'Scoring',            cols:['ppg','fgp','tpmg','tpp','ftp','q1ppg'],       adv:['ts','efg']},
    {id:'boards',   label:'Boards and assists', cols:['rpg','apg','prpg','prapg','arpg','tovg'],     adv:['reb36','ast36','tov36']},
    {id:'defence',  label:'Defence',            cols:['spg','bpg','sbpg','tovg','pfpg'],              adv:['sb36']},
  ],
};

// Radar axes. Each axis is a percentile, so different units share one scale.
const RADAR = {
  football: {
    FW: [['xg90','xG/90'],['sot90','SOT/90'],['xa90','xA/90'],['pc','Passing %'],['tk90','Tackles/90'],['aw','Aerial']],
    MF: [['ga90','G+A/90'],['kp90','Key passes/90'],['pa90','Passes/90'],['pc','Passing %'],['tk90','Tackles/90'],['ic90','Intercept./90']],
    DF: [['tk90','Tackles/90'],['ic90','Intercept./90'],['aw','Aerial'],['pa90','Passes/90'],['pc','Passing %'],['fo90','Discipline']],
    GK: [['sv90','Saves/90'],['svp','Save %'],['pa90','Passes/90'],['pc','Passing %'],['fo90','Discipline'],['yc','Cards']],
    mixed: [['min','Minutes'],['pa90','Passes/90'],['pc','Passing %'],['fo90','Discipline'],['yc','Cards']],
  },
  basketball: [['pts36','Scoring'],['reb36','Rebounding'],['ast36','Playmaking'],['sb36','Stocks'],['ts','True shooting'],['tov36','Ball security']],
};

const TILES = {
  football: {FW:['g','a','sot','sh'], MF:['g','a','kp','pa'], DF:['tk','ic','aw','pc'], GK:['sv','svp','pa','pc']},
  basketball: ['ppg','rpg','apg','tpmg'],
};
const ROSTER_COLS = {
  football: ['apps','min','g','a','sh','pa','sv'],
  basketball: ['gp','mpg','ppg','rpg','apg','tpmg'],
};
const COLORS = ['var(--s1)','var(--s2)','var(--s3)'];
const TREND_DEC = {football:2, basketball:1};
// Leaders need this many games (all opponents) to qualify. Basketball lowered from 20 to 12 so early-season leaders show.
const MIN_GAMES = {football:10, basketball:12};

// Shared heat-ramp helpers are used by Teams, History, and profiles. Keeping
// them in the eager core avoids making one lazy view depend on another.
function bandClass(band){
  return band ? ` heat-${band}` : '';
}

function heatLegend(){
  return '<span class="heat-legend"><i class="heat-low"></i>Bottom third<i class="heat-mid"></i>Middle third<i class="heat-high"></i>Top third of this column</span>';
}

function healthDate(value){
  return value ? new Date(value).toLocaleString('en-GB', {dateStyle:'medium', timeStyle:'short'}) : 'n/a';
}

/* ---- Team metrics ---- */

const TM = {
  football: Object.fromEntries([
    {key:'t_g',  label:'Goals per match', col:'Goals/M', fmt:fmt2},
    {key:'t_sh', label:'Shots per match', col:'Shots/M', fmt:fmt1},
    {key:'t_sot',label:'Shots on target per match', col:'SOT/M', fmt:fmt1},
    {key:'t_sob',label:'Shots from outside the box per match', col:'Outside/M', fmt:fmt1},
    {key:'t_off',label:'Offsides per match', col:'Offsides/M', fmt:fmt1},
    {key:'t_pa', label:'Passes per match', col:'Passes/M', fmt:fmtInt},
    {key:'t_pc', label:'Pass completion', col:'Pass %', fmt:fmtPct},
    {key:'t_tk', label:'Tackles per match', col:'Tackles/M', fmt:fmt1},
    {key:'t_ic', label:'Interceptions per match', col:'Intercept./M', fmt:fmt1},
    {key:'t_fo', label:'Fouls per match', col:'Fouls/M', fmt:fmt1},
    {key:'t_yc', label:'Yellow cards (season)', col:'Yellow', fmt:fmtInt},
    {key:'t_rc', label:'Red cards (season)', col:'Red', fmt:fmtInt},
    {key:'t_sv', label:'Goalkeeper saves per match', col:'Saves/M', fmt:fmt1},
  ].map(m => [m.key, {...m, fmt: nullable(m.fmt)}])),
  basketball: Object.fromEntries([
    {key:'t_ppg', label:'Points per game', col:'PPG', fmt:fmt1},
    {key:'t_rpg', label:'Rebounds per game', col:'RPG', fmt:fmt1},
    {key:'t_apg', label:'Assists per game', col:'APG', fmt:fmt1},
    {key:'t_tpmg',label:'3-pointers made per game', col:'3PM/G', fmt:fmt1},
    {key:'t_fgp', label:'Field goal %', col:'FG %', fmt:fmtPct},
    {key:'t_tpp', label:'3-point %', col:'3P %', fmt:fmtPct},
    {key:'t_ftp', label:'Free throw %', col:'FT %', fmt:fmtPct},
    {key:'t_spg', label:'Steals per game', col:'SPG', fmt:fmt1},
    {key:'t_bpg', label:'Blocks per game', col:'BPG', fmt:fmt1},
    {key:'t_tovg',label:'Turnovers per game (fewer is better)', col:'TOPG', fmt:fmt1, hi:false},
    {key:'t_pfpg',label:'Personal fouls per game (fewer is better)', col:'PF/G', fmt:fmt1, hi:false},
    {key:'t_q1ppg',label:'First-quarter points per game', col:'Q1 PPG', fmt:fmt1},
    {key:'t_prpg',label:'Points + rebounds per game', col:'P+R/G', fmt:fmt1},
    {key:'t_prapg',label:'Points + rebounds + assists per game', col:'P+R+A/G', fmt:fmt1},
    {key:'t_arpg',label:'Assists + rebounds per game', col:'A+R/G', fmt:fmt1},
    {key:'t_sbpg',label:'Steals + blocks per game', col:'S+B/G', fmt:fmt1},
  ].map(m => [m.key, {...m, fmt: nullable(m.fmt)}])),
};
const TGROUPS = {
  football: [
    {id:'overview',   label:'Overview',    cols:['t_g','t_sh','t_sot','t_pa','t_pc','t_yc']},
    {id:'attack',     label:'Attack',      cols:['t_g','t_sh','t_sot','t_sob','t_off']},
    {id:'passing',    label:'Passing',     cols:['t_pa','t_pc']},
    {id:'defence',    label:'Defence',     cols:['t_tk','t_ic','t_fo']},
    {id:'discipline', label:'Discipline',  cols:['t_fo','t_off','t_yc','t_rc']},
    {id:'gk',         label:'Goalkeeping', cols:['t_sv']},
  ],
  basketball: [
    {id:'overview', label:'Overview',           cols:['t_ppg','t_rpg','t_apg','t_tpmg','t_fgp','t_prapg']},
    {id:'scoring',  label:'Scoring',            cols:['t_ppg','t_fgp','t_tpmg','t_tpp','t_ftp','t_q1ppg']},
    {id:'boards',   label:'Boards and assists', cols:['t_rpg','t_apg','t_prpg','t_prapg','t_arpg','t_tovg']},
    {id:'defence',  label:'Defence',            cols:['t_spg','t_bpg','t_sbpg','t_tovg','t_pfpg']},
  ],
};
const TEAM_TILES = {
  football: ['t_g','t_sh','t_pa','t_pc'],
  basketball: ['t_ppg','t_rpg','t_apg','t_prapg'],
};

/* ---- Leaders ---- */

const LEADERS = {
  football: [
    {id:'g',   label:'Goals',              total:p => p.g},
    {id:'a',   label:'Assists',            total:p => p.a},
    {id:'sh',  label:'Shots',              total:p => p.sh},
    {id:'sot', label:'Shots on target',    total:p => p.sot},
    {id:'sob', label:'Shots outside the box', total:p => p.sob},
    {id:'pa',  label:'Passes',             total:p => p.pa},
    {id:'tk',  label:'Tackles',            total:p => p.tk},
    {id:'fo',  label:'Fouls',              total:p => p.fo},
    {id:'off', label:'Offsides',           total:p => p.off},
    {id:'yc',  label:'Yellow cards',       total:p => p.yc},
    {id:'sv',  label:'Saves',              total:p => p.sv},
  ],
  basketball: [
    {id:'pts', label:'Points',             total:p => pts(p)},
    {id:'reb', label:'Rebounds',           total:p => p.reb},
    {id:'ast', label:'Assists',            total:p => p.ast},
    {id:'tpm', label:'3-pointers made',    total:p => p.tpm},
    {id:'stl', label:'Steals',             total:p => p.stl},
    {id:'blk', label:'Blocks',             total:p => p.blk},
    {id:'tov', label:'Turnovers',          total:p => p.tov},
    {id:'pf',  label:'Personal fouls',     total:p => p.pf},
    {id:'pra', label:'P+R+A',              total:p => pts(p) + p.reb + p.ast},
    {id:'sb',  label:'Steals + blocks',    total:p => p.stl + p.blk},
  ],
};

/* ---- Players and teams from the server ---- */

let DATA = null, ALL = [], TEAMS = null, TEAM_LIST = null, TEAM_NAME = {}, SOURCE = null;
let LIVE_SOURCE = null, HISTORY = [];
const HISTORY_DATA = {football:null, basketball:null};
const HISTORY_LOADING = {football:false, basketball:false};
const HISTORY_ERROR = {football:'', basketball:''};
const HISTORY_KEY = {football:'', basketball:''};

// Match Center state lives in the shared shell so URL restoration and the
// runtime can reference it before the feature module is loaded on demand.
const FOOTBALL = {
  datasets: [], datasetsError: '', datasetId: null, query: '', matchId: null, date: 'ALL',
  cache: new Map(), errors: new Map(), pending: new Set(),
};

// Basketball has a first-class Match Center catalog as well as per-game detail.
// Keep its lightweight list state separate from the selected game so opening a
// fixture never loses the user's search/date context.
const BASKETBALL_MATCH = {
  query: '', date: 'ALL', cache: new Map(), errors: new Map(), pending: new Set(),
};

// Fetch only the lightweight Match Center catalog in the shared shell. The
// match list, details, and renderer remain lazy; this metadata keeps the
// navigation entry point honest before the feature is opened.
async function loadFootballMatchDatasets(){
  if (FOOTBALL.datasets.length || FOOTBALL.datasetsError) return;
  try {
    const response = await fetch('/api/football/match-datasets');
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    FOOTBALL.datasets = body.datasets || [];
    FOOTBALL.datasetsError = '';
  } catch (error) {
    FOOTBALL.datasets = [];
    FOOTBALL.datasetsError = error.message;
  }
  if (!FOOTBALL.datasets.some(dataset => dataset.id === FOOTBALL.datasetId)) {
    const newest = FOOTBALL.datasets.find(dataset => dataset.competition === 'Premier League')
      || FOOTBALL.datasets.slice().sort((a, b) => String(b.season).localeCompare(String(a.season)) || a.competition.localeCompare(b.competition))[0];
    FOOTBALL.datasetId = newest ? newest.id : null;
  }
  state.footballDatasetId = FOOTBALL.datasetId;
}

const seasonFor = s => SOURCE?.[s]?.season || 'Season';

// Missing values become NaN, so arithmetic on them gives NaN rather than a wrong number from null read as 0.
const nanify = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? NaN : v]));

// Metric values for any player-shaped object: the season line, or one opponent's split. Missing values are null.
const valsOf = (obj, s) => {
  const n = nanify(obj);
  return Object.fromEntries(METRICS[s].map(m => {
    const x = m.get(n);
    return [m.key, Number.isFinite(x) ? x : null];
  }));
};

// Players from the server payload. Raw counts come as sent; football percentages are derived here.
function prepareSport(raw){
  const sport = raw.sport;
  return raw.players.map(r => {
    const p = {id: r.id, sport, name: r.name, team: r.team, teamId: r.teamId, pos: r.pos, age: r.age,
      rookie: r.rookie === true ? true : r.rookie === false ? false : null, rookieSource: r.rookieSource || null,
      points: Number.isFinite(r.points) ? r.points : null,
      form: r.form, trend: r.trend, trendName: r.trendName, ...r.counts, vs: {}};
    for (const [oppId, c] of Object.entries(r.vs)) {
      p.vs[oppId] = {id: p.id, sport, name: p.name, team: p.team, teamId: p.teamId, pos: p.pos, age: p.age, opp: oppId,
        points: Number.isFinite(c.points) ? c.points : null, ...c};
    }
    if (sport === 'football') {
      finishFB(p);
      for (const v of Object.values(p.vs)) finishFB(v);
    }
    return p;
  });
}

function attachValues(players, sport){
  for (const p of players) {
    p.val = valsOf(p, sport);
    for (const v of Object.values(p.vs)) v.val = valsOf(v, sport);
  }
}

// Team totals add up the players' raw counts. Per-match figures divide by the team's own matches played.
function teamValsFB(ps, G){
  const S = {g:0, sh:0, sot:0, sob:0, off:0, pa:0, pcomp:0, tk:0, ic:0, fo:0, yc:0, rc:0, sv:0};
  for (const p0 of ps) {
    const p = nanify(p0);
    S.g += p.g; S.sh += p.sh; S.sot += p.sot; S.sob += p.sob; S.off += p.off;
    S.pa += p.pa; S.pcomp += p.pcomp;
    S.tk += p.tk; S.ic += p.ic; S.fo += p.fo; S.yc += p.yc; S.rc += p.rc; S.sv += p.sv;
  }
  return {
    t_g: S.g / G, t_sh: S.sh / G, t_sot: S.sot / G, t_sob: S.sob / G, t_off: S.off / G,
    t_pa: S.pa / G, t_pc: S.pcomp / S.pa * 100,
    t_tk: S.tk / G, t_ic: S.ic / G, t_fo: S.fo / G,
    t_yc: S.yc, t_rc: S.rc, t_sv: S.sv / G,
  };
}

function teamValsBB(ps, G){
  const S = {pts:0, reb:0, ast:0, tpm:0, tpa:0, fgm:0, fga:0, ftm:0, fta:0, stl:0, blk:0, tov:0, pf:0, q1pts:0};
  for (const p0 of ps) {
    const p = nanify(p0);
    S.pts += pts(p); S.reb += p.reb; S.ast += p.ast;
    S.tpm += p.tpm; S.tpa += p.tpa; S.fgm += p.fgm; S.fga += p.fga;
    S.ftm += p.ftm; S.fta += p.fta; S.stl += p.stl; S.blk += p.blk; S.tov += p.tov; S.pf += p.pf; S.q1pts += p.q1pts;
  }
  return {
    t_ppg: S.pts / G, t_rpg: S.reb / G, t_apg: S.ast / G, t_tpmg: S.tpm / G,
    t_fgp: S.fgm / S.fga * 100, t_tpp: S.tpm / S.tpa * 100, t_ftp: S.ftm / S.fta * 100,
    t_spg: S.stl / G, t_bpg: S.blk / G, t_tovg: S.tov / G,
    t_pfpg: S.pf / G, t_q1ppg: S.q1pts / G,
    t_prpg: (S.pts + S.reb) / G, t_prapg: (S.pts + S.reb + S.ast) / G,
    t_arpg: (S.ast + S.reb) / G, t_sbpg: (S.stl + S.blk) / G,
  };
}

function mkTeam(sport, t){
  const players = DATA[sport].filter(p => p.teamId === t.id);
  const raw = sport === 'football' ? teamValsFB(players, t.games) : teamValsBB(players, t.games);
  return {
    id: t.id, sport, name: t.name, games: t.games, players,
    val: Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number.isFinite(v) ? v : null])),
  };
}

/* ---- State ---- */

const state = {
  sport:'football', view:'players',
  competition:null, season:null,
  dataset:{football:'live', basketball:'live'},
  scopedDataset:{football:null, basketball:null},
  q:'', pos:'ALL', team:'ALL', minMin:0,
  grp:'overview', sort:{key:'g', dir:-1}, adv:false,
  pool:'all', selected:'fb-0', compare:['fb-0','fb-18'],
  tgrp:'overview', tsort:{key:'t_g', dir:-1}, teamSel:'fbt-0',
  lstat:'g', lbasis:'game', lrookie:'ALL', vs:'ALL',
  historySelected:{football:[], basketball:[]}, historyQ:'', historyMetric:'g',
  detail:{playerId:null, season:null, offset:0, data:null, loading:false, error:null},
  match:{gameId:null, fromPlayerId:null, data:null, loading:false, error:null, lineupPlayerId:null},
  predictions:{data:null, loading:false, error:null},
  footballPredictions:{data:null, loading:false, error:null},
  footballPlayerProps:{data:null, loading:false, error:null},
  footballEvaluation:{data:null, loading:false, error:null},
  predictionHistory:{playerId:null, season:null, data:null, loading:false, error:null},
  predictionHistoryMetric:'points',
  predictionSlate:{data:null, loading:false, error:null},
  predictionSlateDate:'',
  predictionHealth:{data:null, loading:false, error:null},
  predictionEvaluation:{data:null, loading:false, error:null},
  predictionLedger:{data:null, loading:false, error:null},
  predictionTicketPlan:{data:null, loading:false, error:null},
  predictionTicketExport:{data:null, loading:false, error:null},
  edgeWorkbench:{data:null, loading:false, error:null, sport:'all', selectedIds:[], xray:null, xrayLoading:false, xrayError:null},
  predictionReadiness:{data:null, loading:false, error:null},
  predictionInjuries:{data:null, loading:false, error:null},
  predictionStreaks:{data:null, loading:false, error:null, scope:'player', metric:'points', mode:'strong', basis:'relative'},
  predictionEvaluationFilters:{playerId:'ALL', from:'', to:'', modelVersion:'ALL', confidenceBand:'ALL', status:'all'},
  predictionFilters:{q:'', fixture:'ALL', team:'ALL', date:'ALL', status:'ALL', minMinutes:0},
  predictionPage:0,
  predictionLoadingMore:false,
  predictionLoadMoreError:null,
  predictionSort:{key:'scheduledAt', dir:1},
  predictionDensity:'comfortable',
  predictionSection:'today',
  predictionRangeBasis:'band50',
  footballDatasetId:null,
  footballQuery:'', footballDate:'ALL', basketballQuery:'', basketballDate:'ALL',
  health:{data:null, loading:false, error:null},
  aiInsights:{data:null, season:null, loading:false, error:null},
  aiEffectiveness:{data:null, season:null, loading:false, error:null},
  aiPostGame:{data:null, season:null, code:null, loading:false, error:null},
  aiStrategy:{data:null, season:null, loading:false, error:null},
  aiPf:{data:null, season:null, loading:false, running:false, error:null}, insightsPfQuery:'',
  aiAnalyst:{messages:[], season:null, loading:false, error:null},
  aiSelectionHistory:{selectionId:null, data:null, loading:false, error:null},
  insightsSection:'overview',
  insightsSelectionFilter:'ALL',
  insightsPostGameCode:'ALL',
  detailCache:new Map(),
  detailRequestToken:0,
  matchRequestToken:0,
  predictionRequestToken:0,
  footballPredictionsRequestToken:0,
  predictionHistoryRequestToken:0,
  detailAbortController:null,
  matchAbortController:null,
  predictionAbortController:null,
  footballPredictionsAbortController:null,
  footballEvaluationAbortController:null,
  predictionHistoryAbortController:null,
  predictionSlateRequestToken:0,
  predictionSlateAbortController:null,
  predictionHealthRequestToken:0,
  predictionHealthAbortController:null,
  predictionEvaluationRequestToken:0,
  predictionEvaluationAbortController:null,
  predictionTicketPlanRequestToken:0,
  predictionTicketPlanAbortController:null,
  predictionTicketExportRequestToken:0,
  predictionTicketExportAbortController:null,
  predictionInjuriesRequestToken:0,
  predictionInjuriesAbortController:null,
  predictionStreaksRequestToken:0,
  predictionStreaksAbortController:null,
  healthRequestToken:0,
  healthAbortController:null,
  aiInsightsRequestToken:0,
  aiInsightsAbortController:null,
  aiEffectivenessRequestToken:0,
  aiEffectivenessAbortController:null,
  aiSelectionHistoryRequestToken:0,
  aiSelectionHistoryAbortController:null,
  aiPostGameRequestToken:0,
  aiPostGameAbortController:null,
  aiStrategyRequestToken:0, aiStrategyAbortController:null, aiPfAbortController:null,
  aiPfRequestToken:0,
  aiAnalystRequestToken:0,
  aiAnalystAbortController:null,
  scopeRequestToken:0,
};

window.PSLSetCompetitionScope = async (competition, season) => {
  const previous = {competition: state.competition, season: state.season};
  const requestToken = ++state.scopeRequestToken;
  const requestedSport = state.sport;
  state.competition = competition || null;
  state.season = season || null;
  try {
    const params = new URLSearchParams({sport: state.sport}); if (state.competition) params.set('competition', state.competition); if (state.season) params.set('season', state.season);
    const response = await fetch(`/api/dataset?${params}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    if (requestToken !== state.scopeRequestToken || requestedSport !== state.sport) return false;
    state.scopedDataset[requestedSport] = {competition: state.competition, season: state.season, source: body.source, data: body};
    applySportData(requestedSport, body);
    state.dataset[requestedSport] = 'scope';
    resetSportView(requestedSport);
    renderFooter(); renderControls(); renderAll({syncUrl:false});
    if (typeof syncViewUrl === 'function') syncViewUrl();
    return true;
  } catch (error) {
    if (requestToken !== state.scopeRequestToken) return false;
    state.competition = previous.competition; state.season = previous.season;
    $('#datasetMeta').textContent = `Could not load scope: ${error.message}`;
    if (typeof syncViewUrl === 'function') syncViewUrl();
    return false;
  }
};

const URL_STATE_API = window.PlayerStatViewState;
if (!URL_STATE_API) throw new Error('Player Stat Lab view-state helper did not load');

const sortPredictionRows = window.sortPredictionRows || ((rows, {key = 'scheduledAt', dir = 1} = {}) => {
  const value = prediction => {
    if (key === 'scheduledAt') return Date.parse(prediction.scheduledAt || '');
    if (key === 'playerName') return prediction.playerName || '';
    if (key === 'matchup') return `${prediction.team?.name || ''} v ${prediction.opponent?.name || ''}`;
    if (key === 'minutes') return Number(prediction.minutes?.estimate ?? NaN);
    if (key === 'confidence') return Number(prediction.probabilities?.confidence ?? NaN);
    return Number(prediction.production?.[key]?.estimate ?? NaN);
  };
  const missing = value => value === null || value === undefined || value === '' || Number.isNaN(value);
  const compare = (x, y) => typeof x === 'string' || typeof y === 'string'
    ? String(x).localeCompare(String(y), undefined, {sensitivity:'base'})
    : x === y ? 0 : x > y ? 1 : -1;
  const direction = dir >= 0 ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const x = value(a), y = value(b), xMissing = missing(x), yMissing = missing(y);
    if (xMissing !== yMissing) return xMissing ? 1 : -1;
    const primary = compare(x, y) * direction;
    if (primary) return primary;
    const dateTie = compare(Date.parse(a.scheduledAt || ''), Date.parse(b.scheduledAt || ''));
    if (dateTie) return dateTie;
    return compare(a.playerName || '', b.playerName || '');
  });
});

let suppressUrlSync = false;
let urlRestoreToken = 0;
function withoutUrlSync(update){
  const previousSuppression = suppressUrlSync;
  suppressUrlSync = true;
  try { return update(); }
  finally { suppressUrlSync = previousSuppression; }
}

function syncViewUrl({mode = 'replace'} = {}){
  if (suppressUrlSync || !URL_STATE_API?.buildViewUrl || !window.history?.replaceState) return;
  const next = URL_STATE_API.buildViewUrl(window.location, state);
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next === current) return;
  const method = mode === 'push' ? 'pushState' : 'replaceState';
  window.history[method]({view:state.view}, '', next);
}

// Percentile comparison group for a metric: role-specific stats compare within their role.
function poolFor(p, m){
  let base = DATA[p.sport];
  if (p.sport === 'football') {
    if (m.roles.length === 1 && m.roles[0] === 'GK') base = base.filter(q => q.pos === 'GK');
    else if (!m.roles.includes('GK')) base = base.filter(q => q.pos !== 'GK');
  }
  if (state.pool === 'pos') {
    if (p.pos === 'UN' || !p.pos) return [];
    base = base.filter(q => q.pos === p.pos && q.pos !== 'UN');
  }
  return base;
}

// Percentile of a player's value within the group. 50 is the median. Fewer is better gives a reversed scale.
// Returns null when the player has no value for the stat, and leaves out pool members without one.
function pctOf(p, m){
  const x = p.val[m.key];
  if (x === null || x === undefined) return null;
  const pool = poolFor(p, m).filter(q => q.val[m.key] !== null);
  if (!pool.length) return null;
  let below = 0, equal = 0;
  for (const q of pool) {
    const y = q.val[m.key];
    if (y < x) below++;
    else if (y === x) equal++;
  }
  const pctHi = (below + 0.5 * equal) / pool.length * 100;
  return m.hi ? pctHi : 100 - pctHi;
}

function radarAxes(list){
  const s = list[0].sport;
  if (s === 'basketball') return RADAR.basketball;
  const roles = [...new Set(list.map(p => p.pos))];
  return roles.length === 1 ? RADAR.football[roles[0]] : RADAR.football.mixed;
}

/* ==== UI ==== */

const $ = sel => document.querySelector(sel);
const displayPos = p => p.pos === 'UN' || !p.pos ? 'n/a' : p.pos;

function groupOf(s){ return GROUPS[s].find(g => g.id === state.grp) || GROUPS[s][0]; }
function tgroupOf(s){ return TGROUPS[s].find(g => g.id === state.tgrp) || TGROUPS[s][0]; }
const cell = (p, m) => m.roles.includes(p.pos) ? m.fmt(p.val[m.key]) : 'n/a';

function datasetOptions(s){
  const live = LIVE_SOURCE[s];
  const scoped = state.scopedDataset?.[s];
  const scopedOption = scoped ? [{id:'scope', label:`Scoped, ${scoped.competition || 'competition'}${scoped.season ? `, ${scoped.season}` : ''}`}] : [];
  const history = HISTORY.filter(d => d.sport === s).map(d => ({
    id: `history:${d.id}`,
    label: `Historical, ${d.competition ? `${d.competition}, ` : ''}${d.season}`,
  }));
  return [...scopedOption, {id:'live', label:`Live, ${live.source}, ${live.season}`}, ...history];
}

function renderDatasetPicker(){
  const s = state.sport;
  const select = $('#dataset');
  const options = datasetOptions(s);
  if (!options.some(o => o.id === state.dataset[s])) state.dataset[s] = 'live';
  select.innerHTML = options.map(o => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('');
  select.value = state.dataset[s];
  select.disabled = options.length < 2;
  const active = SOURCE[s];
  // The dropdown already names the source and season, so this line only adds the match count.
  const coverage = active.coverage ? `${active.coverage.matches.toLocaleString('en-GB')} matches` : '';
  $('#datasetMeta').textContent = coverage;
}

function historySeasonLabel(season){
  const value = String(season);
  const split = value.match(/^(\d{4})\/(\d{2})$/);
  return split ? `${split[1].slice(-2)}/${split[2]}` : value;
}

function historyDatasetLabel(dataset){
  return `${dataset.competition ? `${dataset.competition}, ` : ''}${historySeasonLabel(dataset.season)}`;
}

function normalizedPlayerName(name){
  return String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

