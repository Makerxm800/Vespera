/**
 * Renderer smoke test: boots the real Vespera chrome in jsdom and drives the
 * UI the way a user does — menu, pages, extension controls, access panel,
 * inspect, hover cards. Runs on `npm test` with no browser binary.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

/**
 * The app schedules long-lived timers at boot (the memory-saver sweep runs
 * every minute in a real browser). A test process must exit when the suite
 * ends, so track every interval created from here on and clear them after
 * the tests — otherwise the runner hangs forever waiting on them.
 */
const bootTimers = [];
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => {
  const id = realSetInterval(...args);
  bootTimers.push(id);
  return id;
};
// Clear them once the suite is done, or the runner waits on them forever.
test.after(() => {
  for (const id of bootTimers) clearInterval(id);
});

const html = readFileSync(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url)), 'utf8');

/** Fakes for the desktop (Tauri) surface the renderer probes through window.vespera. */
const EXT_ALL = 'a'.repeat(32), EXT_SITE = 'b'.repeat(32), EXT_BARE = 'c'.repeat(32), EXT_NONE = 'd'.repeat(32);
const FAKE_EXTENSIONS = [
  { id: EXT_ALL, name: 'All Sites Guard', version: '1.2.0', enabled: true, description: 'Guards every site.', permissions: ['storage', 'tabs'], hostPermissions: ['<all_urls>'], popup: true, options: '', actionTitle: 'All Sites Guard', icon: null },
  { id: EXT_SITE, name: 'Site Tools', version: '0.9.1', enabled: true, description: 'Tools for example sites.', permissions: ['activeTab'], hostPermissions: ['*://*.example.com/*'], popup: false, options: 'options.html', actionTitle: '', icon: null },
  { id: EXT_BARE, name: 'Bare Worker', version: '0.4.0', enabled: true, description: 'Runs without any UI.', permissions: ['alarms'], hostPermissions: [], popup: false, options: '', actionTitle: '', icon: null },
  { id: EXT_NONE, name: 'Quiet Notes', version: '2.0.0', enabled: false, description: 'Local notes only.', permissions: ['storage'], hostPermissions: [], popup: true, options: '', actionTitle: 'Quiet Notes', icon: null },
];

const calls = { inspectTab: [], checkUpdate: 0, installUpdate: 0 };
const eventListeners = new Map();

function makeVespera() {
  return {
    app: {
      checkUpdate: async () => { calls.checkUpdate++; return { ok: true, current: '1.1.0', latest: '1.2.0', hasUpdate: true, publishedAt: '2026-11-15T00:00:00Z', notes: 'New stuff.' }; },
      installUpdate: async (release) => { calls.installUpdate++; return { ok: true, latest: release.latest, message: 'Downloaded and launching the installer.' }; },
      inspectTab: async (contentsId, x, y) => { calls.inspectTab.push({ contentsId, x, y }); return { ok: true }; },
      tabMemory: async () => ({ ok: true, bytes: 512 * 1024 * 1024 }),
    },
    extensions: {
      list: async () => FAKE_EXTENSIONS,
      enable: async (id) => { const ext = FAKE_EXTENSIONS.find((e) => e.id === id); if (ext) ext.enabled = true; return { ok: true, extensions: FAKE_EXTENSIONS }; },
      disable: async (id) => { const ext = FAKE_EXTENSIONS.find((e) => e.id === id); if (ext) ext.enabled = false; return { ok: true, extensions: FAKE_EXTENSIONS }; },
      install: async () => ({ ok: true, name: 'Installed', extensions: FAKE_EXTENSIONS }),
      installFromStore: async () => ({ ok: true, name: 'Installed', extensions: FAKE_EXTENSIONS }),
      loadUnpacked: async () => ({ ok: true, name: 'Unpacked', extensions: FAKE_EXTENSIONS }),
      remove: async (id) => { const i = FAKE_EXTENSIONS.findIndex((e) => e.id === id); if (i >= 0) FAKE_EXTENSIONS.splice(i, 1); return { ok: true, extensions: FAKE_EXTENSIONS }; },
    },
    window: { isPrivate: false, minimize() {}, maximize() {}, close() {}, toggleFullscreen() {}, incognito() {} },
    on: (channel, callback) => {
      if (!eventListeners.has(channel)) eventListeners.set(channel, new Set());
      const listeners = eventListeners.get(channel);
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
        if (!listeners.size) eventListeners.delete(channel);
      };
    },
  };
}

let dom, window, document, state, bridge, tauriInternals;
let reduceMotion = false;

