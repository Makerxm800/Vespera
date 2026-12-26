import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const ID = 'cjpalhdlnbpafiamejdnhcphjbkeiagm';

// v1.3.3 extensions slice. Root causes: guest.rs had no Web Store script
// (button stayed "Add to Chrome" and Google refused), store install ran
// immediately with no confirm/progress/timeout, site access was a chip,
// and Details was a popover instead of an in-page panel.

test('guest.rs: Web Store script rewrites Add to Chrome/Edge/Helium and intercepts click', () => {
  const guest = read('src-tauri/src/guest.rs');
  const script = guest.match(/const WEB_STORE_SCRIPT: &str = r#"([\s\S]*?)"#;/)[1];

  for (const label of ['Add to Chrome', 'Add to Edge', 'Add to Helium']) {
    const textNode = { nodeValue: label };
    const button = {
      textContent: label, dataset: {}, attrs: { 'aria-label': label },
      getAttribute(k) { return this.attrs[k] ?? null; },
      setAttribute(k, v) { this.attrs[k] = v; },
    };
    let clickHandler = null;
    const location = {
      hostname: 'chromewebstore.google.com',
      pathname: `/detail/ublock-origin/${ID}`,
      href: `https://chromewebstore.google.com/detail/ublock-origin/${ID}`,
    };
    const window = {};
    const document = {
      readyState: 'complete', documentElement: {},
      querySelectorAll: () => [button],
      createTreeWalker: () => { let sent = false; return { nextNode: () => (sent ? null : (sent = true, textNode)) }; },
      addEventListener: (type, fn) => { if (type === 'click') clickHandler = fn; },
    };
    const ctx = vm.createContext({
      window, document, location, console,
      NodeFilter: { SHOW_TEXT: 4 },
      MutationObserver: class { observe() {} },
      requestAnimationFrame: (fn) => fn(),
    });
    vm.runInContext(script, ctx);
    assert.equal(textNode.nodeValue, 'Add to Vespera', label);
    assert.equal(button.attrs['aria-label'], 'Add to Vespera', label);
    assert.equal(button.dataset.vesperaStoreInstall, ID, label);
    let prevented = false;
    clickHandler({
      target: { closest: () => button },
      preventDefault() { prevented = true; }, stopPropagation() {}, stopImmediatePropagation() {},
    });
    assert.ok(prevented, 'store click is intercepted, not left to Google');
    assert.equal(location.href, `vespera-extension://${ID}`, label);
  }

  // Non-store pages are untouched.
  assert.match(script, /chromewebstore\.google\.com/);
  assert.match(script, /chrome\.google\.com.*\/webstore/s);
  assert.match(script, /MutationObserver/, 'SPA button changes are re-scanned');
});

test('guest.rs: scheme intercepted in on_navigation, emits extension:store-install {id}, cancels nav', () => {
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /\.initialization_script\(WEB_STORE_SCRIPT\)/);
  assert.match(guest, /url\.scheme\(\) == "vespera-extension"/);
  assert.match(guest, /app_nav\.emit\("extension:store-install", json!\(\{"id": ext_id\}\)\)/);
  const nav = guest.slice(guest.indexOf('url.scheme() == "vespera-extension"'));
  assert.match(nav.slice(0, 600), /return false;/, 'navigation cancelled, store page stays');
  assert.match(guest, /pub fn store_install_id/, 'id validated (32 letters a-p) in Rust');
  assert.match(guest, /passkey/i, 'honest limit comment for native WebView2 passkey/Edge branding');
  assert.match(guest, /cannot rebrand/);
});

test('lib.rs: store install downloads in Rust only — no downloads-list entry; permissions returned', () => {
  const lib = read('src-tauri/src/lib.rs');
  const fn = lib.slice(lib.indexOf('async fn extensions_install_store'), lib.indexOf('fn extensions_enable'));
  assert.match(fn, /download_package/);
  assert.doesNotMatch(fn, /downloads\./, 'never touches the downloads manager');
  assert.match(lib, /"permissions": installed/, 'install outcome returns granted permissions');
  assert.match(lib, /"hostPermissions": installed/);
});

