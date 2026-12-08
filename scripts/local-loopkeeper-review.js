#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const {loadDotEnv} = require('../server/env');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_KEY_FILE = path.join(os.homedir(), '.config', 'loopkeeper', 'local-trust-keys.json');
const DEFAULT_OUTPUT_DIR = path.join(ROOT, 'output', 'loopkeeper');
const DEFAULT_POLICY_REL = '.github/codex/review-policy.md';
const DEFAULT_CONTEXT_LIST_REL = '.github/codex/context-files.txt';
const DEFAULT_MAX_DIFF_BYTES = 80_000;
const DEFAULT_MAX_INPUT_BYTES = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 50_000;
const DEFAULT_MAX_OUTPUT_TOKENS = '32000';

function parseArgs(argv = []) {
  const options = {
    base: null,
    head: 'HEAD',
    mode: 'branch',
    outputDir: DEFAULT_OUTPUT_DIR,
    keyFile: null,
    model: null,
    maxDiffBytes: DEFAULT_MAX_DIFF_BYTES,
    dryRun: false,
    failOnP1: false,
    failOnP2: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--fail-on-p1') options.failOnP1 = true;
    else if (arg === '--fail-on-p2') options.failOnP2 = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--staged') options.mode = 'staged';
    else if (arg === '--committed') options.mode = 'committed';
    else if (arg === '--base') options.base = requireOptionValue(arg, argv[++i]);
    else if (arg.startsWith('--base=')) options.base = requireOptionValue('--base', arg.slice('--base='.length));
    else if (arg === '--head') options.head = requireOptionValue(arg, argv[++i]);
    else if (arg.startsWith('--head=')) options.head = requireOptionValue('--head', arg.slice('--head='.length));
    else if (arg === '--output-dir') options.outputDir = path.resolve(requireOptionValue(arg, argv[++i]));
    else if (arg.startsWith('--output-dir=')) options.outputDir = path.resolve(requireOptionValue('--output-dir', arg.slice('--output-dir='.length)));
    else if (arg === '--key-file') options.keyFile = path.resolve(requireOptionValue(arg, argv[++i]));
    else if (arg.startsWith('--key-file=')) options.keyFile = path.resolve(requireOptionValue('--key-file', arg.slice('--key-file='.length)));
    else if (arg === '--model') options.model = requireOptionValue(arg, argv[++i]);
    else if (arg.startsWith('--model=')) options.model = requireOptionValue('--model', arg.slice('--model='.length));
    else if (arg === '--max-diff-bytes') options.maxDiffBytes = Number(requireOptionValue(arg, argv[++i]));
    else if (arg.startsWith('--max-diff-bytes=')) options.maxDiffBytes = Number(requireOptionValue('--max-diff-bytes', arg.slice('--max-diff-bytes='.length)));
    else throw new Error(`unknown option "${arg}"`);
  }
  if (!Number.isInteger(options.maxDiffBytes) || options.maxDiffBytes <= 0 || options.maxDiffBytes > 100_000) {
    throw new Error('--max-diff-bytes must be an integer between 1 and 100000');
  }
  return options;
}

function requireOptionValue(flag, value) {
  if (value === undefined || value === '') throw new Error(`${flag} requires a value`);
  return value;
}

function parseRepoSlug(remoteUrl) {
  const trimmed = String(remoteUrl || '').trim();
  const match = trimmed.match(/[:/]([^/:\s]+\/[^/\s]+?)(?:\.git)?$/);
  return match ? match[1] : 'local/player-stat-app';
}

