'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {execFileSync: defaultExecFileSync} = require('node:child_process');

const {writePredictionTrainingExport} = require('./prediction-training');

const REPO_ROOT = path.join(__dirname, '..');

function parseJsonOutput(output, label) {
  const lines = String(output || '').trim().split('\n').reverse();
  for (const line of lines) {
    try { return JSON.parse(line); } catch {}
  }
  throw new Error(`${label} returned no JSON report`);
}

// A hung Python process must not stall the scheduled import. The child is killed after the limit
// and the cycle reports 'failed' without rolling back the import.
const DEFAULT_PYTHON_TIMEOUT_MS = 10 * 60 * 1000;

function pythonTimeoutMs(env = process.env) {
  const value = Number(env.PSL_PYTHON_TIMEOUT_MS);
  return Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_PYTHON_TIMEOUT_MS;
}

function runLearningCycle(db, {
  sport = 'basketball',
  season = '2026/27',
  runId = null,
  outputDir = path.join(REPO_ROOT, 'data', 'exports'),
  modelsDir = path.join(REPO_ROOT, 'data', 'models'),
  pythonBin = process.env.PSL_PYTHON_BIN || 'python3',
  minimumRows = 50,
  preferredRows = 300,
  execFileSync = defaultExecFileSync,
  pythonTimeoutMs: timeoutMs = pythonTimeoutMs(),
} = {}) {
  const childOptions = {cwd: REPO_ROOT, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL'};
  const exportPath = path.resolve(outputDir, `prediction-training-${String(season).replace('/', '-')}.jsonl`);
  const reportPath = path.resolve(modelsDir, `challenger-${String(season).replace('/', '-')}.json`);
  const artifactPath = path.resolve(modelsDir, `challenger-${String(season).replace('/', '-')}-artifact.json`);
  try {
    const exportResult = writePredictionTrainingExport(db, {sport, season, runId, outputPath: exportPath, format: 'jsonl'});
    const validationOutput = execFileSync(pythonBin, [
      path.join(REPO_ROOT, 'ml', 'validate_training_data.py'),
      '--input', exportPath,
      '--minimum-rows', String(minimumRows),
      '--preferred-rows', String(preferredRows),
    ], childOptions);
    const validation = parseJsonOutput(validationOutput, 'training validation');
    if (validation.error) throw new Error(validation.error);
    if (!validation.ready_for_training) {
      return {status: 'waiting', sport, season, exportPath, exportRows: exportResult.rows, validation, challenger: null};
    }
    fs.mkdirSync(modelsDir, {recursive: true});
    const challengerOutput = execFileSync(pythonBin, [
      path.join(REPO_ROOT, 'ml', 'train_challenger.py'),
      '--input', exportPath,
      '--output', reportPath,
      '--model-output', artifactPath,
      '--minimum-rows', String(minimumRows),
    ], childOptions);
    const report = parseJsonOutput(challengerOutput, 'challenger training');
    if (report.error) throw new Error(report.error);
    return {
      status: report.promotion?.eligible ? 'eligible' : 'retained',
      sport,
      season,
      exportPath,
      exportRows: exportResult.rows,
      validation,
      reportPath,
      artifactPath,
      challenger: {reportPath, artifactPath, report},
    };
  } catch (error) {
    return {status: 'failed', sport, season, exportPath, reportPath, artifactPath, error: error.message};
  }
}

module.exports = {runLearningCycle, parseJsonOutput, pythonTimeoutMs};
