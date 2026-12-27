import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

const platform = read('src/renderer/js/platform.js');
const shields = read('src/renderer/js/shields.js');
const popover = read('src/renderer/js/popover.js');
const tabs = read('src/renderer/js/tabs.js');
const tabHover = read('src/renderer/js/tab-hover.js');
const app = read('src/renderer/js/app.js');
const indexHtml = read('src/renderer/index.html');
const chromeCss = read('src/renderer/styles/chrome.css');
const windowRs = read('src-tauri/src/window.rs');
const libRs = read('src-tauri/src/lib.rs');
const bridge = read('src/renderer/js/tauri-bridge.js');

/* ---------------- Shields: guest hide/restore ---------------- */

test('guest visibility flips only on confirmed success, failures retry', () => {
  // No optimistic flip + swallowed failure (the panel-covered-by-guest bug).
  assert.doesNotMatch(platform, /record\.visible = true;\s*\n\s*Promise\.resolve\(guest\.show/);
  assert.doesNotMatch(platform, /record\.visible = false;\s*\n\s*record\.boundsKey = '';\s*\n\s*Promise\.resolve\(guest\.hide/);
  assert.doesNotMatch(platform, /guest\.(show|hide|bounds)\(record\.id[^)]*\)\)\.catch\(\(\) => \{\}\)/);
  // { ok:false } results count as failures, not success.
  assert.match(platform, /result\.ok === false/);
  // Confirmed state set after await, retry with backoff, mid-flight goal re-sync.
  assert.match(platform, /await guestCall\(\(\) => guest\.hide\(record\.id\)\);\s*\n\s*record\.visible = false;/);
  assert.match(platform, /await guestCall\(\(\) => guest\.show\(record\.id\)\);\s*\n\s*record\.visible = true;/);
  assert.match(platform, /syncRetryTimer = setTimeout/);
  assert.match(platform, /record\.desiredKey !== goalKey\) syncGuest\(record\)/);
  // Shields popover insets the guest (page stays visible), modals block.
  assert.match(platform, /INSET_OVERLAYS = '[^']*\.popover/);
});

test('closeShields uses popover bookkeeping, not element removal', () => {
  assert.match(shields, /export function closeShields\(\) \{ closePopoverMatching\('shields-popover'\); \}/);
  assert.doesNotMatch(shields, /querySelector\('\.shields-popover'\)\?\.remove\(\)/);
  assert.match(popover, /export function closePopoverMatching/);
  assert.match(popover, /if \(closed\) return;/, 'onClose fires exactly once');
});

test('popover close is idempotent and matching-close respects other popovers', async () => {
  const dom = new JSDOM('<!doctype html><body><button id="a">A</button><button id="b">B</button></body>');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.innerWidth = 1200;
  globalThis.innerHeight = 800;
  globalThis.AbortController = dom.window.AbortController;
  const { openPopover, closePopoverMatching, popoverOpen } = await import('../src/renderer/js/popover.js');
  const anchor = document.getElementById('a');
  let closes = 0;
  const pop = openPopover(anchor, '<button>hi</button>', {
    className: 'popover shields-popover', label: 'Shields', onClose: () => { closes += 1; },
  });
  assert.equal(popoverOpen('shields-popover'), true);
  assert.equal(anchor.getAttribute('aria-expanded'), 'true');
  assert.equal(closePopoverMatching('other-popover'), false, 'does not close a non-matching popover');
  assert.equal(popoverOpen('shields-popover'), true);
  assert.equal(closePopoverMatching('shields-popover'), true);
  pop.close(); // second close must not re-fire onClose (deferred reload)
  assert.equal(closes, 1);
  assert.equal(anchor.getAttribute('aria-expanded'), 'false');
  assert.equal(document.querySelector('.shields-popover'), null);
});

/* ---------------- Shields: per-site toggle, one-tab reload ---------------- */

