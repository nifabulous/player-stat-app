'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');

const PYTHON = String.raw`
import json, sys
sys.path.insert(0, 'ml')
import train_challenger as t

row_points = {"featureSnapshot": {"recent": [], "markets": {"points": {"line": 20.5}}}}
row_rebounds = {"featureSnapshot": {"recent": [], "markets": {"rebounds": {"line": 8.5}}}}
names, values = t.stable_feature_vectors([row_points, row_rebounds])
assert len(names) == len(values[0]) == len(values[1])
assert names.index('market_points_line') < len(names)
assert names.index('market_rebounds_line') < len(names)
assert values[1][names.index('market_points_line')] == 0.0
assert values[0][names.index('market_rebounds_line')] == 0.0
try:
    t.fit_ridge([[1.0], [1.0, 2.0]], [1.0, 2.0], 1.0)
except ValueError:
    pass
else:
    raise AssertionError('fit_ridge must reject inconsistent feature widths')

csv = {
  'schemaVersion': '4', 'actualPointsRebounds': '31', 'actualPointsAssists': '28', 'actualPra': '34',
  'actualAssistsRebounds': '12', 'actualStealsBlocks': '2',
  'actualFirstQuarterPoints': '6', 'actualPersonalFouls': '3',
}
actual = t.csv_row(csv)['actual']
assert actual['pointsRebounds'] == 31
assert actual['pointsAssists'] == 28
assert actual['pra'] == 34
assert actual['assistsRebounds'] == 12
assert actual['stealsBlocks'] == 2
assert actual['firstQuarterPoints'] == 6
assert actual['personalFouls'] == 3
print(json.dumps({'ok': True}))
`;

test('challenger uses one market feature schema and preserves composite CSV actuals', () => {
  const result = spawnSync('python3', ['-c', PYTHON], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), {ok: true});
});
