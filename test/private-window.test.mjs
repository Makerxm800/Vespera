import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { isPrivateSession, openPrivateWindow } from '../src/renderer/js/private-window.js';

test('private windows are native only', () => {
  const dom = new JSDOM('<!doctype html>', { url: 'https://vespera.local/' });
  Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true, writable: true });
  assert.equal(isPrivateSession(), false);
  assert.equal(openPrivateWindow(), false, 'no web preview fallback outside the app');
  let opened = 0;
  dom.window.vespera = { window: { isPrivate: true, incognito: () => { opened++; } } };
  assert.equal(isPrivateSession(), true);
  assert.equal(openPrivateWindow(), true);
  assert.equal(opened, 1);
  dom.window.close();
});