// Match Python json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True).
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${canonicalJson(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  return typeof value === 'string'
    ? encoded.replace(/[\u007f-\uffff]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
    : encoded;
}

function ensureTrustKeyFile(keyFilePath) {
  const resolved = path.resolve(keyFilePath);
  if (fs.existsSync(resolved)) {
    if (fs.lstatSync(resolved).isSymbolicLink()) {
      throw new Error(`trust key file must not be a symlink: ${resolved}`);
    }
    fs.chmodSync(resolved, 0o600);
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    const entries = Object.entries(parsed?.keys || {});
    if (parsed?.schema !== 1 || !entries.length) {
      throw new Error(`invalid loopkeeper trust key file: ${resolved}`);
    }
    const [keyId, b64] = entries[0];
    return {keyFile: resolved, keyId, secret: Buffer.from(b64, 'base64')};
  }
  fs.mkdirSync(path.dirname(resolved), {recursive: true, mode: 0o700});
  const secret = crypto.randomBytes(32);
  const keyId = 'local-default';
  const payload = `${JSON.stringify({schema: 1, keys: {[keyId]: secret.toString('base64')}}, null, 2)}\n`;
  fs.writeFileSync(resolved, payload, {encoding: 'utf8', mode: 0o600});
  fs.chmodSync(resolved, 0o600);
  return {keyFile: resolved, keyId, secret};
}

function buildCallerAttestedManifest({
  repo,
  headSha,
  trustedRevision,
  keyId,
  secret,
  policy = 'review-policy.md',
  contextFiles = [],
  metadata = 'metadata.json',
  diff = 'diff.patch',
  maxInputBytes = DEFAULT_MAX_INPUT_BYTES,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
}) {
  const unsigned = {
    manifest: 1,
    kind: 'review',
    trust: {mode: 'caller-attested', repo, head_sha: headSha, trusted_revision: trustedRevision},
    trusted: {policy, contract: null, context_files: contextFiles},
    untrusted: {metadata, diff},
    limits: {max_input_bytes: maxInputBytes, max_output_bytes: maxOutputBytes},
  };
  const canonical = `${canonicalJson(unsigned)}\n`;
  const manifestSha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const sigMessage = `loopkeeper-manifest-v1\n${manifestSha256}\n${repo}\n${headSha}\n${trustedRevision}`;
  const signature = crypto.createHmac('sha256', secret).update(sigMessage, 'utf8').digest('hex');
  return {
    ...unsigned,
    trust: {
      ...unsigned.trust,
      verification: {
        method: 'hmac-sha256',
        record: {
          schema: 1,
          method: 'hmac-sha256',
          key_id: keyId,
          repo,
          head_sha: headSha,
          trusted_revision: trustedRevision,
          manifest_sha256: manifestSha256,
          signature,
        },
      },
    },
  };
}

function runGit(root, args, allowFailure = false) {
  try {
    return execFileSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024});
  } catch (error) {
    if (allowFailure) return null;
    throw new Error(`git ${args.join(' ')} failed: ${error.stderr || error.message}`);
  }
}

function resolveBaseRef(root, requestedBase) {
  if (requestedBase) {
    const sha = runGit(root, ['rev-parse', '--verify', requestedBase], true)?.trim();
    if (!sha) throw new Error(`base ref "${requestedBase}" not found`);
    return {ref: requestedBase, sha};
  }
  for (const candidate of ['main', 'origin/main', 'HEAD~1', 'HEAD']) {
    const sha = runGit(root, ['rev-parse', '--verify', candidate], true)?.trim();
    if (sha) return {ref: candidate, sha};
  }
  throw new Error('could not resolve git base revision');
}

function normalizeSafeRepoRelPath(rawPath) {
  const rel = String(rawPath || '').trim();
  if (!rel) throw new Error('trusted path must be non-empty');
  if (/[\x00-\x1f\x7f\\:]/.test(rel) || rel.startsWith('/')) {
    throw new Error(`unsafe trusted path: ${rel}`);
  }
  const segments = rel.split('/');
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`path traversal is not allowed in trusted path: ${rel}`);
  }
  const normalized = path.posix.normalize(rel);
  if (normalized !== rel || normalized.startsWith('../')) {
    throw new Error(`non-canonical trusted path: ${rel}`);
  }
  return normalized;
}

