/** Platform bridge. Website frames are isolated from the privileged browser UI.
 *
 * Desktop (Tauri): each website tab is a native child webview ("guest")
 * positioned over a placeholder div in the tab's view. The placeholder
 * reports its bounds; the guest is shown only while its tab is active and
 * no HTML overlay (popover, menu, dialog, palette, settings popup) needs
 * the space — a native webview always composites above the UI layer.
 *
 * Web preview (no guest API): pages load in a sandboxed iframe through
 * the proxy, exactly as before.
 */
import { state } from './state.js';
import { safeTabUrl } from '../../shared/privacy-utils.mjs';
import { loginDetectionScript, pendingLoginScript, autofillScript } from './passwords.js';

export function previewPrefsMask(docUrl) {
  const s = state.settings.shields;
  let mask = (s.enabled ? 1 : 0) | (s.blockTrackers ? 2 : 0) | (s.blockAds ? 4 : 0) | (s.blockAnnoyances ? 8 : 0) | (s.gpc ? 16 : 0);
  try { if (state.settings.allowlist[new URL(docUrl).hostname]) mask |= 32; } catch {}
  return mask;
}
export function proxyUrl(url, docUrl = url) {
  const u = new URL('/proxy', location.origin);
  u.searchParams.set('url', url);
  if (state.settings.extensions?.darkPages) u.searchParams.set('vespera_dark', '1');
  u.searchParams.set('vp', String(previewPrefsMask(docUrl)));
  return u.href;
}

const guestApi = () => {
  const guest = window.vespera?.guest;
  return guest && typeof guest.create === 'function' && typeof guest.navigate === 'function' ? guest : null;
};

/* ------------------------------------------------------------------ */
/* Guest registry: one native child webview per website tab.          */
/* Records outlive individual view bindings (navigating to an         */
/* internal page and back reuses the guest); they are closed when     */
/* the tab closes or sleeps.                                          */
/* ------------------------------------------------------------------ */
const guests = new Map();
let guestListenersInstalled = false;
let overlayObserver = null;
let syncQueued = false;

function guestRecord(tab) {
  let record = guests.get(tab.id);
  if (!record) {
    record = {
      id: tab.id, tab, view: null, handlers: null, created: false, creating: null,
      url: '', visible: false, boundsKey: '', history: [], historyIndex: -1,
      canGoBack: null, canGoForward: null, muted: false, resizeObserver: null, pollTimer: null,
    };
    guests.set(tab.id, record);
  }
  record.tab = tab;
  return record;
}
function recordForView(view) {
  const id = view?.dataset?.tabId || view?.querySelector?.('.guest-placeholder')?.dataset?.guestId;
  return id ? guests.get(id) || null : null;
}

/** HTML that must not be covered by the native guest. */
const BLOCKING_OVERLAYS = [
  '.popover', '.menu', 'dialog[open]', '.palette-overlay', '.tab-hovercard',
  '#suggestions:not(.hidden)', '.settings-popup', '.password-prompt',
].join(',');
function overlayState() {
  const blocking = Boolean(document.querySelector(BLOCKING_OVERLAYS))
    || document.getElementById('app')?.classList.contains('hidden');
  // Toasts and the autofill offer sit at the bottom edge: shrink the
  // guest to make room instead of hiding the page behind them.
  let insetBottom = 0;
  for (const el of document.querySelectorAll('.password-offer, .toasts .toast')) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0) insetBottom = Math.max(insetBottom, Math.ceil(innerHeight - rect.top) + 8);
  }
  return { blocking, insetBottom };
}

function placeholderBounds(record) {
  const frame = record.view?.querySelector('.guest-placeholder');
  const rect = frame?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    const { insetBottom } = overlayState();
    return {
      x: Math.round(rect.left), y: Math.round(rect.top),
      width: Math.round(rect.width), height: Math.max(0, Math.round(rect.height) - insetBottom),
    };
  }
  return null;
}
function fallbackBounds() {
  const rect = document.getElementById('content')?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    return { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
  }
  return { x: 0, y: 0, width: Math.max(1, innerWidth), height: Math.max(1, innerHeight) };
}

