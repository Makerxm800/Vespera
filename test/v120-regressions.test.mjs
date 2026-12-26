import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n'); // Windows CRLF checkout

test('main/private windows load bundled frontend, never External localhost (IPC root cause)', () => {
  const lib = read('src-tauri/src/lib.rs');
  assert.match(lib, /WebviewUrl::App\("renderer\/index\.html"\.into\(\)\)/);
  assert.doesNotMatch(lib, /WebviewUrl::External/);
  assert.doesNotMatch(read('src-tauri/src/window.rs'), /WebviewUrl::External/);
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(conf.build.frontendDist, '../src', 'shared/ imports resolve inside frontendDist');
});

test('AppUserModelID matches in Rust, installer hooks and tauri identifier', () => {
  const id = JSON.parse(read('src-tauri/tauri.conf.json')).identifier;
  assert.equal(id, 'app.vespera.browser');
  assert.match(read('src-tauri/src/lib.rs'), new RegExp(`APP_USER_MODEL_ID: &str = "${id.replace(/\./g, '\\.')}"`));
  assert.match(read('src-tauri/src/lib.rs'), /SetCurrentProcessExplicitAppUserModelID/);
  assert.match(read('src-tauri/installer/installer-hooks.nsh'), new RegExp(id.replace(/\./g, '\\.')));
});

test('web preview restored: proxy iframe path, no dead placeholder text', () => {
  const platform = read('src/renderer/js/platform.js');
  assert.match(platform, /preview-frame/);
  assert.match(platform, /proxyUrl\(url, url\)/);
  assert.doesNotMatch(platform, /There is no web preview/);
  assert.equal(JSON.parse(read('package.json')).scripts.preview, 'node server/preview.js');
  assert.ok(fs.existsSync(path.join(root, 'server/lib/proxy.js')));
  assert.ok(fs.existsSync(path.join(root, 'src/renderer/manifest.webmanifest')));
  assert.ok(fs.existsSync(path.join(root, 'src/renderer/sw.js')));
});

test('window controls: maximize never removed, wired in desktop and preview', () => {
  const app = read('src/renderer/js/app.js');
  assert.doesNotMatch(app, /max\.remove\(\)/);
  assert.match(app, /wireInstant\(max, \(\) => platform\.maximize\(\)/);
  assert.match(app, /max\.onclick = \(\) => toggleFullscreen\(\)/);
  assert.match(read('src/renderer/js/tauri-bridge.js'), /invoke\('window_maximize'\)/);
  assert.match(read('src-tauri/src/lib.rs'), /window_maximize,/);
});

test('toggle settings paths persist through state.set + localStorage', async () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  globalThis.window = { vespera: undefined };
  globalThis.location = { search: '' };
  const { state } = await import('../src/renderer/js/state.js');
  for (const [path, value] of [
    ['showBookmarksBar', true], ['railHidden', true], ['extensions.focusMode', true],
    ['shields.enabled', false], ['shields.blockAds', false], ['passwords.offerToSave', false],
    ['passwords.autofill', false], ['tabBehavior.hideCloseButtons', true], ['newtab.showClock', false],
  ]) {
    assert.equal(state.set(path, value), true, path);
    const saved = JSON.parse(store.get('vespera.settings'));
    const got = path.split('.').reduce((o, k) => o[k], saved);
    assert.equal(got, value, `${path} persisted`);
    assert.equal(state.set(path, !value), true, `${path} flips back`);
  }
});
test('button icons constrained (giant clear-data trash regression)', () => {
  assert.match(read('src/renderer/styles/base.css'), /button svg, \.btn svg \{ width: 16px; height: 16px; flex: none; \}/);
  assert.match(read('src/renderer/styles/base.css'), /#btn-clear-data \{ align-self: flex-start; \}/);
});
test('modern checkboxes app-wide, native input kept for a11y', () => {
  const css = read('src/renderer/styles/base.css');
  assert.match(css, /input\[type="checkbox"\]:not\(\.switch input\)/);
  assert.match(css, /appearance: none/);
  assert.match(css, /:checked::after/);
  assert.match(css, /\.clear-data-check:hover/);
});

test('no duplicated tauri command attributes (release build E0255)', () => {
  const lib = read('src-tauri/src/lib.rs');
  assert.doesNotMatch(lib, /#\[tauri::command\]\s*(?:\/\/\/[^\n]*\n\s*)?#\[tauri::command\]/);
  assert.match(lib, /#\[tauri::command\]\nfn app_version/);
  assert.equal((lib.match(/fn app_server_origin/g) || []).length, 1);
});

test('windows setup is small embedded bootstrapper, visible (silent download failed on owner PC)', () => {
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.deepEqual(conf.bundle.windows.webviewInstallMode, { type: 'embedBootstrapper', silent: false });
});