test('panel toggle is per-site only; global Shields setting untouched', () => {
  assert.match(shields, /Shields for this site/);
  assert.doesNotMatch(shields, /Shields on all sites/);
  // The panel never writes the global switch.
  assert.doesNotMatch(shields, /settings\.shields\.enabled\s*=/);
  // It only adds/removes the current host in the allowlist.
  assert.match(shields, /delete state\.settings\.allowlist\[liveHost\]/);
  assert.match(shields, /state\.settings\.allowlist\[liveHost\] = true/);
  // No website / global off: toggle disabled with an explanation, not a
  // silent global flip.
  assert.match(shields, /siteToggle\.disabled = !host \|\| !settings\.enabled/);
  assert.match(shields, /Global Shields is off in Settings/);
});

test('Shields change reloads ONLY that one tab, once, on panel close', () => {
  // Exactly one onReload call site, deferred to onClose, given the tab.
  const calls = shields.match(/onReload\?\.\(/g) || [];
  assert.equal(calls.length, 1, 'single deferred reload call site');
  assert.match(shields, /onReload\?\.\(thisSession\.tab\)/);
  assert.match(shields, /reloadOnClose = true/);
  // Never reload all tabs / loop over tabs to reload.
  assert.doesNotMatch(shields, /tabs\.tabs|forEach\([^)]*reload|for\s*\([^)]*\)\s*\{[^}]*reload/);
  // Applying a setting does not reload under the open panel.
  const apply = shields.slice(shields.indexOf('const applyDeferred'), shields.indexOf("pop.el.querySelector('#pop-site-toggle')"));
  assert.doesNotMatch(apply, /onReload/);
  assert.match(apply, /This tab reloads when Shields closes/);
  // app.js reload(tab) reloads that tab only (platform.reload on its view).
  assert.match(app, /function reload\(tab = tabs\.active\)/);
  assert.match(app, /platform\.reload\(tab\.view\)/);
});

test('Shields counts refresh live while panel is open; toggles reflect state', () => {
  assert.match(shields, /data-shield-count="blocked"/);
  assert.match(shields, /data-shield-count="trackers"/);
  assert.match(shields, /data-shield-domains/);
  assert.match(shields, /export function refreshShieldsPanel/);
  assert.match(shields, /setInterval\(\(\) => refreshShieldsPanel\(\), 500\)/);
  assert.match(shields, /clearInterval\(thisSession\.refreshTimer\)/);
  // Badge updates (shield events) also refresh the open panel.
  assert.match(shields, /refreshShieldsPanel\(tab\); \/\/ shield events/);
  // Toggles/chip/selects re-painted from live settings.
  assert.match(shields, /input\.checked = Boolean\(settings\[input\.dataset\.shieldToggle\]\)/);
  assert.match(shields, /chip\.textContent = enabled \? 'Up' : 'Down'/);
});

/* ---------------- Window controls ---------------- */

test('window invoke names match across bridge, registration and commands', () => {
  for (const name of ['window_minimize', 'window_maximize', 'window_close', 'window_fullscreen_toggle']) {
    assert.match(bridge, new RegExp(`invoke\\('${name}'\\)`), `bridge invokes ${name}`);
    assert.match(libRs, new RegExp(`${name},\\n`), `${name} registered`);
    assert.match(libRs, new RegExp(`fn ${name}\\(`), `${name} defined`);
  }
});

