import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

// v1.3.1 desktop: placeholder "Websites open in the Vespera app", dead
// features, dead New window. Root cause: bridge required
// __TAURI_INTERNALS__.listen, which Tauri v2 does not provide.
test('bridge installs with real Tauri v2 internals shape (no listen)', async () => {
  const calls = [];
  const callbacks = new Map();
  let nextCb = 1;
  const window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => { calls.push([cmd, args]); return cmd === 'app_server_origin' ? 'http://127.0.0.1:1' : 7; },
      transformCallback: (cb) => { const id = nextCb++; callbacks.set(id, cb); return id; },
      unregisterCallback: (id) => callbacks.delete(id),
    },
    addEventListener() {},
    __vesperaBooted: true,
  };
  const document = { readyState: 'complete', getElementById: () => null, createElement: () => ({ style: {}, setAttribute() {} }), body: { appendChild() {} } };
  const ctx = vm.createContext({ window, document, location: { search: '', reload() {} }, URLSearchParams, setTimeout, console });
  ctx.window = window;
  vm.runInContext(read('src/renderer/js/tauri-bridge.js'), ctx);
  assert.ok(window.vespera, 'window.vespera installed');
  assert.equal(typeof window.vespera.guest.create, 'function');
  await window.vespera.guest.create('t1', 'https://example.com', false, { x: 0, y: 0, width: 800, height: 600 });
  assert.ok(calls.some(([c]) => c === 'guest_create'), 'guest_create invoked, not placeholder path');
  await window.vespera.window.openUrl('https://example.com', false);
  assert.ok(calls.some(([c, a]) => c === 'window_open_url' && a.url === 'https://example.com'));
  // Events via plugin:event|listen + transformCallback, payload unwrapped.
  let got = null;
  const off = window.vespera.on('guest:loaded', (p) => { got = p; });
  const listenCall = calls.find(([c]) => c === 'plugin:event|listen');
  assert.ok(listenCall, 'plugin:event|listen used');
  callbacks.get(listenCall[1].handler)({ event: 'guest:loaded', id: 7, payload: { id: 't1', url: 'https://example.com' } });
  assert.deepEqual(got, { id: 't1', url: 'https://example.com' });
  off();
  let favicon = null;
  const offFavicon = window.vespera.on('guest:favicon', (p) => { favicon = p; });
  const faviconListenCall = calls.find(([c, args]) => c === 'plugin:event|listen' && args.event === 'guest:favicon');
  assert.ok(faviconListenCall, 'native site favicon event is allowed through the bridge');
  callbacks.get(faviconListenCall[1].handler)({ event: 'guest:favicon', id: 7, payload: { id: 't1', favicon: 'https://example.com/icon.svg' } });
  assert.deepEqual(favicon, { id: 't1', favicon: 'https://example.com/icon.svg' });
  offFavicon();
  let updateProgress = null;
  const offUpdateProgress = window.vespera.on('vespera://update-progress', (p) => { updateProgress = p; });
  const updateListenCall = calls.find(([c, args]) => c === 'plugin:event|listen' && args.event === 'vespera://update-progress');
  assert.ok(updateListenCall, 'updater download progress event is allowed through the bridge');
  callbacks.get(updateListenCall[1].handler)({ event: 'vespera://update-progress', id: 8, payload: { downloaded: 512, total: 1024 } });
  assert.deepEqual(updateProgress, { downloaded: 512, total: 1024 });
  offUpdateProgress();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.some(([c]) => c === 'plugin:event|unlisten'), 'unlisten invoked');
});

test('native site favicon reporting reads the page icon and validates its URL', () => {
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /const FAVICON_SCRIPT/);
  assert.match(guest, /vespera-favicon:\/\/icon\//);
  assert.match(guest, /app_nav\.emit\("guest:favicon"/);
  assert.match(guest, /valid_favicon_url/);
});

test('window_open_url registered in Rust + capability covers new windows', () => {
  const lib = read('src-tauri/src/lib.rs');
  assert.match(lib, /window_open_url,\n/);
  assert.match(lib, /fn window_open_url/);
  assert.match(read('src-tauri/src/window.rs'), /pub fn open_url/);
  assert.match(read('src-tauri/capabilities/default.json'), /window-\*/);
});

test('tab drag: native drag-drop interception disabled on app windows', () => {
  assert.match(read('src-tauri/src/lib.rs'), /\.disable_drag_drop_handler()/);
  const win = read('src-tauri/src/window.rs');
  assert.ok((win.match(/disable_drag_drop_handler()/g) || []).length >= 2, 'private + new windows');
  assert.match(read('src/renderer/js/tabs.js'), /draggable="true"/);
  assert.match(read('src/renderer/js/tabs.js'), /addEventListener\('dragstart'/);
  assert.match(read('src/renderer/js/tabs.js'), /addEventListener\('drop'/);
});

test('theme applies on save directly, not only via bus handler', () => {
  const state = read('src/renderer/js/state.js');
  assert.match(state, /try \{ applyAppearance\(\); \} catch \{[^}]*\}\s*\n\s*bus\.emit\('settings', merged\);/);
  assert.match(state, /setData\(root, 'theme', resolvedTheme\)/);
});

test('maximize is normal maximize/restore, not fullscreen', () => {
  const win = read('src-tauri/src/window.rs');
  const maxFn = win.slice(win.indexOf('pub fn maximize'), win.indexOf('pub fn close'));
  assert.match(maxFn, /window\.maximize\(\)/);
  assert.match(maxFn, /window\.unmaximize\(\)/);
  assert.doesNotMatch(maxFn, /set_fullscreen/);
  // Desktop maximize button must not fall into preview fullscreen path:
  // bridge installs (above) so isDesktop is true and platform.maximize runs.
  assert.match(read('src/renderer/js/app.js'), /wireInstant\(max, \(\) => platform\.maximize\(\)/);
});

test('own context menu everywhere, native Edge menu disabled', () => {
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /CONTEXT_SCRIPT/);
  assert.match(guest, /contextmenu/);
  assert.match(guest, /vespera-context/);
  assert.match(guest, /guest:context/);
  assert.match(read('src/renderer/js/platform.js'), /guest:context/);
  const app = read('src/renderer/js/app.js');
  assert.match(app, /never the native Edge menu/);
});

test('settings left nav sticky + scroll-spy follows scroll', () => {
  const css = read('src/renderer/styles/tab-settings.css');
  assert.match(css, /\.settings-layout \.settings-nav \{[^}]*position: sticky/);
  assert.match(css, /max-height: calc\(100vh/);
  const js = read('src/renderer/js/pages/settings.js');
  assert.match(js, /addEventListener\('scroll'/);
  assert.match(js, /spySection/);
});