test('bridge: extension:store-install is an allowed event channel', async () => {
  const calls = [];
  const window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => { calls.push([cmd, args]); return cmd === 'app_server_origin' ? 'http://127.0.0.1:1' : 7; },
      transformCallback: () => 1,
      unregisterCallback() {},
    },
    addEventListener() {}, __vesperaBooted: true,
  };
  const document = { readyState: 'complete', getElementById: () => null, createElement: () => ({ style: {}, setAttribute() {} }), body: { appendChild() {} } };
  const ctx = vm.createContext({ window, document, location: { search: '', reload() {} }, URLSearchParams, setTimeout, console });
  vm.runInContext(read('src/renderer/js/tauri-bridge.js'), ctx);
  window.vespera.on('extension:store-install', () => {});
  assert.ok(calls.some(([c, a]) => c === 'plugin:event|listen' && a.event === 'extension:store-install'));
});

test('app.js: confirm dialog, progress toast, ~100s timeout, refresh, no downloads entry', () => {
  const app = read('src/renderer/js/app.js');
  assert.match(app, /window\.vespera\.on\('extension:store-install', handleStoreInstallRequest\)/);
  const fn = app.slice(app.indexOf('async function installExtensionFromStore'), app.indexOf('async function applyPageExtensions'));
  assert.match(fn, /confirmAction\(\{/);
  assert.match(fn, /confirmText: already \? 'Reinstall' : 'Add to Vespera'/);
  assert.match(fn, /Extension ID: \$\{extId\}/, 'confirm shows the id (permissions known only after unpack)');
  assert.match(fn, /Nothing has been downloaded yet/);
  assert.match(fn, /toast\(`Installing \$\{label\}…/, 'progress toast');
  assert.match(fn, /Promise\.race\(\[/);
  assert.match(fn, /100000/, '~100s timeout');
  assert.match(fn, /installFromStore\(/);
  assert.match(fn, /bus\.emit\('extensions', result\.extensions\)/, 'Installed list refreshes via bus');
  assert.match(fn, /toast\(result\.note \|\| .*installed/, 'success toast');
  assert.match(fn, /'error', 7000/, 'error toast');
  assert.doesNotMatch(fn, /downloadUrl|downloads_start|initDownloads/, 'no downloads-list entry');
  assert.match(fn, /storeInstallsInFlight/, 'double-click cannot double-install');
});

test('extensions.js: site-access toggle, info (i) in-page details panel, bus refresh', () => {
  const page = read('src/renderer/js/pages/extensions.js');
  assert.match(page, /data-site-access-toggle="\$\{id\}"/, 'manager card site-access switch, not a chip');
  assert.match(page, /role="switch" data-site-access-toggle/);
  assert.match(page, /data-info-ext="\$\{id\}"/, 'info (i) button');
  assert.match(page, /data-ext-details-panel="\$\{id\}"/, 'in-page details panel');
  assert.match(page, /toggleDetailsPanel/);
  assert.doesNotMatch(page, /data-details-ext/, 'Details popover button gone from the page');
  const render = page.slice(page.indexOf('export function renderExtensions'));
  assert.doesNotMatch(render, /extensionPermissionsPopover\(/, 'page details stay in-page (popover kept only for toolbar export)');
  assert.match(page, /data-access-details-panel/, 'View access details is in-page too');
  assert.match(page, /no per-site grant store/, 'honest site-access semantics');
  assert.match(page, /bus\.on\('extensions'/, 'Installed list refreshes after store install');
  assert.match(page, /timeoutMs: 100000/, 'paste-link store install also times out');
  assert.match(page, /title: 'Add this extension to Vespera\?'/, 'paste-link store install confirms first');
});