async function boot() {
  dom = new JSDOM(html, { url: 'https://vespera.local/', runScripts: 'outside-only' });
  window = dom.window;
  document = window.document;

  // Minimal browser-API polyfills jsdom lacks.
  const mql = (query) => ({ matches: reduceMotion && query === '(prefers-reduced-motion: reduce)', media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } });
  window.matchMedia = (query) => mql(query);
  window.Element.prototype.scrollIntoView = function scrollIntoView() {};
  // Lightweight rAF that doesn't keep the event loop alive like pretendToBeVisual.
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ previewRestricted: false, version: '1.1.0' }) });
  // The Tauri shell injects __TAURI_INTERNALS__; the renderer bridge turns it
  // into window.vespera. The smoke test simulates the desktop the same way.
  window.__TAURI_INTERNALS__ = {
    invoke: async () => ({ ok: true }),
    listen: async () => () => {},
  };
  tauriInternals = window.__TAURI_INTERNALS__;
  window.vespera = makeVespera();

  // Webviews in the real desktop expose these — give jsdom's elements the same
  // surface so capturePreview/memory/inspect paths run for real.
  window.HTMLElement.prototype.getWebContentsId = function getWebContentsId() { return 42; };
  window.HTMLElement.prototype.capturePage = async function capturePage() {
    const image = {
      isEmpty: () => false,
      getSize: () => ({ width: 640, height: 360 }),
      resize: () => image,
      toDataURL: () => 'data:image/png;base64,TESTPREVIEW',
    };
    return image;
  };

  // Expose the jsdom realm as Node globals so the renderer modules resolve
  // window/document/localStorage/matchMedia the same way as in the browser.
  const setGlobal = (name, value) => {
    try { global[name] = value; } catch { Object.defineProperty(global, name, { value, configurable: true, writable: true }); }
  };
  setGlobal('window', window);
  setGlobal('document', document);
  setGlobal('location', window.location);
  setGlobal('navigator', window.navigator);
  setGlobal('localStorage', window.localStorage);
  setGlobal('matchMedia', window.matchMedia);
  setGlobal('fetch', window.fetch);
  setGlobal('CSS', window.CSS);
  setGlobal('Event', window.Event);
  setGlobal('CustomEvent', window.CustomEvent);
  setGlobal('MouseEvent', window.MouseEvent);
  setGlobal('KeyboardEvent', window.KeyboardEvent);
  setGlobal('PointerEvent', window.PointerEvent || window.MouseEvent);
  setGlobal('FocusEvent', window.FocusEvent);
  setGlobal('InputEvent', window.InputEvent);
  setGlobal('getComputedStyle', window.getComputedStyle.bind(window));
  setGlobal('requestAnimationFrame', window.requestAnimationFrame);
  setGlobal('cancelAnimationFrame', window.cancelAnimationFrame);
  setGlobal('AbortController', window.AbortController);
  setGlobal('AbortSignal', window.AbortSignal);
  setGlobal('innerWidth', window.innerWidth);
  setGlobal('innerHeight', window.innerHeight);

  await import('../src/renderer/js/state.js').then((m) => { state = m.state; });
  await import('../src/renderer/js/app-bridge.js').then((m) => { bridge = m.bridge; });
  await import('../src/renderer/js/app.js'); // calls boot() on import
  await new Promise((resolve) => setTimeout(resolve, 60));
  return { window, document, state, bridge };
}

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const click = (el) => el?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
const emitBridgeEvent = (channel, payload) => {
  for (const listener of eventListeners.get(channel) || []) listener(payload);
};
const setSwitch = (el, checked) => { el.checked = checked; el.dispatchEvent(new window.Event('change', { bubbles: true })); };
const contextMenuAt = (el, x = 100, y = 100) => el?.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
const pointer = (type, el) => el?.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 120, clientY: 40 }));
const menuOpen = () => document.querySelector('.browser-menu');
/** Popovers close on an outside pointerdown — mirror that in jsdom. */
const closePopovers = () => document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
const activePage = (selector) => [...document.querySelectorAll(selector)].find((el) => !el.closest('.page-scroll')?.classList.contains('hidden'));
const siteTabRow = () => [...document.querySelectorAll('#tabstrip .tab')].find((row) => row.getAttribute('aria-label') === 'example.com');

test.before(async () => {
  await boot();
});

test('Vespera renderer boots in jsdom and renders its chrome', async () => {
  assert.ok(document.querySelector('#tabstrip'), 'tab strip exists');
  assert.equal(document.querySelector('.titlebar-brand'), null, 'the horizontal tab bar has no adjacent brand mark');
  assert.equal(document.querySelector('.titlebar').firstElementChild, document.querySelector('#tabstrip'), 'the tab strip starts at the left edge of the title bar');
  assert.ok(document.querySelector('link[rel="icon"]'), 'the browser favicon remains');
  assert.ok(document.querySelector('.nt-brand'), 'Vespera branding remains on the new-tab page');
  assert.equal(document.querySelectorAll('#tabstrip .tab').length, 1, 'starts with one new-tab page');
  assert.equal([...document.querySelectorAll('.nt-shortcut')].find((button) => button.textContent.includes('AI projects'))?.dataset.url, 'https://github.com/topics/artificial-intelligence', 'home offers a free, open-source AI projects starting point');
  assert.equal(state.settings.extensions.pinnedIds.length, 0);
});

test('each internal Vespera page keeps its own tab icon', async () => {
  const { TabManager } = await import('../src/renderer/js/tabs.js');
  const favicon = (url) => TabManager.prototype.faviconHtml.call({}, { url, loading: false });
  const settings = favicon('vespera://settings');
  const downloads = favicon('vespera://downloads');
  assert.match(settings, /<svg/);
  assert.match(downloads, /<svg/);
  assert.notEqual(settings, downloads, 'internal tools use their registered icon instead of one generic sparkle');
});

test('vertical layout shows tab rows and visible content (blank-window regression)', async () => {
  state.set('tabLayout', 'vertical');
  await tick(60);
  assert.ok(document.body.classList.contains('vertical-tabs'));
  const rows = document.querySelectorAll('#vtabs-list .vtab');
  assert.ok(rows.length >= 1, 'vertical sidebar lists the startup tab');
  assert.equal(document.querySelector('[data-tab-count]').textContent, String(rows.length));
  const visible = [...document.querySelectorAll('#content > *')].filter((el) => !el.classList.contains('hidden'));
  assert.ok(visible.length >= 1, 'active tab content is visible, not blank');
  click(document.querySelector('#btn-newtab-vt'));
  await tick(60);
  assert.ok(document.querySelectorAll('#vtabs-list .vtab').length >= 2, 'new tab appears in vertical list');
  state.set('tabLayout', 'horizontal');
  await tick(30);
});

test('app view entrances honor reduced-motion and lite-effects preferences', async () => {
  const { animateViewEntry } = await import('../src/renderer/js/tabs.js');
  const previousEffects = document.documentElement.dataset.effects;
  const previousReduceMotion = reduceMotion;
  const view = document.createElement('div');
  view.className = 'page-scroll';
  view.innerHTML = '<div class="page"></div>';
  document.body.appendChild(view);
  document.documentElement.dataset.effects = 'full';
  reduceMotion = false;

  animateViewEntry(view);
  assert.ok(view.classList.contains('view-entering'), 'normal mode animates the incoming view');
  const end = new window.Event('animationend', { bubbles: true });
  Object.defineProperty(end, 'animationName', { value: 'app-view-enter' });
  view.firstElementChild.dispatchEvent(end);
  assert.equal(view.classList.contains('view-entering'), false, 'finished entrance clears its temporary class');

  reduceMotion = true;
  animateViewEntry(view);
  assert.equal(view.classList.contains('view-entering'), false, 'reduced-motion skips the entrance');
  reduceMotion = false;
  document.documentElement.dataset.effects = 'lite';
  animateViewEntry(view);
  assert.equal(view.classList.contains('view-entering'), false, 'lite-effects mode skips the entrance');

  view.remove();
  document.documentElement.dataset.effects = previousEffects;
  reduceMotion = previousReduceMotion;
});