function syncGuest(record) {
  const guest = guestApi();
  if (!guest || !record.created) return;
  const bounds = placeholderBounds(record);
  const shouldShow = Boolean(
    record.view?.isConnected
    && !record.view.classList.contains('hidden')
    && bounds && bounds.width > 0 && bounds.height > 0
    && document.visibilityState !== 'hidden'
    && !overlayState().blocking,
  );
  if (shouldShow && bounds) {
    const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
    if (key !== record.boundsKey) {
      record.boundsKey = key;
      Promise.resolve(guest.bounds(record.id, bounds)).catch(() => {});
    }
    if (!record.visible) {
      record.visible = true;
      Promise.resolve(guest.show(record.id)).catch(() => {});
    }
  } else if (record.visible) {
    record.visible = false;
    record.boundsKey = '';
    Promise.resolve(guest.hide(record.id)).catch(() => {});
  }
}
export function syncGuests() {
  if (syncQueued) return;
  syncQueued = true;
  requestAnimationFrame(() => {
    syncQueued = false;
    for (const record of guests.values()) syncGuest(record);
  });
}

function installGuestListeners() {
  if (guestListenersInstalled || !guestApi() || typeof window.vespera.on !== 'function') return;
  guestListenersInstalled = true;
  const recordFor = (payload) => {
    const id = payload?.id ?? payload?.tabId ?? payload?.guestId;
    return id !== undefined && id !== null ? guests.get(String(id)) || null : null;
  };
  const applyMeta = (record, payload) => {
    if (typeof payload?.canGoBack === 'boolean') record.canGoBack = payload.canGoBack;
    if (typeof payload?.canGoForward === 'boolean') record.canGoForward = payload.canGoForward;
    if (payload?.favicon) record.handlers?.onFavicon?.(payload.favicon);
    if (payload?.title) record.handlers?.onTitle?.(String(payload.title).slice(0, 500));
  };
  window.vespera.on('guest:navigated', (payload) => {
    const record = recordFor(payload);
    if (!record) return;
    const url = typeof payload?.url === 'string' ? payload.url : '';
    if (url && /^https?:/i.test(url)) {
      record.url = url;
      // Keep our mirror of the guest history in step: back/forward move
      // the index, anything else is a new entry that truncates forward.
      if (record.history[record.historyIndex - 1] === url) record.historyIndex -= 1;
      else if (record.history[record.historyIndex + 1] === url) record.historyIndex += 1;
      else if (record.history[record.historyIndex] !== url) {
        record.history = record.history.slice(0, record.historyIndex + 1);
        record.history.push(url);
        record.historyIndex = record.history.length - 1;
      }
      record.handlers?.onUrl?.(url);
    }
    applyMeta(record, payload);
    record.handlers?.onLoading?.(payload?.loading !== false);
    syncGuests();
  });
  window.vespera.on('guest:loaded', (payload) => {
    const record = recordFor(payload);
    if (!record) return;
    const url = typeof payload?.url === 'string' && /^https?:/i.test(payload.url) ? payload.url : record.url;
    if (url) { record.url = url; record.handlers?.onUrl?.(url); }
    applyMeta(record, payload);
    record.handlers?.onLoading?.(false);
    record.handlers?.onLoaded?.({ url, title: payload?.title || '' });
    if (payload?.error) record.handlers?.onError?.(String(payload.error).slice(0, 300));
    void afterGuestLoad(record);
    syncGuests();
  });
  window.vespera.on('guest:title', (payload) => {
    const record = recordFor(payload);
    if (record && payload?.title) record.handlers?.onTitle?.(String(payload.title).slice(0, 500));
  });
  window.vespera.on('guest:error', (payload) => {
    const record = recordFor(payload);
    if (record) record.handlers?.onError?.(String(payload?.message || payload?.error || 'Failed to load page').slice(0, 300));
  });
  // Forwarded by the shell when a native login bridge is present.
  window.vespera.on('guest:login', (payload) => {
    const record = recordFor(payload) || [...guests.values()].find((r) => r.visible);
    if (record && payload?.password) record.handlers?.onLogin?.(payload);
  });
  window.vespera.on('guest:login-form', (payload) => {
    const record = recordFor(payload) || [...guests.values()].find((r) => r.visible);
    if (record) record.handlers?.onLoginForm?.({ ...payload, url: payload?.url || record.url });
  });
  window.vespera.on('guest:found', (payload) => {
    const record = recordFor(payload);
    if (record && payload?.result) record.handlers?.onFound?.(payload.result);
  });
  window.addEventListener('resize', syncGuests);
  window.visualViewport?.addEventListener('resize', syncGuests);
  document.addEventListener('visibilitychange', syncGuests);
  if (!overlayObserver && typeof MutationObserver === 'function') {
    overlayObserver = new MutationObserver(syncGuests);
    overlayObserver.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'open', 'hidden'],
    });
  }
}

