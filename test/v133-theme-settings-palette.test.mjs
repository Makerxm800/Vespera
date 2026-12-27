/**
 * v1.3.5 slice: themes/wallpaper apply live, settings redraw thrash,
 * command palette must not pop while searching the omnibox.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(`<!doctype html><html data-theme="dark"><body>
  <input id="omni-input"><div id="suggestions" class="hidden"></div>
  <span id="engine-tag"></span><button id="omni-go"></button>
</body></html>`, { url: 'https://vespera.local/' });
const { window } = dom;
const { document } = window;
window.Element.prototype.scrollIntoView = function scrollIntoView() {};

let systemLight = false;
const matchMedia = (query) => ({
  matches: systemLight, media: query,
  addEventListener() {}, removeEventListener() {},
});

for (const [name, value] of Object.entries({
  window, document, location: window.location, navigator: window.navigator,
  localStorage: window.localStorage, matchMedia,
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
})) {
  try { globalThis[name] = value; } catch {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}

const { state, applyAppearance } = await import('../src/renderer/js/state.js');
const { validateWallpaperFile, MAX_WALLPAPER_STORED_BYTES } =
  await import('../src/renderer/js/wallpaper.js');
const { openPalette, closePalette, paletteOpen, isPaletteShortcut } =
  await import('../src/renderer/js/palette.js');
const { initOmnibox } = await import('../src/renderer/js/omnibox.js');

const root = document.documentElement;
const persisted = () => JSON.parse(window.localStorage.getItem('vespera.settings'));

test('theme Dark/Aurora/Light/System applies live and persists', () => {
  state.set('theme', 'light');
  assert.equal(root.dataset.theme, 'light');
  assert.equal(root.dataset.themePreference, 'light');
  assert.equal(root.style.colorScheme, 'light');
  assert.equal(persisted().theme, 'light');

  state.set('theme', 'dark');
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(persisted().theme, 'dark');

  state.set('theme', 'aurora');
  assert.equal(root.dataset.theme, 'aurora');
  assert.equal(root.dataset.themePreference, 'aurora');
  assert.equal(root.style.colorScheme, 'dark', 'Aurora keeps dark native controls');
  assert.equal(persisted().theme, 'aurora');

  systemLight = true;
  state.set('theme', 'system');
  assert.equal(root.dataset.theme, 'light', 'system follows a light OS');
  systemLight = false;
  applyAppearance();
  assert.equal(root.dataset.theme, 'dark', 'system follows a dark OS');

  // A corrupt persisted value normalizes instead of sticking.
  state.set('theme', 'Dark');
  assert.equal(state.settings.theme, 'dark');
  assert.equal(root.dataset.theme, 'dark');
});

test('accent presets and custom accent apply live', () => {
  state.set('accent', 'violet');
  assert.equal(root.dataset.accent, 'violet');
  assert.equal(root.style.getPropertyValue('--accent'), '');

  state.settings.customAccent = '#12ab34';
  state.set('accent', 'custom');
  assert.equal(root.dataset.accent, 'custom');
  assert.equal(root.style.getPropertyValue('--accent'), '#12ab34');
  assert.equal(persisted().accent, 'custom');

  state.set('accent', 'teal');
  assert.equal(root.dataset.accent, 'teal');
  assert.equal(root.style.getPropertyValue('--accent'), '', 'inline custom vars cleared');
});

test('saved custom accents normalize to unique valid colors and persist', () => {
  const previous = [...state.settings.customAccents];
  state.settings.customAccents = ['#12AB34', 'bad', '#12ab34', '#654321'];
  state.saveSettings();
  assert.deepEqual(state.settings.customAccents, ['#12ab34', '#654321']);
  assert.deepEqual(persisted().customAccents, ['#12ab34', '#654321']);
  state.settings.customAccents = previous;
  state.saveSettings();
});

test('wallpaper presets, dim and visibility apply live (wpKey regression)', () => {
  state.set('showWallpaper', true);
  state.set('wallpaper', { type: 'builtin', id: 'aurora' });
  const aurora = root.style.getPropertyValue('--wallpaper-image');
  assert.match(aurora, /radial-gradient/);
  assert.equal(root.dataset.wallpaper, 'on');

  state.set('wallpaper', { type: 'builtin', id: 'dawn' });
  const dawn = root.style.getPropertyValue('--wallpaper-image');
  assert.match(dawn, /linear-gradient/);
  assert.notEqual(dawn, aurora, 'second preset change must re-apply');
  assert.deepEqual(persisted().wallpaper, { type: 'builtin', id: 'dawn' });

  state.set('wallpaperDim', 70);
  assert.equal(root.style.getPropertyValue('--wallpaper-dim'), '0.7');

  state.set('showWallpaper', false);
  assert.equal(root.dataset.wallpaper, 'off');
  state.set('showWallpaper', true);
  assert.equal(root.dataset.wallpaper, 'on');

  // Quiet solid: no image and no dark shade, so the theme shows on new tab.
  state.set('wallpaper', { type: 'builtin', id: 'none' });
  assert.equal(root.dataset.wallpaper, 'off');
  state.set('wallpaper', { type: 'builtin', id: 'twilight' });
  assert.equal(root.dataset.wallpaper, 'on');
  assert.match(root.style.getPropertyValue('--wallpaper-image'), /twilight/);
});

test('custom wallpaper upload guards: type, empty, oversize, stored cap', () => {
  assert.throws(() => validateWallpaperFile({ type: 'image/gif', size: 10 }), /JPG, PNG, or WebP/);
  assert.throws(() => validateWallpaperFile({ type: 'image/png', size: 0 }), /empty/);
  assert.throws(
    () => validateWallpaperFile({ type: 'image/png', size: 13 * 1024 * 1024 }),
    /smaller than 12 MB/,
  );
  assert.equal(validateWallpaperFile({ type: 'image/webp', size: 100 }).size, 100);
  assert.ok(MAX_WALLPAPER_STORED_BYTES <= 4 * 1024 * 1024);
  const src = readFileSync(new URL('../src/renderer/js/wallpaper.js', import.meta.url), 'utf8');
  assert.match(src, /MAX_WALLPAPER_STORED_BYTES/, 'stored blob size guard present');
  assert.match(src, /MAX_WALLPAPER_PIXELS/, 'decoded pixel guard present');
});

test('palette opens once, Ctrl+K toggles it closed, repeats are ignored', () => {
  const actions = [{ title: 'New tab', icon: 'plus', run() {} }];
  closePalette();
  openPalette({ actions });
  const first = document.getElementById('palette-overlay');
  assert.ok(first);
  openPalette({ actions }); // duplicate trigger (native + renderer)
  assert.equal(document.getElementById('palette-overlay'), first, 'not recreated');
  assert.equal(document.querySelectorAll('#palette-overlay').length, 1);

  const q = document.getElementById('palette-q');
  q.dispatchEvent(new window.KeyboardEvent('keydown',
    { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  assert.equal(paletteOpen(), false, 'Ctrl+K inside palette closes it');

  assert.equal(isPaletteShortcut({ key: 'k', ctrlKey: true }), true);
  assert.equal(isPaletteShortcut({ key: 'K', metaKey: true }), true);
  assert.equal(isPaletteShortcut({ key: 'k', ctrlKey: true, repeat: true }), false);
  assert.equal(isPaletteShortcut({ key: 'k' }), false);
  assert.equal(isPaletteShortcut({ key: 'Enter', ctrlKey: true }), false);
  assert.equal(isPaletteShortcut({ key: 'ArrowDown' }), false);
});

test('omnibox typing, Enter and arrows never reach the global handler', () => {
  const navigations = [];
  initOmnibox({ onNavigate: (target) => navigations.push(target) });
  const input = document.getElementById('omni-input');
  let globalKeys = 0;
  const spy = () => { globalKeys++; };
  document.addEventListener('keydown', spy);
  try {
    closePalette();
    input.value = 'vespera browser';
    for (const key of ['v', 'e', 'ArrowDown', 'ArrowUp']) {
      input.dispatchEvent(new window.KeyboardEvent('keydown',
        { key, bubbles: true, cancelable: true }));
    }
    assert.equal(globalKeys, 0, 'typing/arrows stay in the omnibox');
    assert.equal(paletteOpen(), false);

    input.dispatchEvent(new window.KeyboardEvent('keydown',
      { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(globalKeys, 0, 'Enter stays in the omnibox');
    assert.equal(navigations.length, 1, 'Enter still searches/navigates');
    assert.equal(paletteOpen(), false);

    // Only a fresh Ctrl+K bubbles up to the palette shortcut.
    input.dispatchEvent(new window.KeyboardEvent('keydown',
      { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
    assert.equal(globalKeys, 1);
    input.dispatchEvent(new window.KeyboardEvent('keydown',
      { key: 'k', ctrlKey: true, repeat: true, bubbles: true, cancelable: true }));
    assert.equal(globalKeys, 1, 'held Ctrl+K auto-repeat is swallowed');
  } finally {
    document.removeEventListener('keydown', spy);
  }
});

test('settings redraw guards are in place (source audit)', () => {
  const settings = readFileSync(
    new URL('../src/renderer/js/pages/settings.js', import.meta.url), 'utf8');
  assert.match(settings, /containerCleanups/, 'previous render cleanup runs on rerender');
  assert.match(settings, /refreshCustomWallpaperGrid/, 'grid-only refresh, no full rerender');
  assert.doesNotMatch(settings, /loadCustomWallpaperLibrary\(\)\.then\(\(\) => \{ if \(container\.isConnected\) ctx\.rerenderPage/);
  assert.match(settings, /dimInput\.onchange/, 'dimming persists once, previews live');
  assert.match(settings, /adjSaveTimer/, 'wallpaper editor persist is debounced');
  assert.match(settings, /if \(current === activeSection\) return;/, 'scroll-spy skips no-op writes');

  const pagesCss = readFileSync(
    new URL('../src/renderer/styles/pages.css', import.meta.url), 'utf8');
  assert.doesNotMatch(pagesCss, /animation: (seg-in|dot-pop|thumb-snap)/,
    'no state-selector entrance animations replaying per render');

  const tabSettingsCss = readFileSync(
    new URL('../src/renderer/styles/tab-settings.css', import.meta.url), 'utf8');
  assert.match(tabSettingsCss, /@media \(max-width: 820px\)[\s\S]*?settings-layout \.settings-workspace \{ grid-template-columns: minmax\(0, 1fr\); \}/,
    'the full settings page stacks its navigation and content on narrow screens');
  assert.doesNotMatch(tabSettingsCss, /@container/,
    'the full Settings page no longer retains popup-only layout rules');
  assert.doesNotMatch(tabSettingsCss, /settings-nav \{[^}]*backdrop-filter/,
    'sticky settings nav does not blur scrolling content');

  const stateSrc = readFileSync(
    new URL('../src/renderer/js/state.js', import.meta.url), 'utf8');
  assert.doesNotMatch(stateSrc, /customWallpaperId/, 'stale wallpaper cache key fields gone');
});
