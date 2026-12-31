/** v1.4.2: deterministic overlay inset, settings popup first open,
 *  real tab-hover capture, unified toggles, window buttons, private
 *  window startup, and settings that visibly work end-to-end. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { insetGuestBounds, topInsetCap } from '../src/shared/overlay-inset.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const GUEST = { left: 0, top: 110, right: 1400, bottom: 900 };

test('overlay inset is deterministic by position, not cheapest area', () => {
  // Shields/downloads/menu: right-anchored, short or tall — always right.
  for (const h of [200, 520, 760]) {
    const r = insetGuestBounds(GUEST, [{ left: 1064, top: 118, right: 1384, bottom: 118 + h }]);
    assert.deepEqual(r.sides, ['right']);
    assert.equal(r.width, 1064 - 8);
    assert.equal(r.y, 110);
  }
  // Lock/site-info: left-anchored — always left.
  const lock = insetGuestBounds(GUEST, [{ left: 60, top: 118, right: 390, bottom: 420 }]);
  assert.deepEqual(lock.sides, ['left']);
  assert.equal(lock.x, 398);
  // Suggestions / hover card: top, capped.
  const sug = insetGuestBounds(GUEST, [{ left: 300, top: 100, right: 1100, bottom: 430 }]);
  assert.deepEqual(sug.sides, ['top']);
  assert.equal(sug.y, 438);
  assert.ok(sug.y - GUEST.top <= topInsetCap(GUEST.bottom - GUEST.top));
  // Toasts: bottom inset, capped at a third of the page.
  const toast = insetGuestBounds(GUEST, [], 9999);
  assert.equal(toast.height, (GUEST.bottom - GUEST.top) - Math.floor((GUEST.bottom - GUEST.top) / 3));
  // No overlay: exact restore to full placeholder bounds.
  assert.deepEqual(insetGuestBounds(GUEST, []),
    { x: 0, y: 110, width: 1400, height: 790, blocking: false, sides: [] });
  // An overlay no feasible inset can reveal blocks (guest hides).
  const huge = insetGuestBounds({ left: 0, top: 100, right: 640, bottom: 500 },
    [{ left: 40, top: 110, right: 600, bottom: 490 }]);
  assert.equal(huge.blocking, true);
});

test('overlay audit: every surface is inset, blocking, or in-flow', () => {
  const platform = read('src/renderer/js/platform.js');
  for (const sel of ['.popover', '.menu', '#suggestions:not(.hidden)', '.tab-hovercard',
    '.rail-reveal:not([hidden])', 'dialog[open]', '.palette-overlay', '.settings-popup',
    '.password-offer', '.toasts .toast:not(.out)']) {
    assert.ok(platform.includes(sel), sel);
  }
  assert.match(platform, /insetGuestBounds/);
  assert.match(platform, /syncGuests\(immediate = false\)/);
  assert.match(platform, /Guest sync timed out/);
  // Popover announces after placement; palette/dialog/toast announce too.
  const popover = read('src/renderer/js/popover.js');
  assert.ok(popover.indexOf('place();') < popover.lastIndexOf('vespera:overlay-changed'));
  for (const f of ['src/renderer/js/palette.js', 'src/renderer/js/dialog.js', 'src/renderer/js/toasts.js']) {
    assert.match(read(f), /vespera:overlay-changed/, f);
  }
});

test('settings popup opens before rendering, centred explicitly', () => {
  const app = read('src/renderer/js/app.js');
  const open = app.slice(app.indexOf('function openSettingsPopup'));
  assert.ok(open.indexOf('dialog.showModal()') < open.indexOf('try { renderSettings(body, ctx);'),
    'showModal before heavy render');
  assert.match(open, /platform\.syncGuests\(true\)/);
  const chrome = read('src/renderer/styles/chrome.css');
  assert.match(chrome, /dialog\.settings-popup \{[^}]*left: 50%; top: 50%;\s*\n\s*transform: translate\(-50%, -50%\);/);
  assert.match(chrome, /height: min\(820px, calc\(100vh - 32px\)\);\s*\n\s*height: min\(820px, calc\(100dvh - 32px\)\);/);
});

test('tab hover: real native capture, clean fallback, no letter tile', () => {
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /eval_with_callback\(CAPTURE_SCRIPT/);
  assert.match(guest, /guest-capture\.js/);
  const capture = read('src-tauri/assets/guest-capture.js');
  assert.match(capture, /MAX_BYTES/);
  assert.match(capture, /removeAttribute\('value'\)/); // form values redacted
  const platform = read('src/renderer/js/platform.js');
  assert.match(platform, /guest\.capture\(record\.id\)/);
  const hover = read('src/renderer/js/tab-hover.js');
  assert.doesNotMatch(hover, /favicon-letter big/);
  assert.match(hover, /previewFallback/);
  assert.match(hover, /img\.onerror/); // broken image -> fallback
  assert.match(hover, /hit\.url === tab\.url/); // URL-keyed cache
  const app = read('src/renderer/js/app.js');
  assert.match(app, /tabHover\?\.captureForTab\(tab\)/); // actually called
  // Shields/login behaviour untouched: guest_eval unchanged.
  assert.match(guest, /pub fn eval\(app:&AppHandle,id:&str,script:&str\)/);
});

test('toggles unified, no overshoot; shields timer guarded', () => {
  const base = read('src/renderer/styles/base.css');
  assert.match(base, /--sw-travel: calc\(var\(--sw-w\) - var\(--sw-thumb\) - var\(--sw-pad\) \* 2\)/);
  assert.doesNotMatch(base, /1\.05/);
  for (const f of ['src/renderer/styles/chrome.css', 'src/renderer/styles/pages.css']) {
    assert.doesNotMatch(read(f), /\.switch input:checked \+ \.track \+ \.thumb \{ transform: ?translateX\(\d+px\)/, f);
  }
  const shields = read('src/renderer/js/shields.js');
  assert.match(shields, /session !== thisSession \|\| !thisSession\.pop\?\.el\?\.isConnected/);
  assert.match(shields, /document\.activeElement !== input/);
});

test('window buttons: instant, full-height hit area, solid red close', () => {
  const app = read('src/renderer/js/app.js');
  assert.match(app, /btn\.addEventListener\('pointerdown'[\s\S]{0,300}\{ capture: true \}\)/);
  assert.match(app, /e\.stopPropagation\(\)/);
  const css = read('src/renderer/styles/vespera-140.css');
  assert.match(css, /\.window-controls button\{width:46px;height:100%;min-height:40px/);
  assert.match(css, /\[data-theme="light"\] \.window-controls \.wc-close:hover[^{]*\{background:#e81123;color:#fff\}/);
});

test('private window: async creation, unique label, guest owner, seed', () => {
  const lib = read('src-tauri/src/lib.rs');
  assert.match(lib, /async fn window_incognito/);
  assert.match(lib, /async fn window_open_url/);
  assert.match(lib, /calling_window\.label\(\)/);
  const win = read('src-tauri/src/window.rs');
  assert.match(win, /next_label\("private"\)/);
  assert.match(win, /Could not open a private window/);
  assert.match(win, /__VESPERA_PREFS_SEED__/);
  assert.match(win, /background_color/);
  assert.match(read('src-tauri/capabilities/default.json'), /private-\*/);
  assert.match(read('src/renderer/js/tauri-bridge.js'), /__VESPERA_PREFS_SEED__/);
});

