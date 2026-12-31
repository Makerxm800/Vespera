import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const guestRs = read('src-tauri/src/guest.rs');
const platform = read('src/renderer/js/platform.js');
const chrome = read('src/renderer/styles/chrome.css');
const bridge = read('src/renderer/js/tauri-bridge.js');

test('guest reports HTML5 fullscreenchange via vespera-fullscreen scheme', () => {
  assert.match(guestRs, /FULLSCREEN_SCRIPT/);
  assert.match(guestRs, /fullscreenchange/);
  assert.match(guestRs, /webkitfullscreenchange/);
  assert.match(guestRs, /vespera-fullscreen:\/\/state\//);
  assert.match(guestRs, /initialization_script\(FULLSCREEN_SCRIPT\)/);
});

test('rust puts host window in native fullscreen and restores on exit', () => {
  assert.match(guestRs, /url\.scheme\(\) == "vespera-fullscreen"/);
  assert.match(guestRs, /win\.set_fullscreen\(true\)/);
  assert.match(guestRs, /win\.set_fullscreen\(false\)/);
  // F11 already-fullscreen window must stay fullscreen after video exit.
  assert.match(guestRs, /FULLSCREEN_WAS/);
  assert.match(guestRs, /emit\("guest:fullscreen"/);
  assert.match(guestRs, /emit\("browser:fullscreen"/);
  // Intercepted: never actually navigates to the custom scheme.
  const at = guestRs.indexOf('url.scheme() == "vespera-fullscreen"');
  assert.match(guestRs.slice(at, at + 2200), /return false;/);
});

test('renderer hides chrome and expands guest to whole window', () => {
  assert.match(platform, /guest:fullscreen/);
  assert.match(platform, /applyFullscreen\(recordFor\(payload\), Boolean\(payload\?\.active\)\)/); assert.match(platform, /fullscreenState\(record\.id\)/);
  assert.match(platform, /classList\.toggle\('guest-fullscreen'/);
  assert.match(platform, /if \(record\.fullscreen\) \{\s*return \{ x: 0, y: 0, width: Math\.max\(1, innerWidth\), height: Math\.max\(1, innerHeight\) \};/);
  assert.match(chrome, /body\.guest-fullscreen \.titlebar/);
  assert.match(chrome, /body\.guest-fullscreen #toolbar/);
  assert.match(chrome, /body\.guest-fullscreen #sidebar/);
});

test('guest:fullscreen passes the bridge event allowlist', () => {
  // guest:* events are allowed by pattern in tauri-bridge.js.
  assert.match(bridge, /guest:\[a-z\]/);
});