test('website tabs use a native browser view placeholder, never a proxy iframe', async () => {
  bridge.navigate('https://example.com/article');
  await tick();
  const view = [...document.querySelectorAll('.web-frame')].at(-1);
  assert.ok(view, 'website tab view exists');
  assert.ok(view.querySelector('.guest-placeholder'), 'native browser view placeholder');
  assert.equal(view.querySelector('iframe'), null, 'no proxy iframe');
  assert.equal(document.querySelector('#page-status'), null, 'no bottom status bar');
  bridge.navigate('vespera://newtab');
  await tick();
});

test('browser menu: tab toggles are gone, check-for-updates is present', async () => {
  click(document.querySelector('#btn-menu'));
  const menu = menuOpen();
  assert.ok(menu, 'menu opens');
  assert.equal(menu.querySelectorAll('[data-pref]').length, 0, 'no tab toggles remain in the menu');
  assert.match(menu.textContent, /Check for updates/);
  assert.match(menu.textContent, /Tab settings/);
  assert.ok(menu.querySelector('[data-act="community"]'), 'Community is reachable from the main menu');
  const appSource = readFileSync(fileURLToPath(new URL('../src/renderer/js/app.js', import.meta.url)), 'utf8');
  assert.match(appSource, /item\('history', 'history', 'History'\)/, 'History uses the history icon');
  assert.match(appSource, /item\('extensions', 'puzzle', 'Extensions'\)/, 'Extensions uses the puzzle icon');
  assert.match(appSource, /item\('community', 'users', 'Community'\)/, 'Community uses the users icon');
  // Opening Check for updates navigates to the updates page.
  click([...menu.querySelectorAll('[data-act]')].find((b) => b.dataset.act === 'check-update'));
  await tick();
  assert.ok(activePage('.updates-page'), 'navigates to the updates page');
  closePopovers();
  click(document.querySelector('#btn-menu'));
  const menuAgain = menuOpen();
  click(menuAgain.querySelector('[data-act="community"]'));
  await tick(60);
  assert.match(activePage('.page .page-title')?.textContent || document.body.textContent, /Community/, 'Community menu entry opens the Community page');
  closePopovers();
});

test('updates page: check finds the update, install runs it', async () => {
  bridge.navigate('vespera://updates');
  await tick(80);
  assert.ok(document.querySelector('#update-check'), 'update button rendered');
  // Desktop builds auto-check on mount; wait for the result.
  await tick(60);
  const status = document.querySelector('#update-status').textContent;
  assert.match(status, /Update available/, 'status reports the available update');
  const install = document.querySelector('#update-install');
  assert.ok(install && !install.classList.contains('hidden'), 'install button appears');
  const progress = activePage('.updates-page')?.querySelector('#update-progress');
  assert.ok(progress, 'download progress is available');
  progress.classList.remove('hidden');
  emitBridgeEvent('vespera://update-progress', { downloaded: 512, total: 1024 });
  assert.equal(progress.querySelector('progress').value, 50, 'download event updates percentage');
  assert.match(progress.textContent, /512 B of 1\.0 KB/, 'download event updates accessible status text');
  click(install);
  await tick(80);
  assert.equal(calls.installUpdate, 1, 'install calls the desktop updater');
  assert.match(document.querySelector('#update-status').textContent, /Installing/);
});

