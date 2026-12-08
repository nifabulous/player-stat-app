#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_HOOK = path.join(__dirname, 'pre-push-loopkeeper.sh');
const MANAGED_MARKER = '# loopkeeper-managed-pre-push';

function isDisabledHooksSentinel(rawPath) {
  const value = String(rawPath || '').trim();
  return value === '/dev/null' || value.toUpperCase() === 'NUL';
}

function readConfiguredHooksPath(root, {expandTilde = false, localOnly = false} = {}) {
  try {
    const args = ['config'];
    if (localOnly) args.push('--local');
    if (expandTilde) args.push('--path');
    args.push('--get', 'core.hooksPath');
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function resolveActiveHooksDir(root, {allowGlobal = false} = {}) {
  try {
    const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (inside !== 'true') return null;
    const localConfigured = readConfiguredHooksPath(root, {localOnly: true});
    const effectiveConfigured = readConfiguredHooksPath(root, {localOnly: false});
    if (effectiveConfigured && !localConfigured && !allowGlobal) {
      return null;
    }
    const rawConfigured = localConfigured || effectiveConfigured;
    if (rawConfigured) {
      if (isDisabledHooksSentinel(rawConfigured)) return null;
      const expanded = readConfiguredHooksPath(root, {expandTilde: true, localOnly: Boolean(localConfigured)}) || rawConfigured;
      return isDisabledHooksSentinel(expanded) ? null : path.resolve(root, expanded);
    }
    const rawHooksDir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return rawHooksDir && !isDisabledHooksSentinel(rawHooksDir) ? path.resolve(root, rawHooksDir) : null;
  } catch {
    return null;
  }
}

function installPrePushHook({root = ROOT, force = false, allowGlobal = false} = {}) {
  const localConfigured = readConfiguredHooksPath(root, {localOnly: true});
  const effectiveConfigured = readConfiguredHooksPath(root, {localOnly: false});
  if (isDisabledHooksSentinel(effectiveConfigured)) {
    return {installed: false, reason: `git hooks disabled (${effectiveConfigured})`};
  }
  if (effectiveConfigured && !localConfigured && !allowGlobal) {
    return {
      installed: false,
      reason: 'global/system core.hooksPath detected; skipping automatic install (pass --allow-global-hooks to opt in)',
    };
  }
  const hooksDir = resolveActiveHooksDir(root, {allowGlobal});
  if (!hooksDir) return {installed: false, reason: 'not a git repository'};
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
  const allowGlobal = process.argv.includes('--allow-global-hooks');
  const result = installPrePushHook({force, allowGlobal});
  console.log(JSON.stringify(result));
}

module.exports = {installPrePushHook, resolveActiveHooksDir, SOURCE_HOOK, MANAGED_MARKER};
