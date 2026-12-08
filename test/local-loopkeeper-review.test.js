'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const {
  parseArgs,
  parseRepoSlug,
  canonicalJson,
  normalizeSafeRepoRelPath,
  boundUtf8,
  ensureTrustKeyFile,
  buildCallerAttestedManifest,
  stageReviewWorkspace,
  summarizeTrailer,
  runLocalReview,
} = require('../scripts/local-loopkeeper-review');
const {installPrePushHook} = require('../scripts/install-git-hooks');

const ROOT = path.resolve(__dirname, '..');

function gitIn(cwd, args) {
  return execFileSync('git', args, {cwd, encoding: 'utf8'});
}

function tempGitRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repoDir, '.github', 'codex'), {recursive: true});
  gitIn(repoDir, ['init', '-b', 'main']);
  gitIn(repoDir, ['config', 'user.email', 'test@example.com']);
  gitIn(repoDir, ['config', 'user.name', 'Test User']);
  gitIn(repoDir, ['remote', 'add', 'origin', 'https://github.com/nifabulous/player-stat-app.git']);
  fs.copyFileSync(path.join(ROOT, '.github', 'codex', 'review-policy.md'), path.join(repoDir, '.github', 'codex', 'review-policy.md'));
  fs.writeFileSync(path.join(repoDir, '.github', 'codex', 'context-files.txt'), 'README.md\n');
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Sample\n');
  fs.writeFileSync(path.join(repoDir, 'app.js'), 'const x = 1;\n');
  gitIn(repoDir, ['add', '.']);
  gitIn(repoDir, ['commit', '-m', 'base']);
  gitIn(repoDir, ['checkout', '-b', 'feat/sample']);
  fs.writeFileSync(path.join(repoDir, 'app.js'), 'const x = 2;\n');
  gitIn(repoDir, ['add', 'app.js']);
  gitIn(repoDir, ['commit', '-m', 'change']);
  return repoDir;
}

test('parses local Loopkeeper CLI options and repo remote slugs', () => {
  const parsed = parseArgs(['--base', 'origin/main', '--staged', '--model=gpt-5-mini', '--fail-on-p1', '--fail-on-p2', '--dry-run']);
  assert.equal(parsed.base, 'origin/main');
  assert.equal(parsed.mode, 'staged');
  assert.equal(parsed.model, 'gpt-5-mini');
  assert.equal(parsed.failOnP1, true);
  assert.equal(parsed.failOnP2, true);
  assert.equal(parsed.dryRun, true);
  assert.throws(() => parseArgs(['--base']), /--base requires a value/);
  assert.throws(() => parseArgs(['--max-diff-bytes', '0']), /between 1 and 100000/);

  assert.equal(parseRepoSlug('https://github.com/nifabulous/player-stat-app.git'), 'nifabulous/player-stat-app');
  assert.equal(parseRepoSlug('git@github.com:nifabulous/player-stat-app.git'), 'nifabulous/player-stat-app');
  assert.equal(parseRepoSlug(''), 'local/player-stat-app');
});

