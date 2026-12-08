#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_HOOK = path.join(__dirname, 'pre-push-loopkeeper.sh');
const GIT_HOOKS_DIR = path.join(ROOT, '.git', 'hooks');
const TARGET_HOOK = path.join(GIT_HOOKS_DIR, 'pre-push');

function installPrePushHook({root = ROOT} = {}) {
  const gitDir = path.join(root, '.git');
  if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) {
    return {installed: false, reason: 'no .git directory'};
  }
  const hooksDir = path.join(gitDir, 'hooks');
  fs.mkdirSync(hooksDir, {recursive: true});
  const target = path.join(hooksDir, 'pre-push');
  const script = fs.readFileSync(SOURCE_HOOK, 'utf8');
  fs.writeFileSync(target, script, {encoding: 'utf8', mode: 0o755});
  fs.chmodSync(target, 0o755);
  return {installed: true, target};
}

if (require.main === module) {
  const result = installPrePushHook();
  console.log(JSON.stringify(result));
}

module.exports = {installPrePushHook, SOURCE_HOOK, TARGET_HOOK};
