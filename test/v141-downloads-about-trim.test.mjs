/** v1.4.1: Chrome-style downloads popover/badge, real pause/resume/cancel,
 * about page + internal aliases, duplicate-embed trim, feature inventory. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyInput, internalAlias, INTERNAL_PAGES } from '../src/shared/privacy-utils.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('chrome/about/vespera spellings land on real internal pages', () => {
  assert.equal(classifyInput('chrome://settings').value, 'vespera://settings');
  assert.equal(classifyInput('chrome://downloads').value, 'vespera://downloads');
  assert.equal(classifyInput('about:version').value, 'vespera://about');
  assert.equal(classifyInput('vespera://version').value, 'vespera://about');
  assert.equal(classifyInput('about:blank').value, 'vespera://newtab');
  assert.equal(classifyInput('chrome://extensions').value, 'vespera://extensions');
  assert.equal(classifyInput('vespera://settings#privacy').value, 'vespera://settings#privacy');
  assert.equal(internalAlias('https://example.com'), null);
  assert.equal(INTERNAL_PAGES['vespera://about'].title, 'About Vespera');
  assert.equal(INTERNAL_PAGES['vespera://extensions'].icon, 'puzzle');
});

test('downloads popover, badge and actions are wired', () => {
  const app = read('src/renderer/js/app.js');
  const html = read('src/renderer/index.html');
  assert.match(html, /id="download-badge"/);
  assert.match(app, /function downloadsPopoverHtml/);
  assert.match(app, /formatEta\(entry\)/);
  assert.match(app, /data-dl-action="show"/);
  assert.match(app, /onStarted:.*showRecentDownloadsMenu/);
  assert.match(app, /browser:download/);
  assert.doesNotMatch(app, /Find and edit|Save and share|Toggle Menu/);
});

test('rust downloads: real pause/cancel, range resume, clear keeps active, private not persisted', () => {
  const rs = read('src-tauri/src/downloads.rs');
  assert.match(rs, /header\(reqwest::header::RANGE/);
  assert.match(rs, /"paused" => \{/);
  assert.match(rs, /remove_file\(&target_path\)/);
  assert.match(rs, /r\.is_private != is_private \|\| matches!\(r\.status\.as_str\(\), "progressing" \| "paused"\)/);
  assert.match(rs, /filter\(\|r\| !r\.is_private\)/);
  assert.match(rs, /disposition_filename/);
  assert.match(rs, /unique_path/);
  assert.doesNotMatch(rs, /\.timeout\(std::time::Duration::from_secs\(120\)\)/);
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /on_download/);
  assert.match(guest, /vespera-download/);
});

test('trim: UI embedded once, preview-only modules out of shipped bundle', () => {
  const server = read('src-tauri/src/server.rs');
  assert.doesNotMatch(server, /include_dir/);
  assert.doesNotMatch(read('src-tauri/Cargo.toml'), /include_dir/);
  for (const f of ['blocklists.js', 'filter-engine.js', 'guest-bridge.js', 'permissions.js', 'zip-extract.js']) {
    assert.equal(fs.existsSync(path.join(root, 'src/shared', f)), false, `${f} not in shipped UI`);
    assert.equal(fs.existsSync(path.join(root, 'server/shared', f)), true, `${f} kept for preview/tests`);
  }
  assert.equal(fs.existsSync(path.join(root, 'server/vendor/html2canvas.min.js')), true);
  assert.match(read('server/preview.js'), /vendor\/html2canvas\.min\.js/);
});

test('feature inventory keeps the v1.4.0 baseline and release rule', () => {
  const inv = read('docs/feature-inventory.md');
  assert.match(inv, /keep only v1\.4\.0 and newer/);
  assert.match(inv, /Add to Vespera/);
  assert.match(inv, /Downloads/);
  assert.match(inv, /Shields/);
});

test('restored shortcuts exist', () => {
  const app = read('src/renderer/js/app.js');
  for (const needle of ["key === 'j'", "key === 's'", "key === 'u'", "key === 'n'", 'F12', 'view-source:']) {
    assert.ok(app.includes(needle), needle);
  }
});
