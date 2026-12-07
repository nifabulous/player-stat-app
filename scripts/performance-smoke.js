'use strict';

const endpoints = [
  '/api/status',
  '/api/dataset?sport=basketball',
  '/api/predictions?sport=basketball&season=2026%2F27&limit=100',
  '/api/slate?sport=basketball&season=2026%2F27&limit=100',
];

// These are intentionally generous CI-safe ceilings. They catch accidental
// payload or query regressions without turning a normal laptop's variance into
// a failed smoke check.
const PERFORMANCE_BUDGETS = Object.freeze({
  '/api/status': Object.freeze({milliseconds: 1000, wireBytes: 10_000, decodedBytes: 10_000}),
  '/api/dataset?sport=basketball': Object.freeze({milliseconds: 1000, wireBytes: 250_000, decodedBytes: 1_500_000}),
  '/api/predictions?sport=basketball&season=2026%2F27&limit=100': Object.freeze({milliseconds: 1500, wireBytes: 250_000, decodedBytes: 2_000_000}),
  '/api/slate?sport=basketball&season=2026%2F27&limit=100': Object.freeze({milliseconds: 1000, wireBytes: 125_000, decodedBytes: 550_000}),
});

async function measure(base, endpoint) {
  const started = performance.now();
  const response = await fetch(new URL(endpoint, base), {headers: {'accept-encoding': 'br, gzip'}});
  const decodedBytes = (await response.arrayBuffer()).byteLength;
  const wireBytes = Number(response.headers.get('content-length')) || decodedBytes;
  return {
    endpoint,
    status: response.status,
    milliseconds: Number((performance.now() - started).toFixed(1)),
    wireBytes,
    decodedBytes,
    encoding: response.headers.get('content-encoding') || 'identity',
  };
}

function checkBudgets(results) {
  const violations = [];
  for (const result of results) {
    const budget = PERFORMANCE_BUDGETS[result.endpoint];
    if (!budget) continue;
    for (const metric of ['milliseconds', 'wireBytes', 'decodedBytes']) {
      if (result[metric] > budget[metric]) {
        violations.push(`${result.endpoint} ${metric} ${result[metric]} exceeded budget ${budget[metric]}`);
      }
    }
  }
  return violations;
}

async function main(base = process.env.PSL_BASE_URL || 'http://localhost:3000') {
  const results = [];
  for (const endpoint of endpoints) results.push(await measure(base, endpoint));
  const violations = checkBudgets(results);
  process.stdout.write(`${JSON.stringify({base, results, budgets: PERFORMANCE_BUDGETS, violations})}\n`);
  if (results.some(result => result.status < 200 || result.status >= 300) || violations.length) process.exitCode = 1;
  return results;
}

if (require.main === module) main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });

module.exports = {endpoints, PERFORMANCE_BUDGETS, checkBudgets, measure, main};
