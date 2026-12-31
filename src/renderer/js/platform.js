/** Platform bridge. Website tabs are native Tauri child browser views.
 *
 * Each website tab is a native child browser view ("guest") positioned over
 * a placeholder div in the tab's view. The placeholder reports its bounds;
 * the browser view is shown only while its tab is active and no HTML overlay
 * (popover, menu, dialog, palette, settings popup) needs the space — a native
 * browser view always composites above the UI layer.
 *
 * Web preview (browser-hosted, `npm run preview`): without the desktop
 * shell, website tabs load in sandboxed iframes through the compatibility
 * proxy (/proxy) with the guest bridge. Native views stay primary in app.
 */
import { state } from './state.js';
import { safeTabUrl } from '../../shared/privacy-utils.mjs';
import { insetGuestBounds } from '../../shared/overlay-inset.mjs';
import { loginDetectionScript, pendingLoginScript, autofillScript } from './passwords.js';

export function previewPrefsMask(docUrl) {
  const sh = state.settings.shields || {};
  let mask = (sh.enabled ? 1 : 0) | (sh.blockTrackers ? 2 : 0) | (sh.blockAds ? 4 : 0) | (sh.blockAnnoyances ? 8 : 0) | (sh.gpc ? 16 : 0);
  try { if (state.settings.allowlist?.[new URL(docUrl).hostname]) mask |= 32; } catch {}
  return mask;
}
export function proxyUrl(url, docUrl = url) {
  const u = new URL('/proxy', location.origin);
  u.searchParams.set('url', url);
  if (state.settings.extensions?.darkPages) u.searchParams.set('vespera_dark', '1');
  u.searchParams.set('vp', String(previewPrefsMask(docUrl)));
  return u.href;
}
export const isPreviewMode = () => !guestApi() && (window.__VESPERA_PREVIEW__ === true
  || new URLSearchParams(location.search).get('preview') === '1');
const guestApi = () => {
  const guest = window.vespera?.guest;
  return guest && typeof guest.create === 'function' && typeof guest.navigate === 'function' ? guest : null;
};

/* ------------------------------------------------------------------ */
/* Guest registry: one native child browser view per website tab.          */
/* Records outlive individual view bindings (navigating to an         */
/* internal page and back reuses the guest); they are closed when     */
/* the tab closes or sleeps.                                          */
/* ------------------------------------------------------------------ */
const guests = new Map();
let guestListenersInstalled = false;
let overlayObserver = null;
let syncQueued = false;
let overlayCache = null;
let overlayCacheFrame = 0;
let resizeSettleTimer = null;

function guestRecord(tab) {
  let record = guests.get(tab.id);
  if (!record) {
    record = {
      id: tab.id, tab, view: null, handlers: null, created: false, creating: null,
      url: '', visible: false, boundsKey: '', history: [], historyIndex: -1,
      desiredVisible: false, desiredBounds: null, desiredKey: '',
      syncPending: false, syncAttempts: 0, syncRetryTimer: null,
      canGoBack: null, canGoForward: null, muted: false, fullscreen: false, resizeObserver: null, pollTimer: null,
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
  'dialog[open]', '.palette-overlay', '.settings-popup',
].join(',');
// Small overlays shrink the guest around them instead of hiding/blanking
// the page. Audit (1.4.2): .popover = Shields, lock/site-info, extension
// action; .menu = main menu, downloads, profile, extensions, tab search,
// group editor, context menus; #suggestions = omnibox suggestions;
// .tab-hovercard = tab hover preview; .rail-reveal = hidden-rail edge
// button (the guest must not cover the only way back). Centre modals
// (palette, settings popup, confirm/password/tour/whats-new dialogs)
// are BLOCKING above: the guest hides, then restores on close. Toasts
// and the autofill offer take a capped bottom inset in computeOverlayState.
// In-flow bars (find bar, store banner, bookmarks bar) shrink the
// placeholder itself, so they need no inset.
const INSET_OVERLAYS = '.popover, .menu, #suggestions:not(.hidden), .tab-hovercard, .rail-reveal:not([hidden]), .vespera-tooltip';
function overlayState() {
  // Cache per animation frame: syncGuest runs per guest and each call did
  // querySelectorAll + getBoundingClientRect (layout thrash on resize).
  const frame = Math.floor(performance.now() / 16);
  if (overlayCache && overlayCacheFrame === frame) return overlayCache;
  const result = computeOverlayState();
  overlayCache = result; overlayCacheFrame = frame;
  return result;
}
function computeOverlayState() {
  const blocking = Boolean(document.querySelector(BLOCKING_OVERLAYS))
    || document.getElementById('app')?.classList.contains('hidden');
  // Toasts and the autofill offer sit at the bottom edge: shrink the
  // guest to make room instead of hiding the page behind them.
  let insetBottom = 0;
  for (const el of document.querySelectorAll('.password-offer, .toasts .toast:not(.out)')) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0) insetBottom = Math.max(insetBottom, Math.ceil(innerHeight - rect.top) + 8);
  }
  // Never blank more than a third of the page for toasts: the stack is
  // capped/deduped in toasts.js, and this is the hard backstop. When the
  // last toast is removed the MutationObserver re-syncs and the guest
  // returns to full placeholder bounds.
  insetBottom = Math.min(insetBottom, Math.floor(innerHeight / 3));
  const overlayRects = [...document.querySelectorAll(INSET_OVERLAYS)]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }));
  return { blocking, insetBottom, overlayRects };
}

