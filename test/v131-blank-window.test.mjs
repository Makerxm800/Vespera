import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

// The v1.2.0/v1.3.0 blank window: app.js imported './api.jsx'. The local Rust
// server and check-ui.mjs special-cased .jsx as text/javascript, so every
// test passed — but the packaged app loads the bundled frontend through the
// Tauri asset protocol, which serves .jsx with a non-JS MIME type. Chromium
// (WebView2) blocks module scripts without a JavaScript MIME type, so the
// entire module graph died and only the static HTML shell rendered: empty
// vertical sidebar, stale "Your tabs 1", blank content, maximize present.
test('every renderer module import resolves to a JavaScript-MIME file', () => {
  const files = walk(path.join(root, 'src')).filter((f) => /\.(js|mjs|html)$/.test(f));
  assert.ok(files.length > 20, 'renderer sources found');
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|src=)["'](\.[^"']+)["']/g)) {
      const spec = m[1];
      if (!/\.[a-z]+$/i.test(spec)) continue;
      assert.match(spec, /\.(js|mjs)$/,
        `${path.relative(root, file)} imports ${spec} — bundled asset protocol would serve it with a non-JS MIME type and the whole UI module graph would be blocked (blank window)`);
      assert.ok(fs.existsSync(path.resolve(path.dirname(file), spec)),
        `${path.relative(root, file)} import ${spec} resolves to a real file`);
    }
  }
  assert.ok(!fs.existsSync(path.join(root, 'src/renderer/js/api.jsx')), 'api.jsx renamed away');
  assert.ok(fs.existsSync(path.join(root, 'src/renderer/js/api.js')), 'api.js exists');
});

test('boot watchdog: failed module graph shows reload prompt, not blank shell', () => {
  assert.match(read('src/renderer/js/tauri-bridge.js'), /__vesperaBooted/);
  assert.match(read('src/renderer/js/tauri-bridge.js'), /boot-failed/);
  assert.match(read('src/renderer/js/app.js'), /window\.__vesperaBooted = true/);
  // Watchdog must live in the classic script loaded before the module.
  const html = read('src/renderer/index.html');
  assert.ok(html.indexOf('tauri-bridge.js') < html.indexOf('type="module"'), 'bridge loads before module');
});
