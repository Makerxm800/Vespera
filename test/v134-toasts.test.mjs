import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

// Minimal DOM stub good enough for toasts.js (icons.js is pure string gen).
function installDom() {
  const host = {
    children: [],
    appendChild(el) { el.parent = this; this.children.push(el); },
    get firstElementChild() { return this.children[0] || null; },
  };
  globalThis.document = {
    getElementById: (id) => (id === 'toasts' ? host : null),
    createElement: () => {
      const el = {
        className: '', dataset: {}, parent: null, _html: '',
        classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } },
        get isConnected() { return Boolean(this.parent); },
        set innerHTML(v) { this._html = v; },
        get innerHTML() { return this._html; },
        querySelector(sel) {
          if (sel !== '.toast-action' || !this._html.includes('toast-action')) return null;
          if (!this._btn) this._btn = { onclick: null };
          return this._btn;
        },
        remove() {
          if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
          this.parent = null;
        },
      };
      return el;
    },
  };
  return host;
}

test('bookmark toggle toasts dedupe to one, latest wins, Undo fires', async () => {
  const host = installDom();
  const { toast } = await import('../src/renderer/js/toasts.js?dedupe');
  let undone = 0;
  for (let i = 0; i < 4; i++) {
    toast(i % 2 ? 'Bookmark removed' : 'Page saved to bookmarks',
      { kind: 'ok', key: 'bookmark', actionLabel: 'Undo', onAction: () => { undone += 1; } });
  }
  assert.equal(host.children.length, 1, 'four toggles -> one toast, not a stack');
  assert.match(host.children[0].innerHTML, /Bookmark removed/, 'latest state wins');
  host.children[0].querySelector('.toast-action').onclick();
  assert.equal(undone, 1, 'Undo action runs');
});

test('same message dedupes without key; stack capped at 3', async () => {
  const host = installDom();
  const { toast, MAX_TOASTS } = await import('../src/renderer/js/toasts.js?cap');
  toast('Saved', 'ok'); toast('Saved', 'ok');
  assert.equal(host.children.length, 1);
  for (let i = 0; i < 6; i++) toast('Notice ' + i, 'info');
  assert.equal(host.children.length, MAX_TOASTS);
  assert.equal(MAX_TOASTS, 3);
});

test('guest inset capped and bookmark wiring uses key+Undo', () => {
  const platform = read('src/renderer/js/platform.js');
  assert.match(platform, /Math\.min\(insetBottom, Math\.floor\(innerHeight \/ 3\)\)/);
  assert.match(platform, /\.toast:not\(\.out\)/);
  const app = read('src/renderer/js/app.js');
  assert.match(app, /key: 'bookmark', actionLabel: 'Undo'/);
  assert.doesNotMatch(app, /toast\('Bookmark removed', 'ok'\)/);
  assert.doesNotMatch(app, /toast\('Page saved to bookmarks', 'ok'\)/);
});

test('window controls instant + resize sync coalesced with settle', () => {
  const app = read('src/renderer/js/app.js');
  assert.match(app, /addEventListener\('pointerdown'/);
  assert.match(app, /maximizedNow = !maximizedNow; paintMaximize\(maximizedNow\)/);
  const platform = read('src/renderer/js/platform.js');
  assert.match(platform, /overlayCacheFrame/);
  assert.match(platform, /resizeSettleTimer = setTimeout\(syncGuests, 120\)/);
  assert.match(read('src/renderer/styles/chrome.css'), /\.wc-pressed/);
});
