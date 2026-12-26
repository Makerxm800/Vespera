import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { droppedLink, isLinkDrag } from '../src/shared/link-input.mjs';

const dt = (map) => ({ types: Object.keys(map), getData: (t) => map[t] || '' });
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('dropped links from other browsers/apps open as URLs', () => {
  assert.deepEqual(droppedLink(dt({ 'text/uri-list': '# comment\r\nhttps://github.com/topics/artificial-intelligence\r\n' })),
    { kind: 'url', value: 'https://github.com/topics/artificial-intelligence' });
  assert.equal(droppedLink(dt({ 'text/html': '<a href="https://example.com/a?b=1">x</a>', 'text/plain': 'x' })).value, 'https://example.com/a?b=1');
  assert.equal(droppedLink(dt({ 'text/plain': 'look at https://example.com/page, nice' })).value, 'https://example.com/page');
  assert.equal(droppedLink(dt({ 'text/plain': 'github.com/topics/ai' })).value, 'https://github.com/topics/ai');
  assert.deepEqual(droppedLink(dt({ 'text/plain': 'cute cats' })), { kind: 'search', value: 'cute cats' });
});

test('internal tab drags, files and dangerous schemes are not link drops', () => {
  assert.equal(droppedLink(dt({ 'text/tab-id': 't1', 'text/plain': 'https://example.com' })), null);
  assert.equal(isLinkDrag(dt({ 'text/group-id': 'g1' })), false);
  assert.equal(droppedLink(dt({ Files: '', 'text/plain': 'https://example.com' })), null);
  assert.notEqual(droppedLink(dt({ 'text/plain': 'javascript:alert(1)' }))?.kind, 'url');
});

test('paste-and-go, drop wiring, draggable suggestions, guest modified click', () => {
  const app = read('src/renderer/js/app.js');
  assert.match(app, /mod && e\.shiftKey && key === 'v'.*pasteAndGo/);
  assert.match(app, /function wireLinkDrop\(\)/);
  assert.match(app, /wireLinkDrop\(\);/);
  assert.match(app, /'Paste and go'/); // omnibox right-click already present
  const omni = read('src/renderer/js/omnibox.js');
  assert.match(omni, /draggable="true"/);
  assert.match(omni, /setData\('text\/uri-list', url\)/);
  assert.match(omni, /clipboard\.writeText\(url\)/);
  const guest = read('src-tauri/src/guest.rs');
  assert.match(guest, /vespera-newtab/);
  assert.match(guest, /auxclick/);
  assert.match(guest, /browser:new-tab/);
});
