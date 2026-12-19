/** Platform bridge. Website frames are isolated from the privileged browser UI. */
import { state } from './state.js';
import { safeTabUrl } from '../../shared/privacy-utils.mjs';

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

export const platform = {
  // "Desktop app" — true for both the legacy Electron shell and the Tauri
  // shell (window.vespera is exposed by either). Gates Inspect, extension
  // installs, private windows and other desktop-only UI.
  get isElectron() { return typeof window.vespera === 'object' && window.vespera !== null; },
  // True only when real Chromium <webview> frames exist. The Tauri shell is a
  // desktop app but renders pages in sandboxed iframes through the proxy.
  get hasWebview() {
    return typeof window.process === 'object' && window.process !== null && typeof window.process?.versions?.electron === 'string';
  },
  get isPrivate() { return Boolean(window.vespera?.window?.isPrivate); },
  minimize() { window.vespera?.window?.minimize(); },
  maximize() { window.vespera?.window?.maximize(); },
  close() { window.vespera?.window?.close(); },
  inner(view) { return view?.querySelector('.content-frame') || null; },
  isWebview(view) { return this.inner(view)?.tagName === 'WEBVIEW'; },
  contentsId(view) {
    const frame = this.inner(view);
    if (!frame || typeof frame.getWebContentsId !== 'function') return null;
    try { return frame.getWebContentsId(); } catch { return null; }
  },
  setAudioMuted(view, muted) {
    const frame = this.inner(view);
    if (frame?.tagName === 'WEBVIEW') {
      try { if (typeof frame.setAudioMuted === 'function') { frame.setAudioMuted(Boolean(muted)); return true; } } catch {}
      return false;
    }
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
      try { frame.contentWindow.postMessage({ type: 'vespera:mute', muted: Boolean(muted) }, '*'); return true; } catch {}
    }
    return false;
  },
  async memoryBytes(view) {
    if (!this.isElectron || typeof window.vespera?.app?.tabMemory !== 'function') return null;
    const frame = this.inner(view);
    try {
      // Legacy Electron can report a webContents renderer by id. Tauri exposes
      // the memory of Vespera's native process instead, which also works for
      // its sandboxed iframe tabs and internal pages.
      const contentsId = frame?.tagName === 'WEBVIEW' && typeof frame.getWebContentsId === 'function'
        ? frame.getWebContentsId()
        : undefined;
      const result = await window.vespera.app.tabMemory(contentsId);
      return result?.ok && Number.isFinite(result.bytes) && result.bytes >= 0 ? result.bytes : null;
    } catch { return null; }
  },
  /** Memory reading plus its honest scope label for the context we run in. */
  async memoryInfo(view) {
    const bytes = await this.memoryBytes(view);
    if (bytes !== null) return { bytes, label: 'app process' };
    // The hosted preview runs inside the user's browser, so the only real
    // figure available is that browser's JS heap. Never present it as per-tab.
    try {
      const heap = globalThis.performance?.memory?.usedJSHeapSize;
      if (Number.isFinite(heap) && heap > 0) return { bytes: heap, label: 'browser JS heap' };
    } catch { /* not exposed by this browser */ }
    return null;
  },
  async capturePreview(view) {
    const frame = this.inner(view);
    if (frame?.tagName === 'IFRAME' && frame.contentWindow) {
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
    }
    if (frame?.tagName !== 'WEBVIEW' || typeof frame.capturePage !== 'function') return null;
    try {
      const image = await frame.capturePage();
      if (!image || image.isEmpty?.()) return null;
      const size = image.getSize?.();
      if (size?.width && size?.height && typeof image.resize === 'function') {
        const scale = Math.min(320 / size.width, 180 / size.height, 1);
        return image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }).toDataURL();
      }
      return image.toDataURL?.() || null;
    } catch { return null; }
  },
  createView(tab) {
    const wrapper = document.createElement('div');
    wrapper.className = 'web-frame';
    wrapper.dataset.tabId = tab.id;
    let frame;
    if (this.hasWebview) {
      frame = document.createElement('webview');
      frame.setAttribute('partition', this.isPrivate ? 'incognito' : 'persist:vespera');
      frame.setAttribute('allowpopups', '');
    } else {
      frame = document.createElement('iframe');
      // The app binds load and message handlers before navigateView assigns src.
      // A fast proxy error can otherwise post its only error message too early.
      // Never combine allow-scripts with allow-same-origin for proxied websites.
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-downloads allow-modals');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('allow', 'fullscreen');
    }
    frame.className = 'content-frame';
    frame.setAttribute('title', 'Website: ' + tab.title);
    wrapper.appendChild(frame);
    return wrapper;
  },
  bindView(view, tab, handlers) {
    const frame = this.inner(view);
    const controller = new AbortController();
    const options = { signal: controller.signal };
    if (frame.tagName === 'WEBVIEW') {
      const reportAudio = (hint) => {
        let audible;
        try { if (typeof frame.isCurrentlyAudible === 'function') audible = frame.isCurrentlyAudible(); } catch {}
        if (typeof audible !== 'boolean') audible = hint;
        if (typeof audible === 'boolean') handlers.onAudioState?.({ audible });
      };
      frame.addEventListener('dom-ready', () => { frame.dataset.domReady = '1'; if (tab.muted) this.setAudioMuted(view, true); reportAudio(false); }, options);
      frame.addEventListener('audio-state-changed', (e) => reportAudio(typeof e.audible === 'boolean' ? e.audible : e.detail?.audible), options);
      frame.addEventListener('media-started-playing', () => reportAudio(true), options);
      frame.addEventListener('media-paused', () => reportAudio(false), options);
      frame.addEventListener('did-start-loading', () => handlers.onLoading(true), options);
      frame.addEventListener('did-stop-loading', () => handlers.onLoading(false), options);
      frame.addEventListener('page-title-updated', (e) => handlers.onTitle(e.title), options);
      frame.addEventListener('did-navigate', (e) => handlers.onUrl(e.url), options);
      frame.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) handlers.onUrl(e.url); }, options);
      frame.addEventListener('page-favicon-updated', (e) => { if (e.favicons?.[0]) handlers.onFavicon(e.favicons[0]); }, options);
      frame.addEventListener('did-fail-load', (e) => {
        if (e.errorCode !== -3 && e.isMainFrame) handlers.onError(e.errorDescription || 'Failed to load page', e.errorCode);
      }, options);
      frame.addEventListener('ipc-message', (event) => {
        if (event.channel !== 'vespera:open-link') return;
        const request = event.args?.[0];
        if (!request || request.newTab !== true) return;
        const url = safeTabUrl(request.url, { allowFile: true });
        if (!url) return;
        const parsed = new URL(url);
        if (!['http:', 'https:', 'file:'].includes(parsed.protocol) || parsed.username || parsed.password) return;
        const gesture = request.gesture === 'middle' || request.gesture === 'modifier' ? request.gesture : '';
        handlers.onLink?.(url, true, request.foreground !== false, gesture);
      }, options);
      frame.addEventListener('found-in-page', (e) => handlers.onFound?.(e.result), options);
    } else {
      frame.addEventListener('load', () => {
        handlers.onLoading(false);
        if (tab.muted) this.setAudioMuted(view, true);
      }, options);
      const onMessage = (e) => {
        // Only this tab's opaque-origin frame may report its navigation.
        if (e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
        const data = e.data;
        if (data.type === 'vespera:page') {
          if (typeof data.title === 'string') handlers.onTitle(data.title.slice(0, 500));
          if (typeof data.url === 'string' && /^https?:/.test(data.url)) handlers.onUrl(data.url);
          handlers.onLoading(false);
          if (data.error) handlers.onError(String(data.error).slice(0, 300));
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
    }
    return () => controller.abort();
  },
  navigateView(view, url) {
    const frame = this.inner(view);
    if (!frame) return;
    if (frame.tagName === 'WEBVIEW') {
      // Electron throws if loadURL is called before dom-ready; the src
      // attribute is the supported way to start the first navigation.
      if (frame.dataset.domReady) { try { frame.loadURL(url).catch(() => {}); } catch { frame.setAttribute('src', url); } }
      else frame.setAttribute('src', url);
    }
    else frame.src = proxyUrl(url, url);
  },
  canGoBack(view) { const f = this.inner(view); try { return f?.tagName === 'WEBVIEW' && Boolean(f.dataset.domReady) && f.canGoBack(); } catch { return false; } },
  canGoForward(view) { const f = this.inner(view); try { return f?.tagName === 'WEBVIEW' && Boolean(f.dataset.domReady) && f.canGoForward(); } catch { return false; } },
  reload(view) {
    const frame = this.inner(view);
    if (!frame) return;
    if (frame.tagName === 'WEBVIEW') { try { if (frame.dataset.domReady) frame.reload(); else frame.setAttribute('src', frame.getAttribute('src') || 'about:blank'); } catch {} }
    else frame.src = frame.getAttribute('src'); // Actually reload; never synthesize a load event.
  },
  /** Give the page keyboard focus so site shortcuts (YouTube's F, Space, arrows) work without an extra click. */
  focus(view) { try { this.inner(view)?.focus(); } catch { /* view not attached yet */ } },
  stop(view) { const f = this.inner(view); if (f?.tagName === 'WEBVIEW') { try { if (f.dataset.domReady) f.stop(); } catch {} } else f?.setAttribute('src', 'about:blank'); },
  async injectCss(view, css, key = '__vespera_cosmetic') {
    const f = this.inner(view);
    if (f?.tagName !== 'WEBVIEW') return;
    try {
      if (css) await f.insertCSS(css);
      else await f.removeInsertedCSS(await f.executeJavaScript(`window[${JSON.stringify(key)}] || ''`));
    } catch { /* A navigation may have detached the frame. */ }
  },
  async setZoom(view, factor) {
    const f = this.inner(view);
    if (f?.tagName === 'WEBVIEW') { try { if (f.dataset.domReady) f.setZoomFactor?.(factor); } catch {} return; }
    else if (view) {
      view.style.setProperty('--page-zoom', factor);
      if (f) { f.style.width = `${100 / factor}%`; f.style.height = `${100 / factor}%`; f.style.transform = `scale(${factor})`; }
      else { view.style.zoom = factor; }
    }
  },
  find(view, text, opts = {}) {
    const f = this.inner(view);
    if (f?.tagName === 'WEBVIEW') {
      try {
        if (!f.dataset.domReady) return;
        if (text) f.findInPage?.(text, opts);
        else f.stopFindInPage?.('clearSelection');
      } catch {}
    } else if (f?.tagName === 'IFRAME' && f.contentWindow) {
      try { f.contentWindow.postMessage({ type: 'vespera:find', text: String(text || '').slice(0, 250), forward: opts.forward !== false, findNext: Boolean(opts.findNext) }, '*'); } catch {}
    }
  },
  stopFind(view) {
    const f = this.inner(view);
    if (f?.tagName === 'WEBVIEW') { try { if (f.dataset.domReady) f.stopFindInPage?.('clearSelection'); } catch {} }
    else if (f?.tagName === 'IFRAME' && f.contentWindow) { try { f.contentWindow.postMessage({ type: 'vespera:find-clear' }, '*'); } catch {} }
  },
  print(view) {
    const f = this.inner(view);
    if (f?.tagName === 'WEBVIEW') { try { if (f.dataset.domReady) f.print?.(); } catch {} }
    else if (f?.tagName === 'IFRAME' && f.contentWindow) { try { f.contentWindow.postMessage({ type: 'vespera:print' }, '*'); } catch {} }
  },
  download(url) { const f = this.inner(viewOrCurrent()); if (f?.tagName === 'WEBVIEW') { try { if (f.dataset.domReady) f.downloadURL?.(url); } catch {} } },
};
function viewOrCurrent() { return document.querySelector('.web-frame:not(.hidden)'); }
