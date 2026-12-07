'use strict';

const fs = require('node:fs');
const path = require('node:path');

function backupCandidates(root) {
  const directory = path.join(root, 'data', 'backups');
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, {withFileTypes: true})
    .filter(entry => entry.isFile() && entry.name.endsWith('.db'))
    .map(entry => {
      const file = path.join(directory, entry.name);
      const stat = fs.statSync(file);
      return {path: file, bytes: stat.size, modifiedAt: stat.mtime.toISOString()};
    })
    .sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
}

function backupDirectory(root) {
  return path.join(root, 'data', 'backups');
}

function validateKeep(keep) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('keep must be a positive integer');
}

function explicitTarget(root, target) {
  const directory = path.resolve(backupDirectory(root));
  const resolved = path.resolve(target);
  if (resolved === directory || !resolved.startsWith(`${directory}${path.sep}`)) {
    throw new Error('retention target must be an exact backup file inside data/backups');
  }
  const stat = fs.statSync(resolved, {throwIfNoEntry: false});
  if (!stat?.isFile() || !resolved.endsWith('.db')) {
    throw new Error('retention target must be an exact backup file inside data/backups');
  }
  return resolved;
}

function planRetention(root, {dryRun = true, keep = 7, targets = []} = {}) {
  validateKeep(keep);
  const candidates = backupCandidates(root);
  const eligible = candidates.slice(keep);
  const requested = [...new Set(targets.map(target => explicitTarget(root, target)))];
  const selected = requested.length
    ? requested.map(target => {
      const candidate = candidates.find(item => path.resolve(item.path) === target);
      if (!candidate) throw new Error(`retention target is not a current backup: ${target}`);
      if (!eligible.some(item => path.resolve(item.path) === target)) throw new Error(`retention target is protected by keep=${keep}: ${target}`);
      return candidate;
    })
    : eligible;
  return {
    dryRun,
    keep,
    candidates,
    eligible,
    selected,
    mutations: 0,
    message: 'No files were changed. Review candidates and explicitly approve a recoverable archive operation before changing storage.',
  };
}

function applyRetention(root, {keep, targets, purge = false} = {}) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('apply retention requires one or more explicit --target backup files');
  }
  const plan = planRetention(root, {dryRun: false, keep, targets});
  const archiveRoot = path.join(root, 'data', 'retention-archive', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(archiveRoot, {recursive: true});
  const moved = plan.selected.map(candidate => {
    const original = path.basename(candidate.path);
    const extension = path.extname(original);
    const stem = original.slice(0, -extension.length);
    let archivePath = path.join(archiveRoot, original);
    let suffix = 1;
    while (fs.existsSync(archivePath)) {
      archivePath = path.join(archiveRoot, `${stem}-${suffix}${extension}`);
      suffix += 1;
    }
    fs.renameSync(candidate.path, archivePath);
    return {sourcePath: candidate.path, archivePath};
  });
  const purged = purge ? moved.map(item => {
    fs.rmSync(item.archivePath, {force: true});
    return item.archivePath;
  }) : [];
  return {dryRun: false, keep: plan.keep, moved, purged, mutations: moved.length, archiveRoot};
}

function parseArgs(argv) {
  const options = {dryRun: true, keep: null, targets: [], purge: false};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--apply') options.dryRun = false;
    else if (arg === '--keep') options.keep = Number(argv[++index]);
    else if (arg === '--target') options.targets.push(argv[++index]);
    else if (arg === '--purge') options.purge = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return options;
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.dryRun) {
      const plan = planRetention(root, {dryRun: true, keep: options.keep || 7, targets: options.targets});
      console.log(plan.message);
      for (const candidate of plan.eligible) console.log(`${candidate.modifiedAt} ${candidate.bytes} ${candidate.path}`);
    } else {
      const result = applyRetention(root, {keep: options.keep, targets: options.targets, purge: options.purge});
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {backupCandidates, planRetention, applyRetention, parseArgs};
