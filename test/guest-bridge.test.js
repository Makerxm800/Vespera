// Test: the guest bridge script injected into every proxied page
// (server/shared/guest-bridge.js). This is the single source of truth — the Rust
// proxy in src-tauri embeds this exact script — so the preview's link routing,
// downloads, context menu and blocked-resource reporting stay covered.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { bridgeScript } = require('../server/shared/guest-bridge');

/** Compile the injected <script> into a runnable guest with a DOM-ish stub. */
function createGuest(pageUrl, { html2canvas = null, find = null, print = null } = {}) {
  const html = bridgeScript(pageUrl, '', '', 'https://vespera.example');
  const inner = html.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');

  const messages = [];
  const listeners = new Map();
  const windowListeners = new Map();
  const document = {
    title: 'Article title',
    documentElement: {},
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    querySelectorAll() { return []; },
  };
  const parent = { postMessage: (msg) => messages.push(msg) };
  const windowStub = {
    fetch: () => Promise.resolve({ ok: true }),
    addEventListener(type, listener) {
      const list = windowListeners.get(type) || [];
      list.push(listener);
      windowListeners.set(type, list);
    },
    getSelection: () => '',
    innerWidth: 1280,
    innerHeight: 720,
    scrollX: 0,
    scrollY: 0,
    ...(html2canvas ? { html2canvas } : {}),
    ...(find ? { find } : {}),
    ...(print ? { print } : {}),
  };
  class XMLHttpRequest {}
  class MutationObserver { observe() {} }
  class HTMLFormElement {}
  class HTMLMediaElement {}
  vm.runInNewContext(inner, {
    URL,
    location: new URL(pageUrl),
    document,
    parent,
    window: windowStub,
    performance: { getEntriesByType: () => [] },
    XMLHttpRequest,
    MutationObserver,
    HTMLFormElement,
    HTMLMediaElement,
    FormData: class FormData {},
    alert: () => {},
    setTimeout,
    clearTimeout,
  }, { filename: 'guest-bridge.js' });
  return { listeners, windowListeners, messages, parent, document };
}

function dispatchWindowMessage(guest, data, source = guest.parent) {
  for (const listener of guest.windowListeners.get('message') || []) listener({ source, data });
}

function makeAnchor(href, { target = '', download = false } = {}) {
  return {
    href,
    getAttribute(name) {
      if (name === 'href') return href;
      if (name === 'target') return target;
      if (name === 'download') return download ? 'file.zip' : null;
      return null;
    },
    hasAttribute(name) { return name === 'download' && download; },
    closest(selector) {
      if (selector === 'a[href]') return this;
      return null;
    },
  };
}

function dispatch(guest, type, target, options = {}) {
  let prevented = false, stopped = false;
  const event = {
    button: options.button ?? (type === 'auxclick' ? 1 : 0),
    target,
    ctrlKey: Boolean(options.ctrlKey), metaKey: Boolean(options.metaKey), shiftKey: Boolean(options.shiftKey),
    clientX: options.clientX ?? 10, clientY: options.clientY ?? 20,
    preventDefault() { prevented = true; },
    stopImmediatePropagation() { stopped = true; },
  };
  for (const listener of guest.listeners.get(type) || []) listener(event);
  return { prevented, stopped };
}
function dispatchKey(guest, key, options = {}) {
  let prevented = false, stopped = false;
  const event = {
    key, ctrlKey: Boolean(options.ctrlKey), metaKey: Boolean(options.metaKey),
    shiftKey: Boolean(options.shiftKey), altKey: Boolean(options.altKey), defaultPrevented: false,
    preventDefault() { prevented = true; this.defaultPrevented = true; },
    stopPropagation() { stopped = true; },
    stopImmediatePropagation() { stopped = true; },
  };
  for (const listener of guest.listeners.get('keydown') || []) listener(event);
  return { prevented, stopped };
}

test('guest bridge reports the page to the host on load', () => {
  const guest = createGuest('https://site.example/article');
  assert.equal(guest.messages.length, 1);
  assert.equal(guest.messages[0].type, 'vespera:page');
  assert.equal(guest.messages[0].title, 'Article title');
  assert.equal(guest.messages[0].url, 'https://site.example/article');
});

test('guest bridge routes click and modifier gestures to the host', () => {
  const guest = createGuest('https://site.example/article');
  guest.messages.length = 0;

  const plain = dispatch(guest, 'click', makeAnchor('https://example.com/next'));
  assert.deepEqual(plain, { prevented: true, stopped: true });
  assert.equal(guest.messages[0].type, 'vespera:navigate');
  assert.equal(guest.messages[0].url, 'https://example.com/next');
  assert.equal(guest.messages[0].newTab, false);
  assert.equal(guest.messages[0].foreground, true);

  const ctrl = dispatch(guest, 'click', makeAnchor('https://example.com/bg'), { ctrlKey: true });
  assert.equal(ctrl.prevented, true);
  assert.equal(guest.messages[1].newTab, true);
  assert.equal(guest.messages[1].foreground, false);
  assert.equal(guest.messages[1].gesture, 'modifier');

  dispatch(guest, 'click', makeAnchor('https://example.com/blank', { target: '_BLANK' }));
  assert.equal(guest.messages[2].newTab, true);
});