test('search goes direct to the chosen engine in a browser view', async () => {
  bridge.navigate('privacy browser', { kind: 'search' });
  await tick();
  const omni = document.querySelector('#omni-input').value;
  assert.match(omni, /^https:\/\//, 'search opens the engine site directly');
  assert.match(decodeURIComponent(omni), /privacy browser/);
  assert.equal(activePage('.search-page'), undefined, 'no internal preview search page');
  bridge.navigate('vespera://newtab');
  await tick();
});

test('extensions page: desktop shell explains and exposes the supported extension runtime', async () => {
  bridge.navigate('vespera://extensions');
  await tick(80);
  const page = activePage('.extensions-page');
  assert.ok(page, 'extensions page rendered');
  assert.equal(page.querySelectorAll('[data-section]').length, 5, 'General / Built-in / Installed / Access / Catalog');
  const notice = page.querySelector('.extension-notice');
  assert.ok(notice, 'notice explains what the extension runtime supports');
  assert.match(notice.textContent, /Extensions run on web pages/);
  assert.match(page.querySelector('.extension-banner .chip').textContent, /extensions ready/, 'status chip reflects the native shell');
  assert.ok(!page.querySelector('#ext-open-store').hidden, 'store button available');
  assert.equal(page.querySelector('#ext-load').disabled, false, 'desktop package installer is enabled');
  assert.ok([...page.querySelectorAll('#ext-grid .extension-card')].some((card) => card.textContent.includes('Shields')), 'built-in tools still render');
  assert.ok(page.querySelector('#ext-access'), 'access panel present');
  assert.match(page.querySelector('#ext-access').textContent, /Open a website to see its extension access/, 'empty access state without a site');
});

test('Extensions page without the desktop shell shows only built-in tools', async () => {
  const savedTauri = window.__TAURI_INTERNALS__, savedVespera = window.vespera, savedProcess = window.process;
  delete window.__TAURI_INTERNALS__;
  delete window.vespera;
  delete window.process;
  try {
    bridge.navigate('vespera://extensions');
    await tick(80);
    const page = activePage('.extensions-page');
    assert.ok(page, 'extensions page rendered');
    assert.ok(page.classList.contains('extensions-simple'), 'uses the focused built-in tools layout');
    assert.equal(page.querySelectorAll('[data-section]').length, 0, 'no tabs for unavailable features');
    assert.match(page.querySelector('.extensions-runtime-note').textContent, /desktop app/);
    assert.doesNotMatch(page.textContent, /Developer mode|Install package|Chrome Web Store|Catalog|Access on this site/);
    assert.equal(page.querySelector('#ext-open-store'), null, 'unavailable store button is removed');
    assert.equal(page.querySelector('#ext-load'), null, 'unavailable package installer is removed');
    assert.equal(page.querySelector('#ext-external'), null, 'no empty installed-extensions panel');
    assert.equal(page.querySelector('#ext-access'), null, 'no empty access panel');
    assert.equal(page.querySelectorAll('#ext-grid .extension-tool-card').length, 4, 'the four shipped tools are visible');
    assert.equal(page.querySelectorAll('#ext-grid [data-ext-toggle]').length, 3, 'each setting that can be switched has a real toggle');
    assert.ok(page.querySelector('#ext-grid [data-ext-action="reader"]'), 'Reader View remains an available action');
    assert.match(page.querySelector('.extensions-toggle-count').textContent, /of 3 switches on/);

    const shield = page.querySelector('[data-ext-toggle="shields"]');
    const previous = state.settings.shields.enabled;
    shield.checked = !previous;
    shield.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(state.settings.shields.enabled, !previous, 'built-in switch changes the real setting');
    assert.equal(page.querySelector('[data-ext-toggle="shields"]').checked, !previous, 'switch re-renders in its new state');
    page.querySelector('[data-ext-toggle="shields"]').checked = previous;
    page.querySelector('[data-ext-toggle="shields"]').dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(state.settings.shields.enabled, previous, 'test restores the original setting');
  } finally {
    window.__TAURI_INTERNALS__ = savedTauri;
    window.vespera = savedVespera;
    if (savedProcess === undefined) delete window.process; else window.process = savedProcess;
  }
});
test('Reader View action without the desktop shell stays honest', async () => {
  const savedTauri = window.__TAURI_INTERNALS__, savedVespera = window.vespera, savedProcess = window.process;
  delete window.__TAURI_INTERNALS__; delete window.vespera; delete window.process;
  try {
    bridge.navigate('vespera://extensions');
    await tick(80);
    const page = activePage('.extensions-page');
    assert.match(page.querySelector('.extensions-runtime-note').textContent, /desktop app/);
    assert.ok(page.querySelector('[data-ext-action="reader"]'), 'Reader View action present');
    click(page.querySelector('[data-ext-action="reader"]'));
    await tick(80);
    assert.equal(activePage('.reader-page'), undefined, 'no fake reader page without a website browser view');
  } finally {
    window.__TAURI_INTERNALS__ = savedTauri; window.vespera = savedVespera;
    if (savedProcess === undefined) delete window.process; else window.process = savedProcess;
  }
});
test('extensions page renders sections, cards and controls', async () => {
  // Third-party cards only load when the shell reports extension support (web
  // preview). Drop the desktop probe and re-render to exercise the manager UI.
  delete window.__TAURI_INTERNALS__;
  bridge.navigate('vespera://newtab');
  await tick(40);
  bridge.navigate('vespera://extensions');
  await tick(120);
  const page = activePage('.extensions-page');
  assert.ok(page, 'extensions page rendered');
  assert.equal(page.querySelectorAll('[data-section]').length, 5, 'General / Built-in / Installed / Access / Catalog');
  assert.ok(page.querySelector('#ext-access'), 'access panel present');
  assert.match(page.querySelector('#ext-access').textContent, /Open a website to see its extension access/, 'empty access state without a site');
  const cards = page.querySelectorAll('#ext-external .extension-manager-card');
  assert.equal(cards.length, 4, 'one card per installed extension');
  assert.ok(cards[0].querySelector('[data-enable-ext]'), 'enable switch present');
  assert.ok(cards[0].querySelector('[data-pin-toggle]'), 'pin switch present');
  assert.equal(cards[0].querySelector('[data-pin-ext]'), null, 'no duplicate pin button beside the pin switch');
  assert.equal(cards[0].querySelectorAll('[data-pin-toggle]').length, 1, 'exactly one pin control per card');
  assert.ok(cards[0].querySelector('[data-info-ext]'), 'info button present'); assert.ok(cards[0].querySelector('[data-site-access-toggle]'), 'site access toggle present');
  assert.match(cards[0].textContent, /On all sites/, 'all-sites access label');
  assert.match(cards[0].textContent, /Sees and changes every website/, 'capability line from host permissions');
  assert.match(cards[1].textContent, /No site access/, 'host-scoped extension needs a host to be labelled');
  assert.match(cards[1].textContent, /Options/, 'popup-less extension offers its options page');
  assert.match(cards[3].textContent, /Disabled/, 'disabled extension is labelled disabled');
  assert.match(cards[2].textContent, /Runs on a schedule/, 'capability line from declared permissions');
});

test('extension info button opens in-page details panel', async () => {
  const page = activePage('.extensions-page');
  click(page.querySelector('[data-info-ext]'));
  const panel = page.querySelector('[data-ext-details-panel]:not([hidden])');
  assert.ok(panel, 'details panel opens in page');
  assert.match(panel.textContent, /Site access/);
  assert.match(panel.textContent, /On all sites/);
  assert.match(panel.textContent, /storage/, 'declared permissions are listed');
  click(page.querySelector('[data-info-ext]'));
  assert.ok(!page.querySelector('[data-ext-details-panel]:not([hidden])'), 'panel closes');
});

test('pinning an extension from a card pins it and adds its toolbar action', async () => {
  const page = activePage('.extensions-page');
  const card = page.querySelector('#ext-external .extension-manager-card');
  setSwitch(card.querySelector('[data-pin-toggle]'), true);
  await tick(40);
  assert.deepEqual(state.settings.extensions.pinnedIds, [EXT_ALL], 'pinned id is stored');
  const action = document.querySelector('#extension-actions [data-extension-action]');
  assert.ok(action, 'pinned extension action appears in the toolbar');
  // Unpinning removes it again.
  const cardAgain = document.querySelector('#ext-external .extension-manager-card');
  setSwitch(cardAgain.querySelector('[data-pin-toggle]'), false);
  await tick(40);
  assert.deepEqual(state.settings.extensions.pinnedIds, [], 'unpin clears the id');
  assert.equal(document.querySelectorAll('#extension-actions [data-extension-action]').length, 0, 'toolbar action removed');
});

test('extension toolbar actions open popup, options or details — never nothing', async () => {
  // ext-site has no popup but ships an options page → opens it in a popover.
  const page = activePage('.extensions-page');
  setSwitch(page.querySelectorAll('#ext-external .extension-manager-card')[1].querySelector('[data-pin-toggle]'), true);
  await tick(40);
  const action = [...document.querySelectorAll('#extension-actions [data-extension-action]')].find((b) => b.dataset.extensionAction === EXT_SITE);
  assert.ok(action, 'site tools is pinned to the toolbar');
  click(action);
  await tick(40);
  const optionsPop = document.querySelector('.extension-action-popover');
  assert.ok(optionsPop, 'popup-less extension opens its options page');
  assert.match(optionsPop.textContent, /Options/);
  closePopovers();
  // ext-bare has neither popup nor options → falls back to its details view.
  setSwitch(page.querySelectorAll('#ext-external .extension-manager-card')[2].querySelector('[data-pin-toggle]'), true);
  await tick(40);
  const bareAction = [...document.querySelectorAll('#extension-actions [data-extension-action]')].find((b) => b.dataset.extensionAction === EXT_BARE);
  assert.ok(bareAction, 'bare worker is pinned to the toolbar');
  click(bareAction);
  await tick(40);
  assert.ok(document.querySelector('.extension-perms-popover'), 'extension with no popup or options opens its details');
  closePopovers();
  // Unpin both to keep later tests clean.
  for (const name of ['Site Tools', 'Bare Worker']) {
    const card = [...document.querySelectorAll('#ext-external .extension-manager-card')].find((c) => c.querySelector('h3')?.textContent === name);
    if (card) setSwitch(card.querySelector('[data-pin-toggle]'), false);
    await tick(30);
  }
  assert.deepEqual(state.settings.extensions.pinnedIds, [], 'cleanup unpinned both');
});

test('built-in extension toggles flip their settings', async () => {
  const page = activePage('.extensions-page');
  const before = state.settings.shields.enabled;
  const shieldCard = [...page.querySelectorAll('#ext-grid .extension-card')].find((card) => card.textContent.includes('Shields'));
  const input = shieldCard.querySelector('[data-ext-toggle]');
  input.checked = !input.checked;
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await tick(40);
  assert.equal(state.settings.shields.enabled, !before, 'shields toggle reflects the switch');
});

test('access panel groups extensions for the site in the active website tab', async () => {
  // A website tab stays open behind the extensions page.
  bridge.openTab('https://example.com/');
  await tick(40);
  bridge.openTab('vespera://extensions');
  await tick(80);
  const access = activePage('.extensions-page').querySelector('#ext-access');
  assert.ok(access.querySelector('.access-group'), 'access groups rendered');
  const full = access.querySelectorAll('.access-group')[0];
  const none = access.querySelectorAll('.access-group')[1];
  assert.match(full.textContent, /Full access/);
  assert.match(full.textContent, /All Sites Guard/, 'all-sites extension lands in full access');
  assert.match(full.textContent, /Site Tools/, 'site-matching extension lands in full access');
  assert.match(none.textContent, /No access needed/);
  assert.match(none.textContent, /Quiet Notes/, 'disabled extension lands in no access');
  assert.match(none.textContent, /Bare Worker/, 'extension without site access lands in no access');
  // Per-extension card labels adapt to the active site.
  const siteCard = [...activePage('.extensions-page').querySelectorAll('#ext-external .extension-manager-card')].find((card) => card.textContent.includes('Site Tools'));
  assert.match(siteCard.textContent, /On this site/, 'site-scoped extension is labelled On this site');
  // Access details panel lists every installed extension with its access level.
  click(access.querySelector('[data-access-details]'));
  const pop = access.querySelector('[data-access-details-panel]:not([hidden])');
  assert.ok(pop, 'access details panel opens in page');
  assert.match(pop.textContent, /All Sites Guard/);
  // Put the desktop probe back so the remaining tests run as the shipped app does.
  window.__TAURI_INTERNALS__ = tauriInternals;
});

test('toolbar extensions menu has per-extension switches, pin and details', async () => {
  // The menu reads site access from the active tab — focus a website tab first.
  const siteRow = siteTabRow();
  assert.ok(siteRow, 'a website tab is open');
  click(siteRow);
  await tick(40);
  click(document.querySelector('#btn-extensions'));
  await tick(60);
  const menu = document.querySelector('.extensions-menu');
  assert.ok(menu, 'extensions menu opens');
  const rows = menu.querySelectorAll('.extension-menu-row');
  assert.equal(rows.length, 4, 'one row per installed extension');
  assert.ok(rows[0].querySelector('[data-ext-enable]'), 'on/off switch present');
  assert.ok(rows[0].querySelector('[data-ext-pin]'), 'pin button present');
  assert.ok(rows[0].querySelector('[data-ext-details]'), 'details button present');
  assert.match(rows[0].textContent, /On all sites/, 'row shows site access');
  // Turning an extension off from the menu disables it.
  const enable = rows[2].querySelector('[data-ext-enable]');
  enable.checked = false;
  enable.dispatchEvent(new window.Event('change', { bubbles: true }));
  await tick(60);
  assert.equal(FAKE_EXTENSIONS.find((e) => e.id === EXT_BARE).enabled, false, 'disable was applied');
  closePopovers();
});

test('right-click site menu offers Inspect and invoking it hits the desktop API', async () => {
  bridge.openTab('https://example.com/');
  await tick(60);
  const content = document.querySelector('#content');
  contextMenuAt(content, 220, 180);
  await tick(30);
  const menu = document.querySelector('.context-menu');
  assert.ok(menu, 'site context menu opens');
  assert.match(menu.textContent, /Inspect/);
  const inspect = [...menu.querySelectorAll('[data-ctx]')].find((b) => b.dataset.ctx === 'inspect');
  assert.ok(inspect && !inspect.disabled, 'Inspect is enabled in the desktop build');
  click(inspect);
  await tick(30);
  assert.equal(calls.inspectTab.length, 1, 'Inspect calls the desktop inspector');
  assert.ok(calls.inspectTab[0].contentsId, 'with the tab id');
  closePopovers();
});

test('tab context menu offers Inspect for any tab', async () => {
  // Inspect opens for website tabs; internal pages have no page to inspect.
  const siteRow = siteTabRow();
  assert.ok(siteRow, 'a website tab is open');
  contextMenuAt(siteRow, 140, 30);
  await tick(30);
  const menu = document.querySelector('.tab-actions-menu');
  assert.ok(menu, 'tab context menu opens');
  assert.match(menu.textContent, /Inspect/);
  const inspect = [...menu.querySelectorAll('[data-tab-act]')].find((b) => b.dataset.tabAct === 'inspect');
  assert.ok(inspect && !inspect.disabled, 'Inspect is enabled for a website tab');
  click(inspect);
  await tick(30);
  assert.equal(calls.inspectTab.length, 2, 'tab menu Inspect calls the desktop inspector');
  closePopovers();
});

test('tab hover shows a card and follows the mouse to the next tab', async () => {
  state.set('tabBehavior.tabHoverMode', 'preview');
  // A second website tab with its own host so the hovered titles differ.
  bridge.openTab('https://news.example.com/');
  await tick(60);
  const siteRows = [...document.querySelectorAll('#tabstrip .tab')].filter((row) => ['example.com', 'news.example.com'].includes(row.getAttribute('aria-label')));
  assert.ok(siteRows.length >= 2, 'need at least two website tabs');
  pointer('pointerover', siteRows[siteRows.length - 1]);
  await tick(360);
  let card = document.querySelector('.tab-hovercard');
  assert.ok(card, 'hover card appears for the website tab');
  await tick(30);
  assert.equal(card.querySelector('[data-hover-memory]'), null, 'no scary memory text on hover card'); assert.ok(card.querySelector('.tab-hovercard-favicon img, .tab-hovercard-favicon .favicon-letter'), 'favicon or letter avatar shown');
  const hoveredRow = siteRows[siteRows.length - 1];
  const originalRowRect = hoveredRow.getBoundingClientRect.bind(hoveredRow);
  const originalCardRect = card.getBoundingClientRect.bind(card);
  hoveredRow.getBoundingClientRect = () => ({ left: 960, right: 1024, top: 730, bottom: 760, width: 64, height: 30 });
  card.getBoundingClientRect = () => ({ left: 0, right: 280, top: 0, bottom: 300, width: 280, height: 300 });
  window.dispatchEvent(new window.Event('resize'));
  assert.equal(card.style.left, '734px', 'card flips left to stay inside the right viewport edge');
  assert.equal(card.style.top, '421px', 'card flips above the tab and stays inside the bottom viewport edge');
  hoveredRow.getBoundingClientRect = originalRowRect;
  card.getBoundingClientRect = originalCardRect;
  window.dispatchEvent(new window.Event('resize'));
  const firstTitle = card.querySelector('.tab-hovercard-copy strong').textContent;
  // The Tauri webview has no per-tab capturePage; the capture path must
  // degrade gracefully and the card keeps working without a preview image.
  await tick(600);
  card = document.querySelector('.tab-hovercard');
  assert.ok(card, 'hover card survives the unavailable page capture');
  assert.ok(card.querySelector('.tab-hovercard-copy strong'), 'hover card still shows the tab title');
  assert.ok(card.querySelector('.tab-hovercard-site-placeholder'), 'native tabs show a useful site identity when snapshots are unavailable');
  pointer('pointerover', siteRows[0]);
  await tick(520); // hover delay + crossfade handoff
  card = document.querySelector('.tab-hovercard');
  assert.ok(card, 'the same card is reused for the next tab');
  const secondTitle = card.querySelector('.tab-hovercard-copy strong').textContent;
  assert.notEqual(secondTitle, firstTitle, 'card content follows the hovered tab');
  siteRows[0].dispatchEvent(new window.MouseEvent('pointerout', {
    bubbles: true, cancelable: true, relatedTarget: card,
  }));
  card.dispatchEvent(new window.MouseEvent('pointerenter', { relatedTarget: siteRows[0] }));
  await tick(360);
  assert.ok(document.querySelector('.tab-hovercard'), 'preview stays visible while the pointer moves onto the card');
  card.dispatchEvent(new window.MouseEvent('pointerleave', { relatedTarget: document.body }));
  await tick(360);
  assert.ok(!document.querySelector('.tab-hovercard'), 'card closes after the pointer leaves both the tabs and card');
});

test('settings page renders every section and tab toggles live here', async () => {
  window.vespera.app.version = async () => '9.9.9-bridge';
  bridge.navigate('vespera://settings');
  await tick(80);
  assert.equal(document.querySelectorAll('.settings-layout .settings-nav a').length, 10, 'settings nav: You first, About & updates last');
  for (const id of ['account', 'appearance', 'tabs', 'search', 'privacy', 'passwords', 'extensions', 'downloads', 'browser', 'about']) {
    assert.ok(document.querySelector(`.settings-page .section#${id}`), `section ${id} rendered`);
  }
  const sectionOrder = [...document.querySelectorAll('.settings-content .section')].map((s) => s.id);
  assert.deepEqual(sectionOrder, ['account', 'appearance', 'tabs', 'search', 'privacy', 'passwords', 'extensions', 'downloads', 'browser', 'about'], 'browser order with About & updates at the bottom');
  assert.ok(document.querySelector('#about #settings-check-update'), 'About & updates holds the check button');
  assert.equal(document.querySelector('#about-version').textContent, '9.9.9-bridge', 'desktop About version comes from the Tauri app version bridge');
  delete window.vespera.app.version;
  assert.equal(JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version, '1.3.6', 'package version is 1.3.6');
  assert.ok(document.querySelector('#search [data-setting="clockSeconds"]'), 'home clock seconds live in Search & home');
  assert.ok(document.querySelector('#search [data-setting="clock24"]'), 'home clock format lives in Search & home');
  assert.equal(document.querySelector('#appearance [data-setting="clock24"]'), null, 'clock is not in Appearance');
  assert.ok(document.querySelector('#account [data-setting="showProfileButton"]'), 'profile button lives in You & sync');
  assert.match(document.querySelector('#account h2').textContent, /You & sync/, 'account heading matches its nav label');
  assert.ok(document.querySelector('#browser [data-setting="tabBehavior.memoryUsageOnHover"]'), 'app memory on hover lives in System & performance');
  assert.equal(document.querySelector('#tabs [data-setting="tabBehavior.memoryUsageOnHover"]'), null, 'memory readout is not in Tabs & groups');
  assert.ok(document.querySelector('#browser #reset-settings'), 'Reset settings lives in System & performance');
  assert.equal(document.querySelector('#about #reset-settings'), null, 'Reset settings is not in About & updates');
  const shieldLabels = [...document.querySelectorAll('#privacy .s-label')].map((el) => el.textContent.trim());
  assert.deepEqual(shieldLabels.slice(0, 4), ['Shields protection', 'Trackers and ads blocking mode', 'Cookie blocking', 'Block trackers'], 'mode and cookies sit directly under the Shields master switch');
  assert.ok(document.querySelector('#settings-search'), 'settings search exists');
  const search = document.querySelector('#settings-search');
  search.value = 'wallpaper';
  search.dispatchEvent(new window.Event('input', { bubbles: true })); await tick(40);
  assert.ok(!document.querySelector('#appearance').classList.contains('hidden'), 'search keeps matching section');
  assert.ok(document.querySelector('#downloads').classList.contains('hidden'), 'search hides non-matching sections');
  search.value = 'zzzz-no-such-setting';
  search.dispatchEvent(new window.Event('input', { bubbles: true })); await tick(40);
  assert.ok(!document.querySelector('#settings-search-empty').classList.contains('hidden'), 'settings search shows an empty state');
  assert.ok([...document.querySelectorAll('.settings-content .section')].every((section) => section.classList.contains('hidden')), 'no-match search hides every section');
  click(document.querySelector('#settings-search-clear'));
  assert.equal(search.value, '', 'clear search empties the query');
  assert.ok(document.querySelector('#settings-search-empty').classList.contains('hidden'), 'empty state hides after clearing');
  assert.ok(!document.querySelector('#appearance').classList.contains('hidden'), 'sections return after clearing');
  assert.equal(document.querySelector('#extensions input[aria-label="Developer mode"]'), null, 'Developer mode toggle is not duplicated in Settings');
  assert.match(document.querySelector('#extensions').textContent, /Developer mode[\s\S]*Extensions page/, 'Settings points at the canonical Developer mode control');
  assert.match(document.querySelector('#extensions').textContent, /compatible third-party extensions/i, 'settings describe the desktop extension runtime');
  const memoryToggle = document.querySelector('[data-setting="tabBehavior.memoryUsageOnHover"]');
  assert.match(memoryToggle.closest('.setting-row').textContent, /(resident process|native process)[\s\S]*per-tab measurement/i, 'memory wording is explicit about process scope');
  // A tab-behavior switch in Settings changes state (the menu toggle is gone).
  const toggle = document.querySelector('[data-setting="tabBehavior.scrollableTabStrip"]');
  assert.ok(toggle, 'tab behavior toggle exists in Settings');
  const before = state.settings.tabBehavior.scrollableTabStrip;
  toggle.checked = !toggle.checked;
  toggle.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(state.settings.tabBehavior.scrollableTabStrip, !before, 'settings switch persists');
});

test('custom accent colors can be saved, selected, deleted, and reset', async () => {
  const previous = {
    accent: state.settings.accent,
    customAccent: state.settings.customAccent,
    customAccents: [...state.settings.customAccents],
  };
  try {
    bridge.navigate('vespera://settings#appearance');
    await tick(50);
    const trigger = document.querySelector('#custom-accent-open');
    assert.ok(trigger, 'in-page custom color picker is available');
    click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'picker opens in Settings');
    const input = document.querySelector('#custom-accent-hex');
    input.value = '#123abc';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(state.settings.customAccent, '#123abc', 'valid hex input previews and persists');
    const saturationBrightness = document.querySelector('#custom-accent-sv');
    saturationBrightness.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.notEqual(state.settings.customAccent, '#123abc', 'keyboard adjusts saturation in the custom picker');
    input.value = '#123abc';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    click(document.querySelector('#save-custom-accent'));
    assert.ok(state.settings.customAccents.includes('#123abc'), 'Save color persists the custom swatch');

    const swatch = document.querySelector('[data-saved-accent="#123abc"]');
    assert.ok(swatch, 'saved custom color is listed');
    click(swatch);
    assert.equal(state.settings.accent, 'custom');
    assert.equal(state.settings.customAccent, '#123abc', 'saved swatch applies its color');

    click(document.querySelector('[data-remove-accent="#123abc"]'));
    assert.ok(!state.settings.customAccents.includes('#123abc'), 'delete removes the saved swatch');

    click(document.querySelector('#reset-accent'));
    assert.equal(state.settings.accent, 'gold', 'Default returns to the built-in accent');
    assert.equal(state.settings.customAccent, '#f6b93b', 'Default restores the default custom-picker value');
  } finally {
    state.settings.accent = previous.accent;
    state.settings.customAccent = previous.customAccent;
    state.settings.customAccents = previous.customAccents;
    state.saveSettings();
  }
});