/** guest.eval may return the script value, a { result } wrapper, or nothing. */
function unwrapEval(result) {
  if (result && typeof result === 'object' && 'result' in result && Object.keys(result).length <= 2) return result.result;
  return result;
}
async function evalGuest(record, script) {
  const guest = guestApi();
  if (!guest || !record?.created || typeof guest.eval !== 'function') return undefined;
  return unwrapEval(await guest.eval(record.id, script));
}

async function afterGuestLoad(record) {
  if (!record.created || state.private) {
    if (record.muted) applyGuestMute(record);
    return;
  }
  try {
    const watch = await evalGuest(record, loginDetectionScript());
    if (watch === 'login-form') record.handlers?.onLoginForm?.({ url: record.url, origin: safeOrigin(record.url) });
  } catch { /* page may have navigated again */ }
  await drainPendingLogin(record);
  if (record.muted) applyGuestMute(record);
}
async function drainPendingLogin(record) {
  if (state.private || !record.created) return;
  try {
    const pending = await evalGuest(record, pendingLoginScript);
    const data = typeof pending === 'string' ? JSON.parse(pending) : pending;
    if (data?.password) record.handlers?.onLogin?.(data);
  } catch { /* eval return values are best-effort; see guest:login */ }
}
function safeOrigin(url) { try { return new URL(url).origin; } catch { return ''; } }
function applyGuestMute(record) {
  evalGuest(record, `document.querySelectorAll('audio,video').forEach((m) => { m.muted = ${record.muted ? 'true' : 'false'}; })`).catch(() => {});
}

