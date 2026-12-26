import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

test('backup export shows progress and is one download entry, not a duplicate', () => {
  const settings = read('src/renderer/js/pages/settings.js');
  assert.match(settings, /id="backup-progress"/);
  assert.match(settings, /Collecting bookmarks/);
  assert.match(settings, /history entries/);
  assert.match(settings, /onProgress/);
  const downloads = read('src/renderer/js/downloads.js');
  // same id progressing -> completed
  assert.match(downloads, /status: 'progressing'.*\n.*saveBlob/s);
  assert.match(downloads, /upsertDownload\(\{ id, name, status: 'completed'/);
  assert.doesNotMatch(downloads, /File sent to downloads/);
});

test('downloads list shows percent, speed and size; unknown size is indeterminate', () => {
  const library = read('src/renderer/js/pages/library.js');
  assert.match(library, /downloadProgress\(d\)/);
  assert.match(library, /percent !== null \? ` · \$\{percent\}%`/);
  assert.match(library, /formatSpeed\(speed\)/);
  assert.match(library, /percent !== null \? ` value=/);
  const downloads = read('src/renderer/js/downloads.js');
  assert.match(downloads, /export function downloadProgress/);
  assert.match(downloads, /percent: size > 0 \?/);
  assert.match(downloads, /export function formatSpeed/);
  // speed computed from successive received updates
  assert.match(downloads, /delta \/ dt/);
});
