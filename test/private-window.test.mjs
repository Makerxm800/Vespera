import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { isPreviewPrivate, privatePreviewUrl, openPrivateWindow } from '../src/renderer/js/private-window.js';

test('private preview URL drops the current route, fragments and existing query data', () => {
  assert.equal(
    privatePreviewUrl('https://preview.example/app?token=secret#vespera://history'),
    'https://preview.example/app?private=1',
  );
  assert.equal(isPreviewPrivate('https://preview.example/app?private=1'), true);
  assert.equal(isPreviewPrivate('https://preview.example/app?private=0'), false);
});

test('private-window launcher uses the native window or opens a temporary preview session', () => {
  const dom = new JSDOM('<!doctype html>', { url: 'https://preview.example/app?private=1' });
  const { window } = dom;
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true, writable: true });
  let nativeOpened = 0;
  window.vespera = { window: { incognito: () => { nativeOpened++; } } };
  assert.equal(openPrivateWindow(), true);
  assert.equal(nativeOpened, 1);

  let openedUrl = '', popupArgs;
  const child = { opener: window, location: { replace: (url) => { openedUrl = url; } } };
  window.vespera = undefined;
  window.open = (...args) => { popupArgs = args; return child; };
  assert.equal(openPrivateWindow(), true);
  assert.deepEqual(popupArgs, ['about:blank', '_blank']);
  assert.equal(child.opener, null);
  assert.equal(openedUrl, 'https://preview.example/app?private=1');
  window.open = () => null;
  assert.equal(openPrivateWindow(), false, 'reports when the browser blocks a popup');
  dom.window.close();
});

test('temporary preview sessions do not read or write persistent profile data', async () => {
  const dom = new JSDOM('<!doctype html>', { url: 'https://preview.example/?private=1' });
  const { window } = dom;
  const entries = {
    'vespera.settings': JSON.stringify({ theme: 'light', accent: 'violet' }),
    'vespera.bookmarks': JSON.stringify({ items: [{ id: 'saved', url: 'https://saved.example' }] }),
    'vespera.history': JSON.stringify({ items: [{ url: 'https://saved.example', visitedAt: 1 }] }),
    'vespera.stats': JSON.stringify({ trackers: 3, ads: 4, linksCleaned: 5, httpsUpgrades: 6, bySite: {} }),
    'vespera.token': 'existing-profile-token',
    'vespera.user': JSON.stringify({ displayName: 'Saved user' }),
    'vespera.session': JSON.stringify({ tabs: [{ url: 'https://saved.example' }] }),
    'vespera.downloads': JSON.stringify([{ url: 'https://saved.example/file.zip' }]),
  };
  for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value);

  Object.defineProperty(globalThis, 'window', { value: window, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: window.document, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'location', { value: window.location, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'matchMedia', { value: window.matchMedia?.bind(window) || (() => ({ matches: false })), configurable: true, writable: true });

  const [{ state }, api] = await Promise.all([
    import('../src/renderer/js/state.js'),
    import('../src/renderer/js/api.jsx'),
  ]);
  assert.equal(state.private, true);
  assert.equal(state.settings.theme, 'dark', 'private session starts from defaults, not saved settings');
  assert.deepEqual(state.bookmarks, []);
  assert.deepEqual(state.history, []);
  assert.equal(state.user, null);
  assert.equal(api.getToken(), '');
  assert.equal(api.getCachedUser(), null);

  state.set('theme', 'light');
  state.addBookmark({ title: 'Temporary', url: 'https://temporary.example' });
  state.addHistory({ title: 'Temporary', url: 'https://temporary.example' });
  state.clearHistory();
  state.recordBlock('tracker', 'tracker.example');
  state.saveSettings();
  api.setSession('temporary-token', { displayName: 'Temporary user' });

  for (const [key, value] of Object.entries(entries)) {
    assert.equal(window.localStorage.getItem(key), value, `${key} remains unchanged`);
  }
  dom.window.close();
});
