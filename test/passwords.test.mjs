/**
 * Password manager (renderer side): a saved login is only ever offered on
 * its exact origin — never a subdomain, never http-for-https, never a
 * lookalike host — even if the native list() returns other origins' rows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://vespera.local/' });
const { window } = dom;
for (const [name, value] of Object.entries({
  window, document: window.document, location: window.location,
  navigator: window.navigator, localStorage: window.localStorage,
  matchMedia: window.matchMedia?.bind(window) || (() => ({ matches: false })),
})) {
  try { globalThis[name] = value; } catch {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}

let listed = [];
window.vespera = {
  passwords: {
    list: async () => listed,
    save: async () => ({ ok: true }),
    isNever: async () => false,
    get: async () => ({ username: 'me@example.com', password: 'secret' }),
    reveal: async () => 'secret',
  },
};

const { initPasswords, maybeOfferAutofill, normalizePasswordList } =
  await import('../src/renderer/js/passwords.js');
initPasswords({ fill: async () => true });

const entry = (origin) => ({ id: origin, origin, username: 'me@example.com' });

test('normalizePasswordList accepts array and object shapes, drops junk', () => {
  assert.equal(normalizePasswordList([entry('https://a.example'), null, {}]).entries.length, 1);
  assert.equal(normalizePasswordList({ entries: [entry('https://a.example')] }).entries[0].origin, 'https://a.example');
  assert.deepEqual(normalizePasswordList(null), { entries: [], never: [] });
});

test('autofill is offered on the exact origin', async () => {
  listed = [entry('https://accounts.example.com')];
  await maybeOfferAutofill({ id: 1, url: 'https://accounts.example.com/login' });
  assert.ok(window.document.querySelector('.password-offer'), 'offer shown for exact origin');
  window.document.querySelector('.password-offer')?.remove();
});

test('autofill is never offered for a different origin', async () => {
  for (const [saved, page] of [
    ['https://accounts.example.com', 'https://sub.accounts.example.com/login'],
    ['https://accounts.example.com', 'http://accounts.example.com/login'],
    ['https://accounts.example.com', 'https://accounts.example.com.evil.test/login'],
    ['https://accounts.example.com:8443', 'https://accounts.example.com/login'],
    ['https://other.example', 'https://accounts.example.com/login'],
  ]) {
    listed = [entry(saved)];
    await maybeOfferAutofill({ id: 2, url: page });
    assert.equal(window.document.querySelector('.password-offer'), null,
      `saved ${saved} must not be offered on ${page}`);
  }
});
