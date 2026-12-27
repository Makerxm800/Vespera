import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('icons are decorative, distinct, and match their actions', () => {
  const icons = read('src/renderer/js/icons.js');
  assert.match(icons, /aria-hidden="true" focusable="false"/);
  const pathOf = (name) => icons.match(new RegExp(`\\b${name}: S\\('([^']+)'\\)`))?.[1];
  assert.ok(pathOf('star'), 'star icon exists');
  assert.notEqual(pathOf('star'), pathOf('sparkle'), 'star is not a copy of sparkle');
  assert.ok(pathOf('reader'), 'reader icon exists');
  assert.ok(pathOf('logs'), 'logs icon exists');

  const settings = read('src/renderer/js/pages/settings.js');
  assert.match(settings, /icon\('puzzle'\)\} Extensions/);
  const extensions = read('src/renderer/js/pages/extensions.js');
  assert.match(extensions, /icon\('reader'\)\} Open Reader View/);
  assert.doesNotMatch(extensions, /extension-banner-icon">\$\{icon\('split'\)\}/);
  const app = read('src/renderer/js/app.js');
  assert.match(app, /item\('logs', 'logs', 'View logs'\)/);
  assert.match(app, /item\('updates', 'sparkle', 'What’s new'\)/);
  const library = read('src/renderer/js/pages/library.js');
  assert.match(library, /empty">\$\{icon\('history'\)\}/);
});

test('interaction motion is calm: buttons lift, menu rows and icons do not double-transform', () => {
  const css = read('src/renderer/styles/interactions.css');
  assert.match(css, /:where\(\.btn, \.icon-btn\):not\(:disabled\):hover \{\s*transform: translateY\(-1px\);/);
  assert.match(css, /\[role="menuitem"\], \.menu-item\):hover,[\s\S]*?transform: none;/);
  assert.doesNotMatch(css, /:hover svg \{\s*transform:/, 'icons get no second hover transform');
  assert.match(css, /html\[data-effects="lite"\][\s\S]*?transform: none;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  const chrome = read('src/renderer/styles/chrome.css');
  assert.match(chrome, /html\[data-effects="lite"\] canvas \{ display: none !important; \}/, 'lite effects hide decorative canvas elements');
});

test('first-run tour motion respects reduced motion and lite effects', () => {
  const chrome = read('src/renderer/styles/chrome.css');
  assert.match(chrome, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*?dialog\.vespera-tour\[open\]/);
  assert.match(chrome, /html\[data-effects="lite"\] dialog\.vespera-tour\[open\] \{ animation: none; \}/);
});

test('tab preview uses a readable aspect ratio and explains native snapshot limits', () => {
  const hover = read('src/renderer/js/tab-hover.js');
  const css = read('src/renderer/styles/tab-settings.css');
  assert.match(hover, /sitePreviewPlaceholder/);
  assert.match(hover, /Live snapshots are not available for native website tabs/);
  assert.match(css, /\.tab-hovercard\.has-preview \{ width: min\(360px, calc\(100vw - 20px\)\); \}/);
  assert.match(css, /\.tab-hovercard-preview > img \{ object-fit: contain; object-position: center; \}/);
});
