'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FREE_SPACE_WARNING_BYTES = 1024 ** 3;

function directoryBytes(directory) {
  if (!fs.existsSync(directory)) return 0;
  const stat = fs.statSync(directory);
  if (!stat.isDirectory()) return stat.size;
  return fs.readdirSync(directory, {withFileTypes: true}).reduce((total, entry) => {
    if (entry.name.startsWith('.')) return total;
    return total + directoryBytes(path.join(directory, entry.name));
  }, 0);
}

function fileCount(directory) {
  if (!fs.existsSync(directory)) return 0;
  return fs.readdirSync(directory, {withFileTypes: true}).reduce((total, entry) => {
    const absolute = path.join(directory, entry.name);
    return total + (entry.isDirectory() ? fileCount(absolute) : 1);
  }, 0);
}

function freeBytesFor(directory) {
  if (typeof fs.statfsSync !== 'function') return null;
  const stats = fs.statfsSync(directory);
  return Number(stats.bavail) * Number(stats.bsize);
}

function collectStorageReport(root, {freeBytes = freeBytesFor(root)} = {}) {
  const data = path.join(root, 'data');
  const backups = path.join(data, 'backups');
  const rawDirectories = ['fbref-pannadata', 'exports', 'flashscore-nba-2026-27.json']
    .map(name => path.join(data, name));
  const rawBytes = rawDirectories.reduce((total, directory) => total + directoryBytes(directory), 0);
  return {
    root,
    freeSpace: {
      bytes: freeBytes,
      warning: Number.isFinite(freeBytes) && freeBytes < FREE_SPACE_WARNING_BYTES,
    },
    database: {
      path: path.join(data, 'app.db'),
      bytes: directoryBytes(path.join(data, 'app.db')),
    },
    backups: {
      directory: backups,
      files: fileCount(backups),
      bytes: directoryBytes(backups),
    },
    rawData: {
      bytes: rawBytes,
      directories: rawDirectories.map(directory => ({directory, bytes: directoryBytes(directory)})),
    },
  };
}

function humanBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function printReport(report) {
  console.log(`Free space: ${humanBytes(report.freeSpace.bytes)}${report.freeSpace.warning ? ' (WARNING: below 1 GB)' : ''}`);
  console.log(`Database: ${humanBytes(report.database.bytes)} (${report.database.path})`);
  console.log(`Backups: ${humanBytes(report.backups.bytes)} across ${report.backups.files} files`);
  console.log(`Raw data: ${humanBytes(report.rawData.bytes)}`);
  for (const item of report.rawData.directories) console.log(`  ${humanBytes(item.bytes)} ${item.directory}`);
}

if (require.main === module) printReport(collectStorageReport(path.resolve(__dirname, '..')));

module.exports = {FREE_SPACE_WARNING_BYTES, collectStorageReport, directoryBytes, humanBytes};
