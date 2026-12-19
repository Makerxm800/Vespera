import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const main = read('../src/main/main.js');
const preload = read('../src/main/preload.js');

test('main derives private mode from the sender window, not renderer flags', () => {
  assert.match(main, /function senderPrivateMode\(event\)/);
  for (const channel of ['prefs:save', 'downloads:list', 'downloads:start', 'downloads:action',
    'downloads:clear', 'shields:update-filters', 'shields:clear-site-data', 'shields:pick-element',
    'permissions:list', 'permissions:reset', 'extensions:list', 'extensions:install',
    'extensions:load-unpacked', 'extensions:install-store', 'extensions:enable',
    'extensions:disable', 'extensions:remove']) {
    const at = main.indexOf(`'${channel}'`);
    assert.ok(at >= 0, channel);
    assert.match(main.slice(at, at + 400), /senderPrivateMode\(e\)/, `${channel} checks sender`);
  }
  assert.doesNotMatch(main, /downloads:(list|start)', \(_e, [^)]*privateMode/);
  assert.doesNotMatch(preload, /invoke\('downloads:[^']+',[^)]*isPrivate/);
});

test('private UI uses a separate incognito-ui partition and permissions stay in memory', () => {
  assert.match(main, /partition: privateMode \? 'incognito-ui' : 'persist:vespera-ui'/);
  assert.match(main, /params\.partition = privateMode \? 'incognito' : 'persist:vespera'/);
  assert.match(main, /let incognitoPermissions = \{\}/);
  assert.match(main, /installPermissions\(ses, privateMode\)/);
  assert.match(main, /if \(!privateMode\) persistPermissions\(\)/);
  assert.match(main, /for \(const partition of \['incognito', 'incognito-ui'\]\)/);
});

test('shield stats target only the owning window', () => {
  assert.match(main, /function sendShieldStat\(event\)/);
  assert.match(main, /guest\.hostWebContents \|\| guest/);
  assert.doesNotMatch(main, /for \(const win of BrowserWindow\.getAllWindows\(\)\) \{\s*for \(const event of events\)/);
  assert.equal(main.match(/\.webContents\.send\('shield:stat'/g).length, 1, 'only sendShieldStat sends shield:stat');
});

test('private settings seed read-only from normal prefs; account sign-in is paused in Electron private', async () => {
  assert.match(main, /ipcMain\.on\('prefs:seed'/);
  assert.match(main, /senderPrivateMode\(e\) === true \? JSON\.parse\(JSON\.stringify\(prefs/);
  assert.match(preload, /sendSync\('prefs:seed'\)/);

  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:4600/index.html?private=1' });
  const { window } = dom;
  window.vespera = {
    window: { isPrivate: true },
    prefs: { seed: { theme: 'light', accent: 'violet', shields: { enabled: false } }, save: () => { throw new Error('private must not save prefs'); } },
  };
  window.localStorage.setItem('vespera.settings', JSON.stringify({ theme: 'dark', accent: 'gold' }));
  window.localStorage.setItem('vespera.token', 'normal-token');
  for (const [key, value] of Object.entries({
    window, document: window.document, location: window.location,
    navigator: window.navigator, localStorage: window.localStorage,
    matchMedia: window.matchMedia?.bind(window) || (() => ({ matches: false })),
  })) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

  const { state } = await import('../src/renderer/js/state.js');
  assert.equal(state.private, true);
  assert.equal(state.settings.theme, 'light', 'seeded from normal prefs, not private UI storage');
  assert.equal(state.settings.accent, 'violet');
  assert.equal(state.settings.shields.enabled, false);
  assert.equal(state.user, null);
  const refused = await state.setUser({ displayName: 'Nope', email: 'n@example.com' });
  assert.equal(refused.ok, false);
  assert.equal(state.user, null);

  const { renderAccount } = await import('../src/renderer/js/pages/account.js');
  const container = window.document.createElement('div');
  renderAccount(container, { navigate: () => {} });
  assert.match(container.textContent, /Account sign-in is paused/);
  assert.equal(container.querySelector('#a-email'), null, 'no sign-in form in Electron private');
  dom.window.close();
});