test('guest bridge routes middle-click, downloads and the context menu', () => {
  const guest = createGuest('https://site.example/article');
  guest.messages.length = 0;

  const middle = dispatch(guest, 'auxclick', makeAnchor('https://example.com/next'));
  assert.equal(middle.prevented, true);
  assert.equal(guest.messages[0].type, 'vespera:navigate');
  assert.equal(guest.messages[0].newTab, true);
  assert.equal(guest.messages[0].foreground, false);
  assert.equal(guest.messages[0].gesture, 'middle');

  dispatch(guest, 'click', makeAnchor('https://example.com/file.zip', { download: true }));
  assert.equal(guest.messages[1].type, 'vespera:download');
  assert.equal(guest.messages[1].url, 'https://example.com/file.zip');
  assert.equal(guest.messages[1].name, 'file.zip');

  dispatch(guest, 'contextmenu', makeAnchor('https://example.com/link'), { clientX: 5, clientY: 6 });
  assert.equal(guest.messages[2].type, 'vespera:context');
  assert.equal(guest.messages[2].link, 'https://example.com/link');
  assert.equal(guest.messages[2].x, 5);
  assert.equal(guest.messages[2].y, 6);
});

test('guest bridge ignores unsafe links and reports blocked resources', () => {
  const guest = createGuest('https://site.example/article');
  guest.messages.length = 0;

  const unsafe = dispatch(guest, 'click', makeAnchor('javascript:alert(1)', { target: '_blank' }));
  assert.deepEqual(unsafe, { prevented: false, stopped: false });
  const dataUrl = dispatch(guest, 'click', makeAnchor('data:text/html,x'));
  assert.deepEqual(dataUrl, { prevented: false, stopped: false });
  assert.equal(guest.messages.length, 0, 'no navigation reported for unsafe links');
});

test('guest bridge supports in-page find and printing through the parent browser chrome', () => {
  const findCalls = [];
  let printed = 0;
  const guest = createGuest('https://site.example/article', {
    find: (...args) => { findCalls.push(args); return true; },
    print: () => { printed++; },
  });
  guest.messages.length = 0;

  dispatchWindowMessage(guest, { type: 'vespera:find', text: 'vespera', forward: true, findNext: false });
  let result = guest.messages.find((message) => message.type === 'vespera:found')?.result;
  assert.deepEqual(findCalls[0], ['vespera', false, false, true, false, false, false]);
  assert.equal(result.matches, 1);
  assert.equal(result.activeMatchOrdinal, 1);
  assert.equal(result.query, 'vespera');

  dispatchWindowMessage(guest, { type: 'vespera:find', text: 'vespera', forward: false, findNext: true });
  assert.equal(findCalls[1][2], true, 'previous-match search uses the backwards direction');
  dispatchWindowMessage(guest, { type: 'vespera:find-clear' });
  assert.equal(guest.messages.at(-1).result.query, '');
  dispatchWindowMessage(guest, { type: 'vespera:print' });
  assert.equal(printed, 1);

  const messageCount = guest.messages.length;
  dispatchWindowMessage(guest, { type: 'vespera:print' }, {});
  assert.equal(printed, 1, 'messages from other windows are ignored');
  assert.equal(guest.messages.length, messageCount);
});

test('guest bridge prints directly from the trusted Ctrl+P gesture in a website frame', () => {
  let printed = 0;
  const guest = createGuest('https://site.example/article', { print: () => { printed++; } });
  guest.messages.length = 0;
  assert.deepEqual(dispatchKey(guest, 'p', { ctrlKey: true }), { prevented: true, stopped: true });
  assert.equal(printed, 1);
  assert.equal(guest.messages.some((message) => message.type === 'vespera:shortcut' && message.action === 'print'), false);
});

test('guest bridge routes browser shortcuts from focused website frames', () => {
  const guest = createGuest('https://site.example/article');
  guest.messages.length = 0;

  assert.deepEqual(dispatchKey(guest, 'f', { ctrlKey: true }), { prevented: true, stopped: true });
  assert.equal(guest.messages.at(-1).type, 'vespera:shortcut');
  assert.equal(guest.messages.at(-1).action, 'find');
  dispatchKey(guest, 'Tab', { ctrlKey: true });
  assert.equal(guest.messages.at(-1).action, 'tab-next');
  dispatchKey(guest, 'ArrowLeft', { altKey: true });
  assert.equal(guest.messages.at(-1).action, 'back');
  dispatchKey(guest, 'n', { ctrlKey: true, shiftKey: true });
  assert.equal(guest.messages.at(-1).action, 'private');
  dispatchKey(guest, 'F5');
  assert.equal(guest.messages.at(-1).action, 'reload');
});

