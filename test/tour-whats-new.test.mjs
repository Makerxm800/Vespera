import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://vespera.local/' });
const { window } = dom;
for (const [key, value] of Object.entries({
  window, document: window.document, location: window.location,
  navigator: window.navigator, localStorage: window.localStorage,
  matchMedia: window.matchMedia?.bind(window) || (() => ({ matches: false })),
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { maybeShowTour } = await import('../src/renderer/js/tour.js');
const { maybeShowWhatsNew, compareVersions, shouldShowWhatsNew } = await import('../src/renderer/js/whats-new.js');
const { renderWelcome } = await import('../src/renderer/js/pages/welcome.js');

test('tour marks seen on dismiss, not before, and includes the extensions intro step', async () => {
  window.localStorage.clear();
  maybeShowTour({ delay: 5 });
  assert.equal(window.localStorage.getItem('vespera.tourSeen'), null, 'not marked before showing');
  await sleep(30);
  const dialog = window.document.querySelector('dialog.vespera-tour');
  assert.ok(dialog, 'tour shown');
  assert.equal(window.localStorage.getItem('vespera.tourSeen'), null, 'not marked while open');
  let sawExtensions = false;
  for (let i = 0; i < 8 && window.document.querySelector('dialog.vespera-tour'); i++) {
    if (dialog.textContent.includes('Extensions, when you want them')) sawExtensions = true;
    const next = dialog.querySelector('[data-tour="next"]');
    if (!next) break;
    next.click();
  }
  assert.equal(sawExtensions, true, 'extensions intro step is in the tour');
  dialog.querySelector('[data-tour="done"]').click();
  assert.equal(window.localStorage.getItem('vespera.tourSeen'), '1', 'marked once dismissed');
  maybeShowTour({ delay: 5 });
  await sleep(30);
  assert.equal(window.document.querySelector('dialog.vespera-tour'), null, 'dismissible once: never auto-shows again');
});

test("what's new only triggers on a version increase and marks seen on dismiss", async () => {
  assert.ok(compareVersions('1.0.0', '0.2.13') > 0);
  assert.ok(compareVersions('0.2.13', '1.0.0') < 0);
  assert.equal(shouldShowWhatsNew('1.0.0', '1.0.0'), false);
  assert.equal(shouldShowWhatsNew('2.0.0', '1.0.0'), false, 'downgrade does not trigger');
  assert.equal(shouldShowWhatsNew('0.2.13', '1.0.0'), true);

  window.localStorage.clear();
  maybeShowWhatsNew('1.0.0', { delay: 5 }); // first install: baseline only
  await sleep(30);
  assert.equal(window.document.querySelector('dialog.whats-new'), null);
  assert.equal(window.localStorage.getItem('vespera.whatsNewSeen'), '1.0.0');

  maybeShowWhatsNew('0.9.0', { delay: 5 }); // downgrade: no show, marker kept
  await sleep(30);
  assert.equal(window.document.querySelector('dialog.whats-new'), null);
  assert.equal(window.localStorage.getItem('vespera.whatsNewSeen'), '1.0.0');

  window.localStorage.setItem('vespera.whatsNewSeen', '0.2.13');
  window.localStorage.removeItem('vespera.tourSeen');
  maybeShowWhatsNew('1.0.0', { delay: 5 });
  assert.equal(window.localStorage.getItem('vespera.whatsNewSeen'), '0.2.13', 'not marked before showing');
  await sleep(30);
  const dialog = window.document.querySelector('dialog.whats-new');
  assert.ok(dialog, 'shown on increase');
  assert.equal(window.localStorage.getItem('vespera.whatsNewSeen'), '0.2.13', 'not marked while open');
  dialog.querySelector('[data-wn="close"]').click();
  assert.equal(window.localStorage.getItem('vespera.whatsNewSeen'), '1.0.0', 'marked on dismiss');
  assert.equal(window.localStorage.getItem('vespera.tourSeen'), '1', 'update slideshow suppresses tour on dismiss');
});

test("what's new never triggers or records from a private window", async () => {
  window.localStorage.clear();
  window.localStorage.setItem('vespera.whatsNewSeen', '0.2.13');
  window.vespera = { window: { isPrivate: true } };
  try {
    maybeShowWhatsNew('1.0.0', { delay: 5 });
    await sleep(30);
    assert.equal(window.document.querySelector('dialog.whats-new'), null);
    assert.equal(window.localStorage.getItem('vespera.whatsNewSeen'), '0.2.13', 'private does not consume the notice');
  } finally {
    window.vespera = undefined;
  }
});

test('welcome says Tauri (not Chromium/Electron) and has a version / check-for-updates footer', async () => {
  const container = window.document.createElement('div');
  window.document.body.appendChild(container);
  let navigated = '';
  window.vespera = { app: {
    version: async () => '1.1.0',
    checkUpdate: async () => ({ ok: true, current: '1.1.0', latest: '1.1.0', updateAvailable: false }),
  } };
  try {
    renderWelcome(container, { navigate: (url) => { navigated = url; }, version: () => '1.1.0' });
    assert.doesNotMatch(container.textContent, /built on Chromium|Electron/);
    assert.match(container.textContent, /Tauri|system(?:’s|')? web (?:engine|view)|native webview/i);
    assert.doesNotMatch(container.textContent, /system’s web engine/);
    assert.match(container.querySelector('#w-version').textContent, /1\.1\.0/);
    container.querySelector('#w-check-update').click();
    await sleep(10);
    assert.match(container.querySelector('#w-update-status').textContent, /up to date/i);
    assert.equal(navigated, '');
  } finally {
    window.vespera = undefined;
    container.remove();
  }
});
