/** v1.4.0: extension runtime wiring, Add to Vespera, silent update, backup restore. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBackup, mergeByUrl } from '../src/shared/backup.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Add to Vespera exactly; no download-to-Vespera or Download-for-desktop placeholder', () => {
  const index = read('src/renderer/index.html');
  assert.match(index, /id="store-install"[^>]*>.*Add to Vespera/s);
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /replace\(ADD_RE, 'Add to Vespera'\)/);
  const app = read('src/renderer/js/app.js');
  assert.match(app, /confirmText: already \? 'Reinstall' : 'Add to Vespera'/);
  assert.match(app, /Add to Vespera`;/);
  for (const rel of ['src/renderer/index.html', 'src/renderer/js/app.js', 'src/renderer/js/pages/settings.js', 'src/renderer/js/pages/extensions.js']) {
    assert.doesNotMatch(read(rel), /Download for desktop|download to Vespera|Install in Vespera/i, rel);
  }
  // Normal downloads manager kept.
  assert.match(read('src/renderer/js/pages/library.js'), /Downloads/);
});

test('extension content scripts inject into native guests; popup/options/background served', () => {
  const ext = read('src-tauri/src/extensions.rs');
  assert.match(ext, /pub fn render_injection_js/);
  assert.match(ext, /"popup": ext\.popup/);
  assert.match(ext, /"hasBackground"/);
  assert.match(ext, /UNSUPPORTED_PERMISSIONS/);
  assert.match(ext, /webRequestBlocking/);
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /extension_scripts: Vec<String>/);
  assert.match(guest, /initialization_script\(script\.as_str\(\)\)/);
  assert.match(guest, /pub fn eval_all/);
  const lib = read('src-tauri/src/lib.rs');
  assert.match(lib, /fn extension_scripts/);
  assert.match(lib, /guest::eval_all/);
  const server = read('src-tauri/src/server.rs');
  assert.match(server, /\/ext-page\//);
  assert.match(server, /__background\.html/);
  const app = read('src/renderer/js/app.js');
  assert.match(app, /case 'storageGet'/);
  assert.match(app, /case 'runtimeMessage'/);
  assert.match(read('src/renderer/js/pages/extensions.js'), /ext\.unsupported/);
});

test('silent update: size verify, Windows /S + relaunch hook, progress wired to UI', () => {
  const upd = read('src-tauri/src/update.rs');
  assert.match(upd, /asset_size/);
  assert.match(upd, /on_disk != asset_size/);
  assert.match(upd, /cmd\.arg\("\/S"\)/);
  assert.match(upd, /VESPERA_SILENT_UPDATE/);
  assert.match(upd, /APPIMAGE/);
  assert.match(upd, /update:progress/);
  assert.match(read('src-tauri/installer/installer-hooks.nsh'), /VESPERA_SILENT_UPDATE/);
  assert.match(read('src/renderer/js/tauri-bridge.js'), /'update:progress'/);
  const page = read('src/renderer/js/pages/updates.js');
  assert.match(page, /update-progress-bar/);
  assert.match(page, /on\?\.\('update:progress'/);
});

test('backup restore validates, sanitizes and merges without secrets', () => {
  const bad = parseBackup('{"format":"nope"}');
  assert.equal(bad.ok, false);
  const good = parseBackup(JSON.stringify({
    format: 'vespera-local-backup', schemaVersion: 1,
    settings: { theme: 'light', token: 'secret', extensions: { developerMode: true } },
    bookmarks: [{ url: 'https://a.com', title: 'A' }, { url: 'javascript:alert(1)' }, { url: 'https://a.com' }],
    history: [{ url: 'https://b.com', title: 'B' }],
    savedGroups: [{ group: { title: 'Work', color: 'gold' }, tabs: [{ url: 'https://c.com', title: 'C' }] }],
  }));
  assert.equal(good.ok, true);
  assert.equal(good.counts.bookmarks, 1);
  assert.equal(good.backup.settings.token, undefined);
  assert.equal(good.backup.settings.extensions.developerMode, false);
  assert.equal(good.counts.savedGroups, 1);
  const merged = mergeByUrl([{ url: 'https://a.com' }], good.backup.bookmarks);
  assert.equal(merged.added, 0);
  assert.match(read('src/renderer/js/pages/settings.js'), /restore-local-backup/);
});

test('Twilight refresh layer linked; X buttons red hover, no spin', () => {
  assert.match(read('src/renderer/index.html'), /vespera-140\.css/);
  const css = read('src/renderer/styles/vespera-140.css');
  assert.match(css, /\.wc-close:hover[^{]*\{background:#e81123/);
  assert.doesNotMatch(css, /transform:[^}]*rotate/);
  assert.match(css, /input\[type="password"\]/);
});