test('drag region cannot swallow window controls', () => {
  // Drag only on the empty spacer, not header/tabstrip.
  assert.doesNotMatch(indexHtml, /<header[^>]*data-tauri-drag-region/);
  assert.doesNotMatch(indexHtml, /id="tabstrip"[^>]*data-tauri-drag-region/);
  assert.match(indexHtml, /class="titlebar-spacer" data-tauri-drag-region/);
  for (const id of ['wc-min', 'wc-max', 'wc-close']) {
    assert.match(indexHtml, new RegExp(`class="[^"]*no-drag[^"]*" id="${id}"`), `${id} is no-drag`);
  }
  assert.match(chromeCss, /\.titlebar \{[^}]*-webkit-app-region: no-drag;/s);
  assert.match(chromeCss, /\.titlebar \.titlebar-spacer \{ -webkit-app-region: drag; align-self: stretch; height: 100%; \}/);
  assert.match(chromeCss, /\.window-controls button \{ -webkit-app-region: no-drag; \}|\.window-controls, \.window-controls button \{ -webkit-app-region: no-drag; \}/);
  assert.doesNotMatch(chromeCss, /\.tabstrip \{ -webkit-app-region: drag;/);
});

test('platform window controls return a promise instead of dropping it', () => {
  assert.doesNotMatch(platform, /window\.vespera\?\.window\?\.(minimize|maximize|close)\(\)/);
  assert.match(platform, /minimize\(\) \{ return windowControl\('minimize'\); \}/);
  assert.match(platform, /maximize\(\) \{ return windowControl\('maximize'\); \}/);
  assert.match(platform, /close\(\) \{ return windowControl\('close'\); \}/);
  assert.match(platform, /console\.error\(`\[vespera\] window \$\{action\} failed`/);
});

test('Rust window controls act on the calling window, not always main', () => {
  assert.doesNotMatch(windowRs, /get_webview_window\("main"\)/);
  assert.doesNotMatch(windowRs, /main_window/);
  for (const fn of ['minimize', 'maximize', 'close', 'toggle_fullscreen', 'inspect_tab']) {
    assert.match(windowRs, new RegExp(`pub fn ${fn}\\(window: &WebviewWindow\\)`), `${fn} takes calling window`);
  }
  for (const cmd of ['window_minimize', 'window_maximize', 'window_close', 'window_fullscreen_toggle', 'app_inspect_tab']) {
    assert.match(libRs, new RegExp(`fn ${cmd}\\(calling_window: tauri::WebviewWindow\\)`), `${cmd} receives calling window`);
  }
  // Maximized/fullscreen events go to that window only.
  assert.match(windowRs, /window\s*\n?\s*\.emit\("window:maximized"/);
  assert.doesNotMatch(windowRs, /app\.emit\("window:maximized"/);
});

/* ---------------- Favicon ---------------- */

test('favicon icon overlays letter; load removes letter, error shows it', async () => {
  const { TabManager } = await import('../src/renderer/js/tabs.js');
  const faviconHtml = TabManager.prototype.faviconHtml;
  const withIcon = faviconHtml.call({}, { url: 'https://example.com/page', favicon: 'https://example.com/i.png', loading: false });
  assert.match(withIcon, /class="favicon-stack"/);
  assert.match(withIcon, /favicon-letter" aria-hidden="true">E<\/span><img /);
  assert.match(withIcon, /onload="this\.previousElementSibling\?\.remove\(\)"/);
  assert.match(withIcon, /onerror="this\.remove\(\)"/);
  // No reported favicon: synthesized /favicon.ico over the letter.
  const synthesized = faviconHtml.call({}, { url: 'https://news.site/story', favicon: null, loading: false });
  assert.match(synthesized, /src="https:\/\/news\.site\/favicon\.ico"/);
  assert.match(synthesized, />N<\/span><img /);
  // Hover card uses the same stack.
  assert.match(tabHover, /class="favicon-stack"/);
  assert.match(tabHover, /onload="this\.previousElementSibling\?\.remove\(\)"/);
  // One grid cell for both, in tab strip and hover card.
  assert.match(chromeCss, /\.favicon-stack\{[^}]*display:grid/);
  assert.match(chromeCss, /\.favicon-stack>\*\{grid-area:1\/1\}/);
  assert.match(chromeCss, /\.tab-hovercard-favicon \.favicon-stack/);
});

test('favicon render cache key includes tab.url; stale icon cleared on host change', () => {
  assert.match(tabs, /const faviconKey = `\$\{tab\.loading \? 'loading' : 'idle'\}\|\$\{tab\.url \|\| ''\}\|\$\{tab\.favicon \|\| ''\}/);
  assert.match(app, /if \(hostOf\(next\) !== hostOf\(tab\.url\)\) tab\.favicon = null;/);
});

test('native site favicon overrides the conventional host fallback', () => {
  assert.match(tabs, /src=`\$\{u\.origin\}\/favicon\.ico`/);
  assert.match(platform, /window\.vespera\.on\('guest:favicon'/);
  assert.match(platform, /record\.handlers\?\.onFavicon\?\.\(payload\.favicon\)/);
  assert.doesNotMatch(platform, /record\.handlers\?\.onFavicon\?\.\(`https:\/\/\$\{u\.hostname\}\/favicon\.ico`\)/);
});
