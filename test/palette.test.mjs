/**
 * Command palette behavior: combobox semantics, selection reset/clamp,
 * arrow-key wrap, scroll-into-view. Boots palette.js alone in jsdom
 * (its state/icons imports are side-effect-light with DOM globals set).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><button id="before">before</button></body>',
  { url: 'https://vespera.local/' });
const { window } = dom;
const { document } = window;

const scrollCalls = [];
window.Element.prototype.scrollIntoView = function scrollIntoView(opts) {
  scrollCalls.push({ id: this.id, opts });
};

for (const [name, value] of Object.entries({
  window, document, location: window.location, navigator: window.navigator,
  localStorage: window.localStorage,
})) {
  try { globalThis[name] = value; } catch {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}

const { openPalette, closePalette, paletteOpen } =
  await import('../src/renderer/js/palette.js');

const actions = [
  { title: 'New tab', icon: 'plus', run() {} },
  { title: 'New private window', icon: 'moon', run() {} },
  { title: 'History', icon: 'history', run() {} },
  { title: 'Downloads', icon: 'download', run() {} },
];

function open() {
  closePalette();
  scrollCalls.length = 0;
  openPalette({ actions });
  return {
    q: document.getElementById('palette-q'),
    list: document.getElementById('palette-list'),
    items: () => [...document.querySelectorAll('.palette-item')],
  };
}
function key(q, k) {
  q.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
}
function type(q, value) {
  q.value = value;
  q.dispatchEvent(new window.Event('input', { bubbles: true }));
}

test('combobox semantics: role, expanded, controls, activedescendant', () => {
  const { q, list, items } = open();
  assert.equal(q.getAttribute('role'), 'combobox');
  assert.equal(q.getAttribute('aria-expanded'), 'true');
  assert.equal(q.getAttribute('aria-controls'), 'palette-list');
  assert.equal(q.getAttribute('aria-autocomplete'), 'list');
  assert.equal(list.getAttribute('role'), 'listbox');
  assert.equal(items().length, 4);
  assert.equal(items()[0].id, 'palette-option-0');
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-0');
  assert.equal(items()[0].getAttribute('aria-selected'), 'true');
  assert.equal(items()[1].getAttribute('aria-selected'), 'false');
  assert.equal(document.activeElement, q, 'focus stays in the input');
  closePalette();
});

test('arrow keys move, wrap at both ends, and sync aria + scroll', () => {
  const { q, items } = open();
  key(q, 'ArrowUp'); // wraps from first to last
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-3');
  assert.equal(items()[3].getAttribute('aria-selected'), 'true');
  assert.equal(items()[0].getAttribute('aria-selected'), 'false');
  assert.ok(items()[3].classList.contains('selected'));
  assert.deepEqual(scrollCalls.at(-1), { id: 'palette-option-3', opts: { block: 'nearest' } });

  key(q, 'ArrowDown'); // wraps from last back to first
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-0');
  key(q, 'ArrowDown');
  key(q, 'ArrowDown');
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-2');
  assert.deepEqual(scrollCalls.at(-1), { id: 'palette-option-2', opts: { block: 'nearest' } });
  closePalette();
});

test('query change resets selection to first match and clamps', () => {
  const { q, items } = open();
  key(q, 'ArrowDown');
  key(q, 'ArrowDown');
  key(q, 'ArrowDown');
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-3');

  type(q, 'new'); // 2 actions + web search = 3 results
  assert.equal(items().length, 3);
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-0');
  assert.equal(items()[0].getAttribute('aria-selected'), 'true');

  type(q, 'history'); // 1 action + web search
  assert.equal(items().length, 2);
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-0');

  type(q, 'zzzz-no-match'); // only the web-search row remains
  assert.equal(items().length, 1);
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-0');
  key(q, 'ArrowDown'); // single item: wrap is a no-op, stays valid
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-0');
  closePalette();
});

test('mouse hover syncs selection; Enter runs the active item', () => {
  let ran = null;
  const acts = actions.map((a) => ({ ...a, run: () => { ran = a.title; } }));
  closePalette();
  openPalette({ actions: acts });
  const q = document.getElementById('palette-q');
  const items = [...document.querySelectorAll('.palette-item')];
  items[2].dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }));
  assert.equal(q.getAttribute('aria-activedescendant'), 'palette-option-2');
  assert.equal(items[2].getAttribute('aria-selected'), 'true');
  assert.equal(items[0].getAttribute('aria-selected'), 'false');
  key(q, 'Enter');
  assert.equal(ran, 'History');
  assert.equal(paletteOpen(), false);
});

test('Escape closes; Tab is trapped in the modal palette', () => {
  const { q } = open();
  const tab = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  q.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(paletteOpen(), true);
  key(q, 'Escape');
  assert.equal(paletteOpen(), false);
});
