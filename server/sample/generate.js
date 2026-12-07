'use strict';
// Sample data generator. Deterministic: the same seed gives the same league every run.
// Ported unchanged from the original page so the sample matches what the page showed before.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtInt = v => Math.round(v).toLocaleString('en-GB');
const fmt1 = v => v.toFixed(1);
const fmt2 = v => v.toFixed(2);
const fmtPct = v => v.toFixed(1) + '%';
const fmtSigned = v => (v > 0 ? '+' : '') + v.toFixed(1);

// Seeded generator (mulberry32): the sample is identical on every load.
function rng(a){
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, a | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const FB_GAMES = 34;
const BB_GAMES = 72;
const FB_TEAM_MIN = FB_GAMES * 990;   // 11 players x 90 minutes, every match
const BB_TEAM_MIN = BB_GAMES * 240;   // 5 players x 48 minutes, every game

const FB_TEAMS = ['Harbor FC','Northgate Rovers','Riverside United','Eastbridge City','Stonemill Athletic','Crown Town FC'];
const BB_TEAMS = ['Lakeshore Storm','Westfield Kings','Ridgeline Titans','Bayview Foxes','Coastal Ravens','Summit Wolves'];
const FB_POS = ['GK','DF','MF','FW'];
const BB_POS = ['PG','SG','SF','PF','C'];
const BB_TARGET = {PG:3, SG:3, SF:3, PF:2, C:2};
const ROLE_NAME = {GK:'Goalkeeper', DF:'Defender', MF:'Midfielder', FW:'Forward',
  PG:'Point guard', SG:'Shooting guard', SF:'Small forward', PF:'Power forward', C:'Centre'};
const SPORT_NAME = {football:'Football', basketball:'Basketball'};

// Per-90 rates by position (football). Ranges give a typical season spread.
const FB_T = {
  FW:{g:[.15,.45], a:[.07,.20], xg:[.18,.45], xa:[.06,.20], sh:[1.7,3.1], sot:[.6,1.2], sob:[.5,1.1], kp:[.5,1.2],
      pa:[12,24], pc:[70,80], tk:[.4,.8], ic:[.15,.4], aw:[44,62], fo:[.8,1.3], off:[.5,1.2], yc:[.08,.18], rc:[0,.01]},
  MF:{g:[.05,.18], a:[.08,.22], xg:[.05,.17], xa:[.10,.26], sh:[.9,1.9], sot:[.3,.7], sob:[.3,.7], kp:[1.4,2.6],
      pa:[45,75], pc:[81,90], tk:[1.4,2.3], ic:[.6,1.1], aw:[38,52], fo:[1.0,1.6], off:[.1,.35], yc:[.15,.28], rc:[0,.02]},
  DF:{g:[.01,.06], a:[.02,.07], xg:[.01,.07], xa:[.03,.09], sh:[.3,.8], sot:[.08,.25], sob:[.08,.25], kp:[.4,1.0],
      pa:[40,62], pc:[78,90], tk:[1.8,2.8], ic:[1.1,1.8], aw:[56,74], fo:[1.3,2.0], off:[.02,.12], yc:[.18,.32], rc:[.01,.04]},
  GK:{g:[0,0], a:[0,.02], xg:[0,0], xa:[0,0], sh:[0,0], sot:[0,0], sob:[0,0], kp:[0,0],
      pa:[20,35], pc:[62,80], tk:[0,0], ic:[0,0], aw:[0,0], fo:[.1,.3], off:[0,0], yc:[.04,.1], rc:[0,.01],
      sotf:[3.5,5], svp:[63,80]},
};

// Per-36 rates by position (basketball). fg, p3 and ft are percentages.
const BB_T = {
  PG:{fga:[13,16], fg:[40,46], tpa:[6,8], p3:[34,39], fta:[2.8,4], ft:[82,90], reb:[3.5,5], ast:[6,9], stl:[1.3,2.0], blk:[.2,.4], tov:[2.4,3.4]},
  SG:{fga:[13.5,16.5], fg:[42,47], tpa:[6.5,9], p3:[36,41], fta:[2.2,3.5], ft:[80,89], reb:[3.5,5], ast:[2.7,4.5], stl:[1.0,1.6], blk:[.3,.6], tov:[1.8,2.8]},
  SF:{fga:[12.5,15.5], fg:[44,50], tpa:[4.5,7], p3:[34,39], fta:[2.6,3.8], ft:[75,85], reb:[5.5,8], ast:[2.2,4], stl:[1.0,1.5], blk:[.5,.9], tov:[1.6,2.4]},
  PF:{fga:[11,14], fg:[47,54], tpa:[1.5,3.5], p3:[30,36], fta:[2.6,4.2], ft:[68,80], reb:[8,11], ast:[1.8,3], stl:[.7,1.1], blk:[.9,1.5], tov:[1.6,2.3]},
  C: {fga:[9.5,12.5], fg:[51,60], tpa:[0,2], p3:[25,35], fta:[2.6,3.8], ft:[62,76], reb:[9,13], ast:[1.4,2.6], stl:[.5,.9], blk:[1.3,2.4], tov:[1.6,2.3]},
};

// Named players. Football: name, team, position, age, quality (0 to 1), season minutes.
const FB_ROSTER = [
  ['Tomas Varela','Harbor FC','FW',24,0.92,2880],
  ['Ilyas Haddad','Harbor FC','MF',26,0.86,2790],
  ['Callum Reyes','Harbor FC','DF',27,0.58,2600],
  ['Kwame Asante','Northgate Rovers','FW',27,0.78,2410],
  ['Diego Ferrante','Northgate Rovers','MF',23,0.66,2260],
  ['Adebayo Lawal','Northgate Rovers','DF',24,0.72,2930],
  ['Liam Doherty','Riverside United','FW',21,0.55,1210],
  ['Samuel Okafor','Riverside United','MF',28,0.74,2520],
  ['Felix Marchetti','Riverside United','DF',32,0.65,2340],
  ['Mateus Rocha','Eastbridge City','FW',29,0.70,2050],
  ['Rafael Quintero','Eastbridge City','MF',22,0.51,1640],
  ['Theo Brandt','Eastbridge City','DF',20,0.44,1510],
  ['Emeka Nwosu','Stonemill Athletic','FW',25,0.84,2640],
  ['Noah Lindqvist','Stonemill Athletic','MF',30,0.60,2180],
  ['Ricardo Lima','Stonemill Athletic','DF',29,0.81,3010],
  ['Jonas Keller','Crown Town FC','FW',31,0.48,1380],
  ['Yusuf Demir','Crown Town FC','MF',25,0.80,2710],
  ['Marcus Ellery','Crown Town FC','DF',26,0.52,2070],
];
// Named players. Basketball: name, team, position, age, quality, games, minutes per game.
const BB_ROSTER = [
  ['Darius Cole','Lakeshore Storm','PG',26,0.88,72,34.5],
  ['Isaac Mensah','Lakeshore Storm','SF',27,0.74,68,31.0],
  ['Andre Diallo','Lakeshore Storm','C',28,0.79,69,27.7],
  ['Jalen Morrow','Westfield Kings','PG',23,0.62,65,28.1],
  ['Luca Ferreira','Westfield Kings','SF',24,0.57,63,26.5],
  ['Mikkel Strand','Westfield Kings','C',25,0.64,64,24.3],
  ['Enzo Park','Ridgeline Titans','PG',29,0.45,58,24.0],
  ['Brody Hale','Ridgeline Titans','SF',31,0.42,49,19.8],
  ['Victor Osei','Ridgeline Titans','C',33,0.55,57,22.0],
  ['Reggie Mohan','Bayview Foxes','PG',21,0.40,44,16.5],
  ['Trey Simmons','Bayview Foxes','SG',28,0.66,61,29.4],
  ['Terrence Obi','Bayview Foxes','PF',30,0.61,66,25.9],
  ['Chris Adeyemi','Coastal Ravens','SG',25,0.80,70,33.2],
  ['Nikola Vasic','Coastal Ravens','PF',26,0.83,71,30.6],
  ['Owen Tanaka','Summit Wolves','SG',22,0.50,54,21.7],
  ['Sam Whitaker','Summit Wolves','PF',23,0.47,52,18.4],
];

// Generated player names. Every name is unique across the sample.
const FIRST = ['Adam','Ben','Carlos','Daniel','Elias','Fabio','Gabriel','Hugo','Ibrahim','Jamal','Kenji','Lewis','Malik','Nathan','Oscar','Pablo','Quentin','Rashid','Sergio','Tobias','Umar','Victor','Wesley','Xavier','Yannick','Zane','Arjun','Bruno','Cedric','Dario','Eric','Felipe','Grant','Hassan','Jun','Kofi','Liam','Mateo','Nico','Omari','Pierre','Rocco','Samir','Tariq','Vincent','Will','Yusuf','Andrei','Casper','Dante','Emil','Florian','Gideon','Hector','Isaac','Joel','Kwesi','Lars','Milo','Noel','Olu','Paulo','Ravi','Stefan','Teo','Ugo','Vikram','Walid','Yann'];
const LAST = ['Abara','Berg','Castillo','Dube','Eriksen','Fontaine','Gallo','Hart','Ilunga','Jensen','Kamara','Lund','Mbeki','Nakamura','Okonkwo','Petrov','Quinn','Rahman','Silva','Tanner','Ueda','Vance','Wright','Yilmaz','Zambrano','Ashford','Bello','Costa','Doyle','Ekwueme','Figueroa','Gomes','Holm','Iyer','Joshi','Kowalski','Lindahl','Moreau','Novak','Oyelaran','Pereira','Reis','Sato','Torres','Varga','Walsh','Xu','Yamada','Zielinski','Adeleke','Brooks','Cardoso','Delacroix','Estrada','Fischer','Grady','Hollis'];
// Name state is reset at the start of every build, so each call returns the same league.
let USED = null;
let nameRng = null;
function nextName(){
  for (let i = 0; i < 1000; i++) {
    const n = FIRST[Math.floor(nameRng() * FIRST.length)] + ' ' + LAST[Math.floor(nameRng() * LAST.length)];
    if (!USED.has(n)) { USED.add(n); return n; }
  }
  throw new Error('name pool exhausted');
}

const SEASONS = ['20/21','21/22','22/23','23/24','24/25','25/26'];
// Five earlier seasons around the current value, then the current value itself.
const trendOf = (base, r, spread, dec) => {
  const out = [];
  for (let i = 0; i < 5; i++) out.push(+Math.max(0, base * (1 + (r() - 0.5) * spread)).toFixed(dec));
  out.push(+base.toFixed(dec));
  return out;
};

const pts = p => 2 * p.fgm + p.tpm + p.ftm;

function makeFB(i, name, team, pos, age, q, min, r){
  const T = FB_T[pos];
  const v = rg => rg[0] + (rg[1] - rg[0]) * clamp(q + (r() - 0.5) * 0.5, 0, 1);
  const n90 = rg => Math.round(v(rg) * min / 90);
  const sh = n90(T.sh);
  const sot = Math.min(sh, n90(T.sot));
  const g = Math.min(sot, n90(T.g));
  const p = {
    id: 'fb-' + i, sport: 'football', name, team, pos, age, min,
    apps: Math.min(FB_GAMES, Math.max(1, Math.round(min / 78), Math.ceil(min / 90))),
    sh, sot, g,
    sob: Math.min(sh, n90(T.sob)),
    a: n90(T.a), kp: n90(T.kp), pa: n90(T.pa), pc: +v(T.pc).toFixed(1),
    tk: n90(T.tk), ic: n90(T.ic), aw: +v(T.aw).toFixed(1),
    fo: n90(T.fo), off: n90(T.off), yc: n90(T.yc), rc: n90(T.rc),
    xg: +(v(T.xg) * min / 90).toFixed(1), xa: +(v(T.xa) * min / 90).toFixed(1),
  };
  if (pos === 'GK') {
    p.svp = +v(T.svp).toFixed(1);
    p.sotf = n90(T.sotf);
    p.sv = Math.round(p.sotf * p.svp / 100);
  } else {
    p.svp = null; p.sotf = 0; p.sv = 0;
  }
  p.form = Array.from({length:5}, () => +clamp(6.3 + q * 1.6 + (r() - 0.5), 5.5, 9.6).toFixed(1));
  if (pos === 'GK') {
    p.trend = trendOf(p.sv / min * 90, r, 0.35, 2);
    p.trendName = 'Saves per 90 minutes';
  } else {
    p.trend = trendOf((p.g + p.a) / min * 90, r, 0.35, 2);
    p.trendName = 'Goals + assists per 90 minutes';
  }
  return p;
}

function makeBB(i, name, team, pos, age, q, gp, min, r){
  const T = BB_T[pos];
  const v = rg => rg[0] + (rg[1] - rg[0]) * clamp(q + (r() - 0.5) * 0.5, 0, 1);
  const k = min / 36;
  const fga = Math.max(1, Math.round(v(T.fga) * k));
  const fgm = Math.min(fga, Math.round(fga * v(T.fg) / 100));
  const tpa = Math.max(1, Math.round(v(T.tpa) * k));
  const tpm = Math.min(tpa, fgm, Math.round(tpa * v(T.p3) / 100));
  const fta = Math.max(1, Math.round(v(T.fta) * k));
  const ftm = Math.min(fta, Math.round(fta * v(T.ft) / 100));
  const p = {
    id: 'bb-' + i, sport: 'basketball', name, team, pos, age, gp, min,
    fga, fgm, tpa, tpm, fta, ftm,
    reb: Math.round(v(T.reb) * k), ast: Math.round(v(T.ast) * k),
    stl: Math.round(v(T.stl) * k), blk: Math.round(v(T.blk) * k), tov: Math.round(v(T.tov) * k),
  };
  const total = pts(p);
  p.form = Array.from({length:5}, () => Math.max(0, Math.round(total / gp * (1 + (r() - 0.5) * 0.7))));
  p.trend = trendOf(total / min * 36, r, 0.2, 1);
  p.trendName = 'Points per 36 minutes';
  return p;
}

// Each football squad: 2 goalkeepers, 4 forwards, 6 midfielders, 6 defenders (18 players).
// Starting goalkeeper plays nearly every minute. Outfield minutes fill the rest of the 33,660 team minutes.
function buildFootball(){
  const out = [];
  FB_TEAMS.forEach((team, ti) => {
    const r = rng(4000 + ti * 131);
    const named = FB_ROSTER.filter(row => row[1] === team);
    const namedMin = named.reduce((s, row) => s + row[5], 0);
    const starterMin = Math.round(3060 - r() * 120);
    const backupMin = 30 + Math.round(r() * 230);
    const gks = [
      {pos:'GK', q: 0.5 + r() * 0.35, min: starterMin},
      {pos:'GK', q: 0.3 + r() * 0.3, min: backupMin},
    ];
    const outPos = ['FW','FW','FW','MF','MF','MF','MF','MF','DF','DF','DF','DF','DF'];
    const outs = outPos.map(pos => ({pos, q: 0.3 + r() * 0.55}));
    const R = FB_TEAM_MIN - namedMin - starterMin - backupMin;
    const wsum = outs.reduce((s, o) => s + 0.4 + o.q, 0);
    outs.forEach(o => { o.min = Math.floor(R * (0.4 + o.q) / wsum); });
    outs[0].min += R - outs.reduce((s, o) => s + o.min, 0);
    const people = [
      ...named.map(row => ({name: row[0], pos: row[2], age: row[3], q: row[4], min: row[5]})),
      ...gks, ...outs,
    ];
    for (const x of people) {
      if (!x.name) x.name = nextName();
      if (x.age === undefined) x.age = 18 + Math.floor(r() * 17);
      out.push(makeFB(out.length, x.name, team, x.pos, x.age, x.q, x.min, r));
    }
  });
  return out;
}

// Each basketball squad: 13 players, filled to the position targets. Team minutes are 240 per game.
function buildBasketball(){
  const out = [];
  BB_TEAMS.forEach((team, ti) => {
    const r = rng(7000 + ti * 977);
    const named = BB_ROSTER.filter(row => row[1] === team);
    const have = {PG:0, SG:0, SF:0, PF:0, C:0};
    named.forEach(row => { have[row[2]]++; });
    const namedMin = named.reduce((s, row) => s + Math.round(row[5] * row[6]), 0);
    const R = BB_TEAM_MIN - namedMin;
    const gens = [];
    for (const pos of BB_POS) {
      for (let k = have[pos]; k < BB_TARGET[pos]; k++) {
        gens.push({pos, name: nextName(), age: 19 + Math.floor(r() * 14), q: 0.3 + r() * 0.55});
      }
    }
    const wsum = gens.reduce((s, g) => s + 0.5 + g.q, 0);
    gens.forEach(g => {
      g.min = Math.floor(R * (0.5 + g.q) / wsum);
      g.gp = 30 + Math.floor(r() * 43);
      if (g.min / g.gp > 36) g.gp = Math.ceil(g.min / 36);
    });
    gens[0].min += R - gens.reduce((s, g) => s + g.min, 0);
    const people = [
      ...named.map(row => ({name: row[0], pos: row[2], age: row[3], q: row[4], gp: row[5], min: Math.round(row[5] * row[6])})),
      ...gens,
    ];
    for (const x of people) out.push(makeBB(out.length, x.name, team, x.pos, x.age, x.q, x.gp, x.min, r));
  });
  return out;
}

/* ---- Opponent splits ---- */

// Fixed sample schedule. Football: 34 matches per team. Three pairs meet 6 times, every other pair 7 times.
// Basketball: 72 games per team. Teams next to each other on a ring of six meet 15 times, every other pair 14.
const FB_SIX = new Set(['0-1','2-3','4-5']);
const fbCount = (i, j) => FB_SIX.has(Math.min(i, j) + '-' + Math.max(i, j)) ? 6 : 7;
const bbCount = (i, j) => { const d = Math.abs(i - j); return (d === 1 || d === 5) ? 15 : 14; };

const tot = a => a.reduce((s, v) => s + v, 0);

// Splits an integer total across buckets in proportion to weights, keeping each bucket within [lo, hi].
// The parts always add back to the total exactly.
function allocBounded(total, w, lo, hi){
  const x = lo.slice();
  let R = total - tot(lo);
  if (R < 0) throw new Error('allocation below lower bounds');
  while (R > 0) {
    const free = [];
    for (let k = 0; k < x.length; k++) if (x[k] < hi[k]) free.push(k);
    if (!free.length) throw new Error('allocation above upper bounds');
    const W = free.reduce((s, k) => s + w[k], 0);
    const exact = free.map(k => R * w[k] / W);
    const add = free.map((k, n) => Math.min(hi[k] - x[k], Math.floor(exact[n])));
    let used = tot(add);
    const order = free.map((_, n) => n).sort((a, b) => (exact[b] - add[b]) - (exact[a] - add[a]));
    for (const n of order) {
      if (used >= R) break;
      const k = free[n];
      if (add[n] < hi[k] - x[k]) { add[n] += 1; used += 1; }
    }
    free.forEach((k, n) => { x[k] += add[n]; });
    R -= used;
  }
  return x;
}

// Football percentages and per-match xG and xA come from the counts, so every split stays consistent.
function finishFB(v){
  v.pc = v.pa ? +(v.pcomp / v.pa * 100).toFixed(1) : 0;
  v.aw = v.awatt ? +(v.awon / v.awatt * 100).toFixed(1) : 0;
  v.svp = v.sotf ? +(v.sv / v.sotf * 100).toFixed(1) : null;
  v.xg = v.xgT / 10;
  v.xa = v.xaT / 10;
  return v;
}

// Aerial duels contested per 90 minutes, by position.
const AW_RATE = {FW:[3, 5.5], MF:[2.5, 4.5], DF:[4, 6.5], GK:[0, 0]};

// Football: split each season count across the five opponents. Caps keep shots on target within shots,
// shots outside the box within shots, goals within shots on target, passes completed within passes,
// aerial duels won within duels, and saves within shots faced. Season totals are the sums of the parts.
function addFootballOpponents(list){
  list.forEach((p, i) => {
    const ti = FB_TEAMS.indexOf(p.team);
    const rnd = rng(30000 + i * 53);
    const [lo, hi] = AW_RATE[p.pos];
    const awatt = Math.round(p.min / 90 * (lo + (hi - lo) * rnd()));
    const season = {
      apps: p.apps, min: p.min, sh: p.sh, sot: p.sot, sob: p.sob, g: p.g, a: p.a, kp: p.kp,
      pa: p.pa, pcomp: Math.round(p.pa * p.pc / 100), tk: p.tk, ic: p.ic,
      awatt, awon: Math.round(awatt * p.aw / 100), fo: p.fo, off: p.off, yc: p.yc, rc: p.rc,
      xgT: Math.round(p.xg * 10), xaT: Math.round(p.xa * 10), sotf: p.sotf, sv: p.sv,
    };
    const opp = FB_TEAMS.map((_, j) => j).filter(j => j !== ti);
    const cnt = opp.map(j => fbCount(ti, j));
    const form = opp.map(() => 0.8 + 0.4 * rnd());
    const zero = opp.map(() => 0), inf = opp.map(() => Infinity);

    const S = {};
    S.apps = allocBounded(season.apps, cnt.map((c, k) => c * form[k]), zero, cnt);
    const mf = opp.map(() => 0.85 + 0.3 * rnd());
    S.min = allocBounded(season.min, S.apps.map((a, k) => (a + 1e-9) * mf[k]), zero, S.apps.map(a => 90 * a));
    const W = S.min.map((m, k) => (m + 1e-9) * form[k]);
    S.sh = allocBounded(season.sh, W, zero, inf);
    S.sot = allocBounded(season.sot, W, zero, S.sh);
    S.sob = allocBounded(season.sob, W, zero, S.sh);
    S.g = allocBounded(season.g, W, zero, S.sot);
    for (const key of ['a','kp','tk','ic','fo','off','yc','rc','xgT','xaT','awatt','sotf']) {
      S[key] = allocBounded(season[key], W, zero, inf);
    }
    S.pa = allocBounded(season.pa, W, zero, inf);
    S.pcomp = allocBounded(season.pcomp, W, zero, S.pa);
    S.awon = allocBounded(season.awon, W, zero, S.awatt);
    S.sv = allocBounded(season.sv, W, zero, S.sotf);

    for (const key of Object.keys(S)) p[key] = tot(S[key]);
    p.vs = {};
    opp.forEach((j, k) => {
      const v = {id: p.id, sport: 'football', name: p.name, team: p.team, pos: p.pos, opp: 'fbt-' + j};
      for (const key of Object.keys(S)) v[key] = S[key][k];
      p.vs['fbt-' + j] = finishFB(v);
    });
    finishFB(p);
  });
  return list;
}

// Basketball: split each season count across the five opponents. Made shots never fall below made threes,
// threes never exceed attempts, and attempts never exceed field goal attempts. Season totals are the sums of the parts.
function addBasketballOpponents(list){
  list.forEach((p, i) => {
    const ti = BB_TEAMS.indexOf(p.team);
    const rnd = rng(50000 + i * 61);
    const opp = BB_TEAMS.map((_, j) => j).filter(j => j !== ti);
    const cnt = opp.map(j => bbCount(ti, j));
    const form = opp.map(() => 0.8 + 0.4 * rnd());
    const zero = opp.map(() => 0), inf = opp.map(() => Infinity);

    const S = {};
    S.gp = allocBounded(p.gp, cnt.map((c, k) => c * form[k]), zero, cnt);
    const mf = opp.map(() => 0.85 + 0.3 * rnd());
    S.min = allocBounded(p.min, S.gp.map((g, k) => (g + 1e-9) * mf[k]), zero, S.gp.map(g => 48 * g));
    const W = S.min.map((m, k) => (m + 1e-9) * form[k]);
    S.fga = allocBounded(p.fga, W, zero, inf);
    S.tpa = allocBounded(p.tpa, W, zero, S.fga);
    S.tpm = allocBounded(p.tpm, W, zero, S.tpa);
    S.fgm = allocBounded(p.fgm, W, S.tpm, S.fga);
    S.fta = allocBounded(p.fta, W, zero, inf);
    S.ftm = allocBounded(p.ftm, W, zero, S.fta);
    for (const key of ['reb','ast','stl','blk','tov']) S[key] = allocBounded(p[key], W, zero, inf);

    for (const key of Object.keys(S)) p[key] = tot(S[key]);
    p.vs = {};
    opp.forEach((j, k) => {
      const v = {id: p.id, sport: 'basketball', name: p.name, team: p.team, pos: p.pos, opp: 'bbt-' + j};
      for (const key of Object.keys(S)) v[key] = S[key][k];
      p.vs['bbt-' + j] = v;
    });
  });
  return list;
}


function buildSample(){
  nameRng = rng(90210);
  USED = new Set([...FB_ROSTER, ...BB_ROSTER].map(r => r[0]));
  const football = addFootballOpponents(buildFootball());
  const basketball = addBasketballOpponents(buildBasketball());
  return {
    teams: {football: FB_TEAMS.slice(), basketball: BB_TEAMS.slice()},
    players: [...football, ...basketball],
  };
}

module.exports = {buildSample, FB_TEAMS, BB_TEAMS, FB_GAMES, BB_GAMES, fbCount, bbCount, FB_POS, BB_POS};