function readTrustedBlob(root, revision, rawPath, {required = true} = {}) {
  const relPath = normalizeSafeRepoRelPath(rawPath);
  const treeLine = execFileSync('git', ['ls-tree', '-z', revision, '--', relPath], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
  const entry = treeLine.split('\0').find(Boolean);
  if (!entry) {
    if (!required) return null;
    throw new Error(`trusted path not found at ${revision}: ${relPath}`);
  }
  const tab = entry.indexOf('\t');
  const meta = tab >= 0 ? entry.slice(0, tab) : '';
  const entryPath = tab >= 0 ? entry.slice(tab + 1) : '';
  const [mode, type, objectSha] = meta.split(/\s+/);
  if (entryPath !== relPath || type !== 'blob' || (mode !== '100644' && mode !== '100755') || !/^[0-9a-f]{40,64}$/.test(objectSha || '')) {
    throw new Error(`trusted path must be a regular non-symlink file blob at ${revision}: ${relPath}`);
  }
  const content = execFileSync('git', ['cat-file', 'blob', objectSha], {
    cwd: root,
    maxBuffer: 20 * 1024 * 1024,
  });
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  return {relPath, objectSha, content, sha256};
}

function readContextEntries(root, revision) {
  const listBlob = readTrustedBlob(root, revision, DEFAULT_CONTEXT_LIST_REL, {required: false});
  if (!listBlob) return [];
  const entries = [];
  const seen = new Set();
  for (const rawLine of listBlob.content.toString('utf8').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const relPath = normalizeSafeRepoRelPath(trimmed);
    if (!seen.has(relPath)) {
      seen.add(relPath);
      entries.push(relPath);
    }
  }
  return entries;
}

function writeConfinedTrustedFile(trustedRoot, relPath, content) {
  const safeRel = normalizeSafeRepoRelPath(relPath);
  const rootResolved = fs.realpathSync(trustedRoot);
  const dest = path.resolve(rootResolved, safeRel);
  if (!dest.startsWith(`${rootResolved}${path.sep}`)) {
    throw new Error(`trusted destination escapes root: ${safeRel}`);
  }
  fs.mkdirSync(path.dirname(dest), {recursive: true});
  fs.writeFileSync(dest, content, {flag: 'wx'});
  return dest;
}

function sliceUtf8ToBytes(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function boundUtf8(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return {text, truncated: false};
  const notice = '\n\n[truncated local diff at byte cap]\n';
  const noticeBytes = Buffer.byteLength(notice, 'utf8');
  if (maxBytes <= noticeBytes) {
    return {text: sliceUtf8ToBytes(notice.trimStart(), maxBytes), truncated: true};
  }
  const sliced = sliceUtf8ToBytes(text, maxBytes - noticeBytes);
  return {text: `${sliced}${notice}`, truncated: true};
}

function collectLocalDiff(root, {baseRef, headRef = 'HEAD', mode, maxDiffBytes}) {
  const headSha = runGit(root, ['rev-parse', '--verify', headRef]).trim();
  const currentHeadSha = runGit(root, ['rev-parse', 'HEAD']).trim();
  if (headRef !== 'HEAD' && headSha !== currentHeadSha && mode !== 'committed') {
    throw new Error('--head for a non-checked-out commit requires --committed');
  }
  const branch = headSha === currentHeadSha
    ? runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    : headRef;
  const mergeBase = runGit(root, ['merge-base', baseRef, headSha], true)?.trim() || baseRef;
  let diffTargetArgs;
  if (mode === 'staged') diffTargetArgs = ['--cached'];
  else if (mode === 'committed') diffTargetArgs = [`${mergeBase}...${headSha}`];
  else diffTargetArgs = [mergeBase];

  const rawDiff = runGit(root, ['diff', '--no-color', ...diffTargetArgs]);
  const changedFiles = runGit(root, ['diff', '--name-only', ...diffTargetArgs], true)?.trim().split(/\r?\n/).filter(Boolean) || [];
  const untracked = mode === 'branch' && headSha === currentHeadSha
    ? (runGit(root, ['ls-files', '--others', '--exclude-standard'], true)?.trim().split(/\r?\n/).filter(Boolean) || [])
    : [];
  const bounded = boundUtf8(rawDiff, maxDiffBytes);
  return {
    branch,
    headSha,
    trustedRevision: mergeBase,
    diff: bounded.text,
    diffTruncated: bounded.truncated,
    changedFiles,
    untrackedFiles: untracked,
  };
}

function stageReviewWorkspace({root, trustedRoot, untrustedRoot, manifestPath, options, keyInfo}) {
  const base = resolveBaseRef(root, options.base);
  const repo = parseRepoSlug(runGit(root, ['remote', 'get-url', 'origin'], true));
  const collected = collectLocalDiff(root, {
    baseRef: base.ref,
    headRef: options.head || 'HEAD',
    mode: options.mode,
    maxDiffBytes: options.maxDiffBytes,
  });
  if (!collected.diff.trim()) {
    const untrackedHint = collected.untrackedFiles.length
      ? ` (untracked files exist: ${collected.untrackedFiles.join(', ')}; stage them with git add)`
      : '';
    throw new Error(`no diff found (${options.mode} against ${base.ref})${untrackedHint}`);
  }

  fs.mkdirSync(trustedRoot, {recursive: true});
  fs.mkdirSync(untrustedRoot, {recursive: true});

  const policyBlob = readTrustedBlob(root, collected.trustedRevision, DEFAULT_POLICY_REL);
  writeConfinedTrustedFile(trustedRoot, 'review-policy.md', policyBlob.content);

  const copiedContext = [];
  const trustedHashes = {
    'review-policy.md': policyBlob.sha256,
  };
  for (const rel of readContextEntries(root, collected.trustedRevision)) {
    const blob = readTrustedBlob(root, collected.trustedRevision, rel);
    writeConfinedTrustedFile(trustedRoot, blob.relPath, blob.content);
    copiedContext.push(blob.relPath);
    trustedHashes[blob.relPath] = blob.sha256;
  }

  const metadata = {
    source: 'local-loopkeeper-review',
    mode: options.mode,
    baseRef: base.ref,
    branch: collected.branch,
    headSha: collected.headSha,
    trustedRevision: collected.trustedRevision,
    trustedHashes,
    changedFiles: collected.changedFiles,
    untrackedFiles: collected.untrackedFiles,
    diffTruncated: collected.diffTruncated,
  };
  fs.writeFileSync(path.join(untrustedRoot, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(untrustedRoot, 'diff.patch'), collected.diff, 'utf8');

  const manifest = buildCallerAttestedManifest({
    repo,
    headSha: collected.headSha,
    trustedRevision: collected.trustedRevision,
    keyId: keyInfo.keyId,
    secret: keyInfo.secret,
    contextFiles: copiedContext,
  });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return {repo, base, collected, copiedContext, trustedHashes, manifest};
}

function parseVerdictComment(reviewMd) {
  const matches = [...String(reviewMd || '').matchAll(/<!--\s*loopkeeper-verdict:\s*(\{[\s\S]*?\})\s*-->/g)];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(matches[i][1]);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {}
  }
  return null;
}

function summarizeTrailer(trailer, reviewMd = '') {
  const embedded = parseVerdictComment(reviewMd);
  const source = embedded || trailer?.trailer || trailer || {};
  const findings = Array.isArray(source.findings) ? source.findings : [];
  const verdict = source.verdict || 'UNKNOWN';
  const counts = {p1: 0, p2: 0, p3: 0, newOrOpen: 0, resolved: 0};
  for (const f of findings) {
    const sev = String(f.sev || '').toLowerCase();
    if (sev === 'p1') counts.p1 += 1;
    else if (sev === 'p2') counts.p2 += 1;
    else if (sev === 'p3') counts.p3 += 1;
    if (f.state === 'RESOLVED') counts.resolved += 1;
    else counts.newOrOpen += 1;
  }
  return {verdict, findings, counts};
}

function runLocalReview(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const options = parseArgs(argv);
  if (options.help) {
    log('Usage: npm run review:local -- [--base main] [--head REV] [--staged|--committed] [--model MODEL] [--output-dir DIR] [--key-file PATH] [--max-diff-bytes N] [--fail-on-p1] [--fail-on-p2] [--dry-run] [--json]');
    return {help: true};
  }
  loadDotEnv(path.join(ROOT, '.env'));
  const mergedEnv = {...process.env, ...env};
  if (options.model) mergedEnv.LOOPKEEPER_MODEL = options.model;
  if (!mergedEnv.LOOPKEEPER_MAX_OUTPUT_TOKENS) mergedEnv.LOOPKEEPER_MAX_OUTPUT_TOKENS = DEFAULT_MAX_OUTPUT_TOKENS;
  if (!mergedEnv.LOOPKEEPER_MAX_OUTPUT_BYTES) mergedEnv.LOOPKEEPER_MAX_OUTPUT_BYTES = String(DEFAULT_MAX_OUTPUT_BYTES);

  if (!options.dryRun) {
    if (!mergedEnv.LOOPKEEPER_API_KEY) throw new Error('LOOPKEEPER_API_KEY must be set in environment or .env');
    if (!mergedEnv.LOOPKEEPER_MODEL) throw new Error('LOOPKEEPER_MODEL (or --model) must be set in environment or .env');
  }

  const keyInfo = ensureTrustKeyFile(options.keyFile || mergedEnv.LOOPKEEPER_TRUST_KEY_FILE || DEFAULT_KEY_FILE);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopkeeper-local-'));
  const trustedRoot = path.join(workDir, 'trusted');
  const untrustedRoot = path.join(workDir, 'untrusted');
  const manifestPath = path.join(workDir, 'manifest.json');

  try {
    const staged = stageReviewWorkspace({root: ROOT, trustedRoot, untrustedRoot, manifestPath, options, keyInfo});
    if (options.dryRun) {
      const result = {
        dryRun: true,
        repo: staged.repo,
        branch: staged.collected.branch,
        baseRef: staged.base.ref,
        headSha: staged.collected.headSha,
        changedFiles: staged.collected.changedFiles,
        untrackedFiles: staged.collected.untrackedFiles,
        diffBytes: Buffer.byteLength(staged.collected.diff, 'utf8'),
        diffTruncated: staged.collected.diffTruncated,
        contextFiles: staged.copiedContext,
        keyFile: keyInfo.keyFile,
      };
      log(JSON.stringify(result, null, 2));
      return result;
    }

    fs.mkdirSync(options.outputDir, {recursive: true});
    const proc = spawnSync('loopkeeper', [
      'review',
      '--manifest', manifestPath,
      '--trusted-root', trustedRoot,
      '--untrusted-root', untrustedRoot,
      '--output-dir', options.outputDir,
      '--trust-key-file', keyInfo.keyFile,
    ], {env: mergedEnv, encoding: 'utf8'});

    if (proc.status !== 0) {
      const detail = (proc.stderr || proc.stdout || '').trim();
      const hint = !detail && proc.status === 3
        ? ' (transport failure; check API connectivity, LOOPKEEPER_MODEL, or raise LOOPKEEPER_MAX_OUTPUT_TOKENS)'
        : '';
      throw new Error(`loopkeeper review exited with ${proc.status}${detail ? `: ${detail}` : hint}`);
    }

    const reviewPath = path.join(options.outputDir, 'review.md');
    const trailerPath = path.join(options.outputDir, 'trailer.json');
    const reviewMd = fs.readFileSync(reviewPath, 'utf8');
    const trailer = JSON.parse(fs.readFileSync(trailerPath, 'utf8'));
    const summary = summarizeTrailer(trailer, reviewMd);

    const treeSha = runGit(ROOT, ['rev-parse', `${staged.collected.headSha}^{tree}`], true)?.trim() || null;
    const lastReviewPath = path.join(options.outputDir, 'last-review.json');
    fs.writeFileSync(lastReviewPath, `${JSON.stringify({
      headSha: staged.collected.headSha,
      treeSha,
      baseRef: staged.base.ref,
      baseSha: staged.base.sha,
      trustedRevision: staged.collected.trustedRevision,
      mode: options.mode,
      status: trailer.status,
      valid: Boolean(trailer.valid),
      verdict: summary.verdict,
      counts: summary.counts,
      reviewedAt: new Date().toISOString(),
    }, null, 2)}\n`, 'utf8');

    if (options.json) {
      log(JSON.stringify({reviewPath, trailerPath, status: trailer.status, ...summary}, null, 2));
    } else {
      log(reviewMd);
      log(`\nArtifacts written to ${options.outputDir} (status: ${trailer.status}, P1: ${summary.counts.p1}, P2: ${summary.counts.p2}, P3: ${summary.counts.p3})`);
    }
    if ((options.failOnP1 && summary.counts.p1 > 0) || (options.failOnP2 && (summary.counts.p1 > 0 || summary.counts.p2 > 0))) {
      process.exitCode = 2;
    }
    return {reviewPath, trailerPath, trailer, summary};
  } finally {
    fs.rmSync(workDir, {recursive: true, force: true});
  }
}

if (require.main === module) {
  try {
    runLocalReview();
  } catch (error) {
    console.error(`review:local failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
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
};