test('settings visibly work: font, text size, shields guest config', () => {
  const settings = read('src/renderer/js/pages/settings.js');
  assert.match(settings, /selectRow\('fontFamily'/);
  const state = read('src/renderer/js/state.js');
  assert.match(state, /fontFamily: 'system'/);
  assert.match(state, /setData\(root, 'fontFamily'/);
  const css = read('src/renderer/styles/vespera-140.css');
  assert.match(css, /html\[data-font-family="serif"\]/);
  assert.match(css, /--ui-scale:1\.25/);
  assert.match(css, /\.tab \.title[^{]*\{font-size:calc\(12\.5px\*var\(--ui-scale\)\)\}/);
  // Every shields toggle reaches the guest config + inject script.
  const filters = read('src-tauri/src/filters.rs');
  for (const key of ['fingerprinting', 'blockScripts', 'blockAutoplay', 'blockSocial', 'gpc', 'dnt', 'cookies']) {
    assert.ok(filters.includes(`"${key}"`), key);
  }
  const inject = read('src-tauri/assets/shields-inject.js');
  for (const key of ['cfg.blockAutoplay', 'cfg.blockScripts', 'cfg.blockSocial',
    'cfg.fingerprinting', 'cfg.gpc', 'cfg.dnt', "cfg.cookies === 'all'"]) {
    assert.ok(inject.includes(key), key);
  }
  // Spellcheck + translate + dark apply dynamically.
  const app = read('src/renderer/js/app.js');
  assert.match(app, /el\.spellcheck = \$\{state\.settings\.spellcheck !== false\}/);
  assert.match(app, /zh-CN/);
});

test('version is 1.4.2 everywhere it ships', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.4.2');
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, '1.4.2');
  assert.match(read('src-tauri/Cargo.toml'), /^version = "1\.4\.2"$/m);
  assert.match(read('src/renderer/js/whats-new.js'), /APP_VERSION = '1\.4\.2'/);
  assert.match(read('CHANGELOG.md'), /## 1\.4\.2/);
});

test('search navigation: every engine builds a native-guest URL, failures recreate not error', async () => {
  const { SEARCH_ENGINES, buildSearchUrl, safeTabUrl } = await import('../src/shared/privacy-utils.mjs');
  for (const id of Object.keys(SEARCH_ENGINES)) {
    const url = buildSearchUrl('hello world & more', id, []);
    assert.ok(url.startsWith('https://'), id + ' https');
    assert.ok(url.includes('hello%20world%20%26%20more'), id + ' encoded: ' + url);
    assert.ok(safeTabUrl(url), id + ' safe');
    assert.ok(!url.includes('/proxy'), id + ' never proxy');
  }
  assert.equal(buildSearchUrl('test', 'startpage', []), 'https://www.startpage.com/sp/search?query=test');
  const platform = read('src/renderer/js/platform.js');
  assert.match(platform, /createOnce\(\)\s*\n\s*\.catch\(\(\) => new Promise/);
  assert.match(platform, /record\.created = false;\s*\n\s*record\.visible = false;[\s\S]{0,200}this\.navigateView\(view, url\)/);
  assert.match(platform, /result\.ok === false[\s\S]{0,120}No guest tab/);
  const app = read('src/renderer/js/app.js');
  assert.match(app, /_guestProgressAt/);
  assert.match(app, /armLoadTimer/);
});

test('tooltips: placement sides and viewport clamp', async () => {
  const { computeTooltipPosition } = await import('../src/renderer/js/tooltips.js');
  const vp = { width: 1200, height: 800 };
  const tip = { width: 140, height: 30 };
  // toolbar button top-right: below, clamped left inside window
  let pos = computeTooltipPosition({ left: 1130, top: 44, right: 1166, bottom: 80, width: 36, height: 36 }, tip, vp);
  assert.equal(pos.side, 'below');
  assert.ok(pos.left + tip.width <= vp.width - 8);
  assert.ok(pos.top >= 88);
  // rail button left middle: to the right
  pos = computeTooltipPosition({ left: 8, top: 300, right: 44, bottom: 336, width: 36, height: 36 }, tip, vp);
  assert.equal(pos.side, 'right');
  assert.ok(pos.left >= 52);
  // bottom bar: above
  pos = computeTooltipPosition({ left: 100, top: 756, right: 136, bottom: 792, width: 36, height: 36 }, tip, vp);
  assert.equal(pos.side, 'above');
  assert.ok(pos.top + tip.height <= 756 - 8);
  const src = read('src/renderer/js/tooltips.js');
  assert.match(src, /SHOW_DELAY = 450/);
  assert.match(src, /removeAttribute\('title'\)/);
  assert.match(src, /closest\('\.tab, \.vtab/);
  assert.match(read('src/renderer/js/app.js'), /initTooltips\(\)/);
  assert.match(read('src/renderer/js/platform.js'), /\.vespera-tooltip/);
});

test('bookmarking cannot crash the browser; search-tabs popover re-places', () => {
  const app = read('src/renderer/js/app.js');
  const fn = app.slice(app.indexOf('function bookmarkActive()'), app.indexOf('async function setZoom'));
  assert.match(fn, /try \{/);
  assert.match(fn, /catch \(err\)/);
  assert.match(fn, /could not be saved/);
  const state = read('src/renderer/js/state.js');
  assert.match(state, /favicon\.length <= 2048/);
  assert.match(state, /String\(title \|\| url\)\.slice\(0, 300\)/);
  const pop = read('src/renderer/js/popover.js');
  assert.match(pop, /maxWidth = 'calc\(100vw - 16px\)'/);
  assert.match(pop, /requestAnimationFrame\(\(\) => \{ if \(el\.isConnected\) \{ place\(\)/);
});

test('extension popup toggle/reopen and one overlay at a time', () => {
  const pop = read('src/renderer/js/popover.js');
  assert.match(pop, /if \(current && !current\.el\.isConnected\) current = null;/);
  assert.match(pop, /toggleKey/);
  assert.match(pop, /const anchorRect = anchor\.getBoundingClientRect\(\);\s*\n\s*closePopover\(\);/);
  const app = read('src/renderer/js/app.js');
  assert.match(app, /toggleKey: 'extensions-menu'/);
  assert.match(app, /toggleKey: 'extension-action:' \+ ext\.id/);
  assert.match(app, /if \(!pop\.el\.isConnected\) return; \/\/ closed while loading/);
});

test('task manager page, Shift+Esc, menu; no letter favicons', () => {
  const app = read('src/renderer/js/app.js');
  assert.match(app, /'vespera:\/\/task-manager': renderTaskManager/);
  assert.match(app, /e\.key === 'Escape' && e\.shiftKey[\s\S]{0,120}vespera:\/\/task-manager/);
  assert.match(app, /item\('task-manager', 'activity', 'Task Manager', 'Shift\+Esc'\)/);
  const tm = read('src/renderer/js/pages/task-manager.js');
  assert.match(tm, /End task/);
  assert.match(tm, /no\s*\n?\s*per-tab number is invented|no honest per-tab/);
  assert.match(tm, /extensions\.disable/);
  for (const f of ['src/renderer/js/tabs.js', 'src/renderer/js/tab-hover.js']) {
    assert.doesNotMatch(read(f), /favicon-letter/, f);
  }
});

test('rapid back/forward coalesces instead of crashing (stress)', async () => {
  const { createNavGuard } = await import('../src/shared/nav-guard.mjs');
  const guard = createNavGuard(300);
  let runs = 0, queues = 0, drops = 0;
  for (let i = 0; i < 100; i++) {
    const d = guard.press('tab1', i % 2 ? 'forward' : 'back', 1000 + i);
    if (d === 'run') runs++; else if (d === 'queue') queues++; else drops++;
  }
  assert.equal(runs, 1);
  assert.ok(queues <= 2, 'coalesced queues: ' + queues);
  assert.equal(guard.takePending('tab1', 1200), null, 'window not expired');
  assert.ok(['back', 'forward'].includes(guard.takePending('tab1', 1400)));
  assert.equal(guard.takePending('tab1', 2000), null, 'pending consumed once');
  assert.equal(guard.press('tab1', 'back', 5000), 'run', 'later press runs');
  const app = read('src/renderer/js/app.js');
  assert.match(app, /createNavGuard\(300\)/);
  assert.match(app, /function guardedNav/);
  const platform = read('src/renderer/js/platform.js');
  assert.match(platform, /record\.navChain/);
});

test('fullscreen hides chrome via poll fallback; no console-window spawns', () => {
  const platform = read('src/renderer/js/platform.js');
  assert.match(platform, /fullscreenState\(record\.id\)/);
  assert.match(platform, /applyFullscreen/);
  assert.match(read('src-tauri/src/guest.rs'), /pub async fn fullscreen_state/);
  assert.match(read('src-tauri/src/proc.rs'), /CREATE_NO_WINDOW: u32 = 0x0800_0000/);
  assert.match(read('src-tauri/src/proc.rs'), /creation_flags\(CREATE_NO_WINDOW\)/);
  for (const f of ['default_browser.rs', 'downloads.rs', 'logs.rs', 'update.rs']) {
    assert.doesNotMatch(read('src-tauri/src/' + f), /Command::new\(/, f + ' must use hidden_command');
  }
});
