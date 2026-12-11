import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://vespera.test/' });
const { window } = dom;
const setGlobal = (name, value) => {
  try { globalThis[name] = value; }
  catch { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); }
};
setGlobal('window', window);
setGlobal('document', window.document);
setGlobal('location', window.location);
setGlobal('navigator', window.navigator);
setGlobal('localStorage', window.localStorage);
setGlobal('matchMedia', window.matchMedia?.bind(window) || (() => ({ matches: false })));
setGlobal('fetch', window.fetch?.bind(window) || globalThis.fetch);
setGlobal('AbortController', window.AbortController);

const { platform } = await import('../src/renderer/js/platform.js');

function makeIframe(reply) {
  const contentWindow = {
    postMessage(message) {
      if (reply) reply(message, this);
    },
  };
  const frame = { tagName: 'IFRAME', contentWindow, addEventListener() {} };
  const view = { querySelector: (selector) => selector === '.content-frame' ? frame : null };
  return { view, frame, contentWindow };
}
function sendPreview(id, image, source) {
  window.dispatchEvent(new window.MessageEvent('message', {
    data: { type: 'vespera:preview', id, image },
    source,
  }));
}

test('Tauri proxy iframe returns a validated preview image to its requesting tab', async () => {
  let requestId = '';
  const { view, contentWindow } = makeIframe((message, source) => {
    requestId = message.id;
    assert.equal(message.type, 'vespera:capture-preview');
    // Ignore a forged message from another frame, then deliver the real reply.
    sendPreview(requestId, 'data:image/jpeg;base64,Zm9yZ2Vk', {});
    setTimeout(() => sendPreview(requestId, 'data:image/jpeg;base64,cHJldmlldw==', source), 0);
  });

  const image = await platform.capturePreview(view);
  assert.match(requestId, /^[a-z0-9]+-[a-z0-9]+$/);
  assert.equal(image, 'data:image/jpeg;base64,cHJldmlldw==');
  assert.equal(contentWindow, view.querySelector('.content-frame').contentWindow);
});

test('Tauri proxy iframe rejects non-image preview payloads', async () => {
  const { view } = makeIframe((message, source) => {
    setTimeout(() => sendPreview(message.id, '<img src=x onerror=alert(1)>', source), 0);
  });
  assert.equal(await platform.capturePreview(view), null);
});

test('preview views defer initial navigation until load and error listeners are attached', () => {
  const tab = { id: 'tab-startpage', title: 'Startpage', url: 'https://www.startpage.com/sp/search?query=roblox' };
  const view = platform.createView(tab);
  const frame = platform.inner(view);
  assert.equal(frame.getAttribute('src'), null, 'creating the view does not start a request before the host can listen');

  const errors = [];
  const dispose = platform.bindView(view, tab, {
    onLoading() {}, onTitle() {}, onUrl() {}, onError: (message) => errors.push(message),
  });
  document.body.appendChild(view);
  platform.navigateView(view, tab.url);
  assert.equal(new URL(frame.src).pathname, '/proxy', 'navigation starts through Vespera after handlers are installed');

  window.dispatchEvent(new window.MessageEvent('message', {
    source: frame.contentWindow,
    data: { type: 'vespera:page', title: 'Site unavailable', url: tab.url, error: 'The destination is not reachable from this hosted preview.' },
  }));
  assert.deepEqual(errors, ['The destination is not reachable from this hosted preview.'], 'a fast proxy error reaches the browser chrome');
  dispose();
  view.remove();
});

test('Tauri reports app-process memory for iframe tabs instead of requiring a webview id', async () => {
  const hadVespera = Object.hasOwn(window, 'vespera');
  const previousVespera = window.vespera;
  const calls = [];
  window.vespera = { app: { tabMemory: async (...args) => { calls.push(args); return { ok: true, bytes: 384 * 1024 * 1024 }; } } };
  try {
    const { view } = makeIframe();
    assert.equal(await platform.memoryBytes(view), 384 * 1024 * 1024);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], undefined, 'Tauri memory is app-wide and does not take a per-tab id');
    assert.deepEqual(await platform.memoryInfo(view), { bytes: 384 * 1024 * 1024, label: 'app process' }, 'desktop memory is labelled as the app process');
  } finally {
    if (hadVespera) window.vespera = previousVespera;
    else delete window.vespera;
  }
});

test('Tauri proxy iframe capture times out when a page does not reply', async () => {
  const { view } = makeIframe(() => {});
  const started = Date.now();
  assert.equal(await platform.capturePreview(view), null);
  assert.ok(Date.now() - started >= 2700, 'host stops waiting after its bounded preview timeout');
});

test('preview iframe accepts find results and shortcuts only from its own frame', () => {
  const { view, contentWindow } = makeIframe();
  const found = [], shortcuts = [];
  const dispose = platform.bindView(view, { zoom: 1 }, {
    onLoading() {}, onTitle() {}, onUrl() {}, onError() {},
    onFound: (result) => found.push(result),
    onShortcut: (action) => shortcuts.push(action),
  });
  const send = (source, data) => window.dispatchEvent(new window.MessageEvent('message', { source, data }));

  send(contentWindow, { type: 'vespera:found', result: { matches: 4, activeMatchOrdinal: 2, query: 'needle' } });
  send(contentWindow, { type: 'vespera:shortcut', action: 'find' });
  send({}, { type: 'vespera:shortcut', action: 'closetab' });
  send(contentWindow, { type: 'vespera:shortcut', action: 'unsafe;window.close()' });

  assert.deepEqual(found, [{ matches: 4, activeMatchOrdinal: 2, query: 'needle' }]);
  assert.deepEqual(shortcuts, ['find']);
  dispose();
});

test('sandboxed preview iframe receives find, clear-find and print commands', () => {
  const sent = [];
  const { view } = makeIframe((message) => sent.push(message));

  platform.find(view, 'vespera', { forward: false, findNext: true });
  platform.stopFind(view);
  platform.print(view);

  assert.deepEqual(sent, [
    { type: 'vespera:find', text: 'vespera', forward: false, findNext: true },
    { type: 'vespera:find-clear' },
    { type: 'vespera:print' },
  ]);
});

test.after(() => dom.window.close());
