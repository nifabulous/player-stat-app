#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_HOOK = path.join(__dirname, 'pre-push-loopkeeper.sh');
const MANAGED_MARKER = '# loopkeeper-managed-pre-push';

function resolveActiveHooksDir(root) {
  try {
    const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (inside !== 'true') return null;
    try {
      const configured = execFileSync('git', ['config', '--path', '--get', 'core.hooksPath'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (configured) return path.resolve(root, configured);
    } catch {}
    const rawHooksDir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return rawHooksDir ? path.resolve(root, rawHooksDir) : null;
  } catch {
    return null;
  }
}

function installPrePushHook({root = ROOT, force = false} = {}) {
  const hooksDir = resolveActiveHooksDir(root);
  if (!hooksDir) return {installed: false, reason: 'not a git repository'};
  if (hooksDir === '/dev/null' || hooksDir.toUpperCase() === 'NUL') {
    return {installed: false, reason: `git hooks disabled (${hooksDir})`};
  }
  if (fs.existsSync(hooksDir) && !fs.statSync(hooksDir).isDirectory()) {
    return {installed: false, reason: `git hooks path is not a directory (${hooksDir})`};
  }

  fs.mkdirSync(hooksDir, {recursive: true});
  const target = path.join(hooksDir, 'pre-push');
  if (fs.existsSync(target) && !force) {
    const existing = fs.readFileSync(target, 'utf8');
    if (!existing.includes(MANAGED_MARKER)) {
      return {
        installed: false,
        preserved: true,
        target,
        reason: 'existing custom pre-push hook preserved (pass --force to replace)',
      };
    }
  }

  const script = fs.readFileSync(SOURCE_HOOK, 'utf8');
  fs.writeFileSync(target, script, {encoding: 'utf8', mode: 0o755});
  fs.chmodSync(target, 0o755);
  return {installed: true, target};
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  const result = installPrePushHook({force});
  console.log(JSON.stringify(result));
}

module.exports = {installPrePushHook, resolveActiveHooksDir, SOURCE_HOOK, MANAGED_MARKER};
