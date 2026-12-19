#!/usr/bin/env node
/** Electron smoke test: boots the real app headlessly (xvfb in CI),
 * installs the sample extension, checks Shields + default-browser logic,
 * and captures a screenshot. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vespera-smoke-'));
const electron = path.join(root, 'node_modules', '.bin', 'electron');
const child = spawn(electron, ['.', '--no-sandbox', '--disable-gpu'], {
  cwd: root,
  env: { ...process.env, VESPERA_SMOKE: '1', VESPERA_DATA: dataDir, VESPERA_SMOKE_SHOT: '/tmp/vespera-electron.png' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (chunk) => { output += chunk; process.stdout.write(chunk); });
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
const timeout = setTimeout(() => { console.error('Electron smoke test timed out'); child.kill('SIGKILL'); process.exit(1); }, 90000);
child.on('exit', (code) => {
  clearTimeout(timeout);
  const line = output.split('\n').find((l) => l.startsWith('VESPERA_SMOKE '));
  if (!line) { console.error('No smoke result'); process.exit(1); }
  const result = JSON.parse(line.slice('VESPERA_SMOKE '.length));
  const checks = [
    ['UI bridge exposed', result.ui.hasVespera],
    ['Chromium webview detected', result.ui.hasWebview],
    ['sample extension installed', result.sample.ok],
    ['tracker blocked', result.shields.tracker],
    ['first-party allowed', !result.shields.firstParty],
    ['default-browser status answered', typeof result.defaultBrowser.registered === 'boolean'],
    ['tour shown once, marked on dismiss', result.extra?.tourOnce === true],
    ['new-tab + beside tabs works', result.extra?.newTabPlus === true],
    ['tab right-click menu opens', result.extra?.tabRightClick === true],
    ['saved group reopens', result.extra?.savedGroupReopen === true],
    ['sidebar hide/show toggle works', result.extra?.sidebarToggle === true],
    ['mouse click reaches page fixture', result.extra?.mouseFixture === true],
    ['incognito isolation (prefs/extensions/tour)', result.extra?.incognitoIsolation === true],
  ];
  let failed = false;
  for (const [name, ok] of checks) { console.log(`${ok ? 'ok' : 'FAIL'} - ${name}`); if (!ok) failed = true; }
  console.log(`ready in ${result.readyMs}ms, ${result.shields.rules} shield rules, screenshot /tmp/vespera-electron.png`);
  process.exit(failed || code ? 1 : 0);
});