test('chrome pass: new-tab button beside tabs, slim rail, no status bar, tab search', async () => {
  bridge.navigate('vespera://newtab');
  await tick(60);
  assert.equal(document.querySelector('.status-bar'), null, 'bottom info/status bar removed');
  assert.equal(document.querySelector('#btn-group-tab'), null, 'no separate group button');
  const strip = document.querySelector('#tabstrip');
  const newTabBtn = document.querySelector('#btn-newtab');
  assert.ok(newTabBtn && strip.compareDocumentPosition(newTabBtn) & 4 /* DOCUMENT_POSITION_FOLLOWING */, '+ sits after the tab strip');
  assert.ok(document.querySelector('#btn-tab-search'), 'tab search chevron exists');
  const railButtons = [...document.querySelectorAll('.rail .icon-btn')].map((b) => b.title);
  assert.deepEqual(railButtons, ['Home', 'Bookmarks', 'History', 'Privacy Hub', 'Show tabs on the side', 'Hide sidebar'], 'rail keeps only quick actions');
  click(document.querySelector('#btn-tab-search'));
  await tick(30);
  assert.ok(document.querySelector('.tab-search-menu'), 'tab search popover opens');
  assert.ok(document.querySelector('.tab-search-input'), 'tab search filters');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await tick(30);
});