test('guest bridge captures a small, redacted preview only when the host requests it', async () => {
  let seenOptions;
  const guest = createGuest('https://site.example/article', {
    html2canvas: async (root, options) => {
      seenOptions = { root, options };
      return { toDataURL: () => 'data:image/jpeg;base64,cmVkYWN0ZWQ=' };
    },
  });
  guest.messages.length = 0;
  dispatchWindowMessage(guest, { type: 'vespera:capture-preview', id: 'tab-preview-1' });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(seenOptions.root, guest.document.documentElement, 'capture starts at the page document');
  assert.equal(seenOptions.options.width, 1280);
  assert.equal(seenOptions.options.height, 720);
  assert.equal(seenOptions.options.scale, 0.25, 'output is scaled to the hover-card size');
  assert.equal(typeof seenOptions.options.onclone, 'function', 'form and editable fields are removed from the clone');
  let redactedSelector = '', removedFields = 0;
  seenOptions.options.onclone({
    querySelectorAll(selector) {
      redactedSelector = selector;
      return [{ remove() { removedFields++; } }];
    },
  });
  assert.match(redactedSelector, /contenteditable/);
  assert.equal(removedFields, 1, 'input fields and rich text editors are excluded from the preview');
  const response = guest.messages.find((message) => message.type === 'vespera:preview');
  assert.equal(response?.type, 'vespera:preview');
  assert.equal(response?.id, 'tab-preview-1');
  assert.equal(response?.image, 'data:image/jpeg;base64,cmVkYWN0ZWQ=');
});

test('guest bridge blocks ad/tracker resources injected at runtime and counts them', () => {
  const html = bridgeScript('https://news.example/article', '', '&vp=31', 'https://vespera.example');
  const inner = html.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
  const messages = [];
  class FakeElement {
    setAttribute(name, value) { this[name] = value; }
  }
  const makeClass = (tag) => class extends FakeElement {
    constructor() { super(); this.tagName = tag; this._src = ''; }
    get src() { return this._src; }
    set src(v) { this._src = v; }
    get href() { return this._src; }
    set href(v) { this._src = v; }
  };
  const HTMLScriptElement = makeClass('SCRIPT');
  const HTMLImageElement = makeClass('IMG');
  const HTMLIFrameElement = makeClass('IFRAME');
  const HTMLLinkElement = makeClass('LINK');
  const HTMLSourceElement = makeClass('SOURCE');
  class XMLHttpRequest { open() {} }
  const document = {
    title: 'News', documentElement: {},
    addEventListener() {}, querySelectorAll: () => [],
  };
  vm.runInNewContext(inner, {
    URL,
    location: new URL('https://vespera.example/proxy?url=x'),
    document,
    parent: { postMessage: (m) => messages.push(m) },
    window: { fetch: () => Promise.resolve({ ok: true }), addEventListener() {}, getSelection: () => '', innerWidth: 1280, innerHeight: 720 },
    performance: { getEntriesByType: () => [] },
    XMLHttpRequest,
    MutationObserver: class { observe() {} },
    HTMLFormElement: class {},
    HTMLMediaElement: class {},
    HTMLScriptElement, HTMLImageElement, HTMLIFrameElement, HTMLLinkElement, HTMLSourceElement,
    Element: FakeElement,
    FormData: class {},
    alert: () => {},
    setTimeout, clearTimeout, setInterval: () => 0,
    navigator: {},
  }, { filename: 'guest-bridge.js' });

  const script = new HTMLScriptElement();
  script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
  assert.match(script.src, /^data:text\/javascript/, 'injected ad script is stubbed, not loaded');

  const pixel = new HTMLImageElement();
  pixel.setAttribute('src', 'https://www.google-analytics.com/collect?v=1');
  assert.match(pixel.src, /^data:image\/gif/, 'injected tracker pixel is stubbed');

  const frame = new HTMLIFrameElement();
  frame.src = 'https://securepubads.g.doubleclick.net/gampad/ads';
  assert.equal(frame.src, 'about:blank', 'injected ad frame is stubbed');

  const legit = new HTMLScriptElement();
  legit.src = 'https://cdn.news.example/app.js';
  assert.match(legit.src, /\/proxy\?url=https%3A%2F%2Fcdn\.news\.example%2Fapp\.js/, 'legit dynamic script routes through the guarded proxy');

  const kinds = messages.filter((m) => m.type === 'vespera:shield').map((m) => m.kind);
  assert.ok(kinds.length >= 3, `blocked injections are counted (got ${kinds.join(',')})`);
});

test('guest bridge returns an empty preview rather than oversized image data', async () => {
  const guest = createGuest('https://site.example/article', {
    html2canvas: async () => ({ toDataURL: () => 'data:image/jpeg;base64,' + 'A'.repeat(900001) }),
  });
  guest.messages.length = 0;
  dispatchWindowMessage(guest, { type: 'vespera:capture-preview', id: 'large-preview' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const response = guest.messages.find((message) => message.type === 'vespera:preview');
  assert.equal(response?.type, 'vespera:preview');
  assert.equal(response?.id, 'large-preview');
  assert.equal(response?.image, null);
});
