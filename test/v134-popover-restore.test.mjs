import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const platform = read('src/renderer/js/platform.js');
const popover = read('src/renderer/js/popover.js');
const app = read('src/renderer/js/app.js');

test('all popovers hide guest while open (lock, shields, menu, palette)', () => {
  for (const sel of ['.popover', '.menu', 'dialog[open]', '.palette-overlay']) {
    assert.ok(platform.includes(sel), sel);
  }
  assert.match(app, /className: 'popover site-info-popover'/);
});

test('guest restores after popover close: fresh overlay state, no stale cache', () => {
  assert.match(platform, /overlayCache = null;\s*\n\s*for \(const record of guests\.values\(\)\) syncGuest\(record\);/);
  assert.match(platform, /vespera:overlay-changed', syncGuests/);
  // MutationObserver covers palette/toast/suggestions removal too.
  assert.match(platform, /overlayObserver\.observe\(document\.body/);
});

test('popover announces open and close', () => {
  const hits = popover.match(/vespera:overlay-changed/g) || [];
  assert.equal(hits.length, 2);
  assert.match(popover, /el\.remove\(\);[\s\S]{0,200}vespera:overlay-changed/);
});

test('Settings is a full internal page, not a duplicate popup', () => {
  const html = read('src/renderer/index.html');
  const chrome = read('src/renderer/styles/chrome.css');
  assert.match(app, /btn-settings'\)\.onclick = \(\) => openSettingsPage\(\)/);
  assert.match(app, /key === ',' \|\| e\.code === 'Comma'\)\) \{ e\.preventDefault\(\); openSettingsPage\(\); \}/);
  assert.match(html, /id="btn-settings"[^>]*aria-label="Settings"/);
  assert.doesNotMatch(app + chrome + html, /settings-popup|openSettingsPopup/);
});
