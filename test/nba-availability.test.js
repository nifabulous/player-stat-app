'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {putAvailabilityEvidence} = require('../server/prediction-queries');
const {importTeamReport, latestAvailability} = require('../server/nba-availability');
const {critique} = require('../server/agents/prediction-critic');

const observedAt = '2026-12-18T21:00:00.000Z';
const cutoffAt = '2026-12-18T22:00:00.000Z';
const report = {gameId:'g',teamId:'h',observedAt,sourceUrl:'https://official.nba.com/report',
  complete:true,roster:[{playerId:'p',active:true}],entries:[],reportedCount:0};
function setup(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO canonical_teams(id,sport,league,name,active) VALUES
    ('h','basketball','NBA','Home',1),('a','basketball','NBA','Away',1);
    INSERT INTO canonical_players(id,sport,display_name,created_at) VALUES ('p','basketball','Player','${observedAt}');
    INSERT INTO games(id,sport,league,season,scheduled_at,status,home_team_id,away_team_id,selected_source,updated_at)
    VALUES ('g','basketball','NBA','2026/27','2026-12-19T01:00:00.000Z','scheduled','h','a','test','${observedAt}')`);
  return db;
}
function read(db, extra={}) {
  return latestAvailability(db,{gameId:'g',teamId:'h',playerId:'p',league:'NBA',cutoffAt,
    participation:{sampleSize:5,nonPlayed:0,zeroHeavy:false},...extra});
}
function check(availability) {
  return critique({market:'points',side:'over',line:12.5,edge:0.1,expectedValue:0.12,modelProbability:0.72,quoteCapturedAt:observedAt,
    featureSnapshot:{availability,recent:Array(8).fill({points:17})}},cutoffAt);
}
test('complete report, active roster and recent play permit a presumption only after observation', t => {
  const db = setup(t);
  importTeamReport(db,report);
  assert.equal(read(db,{cutoffAt:'2026-12-18T20:59:00.000Z'}).assessment,'awaiting_report');
  assert.equal(read(db,{cutoffAt:'2026-12-20T10:00:00.000Z'}).assessment,'awaiting_report');
  assert.equal(read(db,{participation:{sampleSize:5,nonPlayed:2,zeroHeavy:true}}).assessment,'needs_review');
  assert.equal(read(db).assessment,'presumed_available');
  assert.equal(check(read(db)).decision,'supported');
  assert.ok(check(read(db)).supportingEvidence.includes('PRESUMED_AVAILABLE'));
  importTeamReport(db,{...report,observedAt:cutoffAt,complete:false});
  assert.deepEqual(check(read(db)).reasonCodes,['AWAITING_TEAM_REPORT']);
});
test('incomplete, unmapped and ESPN clearance evidence cannot establish availability', t => {
  const db = setup(t);
  assert.throws(()=>importTeamReport(db,{...report,reportedCount:1}));
  assert.throws(()=>importTeamReport(db,{...report,reportedCount:1,entries:[{playerId:'x',status:'out'}]}));
  putAvailabilityEvidence(db,{gameId:'g',playerId:'p',observedAt,source:'espn-injuries',status:'available',payload:{cleared:true}});
  assert.equal(check(read(db)).decision,'uncertain');
  assert.equal(read(db).assessment,'awaiting_report');
});
test('confirmed starter is available unless a current injury or inactive roster conflicts', t => {
  const db = setup(t);
  putAvailabilityEvidence(db,{gameId:'g',playerId:'p',observedAt,source:'lineup',starterStatus:'confirmed'});
  assert.equal(read(db).assessment,'available');
  importTeamReport(db,{...report,reportedCount:1,entries:[{playerId:'p',status:'questionable'}]});
  assert.equal(check(read(db)).decision,'uncertain');
  importTeamReport(db,{...report,observedAt:cutoffAt,roster:[{playerId:'p',active:false}]});
  assert.equal(check(read(db)).decision,'unsupported');
});

test('ESPN omission is neutral with current team coverage and recent play, never confirmation', t => {
  const db = setup(t);
  const history = [17,15,13].map(day => ({scheduledAt:'2026-12-' + day + 'T00:00:00Z', played:1,minutes:22}));
  const options = {season:'2026/27',history};
  db.exec(`INSERT INTO canonical_players(id,sport,display_name,created_at) VALUES ('other','basketball','Other','${observedAt}')`);
  const insert = db.prepare(`INSERT INTO player_injury_reports(sport,league,season,provider,provider_injury_id,
    provider_player_id,canonical_player_id,canonical_team_id,player_name,reported_status,availability_status,observed_at,payload_json)
    VALUES('basketball','NBA','2026/27','espn-injuries',?, '123', ?, ?, 'Example','out','out',?, '{}')`);
  insert.run('a','other','a',observedAt);
  assert.equal(read(db,options).assessment,'awaiting_report');
  insert.run('h','other','h',observedAt);
  insert.run('p','p','h','2026-12-18T23:00:00.000Z');
  const result = read(db,options);
  assert.equal(result.assessment,'not_listed');
  assert.equal(result.effectiveStatus,'unknown');
  assert.equal(check(result).decision,'uncertain');
  assert.deepEqual(check(result).supportingEvidence,['POSITIVE_EXPECTED_VALUE','RECENT_HIT_RATE_SUPPORT']);
  assert.equal(check({...result,observedAt:'2026-12-16T10:00:00Z'}).decision,'uncertain');
  assert.equal(read(db,{...options,history:history.slice(1)}).assessment,'awaiting_report');
  assert.equal(read(db,{...options,history:[{...history[0],played:0},...history.slice(1)]}).assessment,'awaiting_report');
  assert.equal(read(db,{...options,cutoffAt:'2026-12-18T23:15:00Z'}).assessment,'awaiting_report');
  putAvailabilityEvidence(db,{gameId:'g',playerId:'p',observedAt,source:'injury',status:'out'});
  assert.equal(check(read(db,options)).decision,'unsupported');
});

test('prediction UI keeps internal availability codes out of the tooltip', () => {
  const source = require('node:fs').readFileSync(require.resolve('../public/app/prediction-core.js'), 'utf8');
  const ui = {esc: String};
  require('node:vm').runInNewContext(source, ui);
  assert.match(ui.predictionAvailabilityLabel({status:'unknown'}), /Awaiting confirmation/);
  assert.equal(ui.predictionAvailabilityLabel({status:'unknown', assessment:'not_listed'}), 'Unlisted on ESPN');
  assert.doesNotMatch(ui.predictionConfidence({featureSnapshot:{availability:{status:'unknown'}}}), /unknown/i);
});