export const platform = {
  /** Desktop app (Tauri shell exposes window.vespera). */
  get isDesktop() { return typeof window.vespera === 'object' && window.vespera !== null; },
  /** True when native child-webview guests exist; false = iframe proxy. */
  get hasGuest() { return Boolean(guestApi()); },
  get isPrivate() { return Boolean(window.vespera?.window?.isPrivate); },
  minimize() { window.vespera?.window?.minimize(); },
  maximize() { window.vespera?.window?.maximize(); },
  close() { window.vespera?.window?.close(); },
  syncGuests,
  inner(view) { return view?.querySelector('.content-frame') || null; },
  isGuestView(view) { return Boolean(view?.querySelector?.('.guest-placeholder')); },
  contentsId(view) {
    const record = recordForView(view);
    return record?.created ? record.id : null;
  },
  closeGuest(tabId) {
    const record = guests.get(String(tabId));
    if (!record) return;
    guests.delete(String(tabId));
    clearInterval(record.pollTimer);
    record.resizeObserver?.disconnect();
    if (record.created) Promise.resolve(guestApi()?.close(record.id)).catch(() => {});
  },
  setAudioMuted(view, muted) {
    const record = recordForView(view);
    if (record) {
      record.muted = Boolean(muted);
      applyGuestMute(record);
      return true;
    }
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
      try { frame.contentWindow.postMessage({ type: 'vespera:mute', muted: Boolean(muted) }, '*'); return true; } catch {}
    }
    return false;
  },
  async memoryBytes() {
    if (!this.isDesktop || typeof window.vespera?.app?.tabMemory !== 'function') return null;
    try {
      // Tauri reports the memory of Vespera's native process; there is no
      // honest per-tab figure for system-webview guests.
      const result = await window.vespera.app.tabMemory();
      return result?.ok && Number.isFinite(result.bytes) && result.bytes >= 0 ? result.bytes : null;
    } catch { return null; }
  },
  /** Memory reading plus its honest scope label for the context we run in. */
  async memoryInfo(view) {
    const bytes = await this.memoryBytes(view);
    if (bytes !== null) return { bytes, label: 'app process' };
    try {
      const heap = globalThis.performance?.memory?.usedJSHeapSize;
      if (Number.isFinite(heap) && heap > 0) return { bytes: heap, label: 'browser JS heap' };
    } catch { /* not exposed by this browser */ }
    return null;
  },
  async capturePreview(view) {
    // Native guests cannot be snapshotted from the UI layer; tab hover
    // shows its placeholder instead of a stale or fake image.
    if (this.isGuestView(view)) return null;
    const frame = this.inner(view);
    if (frame?.tagName !== 'IFRAME' || !frame.contentWindow) return null;
    const source = frame.contentWindow;
    const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    const validImage = (value) => typeof value === 'string'
      && value.length <= 900000
      && /^data:image\/(?:jpeg|png);base64,[a-z0-9+/]+=*$/i.test(value);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        resolve(validImage(value) ? value : null);
      };
      const onMessage = (event) => {
        if (event.source !== source || event.data?.type !== 'vespera:preview' || event.data.id !== id) return;
        finish(event.data.image);
      };
      const timeout = setTimeout(() => finish(null), 2800);
      window.addEventListener('message', onMessage);
      try { source.postMessage({ type: 'vespera:capture-preview', id }, '*'); }
      catch { finish(null); }
    });
  },
  createView(tab) {
    const wrapper = document.createElement('div');
    wrapper.className = 'web-frame';
    wrapper.dataset.tabId = tab.id;
    let frame;
    if (this.hasGuest) {
      // Placeholder: the native guest is positioned over this box.
      frame = document.createElement('div');
      frame.className = 'content-frame guest-placeholder';
      frame.dataset.guestId = tab.id;
      frame.setAttribute('role', 'document');
      frame.setAttribute('aria-label', 'Website: ' + tab.title);
      frame.tabIndex = -1;
    } else {
      frame = document.createElement('iframe');
      // The app binds load and message handlers before navigateView assigns src.
      // A fast proxy error can otherwise post its only error message too early.
      // Never combine allow-scripts with allow-same-origin for proxied websites.
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-downloads allow-modals');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('allow', 'fullscreen');
      frame.className = 'content-frame';
      frame.setAttribute('title', 'Website: ' + tab.title);
    }
    wrapper.appendChild(frame);
    return wrapper;
  },
  bindView(view, tab, handlers) {
    const frame = this.inner(view);
    if (frame?.classList?.contains('guest-placeholder')) {
      installGuestListeners();
      const record = guestRecord(tab);
      record.view = view;
      record.handlers = handlers;
      record.muted = Boolean(tab.muted);
      if (typeof ResizeObserver === 'function') {
        record.resizeObserver?.disconnect();
        record.resizeObserver = new ResizeObserver(syncGuests);
        record.resizeObserver.observe(frame);
        record.resizeObserver.observe(view);
      }
      clearInterval(record.pollTimer);
      // SPA logins never navigate, so poll the pending-login slot while
      // this guest is bound. The script is tiny and returns null mostly.
      record.pollTimer = setInterval(() => { if (record.visible) void drainPendingLogin(record); }, 3000);
      syncGuests();
      return () => {
        clearInterval(record.pollTimer);
        record.pollTimer = null;
        record.resizeObserver?.disconnect();
        record.resizeObserver = null;
        if (record.view === view) { record.view = null; record.handlers = null; }
        syncGuest(record); // hides the guest; the record stays for reuse
      };
    }
    const controller = new AbortController();
    const options = { signal: controller.signal };
    frame.addEventListener('load', () => {
      handlers.onLoading(false);
      if (tab.muted) this.setAudioMuted(view, true);
      // Ask the bridge to re-report title/url; a report posted before the
      // host listener was ready (or during back/forward restore) is lost
      // otherwise and the tab title stays stale.
      const ask = () => { try { frame.contentWindow?.postMessage({ type: 'vespera:report' }, '*'); } catch {} };
      ask(); setTimeout(ask, 300); setTimeout(ask, 1200);
    }, options);
    const onMessage = (e) => {
      // Only this tab's opaque-origin frame may report its navigation.
      if (e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
      const data = e.data;
      if (data.type === 'vespera:page') {
        if (typeof data.title === 'string') handlers.onTitle(data.title.slice(0, 500));
        if (typeof data.url === 'string' && /^https?:/.test(data.url)) handlers.onUrl(data.url);
        handlers.onLoading(false);
        handlers.onLoaded?.({ url: data.url, title: data.title });
        if (data.error) handlers.onError(String(data.error).slice(0, 300));
      } else if (data.type === 'vespera:login' && typeof data.password === 'string') {
        handlers.onLogin?.(data);
      } else if (data.type === 'vespera:login-form') {
        handlers.onLoginForm?.(data);
      } else if (data.type === 'vespera:audio') {
        handlers.onAudioState?.({ audible: Boolean(data.audible) });
      } else if (data.type === 'vespera:navigate' && typeof data.url === 'string' && /^https?:\/\//i.test(data.url)) {
        handlers.onLink?.(data.url, Boolean(data.newTab), data.foreground !== false, data.gesture || '');
      } else if (data.type === 'vespera:context') {
        const rect = frame.getBoundingClientRect();
        const scale = tab.zoom || 1;
        handlers.onContext?.({ link: data.link, image: data.image, selection: data.selection }, rect.left + (Number(data.x) || 0) * scale, rect.top + (Number(data.y) || 0) * scale);
      } else if (data.type === 'vespera:shield' && ['tracker', 'ad'].includes(data.kind)) {
        handlers.onShield?.(data.kind, Math.max(0, Math.min(1000, Number(data.count) || 0)));
      } else if (data.type === 'vespera:download') {
        handlers.onDownload?.(data.url, data.name);
      } else if (data.type === 'vespera:found' && data.result && typeof data.result === 'object') {
        const matches = Math.max(0, Math.min(100000, Number(data.result.matches) || 0));
        const activeMatchOrdinal = Math.max(0, Math.min(matches, Number(data.result.activeMatchOrdinal) || 0));
        handlers.onFound?.({ matches, activeMatchOrdinal, query: typeof data.result.query === 'string' ? data.result.query.slice(0, 250) : undefined });
      } else if (data.type === 'vespera:shortcut' && typeof data.action === 'string' && /^[a-z0-9-]{1,32}$/.test(data.action)) {
        handlers.onShortcut?.(data.action);
      }
    };
    window.addEventListener('message', onMessage, options);
    return () => controller.abort();
  },
  navigateView(view, url, { reuseIfSame = false } = {}) {
    const frame = this.inner(view);
    if (!frame) return;
    if (frame.classList.contains('guest-placeholder')) {
      const guest = guestApi();
      const record = recordForView(view);
      if (!guest || !record) return;
      record.handlers?.onLoading?.(true);
      if (!record.created) {
        record.created = true;
        record.url = url;
        record.history = [url];
        record.historyIndex = 0;
        const bounds = placeholderBounds(record) || fallbackBounds();
        record.creating = Promise.resolve(guest.create(record.id, url, this.isPrivate, bounds))
          .then(() => { record.boundsKey = ''; record.visible = true; syncGuest(record); })
          .catch((err) => {
            record.created = false;
            record.handlers?.onError?.(err?.message || 'This page could not be opened in the desktop webview.');
          });
      } else if (reuseIfSame && record.url === url) {
        record.handlers?.onLoading?.(false);
        syncGuest(record);
      } else {
        record.url = url;
        if (record.history[record.historyIndex] !== url) {
          record.history = record.history.slice(0, record.historyIndex + 1);
          record.history.push(url);
          record.historyIndex = record.history.length - 1;
        }
        Promise.resolve(record.creating)
          .then(() => guest.navigate(record.id, url))
          .then(() => syncGuest(record))
          .catch((err) => record.handlers?.onError?.(err?.message || 'This page could not be opened.'));
      }
      syncGuests();
      return;
    }
    frame.src = proxyUrl(url, url);
  },
  canGoBack(view) {
    const record = recordForView(view);
    if (!record?.created) return false;
    return record.canGoBack ?? record.historyIndex > 0;
  },
  canGoForward(view) {
    const record = recordForView(view);
    if (!record?.created) return false;
    return record.canGoForward ?? record.historyIndex < record.history.length - 1;
  },
  back(view) {
    const record = recordForView(view);
    if (!record?.created || !this.canGoBack(view)) return false;
    record.handlers?.onLoading?.(true);
    Promise.resolve(guestApi().back(record.id)).catch(() => record.handlers?.onLoading?.(false));
    return true;
  },
  forward(view) {
    const record = recordForView(view);
    if (!record?.created || !this.canGoForward(view)) return false;
    record.handlers?.onLoading?.(true);
    Promise.resolve(guestApi().forward(record.id)).catch(() => record.handlers?.onLoading?.(false));
    return true;
  },
  reload(view) {
    const record = recordForView(view);
    if (record?.created) {
      record.handlers?.onLoading?.(true);
      Promise.resolve(guestApi().reload(record.id)).catch(() => {});
      return true;
    }
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME') { frame.src = frame.getAttribute('src'); return true; }
    return false;
  },
  /** Give the page keyboard focus so site shortcuts work without an extra click. */
  focus(view) {
    try { this.inner(view)?.focus({ preventScroll: true }); } catch { /* view not attached yet */ }
    syncGuests();
  },
  stop(view) {
    const record = recordForView(view);
    if (record?.created) { Promise.resolve(guestApi().stop(record.id)).catch(() => {}); return; }
    this.inner(view)?.setAttribute('src', 'about:blank');
  },
  async evalInPage(view, script) {
    const record = recordForView(view);
    if (record) return evalGuest(record, script);
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
      frame.contentWindow.postMessage({ type: 'vespera:ext-exec', code: String(script || '') }, '*');
    }
    return undefined;
  },
  async injectCss(view, css) {
    const script = css
      ? `(() => { let s = document.getElementById('vespera-injected-css'); if (!s) { s = document.createElement('style'); s.id = 'vespera-injected-css'; document.documentElement.appendChild(s); } s.textContent = ${JSON.stringify(css)}; })()`
      : `document.getElementById('vespera-injected-css')?.remove()`;
    try { await this.evalInPage(view, script); } catch { /* page navigated */ }
  },
  /** Fill a login form after the user approved autofill. */
  async fillLogin(view, username, password) {
    const record = recordForView(view);
    if (record) {
      const result = await evalGuest(record, autofillScript(username, password));
      return result !== false;
    }
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
      frame.contentWindow.postMessage({ type: 'vespera:autofill', username, password }, '*');
      return true;
    }
    return false;
  },
  /** Extract readable article text; needs guest.eval to return values. */
  async readerText(view) {
    const record = recordForView(view);
    if (!record) return null;
    const result = await evalGuest(record, `(() => {
      const source = document.querySelector('article') || document.querySelector('main') || document.body;
      if (!source) return null;
      const clone = source.cloneNode(true);
      clone.querySelectorAll('script,style,nav,header,footer,aside,form,noscript,svg,iframe,button').forEach((e) => e.remove());
      return { title: document.title, text: clone.textContent.replace(/[\\t\\r ]+/g, ' ').replace(/\\n\\s*\\n\\s*\\n+/g, '\\n\\n').trim().slice(0, 120000), url: location.href };
    })()`);
    const value = typeof result === 'string' ? JSON.parse(result) : result;
    return value && typeof value.text === 'string' ? value : null;
  },
  async setZoom(view, factor) {
    const record = recordForView(view);
    if (record?.created) {
      try { await guestApi().zoom(record.id, factor); } catch { /* guest gone */ }
      return;
    }
    const frame = this.inner(view);
    if (view) {
      view.style.setProperty('--page-zoom', factor);
      if (frame) { frame.style.width = `${100 / factor}%`; frame.style.height = `${100 / factor}%`; frame.style.transform = `scale(${factor})`; }
      else view.style.zoom = factor;
    }
  },
  find(view, text, opts = {}) {
    const record = recordForView(view);
    if (record?.created) {
      const query = String(text || '').slice(0, 250);
      if (!query) { this.stopFind(view); return; }
      const script = `(() => {
        const query = ${JSON.stringify(query)};
        const forward = ${opts.forward !== false ? 'true' : 'false'};
        let found = false;
        try { found = Boolean(window.find(query, false, !forward, true, false, false, false)); } catch {}
        let matches = 0;
        try {
          const walker = document.createTreeWalker(document.body, 4);
          const term = query.toLowerCase();
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.parentElement?.closest?.('script,style,noscript,textarea,select')) continue;
            const value = String(node.nodeValue || '').toLowerCase();
            let at = 0;
            while ((at = value.indexOf(term, at)) >= 0) { matches++; at += term.length; if (matches >= 100000) break; }
          }
        } catch {}
        const result = { matches: found ? Math.max(matches, 1) : 0, activeMatchOrdinal: found ? 1 : 0, query };
        try { window.__TAURI__?.event?.emit?.('guest:found', { id: ${JSON.stringify(record.id)}, result }); } catch {}
        return result;
      })()`;
      evalGuest(record, script)
        .then((result) => {
          const value = typeof result === 'string' ? JSON.parse(result) : result;
          if (value && typeof value === 'object') record.handlers?.onFound?.(value);
        })
        .catch(() => {});
      return;
    }
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
      try { frame.contentWindow.postMessage({ type: 'vespera:find', text: String(text || '').slice(0, 250), forward: opts.forward !== false, findNext: Boolean(opts.findNext) }, '*'); } catch {}
    }
  },
  stopFind(view) {
    const record = recordForView(view);
    if (record?.created) {
      evalGuest(record, `window.getSelection()?.removeAllRanges?.()`).catch(() => {});
      record.handlers?.onFound?.({ matches: 0, activeMatchOrdinal: 0, query: '' });
      return;
    }
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
      try { frame.contentWindow.postMessage({ type: 'vespera:find-clear' }, '*'); } catch {}
    }
  },
  print(view) {
    const record = recordForView(view);
    if (record?.created) {
      evalGuest(record, `window.print()`).catch(() => {});
      return true;
    }
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
      try { frame.contentWindow.postMessage({ type: 'vespera:print' }, '*'); return true; } catch {}
    }
    return false;
  },
  download(url) {
    const safe = safeTabUrl(url, { allowFile: this.isDesktop });
    if (!safe) return false;
    if (window.vespera?.app?.download) { window.vespera.app.download(safe).catch(() => {}); return true; }
    window.open(safe, '_blank', 'noopener');
    return true;
  },
};
