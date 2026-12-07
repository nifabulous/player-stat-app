'use strict';

// Keep modules small enough to have one clear reason to change.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_BUDGET = 650;
const ROOTS = ['public', 'server', 'ml', 'scripts'];
const EXTENSIONS = new Set(['.css', '.html', '.js', '.py', '.r', '.sh']);

function filesUnder(relativeRoot) {
  const absoluteRoot = path.join(ROOT, relativeRoot);
  if (!fs.existsSync(absoluteRoot)) return [];
  const found = [];
  const visit = directory => {
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      if (entry.name.startsWith('.')) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (EXTENSIONS.has(path.extname(entry.name).toLowerCase())) found.push(absolute);
    }
  };
  visit(absoluteRoot);
  return found;
}

function lineCount(file) {
  const contents = fs.readFileSync(file, 'utf8');
  return contents ? contents.split(/\r?\n/).length - (contents.endsWith('\n') ? 1 : 0) : 0;
}

const rows = ROOTS.flatMap(filesUnder).map(file => {
  const relative = path.relative(ROOT, file);
  const lines = lineCount(file);
  return {relative, lines, budget: DEFAULT_BUDGET};
}).sort((a, b) => b.lines - a.lines);

const overBudget = rows.filter(row => row.lines > row.budget);
for (const row of overBudget) {
  console.error(`OVER BUDGET ${row.relative}: ${row.lines} lines (limit ${row.budget})`);
}

if (overBudget.length) {
  console.error(`ARCHITECTURE CHECK: FAIL (${overBudget.length} file${overBudget.length === 1 ? '' : 's'} over budget)`);
  process.exitCode = 1;
} else {
  console.log(`ARCHITECTURE CHECK: PASS (${rows.length} source files within budget)`);
}
