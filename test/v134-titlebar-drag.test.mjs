import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(p)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('titlebar drag spacer has full height',()=>{
 assert.match(read('src/renderer/styles/workspace-refresh.css'),/\.titlebar-spacer \{[^}]*align-self: stretch; height: 100%;/);
 assert.match(read('src/renderer/index.html'),/class="titlebar-spacer" data-tauri-drag-region/);
});
test('empty titlebar drags, dblclick maximizes, tabs/buttons excluded',()=>{
 const app=read('src/renderer/js/app.js');
 assert.match(app,/isDragArea/); assert.match(app,/startDragging/); assert.match(app,/e\.detail === 2/);
 assert.match(read('src/renderer/js/tauri-bridge.js'),/window_start_dragging/);
 assert.match(read('src-tauri/src/window.rs'),/window\.start_dragging\(\)/);
 assert.match(read('src-tauri/src/lib.rs'),/window_start_dragging,/);
});
test('hovercard insets guest, never blanks; native preview fallback site card',()=>{
 const p=read('src/renderer/js/platform.js');
 assert.doesNotMatch(p,/BLOCKING_OVERLAYS = \[[^\]]*tab-hovercard/);
 assert.match(p,/INSET_OVERLAYS/); assert.match(p,/overlayRects/);
 const h=read('src/renderer/js/tab-hover.js');
 assert.doesNotMatch(h,/Preview not available/);
 assert.match(h,/capturePreview/); assert.match(p,/guest\.capture/);
});
test('context menu/popovers inset guest, only modals block',()=>{
 const p=read('src/renderer/js/platform.js');
 assert.doesNotMatch(p,/BLOCKING_OVERLAYS = \[[^\]]*\.menu/);
 assert.match(p,/INSET_OVERLAYS = '[^']*\.menu/);
 assert.match(p,/Deterministic inset/);
});
test('modern pill toasts with progress bar',()=>{
 const css=read('src/renderer/styles/chrome.css'), js=read('src/renderer/js/toasts.js');
 assert.match(css,/\.toast \{[^}]*border-radius: 999px/);
 assert.match(css,/\.toast-progress \{[^}]*animation: toast-progress var\(--toast-ms/);
 assert.match(css,/color-mix\(in srgb, var\(--surface\)/);
 assert.match(js,/toast-icon/); assert.match(js,/--toast-ms/);
});
test('hover preview clamped in window',()=>{
 const h=read('src/renderer/js/tab-hover.js'), css=read('src/renderer/styles/tab-settings.css');
 assert.match(h,/viewportWidth - 20/); assert.match(h,/requestAnimationFrame\(reposition\)/);
 assert.match(css,/\.tab-hovercard \{ width: 272px; max-width: calc\(100vw - 20px\)/);
});