test('saved groups persist and reopen; closed tabs survive in session payload', async () => {
  const saved = JSON.parse(window.localStorage.getItem('vespera.savedGroups') || '[]');
  assert.ok(Array.isArray(saved));
  window.localStorage.setItem('vespera.savedGroups', JSON.stringify([{ group: { title: 'Research', color: 'blue' }, tabs: [{ url: 'https://example.com/', title: 'Example' }] }]));
  click(document.querySelector('#btn-tab-search'));
  await tick(30);
  const row = document.querySelector('[data-saved-open="0"]');
  assert.ok(row, 'saved group listed in tab search');
  click(row);
  await tick(80);
  assert.ok([...document.querySelectorAll('#tabstrip .tab-group-header')].some((h) => h.textContent.includes('Research')), 'saved group reopened as a group');
  window.localStorage.removeItem('vespera.savedGroups');
});

test('downloads search filters by name and status, logs copy is honest and copyable', async () => {
  const { downloads } = await import('../src/renderer/js/downloads.js');
  downloads.items = [
    { id: 'dl-1', name: 'Quarterly Report.pdf', url: 'https://example.com/report.pdf', status: 'completed', received: 2048, size: 2048, at: Date.now() },
    { id: 'dl-2', name: 'photo.png', url: 'https://images.example.org/photo.png', status: 'interrupted', received: 10, size: 100, at: Date.now(), error: 'Network lost' },
  ];
  bridge.navigate('vespera://downloads');
  await tick(60);
  const search = document.querySelector('#d-search');
  assert.ok(search, 'downloads search exists');
  assert.equal(document.querySelectorAll('.dl-row').length, 2, 'both downloads listed');
  search.value = 'report';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(document.querySelectorAll('.dl-row').length, 1, 'name search filters downloads');
  assert.match(document.querySelector('.dl-row').textContent, /Quarterly Report/);
  search.value = 'failed';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.match(document.querySelector('.dl-row').textContent, /photo\.png/, 'status words are searchable');
  search.value = 'zzzz-nothing';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.match(document.querySelector('#d-list').textContent, /No downloads match/, 'downloads search has a no-match state');
  click(document.querySelector('#d-search-clear'));
  assert.equal(document.querySelectorAll('.dl-row').length, 2, 'clearing downloads search restores the list');
  downloads.items = [];

  window.vespera.app.readLog = async () => '2026-12-19 Vespera ready\n2026-12-19 Shields on';
  window.vespera.app.logPath = async () => '/home/user/.vespera/vespera.log';
  window.vespera.app.openLogs = async () => ({ ok: true, path: '/home/user/.vespera' });
  let copied = '';
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { copied = text; } } });
  bridge.navigate('vespera://logs');
  await tick(60);
  assert.match(document.body.textContent, /skim before sharing/i, 'logs page warns before sharing');
  assert.match(document.querySelector('#log-body').textContent, /Vespera ready/, 'log lines render');
  click(document.querySelector('#log-copy'));
  await tick(30);
  assert.match(copied, /Shields on/, 'Copy logs copies the log text');
  delete window.vespera.app.readLog;
  delete window.vespera.app.logPath;
  delete window.vespera.app.openLogs;
  bridge.navigate('vespera://newtab');
  await tick(40);
});

