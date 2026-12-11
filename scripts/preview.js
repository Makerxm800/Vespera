'use strict';

const { spawn } = require('node:child_process');
const { constants } = require('node:os');
const path = require('node:path');

function supportsSystemCa(version = process.versions.node) {
  const match = String(version).match(/^v?(\d+)\.(\d+)\./);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major >= 24 || (major === 23 && minor >= 9) || (major === 22 && minor >= 15);
}

function startPreview() {
  const args = [];
  if (supportsSystemCa()) args.push('--use-system-ca');
  args.push(path.join(__dirname, '..', 'server', 'server.js'));

  const child = spawn(process.execPath, args, { stdio: 'inherit', env: process.env });
  child.on('error', (error) => {
    console.error('[vespera] Could not start the preview server:', error.message);
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => {
    if (signal) {
      process.exitCode = 128 + (constants.signals[signal] || 1);
      return;
    }
    process.exitCode = code ?? 1;
  });
  return child;
}

if (require.main === module) startPreview();
module.exports = { supportsSystemCa, startPreview };
