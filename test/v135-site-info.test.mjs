import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const app = read('src/renderer/js/app.js');
const fn = app.slice(app.indexOf('function showSiteInfoMenu'), app.indexOf('function showRecentDownloadsMenu'));

test('lock panel: vespera:// internal pages are Vespera page, secure/local', () => {
  assert.match(fn, /internal = internal \|\| url\.protocol === 'vespera:'/);
  assert.match(fn, /url\.origin === 'null' \? '' : url\.origin/);
  assert.match(fn, /internal \? 'Vespera page'/);
  assert.match(fn, /'Secure · local to this device'/);
  // Root cause guard: 'not secure' only for real web origins.
  assert.match(fn, /origin \? 'Connection is not secure'/);
});

test('lock panel: internal body has no fingerprint/cookies rows or Shields button', () => {
  const internalBody = fn.slice(fn.indexOf('const body = internal'), fn.indexOf(': `', fn.indexOf('const body = internal')));
  assert.doesNotMatch(internalBody, /Fingerprint spoofing|Cookies|data-site-action="shields"/);
  assert.match(internalBody, /runs locally on this device/);
  // Web pages keep the rows.
  assert.match(fn, /Fingerprint spoofing/);
  assert.match(fn, /Cookies &amp; site data/);
});