test('extensions page order: installed first, developer controls last', async () => {
  bridge.navigate('vespera://extensions');
  await tick(80);
  const order = [...document.querySelectorAll('.extensions-page .section')].filter((s) => !s.closest('.page-scroll')?.classList.contains('hidden')).map((s) => s.id);
  assert.deepEqual(order, ['installed', 'built-in', 'catalog', 'access', 'general']);
  assert.ok(document.querySelector('#ext-search'), 'extensions search exists');
  const extPage = activePage('.extensions-page');
  const navLabels = [...extPage.querySelectorAll('[data-section]')].map((a) => a.textContent.trim());
  const headings = order.map((id) => extPage.querySelector(`#${id} h2`).textContent.trim());
  assert.deepEqual(headings, navLabels, 'extensions headings match their nav labels');
  assert.ok(extPage.querySelector('#general #store-url'), 'store link installer lives in Install & developer');
  assert.ok(extPage.querySelector('#general #ext-store-install'), 'store install button lives in Install & developer');
  assert.equal(extPage.querySelector('#installed #store-url'), null, 'Installed section has no install surface');
  assert.equal(extPage.querySelectorAll('#ext-open-store').length, 1, 'one Chrome Web Store entry point');
  assert.doesNotMatch(extPage.textContent, /Browse the store/, 'duplicate store button removed');
  assert.equal(extPage.querySelectorAll('#ext-developer-mode').length, 1, 'Developer mode has one canonical toggle');
  assert.ok(extPage.querySelector('#general #ext-developer-mode'), 'Developer mode toggle is on the Extensions page');
  bridge.navigate('vespera://newtab');
  await tick(40);
});
