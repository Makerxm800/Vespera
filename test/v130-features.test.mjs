import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

test('1.3.1 version agrees everywhere', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.3.1');
  assert.match(read('src-tauri/Cargo.toml'), /^version = "1\.3\.1"$/m);
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, '1.3.1');
  assert.match(read('CHANGELOG.md'), /^## 1\.3\.1 /m);
});
test('all builds shrink: opt-z, strip non-Windows, lean AppImage', () => {
  assert.match(read('src-tauri/Cargo.toml'), /opt-level = "z"/);
  assert.doesNotMatch(read('src-tauri/Cargo.toml'), /^strip = true/m);
  const wf = read('.github/workflows/release.yml');
  assert.equal((wf.match(/strip=symbols/g) || []).length, 2, 'mac universal (both DMGs) and linux strip symbols');
  assert.match(wf, /RUSTFLAGS: \$\{\{ matrix\.rustflags \}\}/);
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).bundle.linux.appimage.bundleMediaFramework, false);
});
test('helium-style features are wired in menu, palette and shortcuts', () => {
  const app = read('src/renderer/js/app.js');
  for (const fn of ['toggleSplitView', 'pagePictureInPicture', 'translatePage', 'savePageScreenshot', 'toggleDarkPages']) assert.match(app, new RegExp(fn));
  for (const act of ['split-view', 'pip', 'translate', 'screenshot']) assert.match(app, new RegExp("case '" + act + "'"));
  assert.match(app, /requestPictureInPicture/);
  assert.match(app, /translate\.google\.com\/translate/);
  assert.match(read('src/renderer/js/tabs.js'), /toggleSplit\(\)/);
  assert.match(read('src/renderer/styles/chrome.css'), /\.web-frame\.split-right/);
  assert.match(read('src/renderer/js/pages/settings.js'), /extensions\.darkPages/);
  assert.match(read('src/renderer/js/pages/settings.js'), /translateLanguage/);
});
test('blank-window hardening: render isolation, wake on activate, startup watchdog', () => {
  const tabs = read('src/renderer/js/tabs.js');
  assert.match(tabs, /tab strip render failed/);
  assert.match(tabs, /tab\.sleeping \|\| !tab\.view/);
  assert.match(read('src/renderer/js/app.js'), /Startup watchdog/);
});