test('canonicalJson sorts nested keys deterministically and builds a verifiable caller-attested manifest', () => {
  assert.equal(canonicalJson({b: 1, a: {d: 'é', c: 2}}), '{"a":{"c":2,"d":"\\u00e9"},"b":1}');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-test-'));
  try {
    const keyFile = path.join(dir, 'keys.json');
    const keyInfo = ensureTrustKeyFile(keyFile);
    assert.equal(keyInfo.secret.length, 32);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(keyFile).mode & 0o077, 0);
    }

    const manifest = buildCallerAttestedManifest({
      repo: 'nifabulous/player-stat-app',
      headSha: 'a'.repeat(40),
      trustedRevision: 'b'.repeat(40),
      keyId: keyInfo.keyId,
      secret: keyInfo.secret,
      contextFiles: ['README.md'],
    });
    assert.equal(manifest.trust.mode, 'caller-attested');
    assert.equal(manifest.trust.verification.method, 'hmac-sha256');
    assert.match(manifest.trust.verification.record.manifest_sha256, /^[0-9a-f]{64}$/);
    assert.match(manifest.trust.verification.record.signature, /^[0-9a-f]{64}$/);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('staged local Loopkeeper workspace passes dry-run and real loopkeeper manifest/attestation checks when installed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-stage-'));
  try {
    const repoDir = tempGitRepo(dir);
    const keyFile = path.join(dir, 'keys.json');
    const keyInfo = ensureTrustKeyFile(keyFile);
    const trustedRoot = path.join(dir, 'trusted');
    const untrustedRoot = path.join(dir, 'untrusted');
    const manifestPath = path.join(dir, 'manifest.json');

    const staged = stageReviewWorkspace({
      root: repoDir,
      trustedRoot,
      untrustedRoot,
      manifestPath,
      options: parseArgs(['--base', 'main', '--committed']),
      keyInfo,
    });
    assert.equal(fs.existsSync(path.join(trustedRoot, 'review-policy.md')), true);
    assert.equal(fs.existsSync(path.join(trustedRoot, 'README.md')), true);
    assert.equal(fs.existsSync(path.join(untrustedRoot, 'metadata.json')), true);
    assert.equal(fs.existsSync(path.join(untrustedRoot, 'diff.patch')), true);
    assert.match(fs.readFileSync(path.join(untrustedRoot, 'diff.patch'), 'utf8'), /const x = 2;/);
    assert.equal(staged.manifest.trusted.policy, 'review-policy.md');
    assert.deepEqual(staged.copiedContext, ['README.md']);
    assert.match(staged.trustedHashes['review-policy.md'], /^[0-9a-f]{64}$/);
    assert.match(staged.trustedHashes['README.md'], /^[0-9a-f]{64}$/);

    // Untrusted branch/working-tree tampering with policy/context must not affect trustedRoot.
    fs.writeFileSync(path.join(repoDir, '.github', 'codex', 'review-policy.md'), '# Tampered\n');
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Tampered README\n');
    const dirTampered = path.join(dir, 'tampered');
    const tr2 = path.join(dirTampered, 'trusted');
    const ur2 = path.join(dirTampered, 'untrusted');
    stageReviewWorkspace({
      root: repoDir,
      trustedRoot: tr2,
      untrustedRoot: ur2,
      manifestPath: path.join(dirTampered, 'manifest.json'),
      options: parseArgs(['--base', 'main']),
      keyInfo,
    });
    assert.equal(fs.readFileSync(path.join(tr2, 'README.md'), 'utf8'), '# Sample\n');
    assert.doesNotMatch(fs.readFileSync(path.join(tr2, 'review-policy.md'), 'utf8'), /Tampered/);

    assert.throws(
      () => runLocalReview(['--key-file', keyFile], {LOOPKEEPER_API_KEY: '', LOOPKEEPER_MODEL: ''}),
      /LOOPKEEPER_API_KEY must be set/,
    );

    const lkBin = spawnSync('which', ['loopkeeper'], {encoding: 'utf8'});
    if (lkBin.status === 0) {
      const pyVerify = spawnSync(fs.realpathSync(lkBin.stdout.trim()).replace(/\/loopkeeper$/, '/python'), ['-c', `
import json, sys
from pathlib import Path
from loopkeeper.manifest import load_manifest
from loopkeeper.attestation import AttestationVerifier
from loopkeeper.cli import _load_trusted_policy
m_path, tr, ur, kf = [Path(p) for p in sys.argv[1:5]]
m = load_manifest(m_path, tr, ur)
AttestationVerifier().verify(m["trust"]["verification"]["record"], m, kf)
p = _load_trusted_policy(m, tr)
assert p.display_name == "Player Stat Lab review policy"
assert "point-in-time-integrity" in p.categories
`, manifestPath, trustedRoot, untrustedRoot, keyFile], {encoding: 'utf8'});
      assert.equal(pyVerify.status, 0, pyVerify.stderr);
    }
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('rejects traversal, non-relative context entries, and symlink blobs in trusted revision', () => {
  for (const bad of ['../secret.txt', '/etc/passwd', 'docs/../secret.md', 'a\\b.md', 'C:foo.md', './README.md', '']) {
    assert.throws(() => normalizeSafeRepoRelPath(bad));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-sec-'));
  try {
    const repoDir = tempGitRepo(dir);
    gitIn(repoDir, ['checkout', 'main']);
    fs.symlinkSync('README.md', path.join(repoDir, 'link.md'));
    fs.writeFileSync(path.join(repoDir, '.github', 'codex', 'context-files.txt'), 'link.md\n');
    gitIn(repoDir, ['add', 'link.md', '.github/codex/context-files.txt']);
    gitIn(repoDir, ['commit', '-m', 'add symlink context']);
    gitIn(repoDir, ['checkout', '-b', 'feat/check']);
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'const x = 3;\n');
    gitIn(repoDir, ['add', 'app.js']);
    gitIn(repoDir, ['commit', '-m', 'change on check']);

    const keyInfo = ensureTrustKeyFile(path.join(dir, 'keys.json'));
    assert.throws(() => stageReviewWorkspace({
      root: repoDir,
      trustedRoot: path.join(dir, 'trusted'),
      untrustedRoot: path.join(dir, 'untrusted'),
      manifestPath: path.join(dir, 'manifest.json'),
      options: parseArgs(['--base', 'main', '--committed']),
      keyInfo,
    }), /regular non-symlink file blob/);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('boundUtf8 never exceeds tiny byte caps including the truncation notice', () => {
  for (const cap of [1, 5, 16, 40]) {
    const res = boundUtf8('a'.repeat(100), cap);
    assert.equal(res.truncated, true);
    assert.ok(Buffer.byteLength(res.text, 'utf8') <= cap);
  }
  const exact = boundUtf8('hello', 10);
  assert.equal(exact.truncated, false);
  assert.equal(exact.text, 'hello');
});

test('summarizeTrailer reads embedded loopkeeper-verdict comments and fallback trailer payloads', () => {
  const fromReviewMd = summarizeTrailer(
    {status: 'complete', valid: true},
    '# Review\n\n<!-- loopkeeper-verdict: {"findings":[{"sev":"P3","state":"NEW"}],"schema":2,"verdict":"COMMENT"} -->\n',
  );
  assert.equal(fromReviewMd.verdict, 'COMMENT');
  assert.deepEqual(fromReviewMd.counts, {p1: 0, p2: 0, p3: 1, newOrOpen: 1, resolved: 0});

  const summary = summarizeTrailer({
    trailer: {
      verdict: 'COMMENT',
      findings: [
        {sev: 'P1', state: 'NEW'},
        {sev: 'P2', state: 'OPEN'},
        {sev: 'P1', state: 'RESOLVED'},
      ],
    },
  });
  assert.equal(summary.verdict, 'COMMENT');
  assert.deepEqual(summary.counts, {p1: 2, p2: 1, p3: 0, newOrOpen: 2, resolved: 1});
});

test('installPrePushHook resolves active git hooks dir, preserves custom hooks, and replaces with force', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-hook-'));
  try {
    assert.deepEqual(installPrePushHook({root: dir}), {installed: false, reason: 'not a git repository'});
    const repoDir = tempGitRepo(dir);

    // Custom core.hooksPath is respected, and an existing custom hook is preserved unless forced.
    const customHooks = path.join(dir, 'custom-hooks');
    fs.mkdirSync(customHooks, {recursive: true});
    gitIn(repoDir, ['config', 'core.hooksPath', customHooks]);
    const hookTarget = path.join(customHooks, 'pre-push');
    fs.writeFileSync(hookTarget, '#!/bin/sh\necho custom\n', {mode: 0o755});

    const preserved = installPrePushHook({root: repoDir});
    assert.equal(preserved.installed, false);
    assert.equal(preserved.preserved, true);
    assert.match(fs.readFileSync(hookTarget, 'utf8'), /echo custom/);

    const forced = installPrePushHook({root: repoDir, force: true});
    assert.equal(forced.installed, true);
    assert.equal(forced.target, hookTarget);
    const hookBody = fs.readFileSync(hookTarget, 'utf8');
    assert.match(hookBody, /review:local -- --committed .*--head "\$local_sha" "\$GATE_FLAG"/);
    assert.match(hookBody, /GATE_FLAG="--fail-on-p2"/);
    assert.match(hookBody, /rec\.trustedRevision === process\.argv\[5\]/);
    assert.match(hookBody, /direct pushes to main are blocked/);
    if (process.platform !== 'win32') {
      assert.ok((fs.statSync(hookTarget).mode & 0o111) !== 0);
    }

    // Unrelated repositories without scripts/local-loopkeeper-review.js are skipped safely.
    const unrelatedRun = spawnSync('bash', [hookTarget], {
      cwd: repoDir,
      input: `(delete) ${'0'.repeat(40)} refs/heads/main ${'a'.repeat(40)}\n`,
      encoding: 'utf8',
    });
    assert.equal(unrelatedRun.status, 0);

    // Cached review with P2 blocks push unless ALLOW_P2_PUSH=1; P3-only passes.
    gitIn(repoDir, ['checkout', 'feat/sample']);
    const featSha = gitIn(repoDir, ['rev-parse', 'HEAD']).trim();
    const featTree = gitIn(repoDir, ['rev-parse', 'HEAD^{tree}']).trim();
    const baseMergeSha = gitIn(repoDir, ['merge-base', 'main', 'HEAD']).trim();
    fs.mkdirSync(path.join(repoDir, 'scripts'), {recursive: true});
    fs.writeFileSync(path.join(repoDir, 'scripts', 'local-loopkeeper-review.js'), '// stub\n');
    const reviewCacheDir = path.join(repoDir, 'output', 'loopkeeper');
    fs.mkdirSync(reviewCacheDir, {recursive: true});
    const writeReviewCache = counts => fs.writeFileSync(path.join(reviewCacheDir, 'last-review.json'), JSON.stringify({
      headSha: featSha, treeSha: featTree, baseRef: 'main', trustedRevision: baseMergeSha,
      mode: 'committed', valid: true, verdict: 'COMMENT', counts,
    }));
    writeReviewCache({p1: 0, p2: 1, p3: 0});
    const p2Fail = spawnSync('bash', [hookTarget], {
      cwd: repoDir,
      input: `refs/heads/feat/sample ${featSha} refs/heads/feat/sample ${'0'.repeat(40)}\n`,
      env: {...process.env, PATH: '/usr/bin:/bin'},
      encoding: 'utf8',
    });
    assert.notEqual(p2Fail.status, 0);
    const p2Allowed = spawnSync('bash', [hookTarget], {
      cwd: repoDir,
      input: `refs/heads/feat/sample ${featSha} refs/heads/feat/sample ${'0'.repeat(40)}\n`,
      env: {...process.env, ALLOW_P2_PUSH: '1'},
      encoding: 'utf8',
    });
    assert.equal(p2Allowed.status, 0);
    writeReviewCache({p1: 0, p2: 0, p3: 1});
    const p3Pass = spawnSync('bash', [hookTarget], {
      cwd: repoDir,
      input: `refs/heads/feat/sample ${featSha} refs/heads/feat/sample ${'0'.repeat(40)}\n`,
      encoding: 'utf8',
    });
    assert.equal(p3Pass.status, 0);

    // Re-running without --force still updates a loopkeeper-managed hook cleanly.
    const updated = installPrePushHook({root: repoDir});
    assert.equal(updated.installed, true);

    // Disabled core.hooksPath=/dev/null returns gracefully without throwing.
    gitIn(repoDir, ['config', 'core.hooksPath', '/dev/null']);
    const disabled = installPrePushHook({root: repoDir});
    assert.equal(disabled.installed, false);
    assert.match(disabled.reason, /disabled|not a directory/);

    // Bare repositories without a working tree are skipped safely.
    const bareDir = path.join(dir, 'bare.git');
    gitIn(dir, ['init', '--bare', bareDir]);
    const bareRun = spawnSync('bash', [hookTarget], {
      cwd: bareDir,
      input: `(delete) ${'0'.repeat(40)} refs/heads/main ${'a'.repeat(40)}\n`,
      encoding: 'utf8',
    });
    assert.equal(bareRun.status, 0);

    // Deleting remote main is blocked by pre-push-loopkeeper.sh when this project's script exists.
    const hookRun = spawnSync('bash', [hookTarget], {
      cwd: repoDir,
      input: `(delete) ${'0'.repeat(40)} refs/heads/main ${'a'.repeat(40)}\n`,
      encoding: 'utf8',
    });
    assert.equal(hookRun.status, 1);
    assert.match(hookRun.stderr, /direct pushes to main are blocked/);

    // Global core.hooksPath is skipped unless allowGlobal is explicitly enabled.
    gitIn(repoDir, ['config', '--unset', 'core.hooksPath']);
    const globalGitCfg = path.join(dir, 'global.gitconfig');
    const globalHooksDir = path.join(dir, 'global-hooks');
    fs.mkdirSync(globalHooksDir, {recursive: true});
    fs.writeFileSync(globalGitCfg, `[core]\n\thooksPath = ${globalHooksDir}\n`);
    const prevGlobalCfg = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = globalGitCfg;
    try {
      const skippedGlobal = installPrePushHook({root: repoDir});
      assert.equal(skippedGlobal.installed, false);
      assert.match(skippedGlobal.reason, /global\/system core\.hooksPath/);
      assert.equal(fs.existsSync(path.join(globalHooksDir, 'pre-push')), false);
    } finally {
      if (prevGlobalCfg === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prevGlobalCfg;
    }

    // Non-checked-out commit diff via --head works in --committed mode.
    gitIn(repoDir, ['checkout', 'main']);
    const stagedBranch = stageReviewWorkspace({
      root: repoDir,
      trustedRoot: path.join(dir, 'tr-head'),
      untrustedRoot: path.join(dir, 'ur-head'),
      manifestPath: path.join(dir, 'manifest-head.json'),
      options: parseArgs(['--base', 'main', '--head', 'feat/sample', '--committed']),
      keyInfo: ensureTrustKeyFile(path.join(dir, 'keys.json')),
    });
    assert.match(stagedBranch.collected.diff, /const x = 2;/);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
