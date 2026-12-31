import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const platform = read('src/renderer/js/platform.js');
const popover = read('src/renderer/js/popover.js');
const app = read('src/renderer/js/app.js');

test('all popovers hide guest while open (lock, shields, menu, palette)', () => {
  for (const sel of ['.popover', '.menu', 'dialog[open]', '.palette-overlay', '.settings-popup']) {
    assert.ok(platform.includes(sel), sel);
  }
  assert.match(app, /className: 'popover site-info-popover'/);
});

test('guest restores after popover close: fresh overlay state, no stale cache', () => {
  assert.match(platform, /overlayCache = null;\s*\n\s*for \(const record of guests\.values\(\)\) syncGuest\(record\);/);
  assert.match(platform, /vespera:overlay-changed', \(\) => syncGuests\(true\)/);
  // MutationObserver covers palette/toast/suggestions removal too.
  assert.match(platform, /overlayObserver\.observe\(document\.body/);
});

test('popover announces open and close', () => {
  const hits = popover.match(/vespera:overlay-changed/g) || [];
  assert.equal(hits.length, 3); // open + re-place + close
  assert.match(popover, /el\.remove\(\);[\s\S]{0,200}vespera:overlay-changed/);
});

test('settings popup bounds fit viewport, not clipped at top', () => {
  const chrome = read('src/renderer/styles/chrome.css');
  assert.match(chrome, /dialog\.settings-popup \{[^}]*position: fixed; inset: auto; left: 50%; top: 50%;/);
  assert.match(chrome, /max-height: calc\(100vh - 32px\); max-height: calc\(100dvh - 32px\)/);
  assert.match(app, /vespera:overlay-changed/);
});