function placeholderBounds(record) {
  // HTML5 fullscreen: guest fills the whole window (chrome hidden via
  // body.guest-fullscreen), not just the placeholder under the toolbar.
  if (record.fullscreen) {
    return { x: 0, y: 0, width: Math.max(1, innerWidth), height: Math.max(1, innerHeight) };
  }
  const frame = record.view?.querySelector('.guest-placeholder');
  const rect = frame?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    const { insetBottom, overlayRects } = overlayState();
    // Deterministic inset (overlay-inset.mjs): the side comes from the
    // overlay's position only — right-anchored panels (Shields,
    // downloads, menu) always inset right, lock/site-info left,
    // toasts bottom, suggestions/hover top with a hard cap — never the
    // old cheapest-area side that flipped as a panel grew. No overlay
    // means the full placeholder rect, so closing restores exactly.
    // An overlay no feasible inset can reveal reports blocking and the
    // guest hides rather than covering it.
    return insetGuestBounds(
      { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      overlayRects || [], insetBottom);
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

/** Guest commands resolve { ok:false } instead of throwing on failure. */
async function guestCall(fn) {
  const result = await fn();
  if (result && typeof result === 'object' && result.ok === false) {
    throw new Error(result.message || result.reason || 'Guest command failed.');
  }
  return result;
}

/**
 * Reconcile the native guest with what the UI wants.
 *
 * `record.visible` / `record.boundsKey` are CONFIRMED native state: they
 * only flip after the native call succeeds. The old code flipped them
 * optimistically and swallowed failures, so one failed hide (e.g. while
 * the Shields panel opened) left the guest compositing over the panel
 * forever — no later sync ever retried, because the record already
 * believed it was hidden. Failures now retry with backoff, and a desired
 * state that changes mid-flight is re-synced when the flight settles.
 */
function syncGuest(record, { retry = false } = {}) {
  const guest = guestApi();
  if (!guest || !record.created) return;
  const bounds = placeholderBounds(record);
  const shouldShow = Boolean(
    record.view?.isConnected
    && !record.view.classList.contains('hidden')
    && bounds && bounds.width > 0 && bounds.height > 0 && !bounds.blocking
    && document.visibilityState !== 'hidden'
    && (record.fullscreen || !overlayState().blocking),
  );
  const boundsKey = shouldShow && bounds
    ? `${bounds.x},${bounds.y},${bounds.width},${bounds.height}` : '';
  const desiredKey = `${shouldShow ? 'show' : 'hide'}|${boundsKey}`;
  if (desiredKey !== record.desiredKey) {
    record.desiredKey = desiredKey;
    record.syncAttempts = 0; // a new goal gets a fresh retry budget
    clearTimeout(record.syncRetryTimer);
    record.syncRetryTimer = null;
  } else if (!retry && record.syncRetryTimer) {
    return; // a retry for this exact goal is already scheduled
  }
  record.desiredVisible = shouldShow;
  record.desiredBounds = shouldShow ? bounds : null;
  if (record.syncPending) {
    // Watchdog: a native bounds/show/hide call that never settles must
    // not wedge every later sync — that left the guest compositing over
    // the settings popup (only its header, above the guest, visible).
    // After a beat, abandon the flight; its settle is generation-guarded
    // and the retry below reconciles against the latest goal.
    if (Date.now() - (record.syncStartedAt || 0) < 900) return;
    record.syncPending = false;
    record.syncGeneration = (record.syncGeneration || 0) + 1;
  }
  const needsBounds = shouldShow && boundsKey !== record.boundsKey;
  const needsVisibility = shouldShow !== record.visible;
  if (!needsBounds && !needsVisibility) { record.syncAttempts = 0; return; }

  record.syncPending = true;
  record.syncStartedAt = Date.now();
  const generation = (record.syncGeneration = (record.syncGeneration || 0) + 1);
  const goalKey = desiredKey;
  // Bound each native call too: a hung invoke becomes a retryable
  // failure instead of a permanently pending sync.
  const bounded = (fn) => Promise.race([
    guestCall(fn),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Guest sync timed out.')), 900)),
  ]);
  (async () => {
    try {
      if (shouldShow) {
        if (needsBounds) {
          await bounded(() => guest.bounds(record.id, bounds));
          record.boundsKey = boundsKey;
        }
        if (!record.visible) {
          await bounded(() => guest.show(record.id));
          record.visible = true;
        }
      } else if (record.visible) {
        await bounded(() => guest.hide(record.id));
        record.visible = false;
        record.boundsKey = '';
      }
      record.syncAttempts = 0;
    } catch {
      // A timed-out call may still land natively after we give up on
      // it, so assume the opposite of the goal: the retry then always
      // re-issues show/hide instead of believing a stale confirmed
      // state and leaving the guest over (or under) an overlay.
      if (goalKey.startsWith('hide')) record.visible = true;
      else { record.visible = false; record.boundsKey = ''; }
      // Confirmed state is untouched, so the next sync still knows the
      // guest is in the wrong state. Retry with backoff (bounded); a
      // changed goal resets the budget above.
      record.syncAttempts += 1;
      if (record.syncAttempts <= 8 && record.created && record.desiredKey === goalKey) {
        const delay = Math.min(2000, 100 * 2 ** (record.syncAttempts - 1));
        clearTimeout(record.syncRetryTimer);
        record.syncRetryTimer = setTimeout(() => {
          record.syncRetryTimer = null;
          syncGuest(record, { retry: true });
        }, delay);
      }
    } finally {
      if (record.syncGeneration !== generation) return; // abandoned flight
      record.syncPending = false;
      // The goal moved while we were in flight (panel opened/closed,
      // resize): reconcile against the latest desired state now.
      if (record.created && record.desiredKey !== goalKey) syncGuest(record);
    }
  })();
}
let syncFrame = null;
export function syncGuests(immediate = false) {
  const run = () => {
    syncQueued = false;
    syncFrame = null;
    // Never reuse overlay state from before this frame's DOM change:
    // a popover (lock/Shields/menu/palette) closing in the same frame
    // bucket left blocking=true cached, no later sync ran, and the
    // guest stayed hidden — whole page blank behind/after the panel.
    overlayCache = null;
    for (const record of guests.values()) syncGuest(record);
  };
  if (immediate) {
    // Overlay open/close (settings popup, palette, popovers) syncs NOW,
    // not next frame: the guest must be gone before the modal paints
    // and back the moment it closes, not a frame later.
    if (syncFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncFrame);
    run();
    return;
  }
  if (syncQueued) return;
  syncQueued = true;
  const schedule = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
  syncFrame = schedule(run);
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
    else {
      // The native guest emits no favicon field, so synthesize the
      // conventional location; the tab strip falls back to a letter
      // tile if this 404s.
      try {
        const u = new URL(payload?.url || record.url || '');
        if (u.protocol === 'https:' || u.protocol === 'http:') {
          record.handlers?.onFavicon?.(`https://${u.hostname}/favicon.ico`);
        }
      } catch { /* internal/about URL: no favicon to synthesize */ }
    }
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
  const applyFullscreen = (record, active) => {
    if (!record || record.fullscreen === active) return;
    record.fullscreen = active;
    document.body.classList.toggle('guest-fullscreen',
      [...guests.values()].some((r) => r.fullscreen));
    syncGuests(true);
    setTimeout(() => syncGuests(true), 150);
    setTimeout(() => syncGuests(true), 450);
  };
  window.vespera.on('guest:fullscreen', (payload) => {
    applyFullscreen(recordFor(payload), Boolean(payload?.active));
  });
  // Poll fallback: the fullscreenchange report can be swallowed inside
  // a fullscreen element (YouTube), leaving browser bars visible. Poll
  // the visible guest's real fullscreen state and hide chrome here.
  setInterval(async () => {
    const guest = guestApi();
    if (!guest || typeof guest.fullscreenState !== 'function') return;
    const record = [...guests.values()].find((r) => r.created && r.visible);
    if (!record) return;
    try {
      const result = await guest.fullscreenState(record.id);
      if (result?.ok) applyFullscreen(record, Boolean(result.active));
    } catch { /* guest gone mid-poll */ }
  }, 700);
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
  window.vespera.on('guest:context', (payload) => {
    const record = recordFor(payload);
    if (!record || !payload?.data) return;
    try {
      const info = JSON.parse(decodeURIComponent(escape(atob(payload.data))));
      const rect = record.view?.querySelector('.guest-placeholder')?.getBoundingClientRect();
      record.handlers?.onContext?.(
        { link: info.link || '', image: info.image || '', selection: info.selection || '' },
        (rect?.left || 0) + (Number(info.x) || 0), (rect?.top || 0) + (Number(info.y) || 0));
    } catch { /* malformed context payload */ }
  });
  window.vespera.on('guest:found', (payload) => {
    const record = recordFor(payload);
    if (record && payload?.result) record.handlers?.onFound?.(payload.result);
  });
  window.addEventListener('resize', () => {
    syncGuests(); // rAF-coalesced: at most one bounds sync per frame
    clearTimeout(resizeSettleTimer);
    resizeSettleTimer = setTimeout(syncGuests, 120); // final exact bounds after resize/maximize settles
  }, { passive: true });
  window.visualViewport?.addEventListener('resize', syncGuests);
  document.addEventListener('visibilitychange', syncGuests);
  // Popover open/close (lock, Shields, menus) announces itself so the
  // guest hides/restores even if a mutation batch was coalesced.
  window.addEventListener('vespera:overlay-changed', () => syncGuests(true));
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

function windowControl(action) {
  const fn = window.vespera?.window?.[action];
  if (typeof fn !== 'function') return Promise.resolve(false);
  return Promise.resolve()
    .then(() => fn.call(window.vespera.window))
    .then(() => true)
    .catch((err) => {
      console.error(`[vespera] window ${action} failed`, err);
      return false;
    });
}

const previewHistory = new WeakMap();
function previewHist(frame) {
  let h = previewHistory.get(frame);
  if (!h) { h = { entries: [], index: -1, url: '' }; previewHistory.set(frame, h); }
  return h;
}
function bindPreview(view, tab, handlers) {
  const frame = view.querySelector('.preview-frame');
  const controller = new AbortController();
  const options = { signal: controller.signal };
  frame.addEventListener('load', () => { handlers.onLoading?.(false); if (tab.muted) frame.contentWindow?.postMessage({ type: 'vespera:mute', muted: true }, '*'); }, options);
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (d.type === 'vespera:page') {
      if (typeof d.title === 'string') handlers.onTitle?.(d.title.slice(0, 500));
      if (typeof d.url === 'string' && /^https?:/.test(d.url)) {
        const h = previewHist(frame);
        if (h.entries[h.index] !== d.url) { h.entries = h.entries.slice(0, h.index + 1); h.entries.push(d.url); h.index = h.entries.length - 1; }
        h.url = d.url; handlers.onUrl?.(d.url);
      }
      handlers.onLoading?.(false);
      if (d.error) handlers.onError?.(String(d.error).slice(0, 300));
    } else if (d.type === 'vespera:audio') handlers.onAudioState?.({ audible: Boolean(d.audible) });
    else if (d.type === 'vespera:navigate' && typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) handlers.onLink?.(d.url, Boolean(d.newTab), d.foreground !== false, d.gesture || '');
    else if (d.type === 'vespera:context') { const r = frame.getBoundingClientRect(); const z = tab.zoom || 1; handlers.onContext?.({ link: d.link, image: d.image, selection: d.selection }, r.left + (Number(d.x) || 0) * z, r.top + (Number(d.y) || 0) * z); }
    else if (d.type === 'vespera:shield' && ['tracker', 'ad'].includes(d.kind)) handlers.onShield?.(d.kind, Math.max(0, Math.min(1000, Number(d.count) || 0)));
    else if (d.type === 'vespera:download') handlers.onDownload?.(d.url, d.name);
    else if (d.type === 'vespera:found' && d.result) handlers.onFound?.({ matches: Math.max(0, Math.min(100000, Number(d.result.matches) || 0)), activeMatchOrdinal: Number(d.result.activeMatchOrdinal) || 0, query: typeof d.result.query === 'string' ? d.result.query.slice(0, 250) : undefined });
    else if (d.type === 'vespera:shortcut' && typeof d.action === 'string' && /^[a-z0-9-]{1,32}$/.test(d.action)) handlers.onShortcut?.(d.action);
  }, options);
  return () => controller.abort();
}
export const platform = {
  /** Desktop app (Tauri shell exposes window.vespera). */
  get isDesktop() { return typeof window.vespera === 'object' && window.vespera !== null; },
  /** True when native child browser views exist (desktop app). */
  get hasGuest() { return Boolean(guestApi()); },
  get isPreview() { return isPreviewMode(); },
  get isPrivate() { return Boolean(window.vespera?.window?.isPrivate); },
  // Return the bridge promise (resolved true/false) instead of dropping
  // it through optional chaining — a rejected invoke used to vanish, so
  // dead window buttons looked identical to working ones.
  minimize() { return windowControl('minimize'); },
  maximize() { return windowControl('maximize'); },
  close() { return windowControl('close'); },
  syncGuests,
  inner(view) { return view?.querySelector('.content-frame') || null; },
  isGuestView(view) { return Boolean(view?.querySelector?.('.guest-placeholder, .preview-frame')); },
  contentsId(view) {
    const record = recordForView(view);
    return record?.created ? record.id : null;
  },
  closeGuest(tabId) {
    const record = guests.get(String(tabId));
    if (!record) return;
    guests.delete(String(tabId));
    clearInterval(record.pollTimer);
    clearTimeout(record.syncRetryTimer);
    record.syncRetryTimer = null;
    record.resizeObserver?.disconnect();
    if (record.created) Promise.resolve(guestApi()?.close(record.id)).catch(() => {});
  },
  setAudioMuted(view, muted) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf?.contentWindow) { try { pf.contentWindow.postMessage({ type: 'vespera:mute', muted: Boolean(muted) }, '*'); return true; } catch { return false; } }
    const record = recordForView(view);
    if (record) {
      record.muted = Boolean(muted);
      applyGuestMute(record);
      return true;
    }
    return false;
  },
  async memoryBytes() {
    if (!this.isDesktop || typeof window.vespera?.app?.tabMemory !== 'function') return null;
    try {
      // Tauri reports the memory of Vespera's native process; there is no
      // honest per-tab figure for browser-view guests.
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
    // Native guest: capture inside the page via guest_capture
    // (eval_with_callback returns the serialised visible page). This is
    // the real page thumbnail for tab hover — previously native tabs
    // returned null here and hover showed a letter tile / broken image.
    const record = recordForView(view);
    if (record?.created && typeof window.vespera?.guest?.capture === 'function') {
      try {
        const result = await window.vespera.guest.capture(record.id);
        const image = typeof result === 'string' ? result : result?.image;
        if (result?.ok !== false && typeof image === 'string'
          && /^data:image\/(svg\+xml|png|jpeg|webp)[;,]/.test(image) && image.length <= 600000) {
          return image;
        }
      } catch { /* fall through to the DOM snapshot / site card */ }
      return null;
    }
    // Real snapshot of what the UI layer can see: internal Vespera pages
    // and web-preview frames are DOM, so clone the visible view with
    // computed styles inlined into an SVG image.
    try {
      const root = view?.querySelector?.('.content-frame') || view;
      if (!root || root.classList?.contains('guest-placeholder')) return null;
      const rect = root.getBoundingClientRect();
      if (rect.width < 50 || rect.height < 50) return null;
      const clone = root.cloneNode(true);
      const srcEls = [root, ...root.querySelectorAll('*')].slice(0, 600);
      const dstEls = [clone, ...clone.querySelectorAll('*')].slice(0, 600);
      const props = ['display','position','width','height','margin','padding','background','background-color','background-image','color','font','font-size','font-weight','line-height','border','border-radius','flex','flex-direction','align-items','justify-content','gap','grid-template-columns','overflow','opacity','text-align','box-sizing'];
      srcEls.forEach((el, i) => {
        const dst = dstEls[i]; if (!dst) return;
        try {
          const cs = getComputedStyle(el);
          dst.setAttribute('style', props.map(k => `${k}:${cs.getPropertyValue(k)}`).join(';'));
          dst.removeAttribute('id');
        } catch { /* skip element */ }
      });
      clone.querySelectorAll('script,iframe,video,canvas').forEach(el => el.remove());
      const w = Math.round(rect.width), h = Math.round(rect.height);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;overflow:hidden">${new XMLSerializer().serializeToString(clone)}</div></foreignObject></svg>`;
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    } catch { return null; }
  },
  createView(tab) {
    const wrapper = document.createElement('div');
    wrapper.className = 'web-frame';
    wrapper.dataset.tabId = tab.id;
    // Placeholder: the native browser view is positioned over this box.
    const frame = document.createElement('div');
    frame.className = 'content-frame guest-placeholder';
    frame.dataset.guestId = tab.id;
    frame.setAttribute('role', 'document');
    frame.setAttribute('aria-label', 'Website: ' + tab.title);
    frame.tabIndex = -1;
    if (!this.hasGuest && isPreviewMode()) {
      const iframe = document.createElement('iframe');
      iframe.className = 'content-frame preview-frame';
      iframe.dataset.guestId = tab.id;
      iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-downloads allow-modals');
      iframe.setAttribute('referrerpolicy', 'no-referrer');
      iframe.setAttribute('allow', 'fullscreen');
      iframe.setAttribute('title', 'Website: ' + tab.title);
      wrapper.appendChild(iframe);
      return wrapper;
    }
    if (!this.hasGuest) {
      frame.classList.add('guest-unavailable');
      frame.innerHTML = '<div class="guest-unavailable-card"><h1>Websites open in the Vespera app</h1><p>Open Vespera desktop for native browser views, or run the web preview (<code>npm run preview</code>) to browse here through the privacy proxy.</p></div>';
    }
    wrapper.appendChild(frame);
    return wrapper;
  },
  bindView(view, tab, handlers) {
    if (view?.querySelector?.('.preview-frame')) return bindPreview(view, tab, handlers);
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
    return () => {};
  },
  navigateView(view, url, { reuseIfSame = false } = {}) {
    const preview = view?.querySelector?.('.preview-frame');
    if (preview) {
      const h = previewHist(preview);
      if (reuseIfSame && h.url === url && preview.src) return;
      h.url = url;
      preview.src = proxyUrl(url, url);
      return;
    }
    const frame = this.inner(view);
    if (!frame) return;
    if (frame.classList.contains('guest-placeholder')) {
      const guest = guestApi();
      const record = recordForView(view);
      if (!record) return;
      if (!guest) { record.url = url; record.handlers?.onLoading?.(false); return; }
      record.handlers?.onLoading?.(true);
      if (!record.created) {
        record.created = true;
        record.url = url;
        record.history = [url];
        record.historyIndex = 0;
        const bounds = placeholderBounds(record) || fallbackBounds();
        const createOnce = () => Promise.resolve(guest.create(record.id, url, this.isPrivate, bounds))
          .then((result) => {
            if (result && typeof result === 'object' && result.ok === false) {
              throw new Error(result.message || 'This page could not be opened in the desktop browser view.');
            }
          });
        // Search (Startpage etc.) opens in the native guest, never the
        // proxy. One retry before any error fallback: a transient
        // create failure must not become "page couldn't be opened".
        record.creating = createOnce()
          .catch(() => new Promise((r) => setTimeout(r, 350)).then(createOnce))
          .then(() => {
            record.boundsKey = ''; record.visible = true; record.desiredKey = '';
            syncGuest(record);
          })
          .catch((err) => {
            record.created = false;
            record.handlers?.onError?.(err?.message || 'This page could not be opened in the desktop browser view.');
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
          .then((result) => {
            if (result && typeof result === 'object' && result.ok === false) {
              throw new Error(result.message || 'No guest tab.');
            }
            syncGuest(record);
          })
          .catch(() => {
            // The guest view is gone (closed/crashed): recreate it for
            // this navigation instead of leaving the tab loading until
            // the error fallback fires. This is the Startpage-search
            // "page couldn't be opened" path.
            record.created = false;
            record.visible = false;
            record.boundsKey = '';
            this.navigateView(view, url);
          });
      }
      syncGuests();
      return;
    }
  },
  canGoBack(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf) return previewHist(pf).index > 0;
    const record = recordForView(view);
    if (!record?.created) return false;
    return record.canGoBack ?? record.historyIndex > 0;
  },
  canGoForward(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf) { const h = previewHist(pf); return h.index < h.entries.length - 1; }
    const record = recordForView(view);
    if (!record?.created) return false;
    return record.canGoForward ?? record.historyIndex < record.history.length - 1;
  },
  back(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf) { const h = previewHist(pf); if (h.index <= 0) return false; h.index -= 1; h.url = h.entries[h.index]; pf.src = proxyUrl(h.url, h.url); return true; }
    const record = recordForView(view);
    if (!record?.created || !this.canGoBack(view)) return false;
    record.handlers?.onLoading?.(true);
    record.navChain = Promise.resolve(record.navChain)
      .then(() => guestApi().back(record.id))
      .then((r) => { if (r && r.ok === false) record.handlers?.onLoading?.(false); })
      .catch(() => record.handlers?.onLoading?.(false));
    return true;
  },
  forward(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf) { const h = previewHist(pf); if (h.index >= h.entries.length - 1) return false; h.index += 1; h.url = h.entries[h.index]; pf.src = proxyUrl(h.url, h.url); return true; }
    const record = recordForView(view);
    if (!record?.created || !this.canGoForward(view)) return false;
    record.handlers?.onLoading?.(true);
    record.navChain = Promise.resolve(record.navChain)
      .then(() => guestApi().forward(record.id))
      .then((r) => { if (r && r.ok === false) record.handlers?.onLoading?.(false); })
      .catch(() => record.handlers?.onLoading?.(false));
    return true;
  },
  reload(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf) { const h = previewHist(pf); if (h.url) pf.src = proxyUrl(h.url, h.url); return true; }
    const record = recordForView(view);
    if (record?.created) {
      record.handlers?.onLoading?.(true);
      Promise.resolve(guestApi().reload(record.id)).catch(() => {});
      return true;
    }
    return false;
  },
  /** Give the page keyboard focus so site shortcuts work without an extra click. */
  focus(view) {
    try { this.inner(view)?.focus({ preventScroll: true }); } catch { /* view not attached yet */ }
    syncGuests();
  },
  stop(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf) { pf.src = 'about:blank'; return; }
    const record = recordForView(view);
    if (record?.created) { Promise.resolve(guestApi().stop(record.id)).catch(() => {}); return; }
  },
  async evalInPage(view, script) {
    const record = recordForView(view);
    if (record) return evalGuest(record, script);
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
    if (view) {
      view.style.setProperty('--page-zoom', factor);
      view.style.zoom = factor;
    }
  },
  find(view, text, opts = {}) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf?.contentWindow) { try { pf.contentWindow.postMessage({ type: 'vespera:find', text: String(text || '').slice(0, 250), forward: opts.forward !== false, findNext: Boolean(opts.findNext) }, '*'); } catch {} return; }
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
  },
  stopFind(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf?.contentWindow) { try { pf.contentWindow.postMessage({ type: 'vespera:find-clear' }, '*'); } catch {} return; }
    const record = recordForView(view);
    if (record?.created) {
      evalGuest(record, `window.getSelection()?.removeAllRanges?.()`).catch(() => {});
      record.handlers?.onFound?.({ matches: 0, activeMatchOrdinal: 0, query: '' });
      return;
    }
  },
  print(view) {
    const pf = view?.querySelector?.('.preview-frame');
    if (pf?.contentWindow) { try { pf.contentWindow.postMessage({ type: 'vespera:print' }, '*'); return true; } catch { return false; } }
    const record = recordForView(view);
    if (record?.created) {
      evalGuest(record, `window.print()`).catch(() => {});
      return true;
    }
    return false;
  },
  download(url) {
    const safe = safeTabUrl(url, { allowFile: this.isDesktop });
    if (!safe) return false;
    if (window.vespera?.app?.download) { window.vespera.app.download(safe).catch(() => {}); return true; }
    return false; // downloads run in the desktop app
  },
};
