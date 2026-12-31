/* Vespera Shields — page-level blocking injected at document start into
 * every guest (website) view by guest.rs, before page scripts run.
 *
 * Honest architecture: Tauri/wry exposes no cross-platform network
 * interception hook (only on_navigation for top-level navigations), so
 * this is page-level blocking, like a content script:
 *   - cosmetic filtering: ad containers (incl. YouTube sponsored/promoted
 *     slots and player ad overlays) are hidden by CSS + MutationObserver;
 *   - request guard: fetch / XHR / sendBeacon / WebSocket / script, img
 *     and iframe `src` sets to known ad/tracker domains are stopped
 *     before they leave the page;
 *   - tracking parameters are stripped from links and the current URL.
 * What it cannot do: stop requests the browser engine makes outside page
 * JS (parser-inserted subresources in the first HTML, CSS backgrounds,
 * media segments — e.g. a YouTube in-stream ad served from googlevideo
 * like the video itself), or stop a page that captured the original APIs
 * before this ran / uses a worker. Counts are reported to the shell via
 * vespera-shields:// navigations that on_navigation intercepts.
 *
 * Config arrives as window.__vesperaShieldsConfig (baked in at guest
 * creation) and can be replaced live via __vesperaShields.update(cfg),
 * which the shell evals after every page load and on every prefs save —
 * so toggling Shields / the per-site allowlist applies on the reload the
 * panel already performs, without recreating the guest view. */
(() => {
  if (window.__vesperaShields) {
    if (window.__vesperaShieldsConfig) window.__vesperaShields.update(window.__vesperaShieldsConfig);
    return;
  }

  const YOUTUBE_SELECTORS = [
    'ytd-ad-slot-renderer', 'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer', 'ytd-display-ad-renderer',
    'ytd-companion-slot-renderer', 'ytd-action-companion-ad-renderer',
    'ytd-in-feed-ad-layout-renderer', 'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer', 'ytd-mealbar-promo-renderer',
    '#masthead-ad', '#player-ads', '.ytp-ad-overlay-container',
    '.ytp-ad-text-overlay', '.ytp-ad-image-overlay', '.ytp-ad-player-overlay',
    '.ytp-ad-player-overlay-instream-info', 'ytm-promoted-sparkles-web-renderer',
    'ytm-companion-slot', '.ad-showing .ytp-ad-module',
  ];
  const GENERIC_SELECTORS = [
    'ins.adsbygoogle', '[id^="google_ads"]', '[id^="div-gpt-ad"]',
    '[data-ad-slot]', '[data-ad-client]', '.ad-banner', '.ad-container',
    '.ad-slot', '.adsbox', '.advertisement', '.banner-ad', '.sponsored-post',
    'iframe[src*="doubleclick.net"]', 'iframe[src*="googlesyndication.com"]',
    'iframe[src*="googleadservices.com"]', 'iframe[src*="amazon-adsystem.com"]',
    '[aria-label="Advertisement"]', '[aria-label="Ads by Google"]',
  ];
  /* Path patterns that are ad/tracker endpoints even first-party
   * (YouTube serves /pagead and /api/stats/ads from youtube.com). */
  const PATH_PATTERNS = [
    '/pagead/', '/pagead2/', '/adsense/', '/adsbygoogle', '/show_ad',
    '/show_ads', '/api/stats/ads', '/ptracking', '/gpt.js', 'pubads_impl',
    '/prebid', '/adloader', '/ad-loader', '/fetchads', '/getads?',
    'fbevents.js', 'hotjar-', '/gtag/js', 'googletagmanager.com/gtm.js',
  ];
  const TRACKING_PARAMS = new Set((
    'utm_source utm_medium utm_campaign utm_term utm_content utm_id utm_name ' +
    'utm_cid utm_reader utm_place utm_social fbclid gclid gclsrc dclid gbraid ' +
    'wbraid msclkid ttclid twclid yclid igshid srsltid epik mc_eid mkt_tok ' +
    'vero_id vero_conv rb_clickid s_cid ncid spm scid wt_mc oly_anon_id ' +
    'oly_enc_id _ga _gl ga_source ga_medium ga_term ga_content ga_campaign ' +
    'zanpid irgwc click_id aff_id affiliate_id partner_id ref_src ref_url trk'
  ).split(' '));

  let cfg = window.__vesperaShieldsConfig || {};
  const stats = { ad: 0, tracker: 0, cosmetic: 0, link: 0 };
  const counted = new WeakSet();
  const queue = new Map(); // "kind|domain" -> count
  let flushTimer = null;

  const host = () => location.hostname.toLowerCase();
  const allowlisted = () => (cfg.allowlist || []).some(
    (h) => host() === h || host().endsWith('.' + h));
  const onAuthHost = () => (cfg.authHosts || []).some((h) => host() === h);
  const active = () => cfg.enabled !== false && !allowlisted() && !onAuthHost()
    && /^https?:$/.test(location.protocol);

  function report(kind, domain, count = 1) {
    stats[kind] = (stats[kind] || 0) + count;
    const key = kind + '|' + (domain || '');
    queue.set(key, (queue.get(key) || 0) + count);
    if (!flushTimer) flushTimer = setTimeout(flush, 250);
  }
  function flush() {
    flushTimer = null;
    for (const [key, count] of queue) {
      const [kind, domain] = key.split('|');
      const payload = { kind, domain, count, host: host() };
      try {
        if (typeof window.__vesperaShieldsReport === 'function') {
          window.__vesperaShieldsReport(payload);
        } else {
          const data = btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          const a = document.createElement('a');
          a.href = 'vespera-shields://stat/' + data;
          a.style.display = 'none';
          (document.body || document.documentElement).appendChild(a);
          a.click(); a.remove();
        }
      } catch { /* reporting must never break the page */ }
    }
    queue.clear();
  }

  /* ---- request matching ---- */
  function classify(rawUrl) {
    if (!active()) return null;
    let url;
    try { url = new URL(String(rawUrl), location.href); } catch { return null; }
    if (!/^https?:$/.test(url.protocol) && !/^wss?:$/.test(url.protocol)) return null;
    const target = url.hostname.toLowerCase();
    const firstParty = target === host() || target.endsWith('.' + host())
      || host().endsWith('.' + target);
    const pathHit = PATH_PATTERNS.some((p) => (url.pathname + url.search).includes(p));
    if (pathHit) return { kind: 'ad', domain: target };
    const inList = (list) => (list || []).some(
      (d) => target === d || target.endsWith('.' + d));
    const SOCIAL = ['connect.facebook.net', 'facebook.net', 'platform.twitter.com',
      'platform.x.com', 'platform.linkedin.com', 'snap.licdn.com',
      'instagram.com/embed', 'tiktok.com/embed', 'assets.pinterest.com',
      'widgets.pinterest.com', 'syndication.twitter.com'];
    const isSocial = cfg.blockSocial && SOCIAL.some(
      (d) => target === d || target.endsWith('.' + d) || (target + url.pathname).includes(d));
    if (isSocial && !firstParty) return { kind: 'tracker', domain: target };
    const isAd = inList(cfg.adDomains);
    const isTracker = !isAd && inList(cfg.domains);
    if (!isAd && !isTracker) return null;
    if (isAd && cfg.blockAds === false) return null;
    if (isTracker && cfg.blockTrackers === false) return null;
    /* Standard mode blocks third-party only (first-party content that
     * happens to share a listed domain keeps working); aggressive also
     * blocks first-party matches. Path patterns above always block. */
    if (firstParty && cfg.mode !== 'aggressive') return null;
    return { kind: isAd ? 'ad' : 'tracker', domain: target };
  }

  /* ---- cosmetic filtering ---- */
  let styleEl = null;
  function selectors() {
    const list = [...GENERIC_SELECTORS, ...(cfg.cosmetic || [])];
    if (cfg.blockAnnoyances) list.push(...(cfg.annoyanceCosmetic || []));
    if (/(^|\.)youtube\.com$/.test(host()) || host() === 'youtu.be') {
      list.push(...YOUTUBE_SELECTORS);
    }
    for (const rule of cfg.customCosmetic || []) {
      if (!rule.host || host() === rule.host || host().endsWith('.' + rule.host)) {
        list.push(rule.selector);
      }
    }
    return [...new Set(list)].filter(Boolean);
  }
  function applyCosmetic() {
    if (!active() || cfg.blockAds === false) {
      if (styleEl) styleEl.remove();
      styleEl = null;
      return;
    }
    const css = selectors().join(',\n') + ' { display: none !important; }';
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'vespera-shields-cosmetic';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    if (styleEl.textContent !== css) styleEl.textContent = css;
    scanCosmetic(document);
  }
  function scanCosmetic(root) {
    if (!active() || cfg.blockAds === false || !root.querySelectorAll) return;
    let nodes;
    try { nodes = root.querySelectorAll(selectors().join(',')); } catch { return; }
    for (const el of nodes) {
      if (counted.has(el)) continue;
      counted.add(el);
      el.dataset.vesperaShield = 'hidden';
      report('cosmetic', host());
    }
    /* YouTube player ad: click Skip the moment it is offered. The ad
     * stream itself comes from googlevideo like the video and cannot be
     * network-blocked without killing playback — hiding overlays and
     * skipping is the honest page-level equivalent. */
    if (/(^|\.)youtube\.com$/.test(host())) {
      const skip = document.querySelector(
        '.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern');
      if (skip && !counted.has(skip)) { counted.add(skip); skip.click(); }
    }
  }

  /* ---- request guards (installed once, check active() dynamically) ---- */
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input?.url;
      const hit = url && classify(url);
      if (hit) {
        report(hit.kind, hit.domain);
        const body = '';
        if (typeof Response === 'function') {
          return Promise.resolve(new Response(body, { status: 204, statusText: 'Blocked by Vespera Shields' }));
        }
        return Promise.resolve({ ok: true, status: 204, statusText: 'Blocked by Vespera Shields',
          text: async () => body, json: async () => ({}), headers: new Headers() });
      }
      return origFetch.apply(this, arguments);
    };
  }

  const XHR = window.XMLHttpRequest;
  if (XHR?.prototype) {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      this.__vesperaUrl = url;
      return origOpen.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      const hit = this.__vesperaUrl && classify(this.__vesperaUrl);
      if (!hit) return origSend.apply(this, arguments);
      report(hit.kind, hit.domain);
      const xhr = this;
      setTimeout(() => {
        try {
          Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true });
          Object.defineProperty(xhr, 'status', { value: 204, configurable: true });
          Object.defineProperty(xhr, 'responseText', { value: '', configurable: true });
          Object.defineProperty(xhr, 'response', { value: '', configurable: true });
        } catch { /* read-only in some engines */ }
        xhr.dispatchEvent(new Event('readystatechange'));
        xhr.dispatchEvent(new Event('load'));
        xhr.dispatchEvent(new Event('loadend'));
      }, 0);
      return undefined;
    };
  }

  if (navigator.sendBeacon) {
    const origBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {
      const hit = classify(url);
      if (hit) { report(hit.kind, hit.domain); return true; }
      return origBeacon(url, data);
    };
  }

  const OrigWebSocket = window.WebSocket;
  if (typeof OrigWebSocket === 'function') {
    window.WebSocket = function (url, protocols) {
      const hit = classify(url);
      if (!hit) return protocols === undefined
        ? new OrigWebSocket(url) : new OrigWebSocket(url, protocols);
      report(hit.kind, hit.domain);
      const dummy = {
        url: String(url), readyState: 3, bufferedAmount: 0,
        extensions: '', protocol: '', binaryType: 'blob',
        onopen: null, onmessage: null, onerror: null, onclose: null,
        send() {}, close() {},
        addEventListener() {}, removeEventListener() {},
        dispatchEvent() { return false; },
      };
      setTimeout(() => { try { dummy.onclose?.({ code: 1006, reason: 'Blocked by Vespera Shields' }); } catch {} }, 0);
      return dummy;
    };
    window.WebSocket.prototype = OrigWebSocket.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = OrigWebSocket[k];
  }

  /* script/img/iframe src sets (property + setAttribute). Parser-inserted
   * tags in the initial HTML can still fire before the observer sees
   * them; dynamically inserted ones are caught here and by the observer. */
  function guardSrc(proto) {
    if (!proto) return;
    const desc = Object.getOwnPropertyDescriptor(proto, 'src');
    if (!desc?.set || !desc.configurable) return;
    Object.defineProperty(proto, 'src', {
      configurable: true, enumerable: desc.enumerable,
      get() { return desc.get.call(this); },
      set(value) {
        if (active() && cfg.blockScripts && this.tagName === 'SCRIPT') {
          report('tracker', host()); this.dataset.vesperaShield = 'blocked'; return;
        }
        const hit = value && classify(value);
        if (hit) {
          report(hit.kind, hit.domain);
          this.dataset.vesperaShield = 'blocked';
          return;
        }
        desc.set.call(this, value);
      },
    });
  }
  guardSrc(window.HTMLScriptElement?.prototype);
  guardSrc(window.HTMLImageElement?.prototype);
  guardSrc(window.HTMLIFrameElement?.prototype);
  const origSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (String(name).toLowerCase() === 'src'
      && /^(SCRIPT|IMG|IFRAME)$/.test(this.tagName)) {
      const hit = classify(value);
      if (hit) {
        report(hit.kind, hit.domain);
        this.dataset.vesperaShield = 'blocked';
        return;
      }
    }
    return origSetAttribute.apply(this, arguments);
  };

  /* ---- tracking-parameter cleaning ---- */
  function cleanUrl(raw) {
    try {
      const url = new URL(raw, location.href);
      let removed = 0;
      for (const key of [...url.searchParams.keys()]) {
        if (TRACKING_PARAMS.has(key.toLowerCase())) { url.searchParams.delete(key); removed++; }
      }
      return removed ? { url: url.toString(), removed } : null;
    } catch { return null; }
  }
  document.addEventListener('click', (e) => {
    if (!active() || cfg.cleanLinks === false) return;
    const link = e.target.closest?.('a[href]');
    if (!link) return;
    const clean = cleanUrl(link.href);
    if (clean) { link.href = clean.url; report('link', host(), clean.removed); }
  }, true);
  function cleanCurrentUrl() {
    if (!active() || cfg.cleanLinks === false) return;
    const clean = cleanUrl(location.href);
    if (clean) {
      try { history.replaceState(history.state, '', clean.url); } catch { return; }
      report('link', host(), clean.removed);
    }
  }

  /* ---- autoplay / fingerprinting / cookies / GPC / DNT ----
   * These settings used to never reach the guest config, so the toggles
   * did nothing on websites. Page-level, honest limits: engine-level
   * third-party cookies and parser-inserted scripts are outside page JS. */
  let userGestured = false;
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
    document.addEventListener(ev, () => { userGestured = true; }, true);
  }
  function guardAutoplay(root) {
    if (!active() || !cfg.blockAutoplay || userGestured || !root.querySelectorAll) return;
    for (const m of root.querySelectorAll('video[autoplay],audio[autoplay]')) {
      m.removeAttribute('autoplay');
      if (!m.muted && !m.paused) { try { m.pause(); } catch {} }
    }
  }
  if (window.HTMLMediaElement?.prototype) {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (active() && cfg.blockAutoplay && !userGestured && !this.muted) {
        this.removeAttribute('autoplay');
        return Promise.resolve();
      }
      return origPlay.apply(this, arguments);
    };
  }
  function applyFingerprinting() {
    if (!active() || !cfg.fingerprinting) return;
    try {
      Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4, configurable: true });
      Object.defineProperty(navigator, 'deviceMemory', { get: () => 4, configurable: true });
    } catch {}
  }
  if (window.HTMLCanvasElement?.prototype) {
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function () {
      if (active() && cfg.fingerprinting && this.width > 16 && this.height > 16) {
        try {
          const copy = document.createElement('canvas');
          copy.width = this.width; copy.height = this.height;
          const ctx = copy.getContext('2d');
          ctx.drawImage(this, 0, 0);
          const img = ctx.getImageData(0, 0, copy.width, copy.height);
          for (let i = 0; i < img.data.length; i += 4096) img.data[i] ^= 1;
          ctx.putImageData(img, 0, 0);
          return origToDataURL.apply(copy, arguments);
        } catch {}
      }
      return origToDataURL.apply(this, arguments);
    };
  }
  function applyPrivacySignals() {
    if (!active()) return;
    try {
      if (cfg.gpc) Object.defineProperty(navigator, 'globalPrivacyControl', { get: () => true, configurable: true });
      if (cfg.dnt) Object.defineProperty(navigator, 'doNotTrack', { get: () => '1', configurable: true });
    } catch {}
    if (cfg.cookies === 'all') {
      try {
        const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')
          || Object.getOwnPropertyDescriptor(window.HTMLDocument?.prototype || {}, 'cookie');
        if (desc?.set && desc.configurable && !document.__vesperaCookieGuard) {
          document.__vesperaCookieGuard = true;
          Object.defineProperty(document, 'cookie', {
            configurable: true,
            get() { return desc.get.call(document); },
            set() { /* Block all cookies: page cookie writes are dropped. */ },
          });
        }
      } catch {}
    }
  }
  applyFingerprinting();
  applyPrivacySignals();

  /* ---- DOM observer + SPA navigation ---- */
  let lastHref = location.href;
  const observer = new MutationObserver((mutations) => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      report('reset', host());
      cleanCurrentUrl();
      applyCosmetic();
    }
    if (!active()) return;
    guardAutoplay(document);
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (/^(SCRIPT|IMG|IFRAME)$/.test(node.tagName) && node.getAttribute?.('src')) {
          const hit = classify(node.getAttribute('src'));
          if (hit && !counted.has(node)) {
            counted.add(node);
            report(hit.kind, hit.domain);
            node.removeAttribute('src');
            node.dataset.vesperaShield = 'blocked';
          }
        }
        scanCosmetic(node.parentNode || document);
      }
    }
  });
  const startObserver = () => {
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  };

  window.__vesperaShields = {
    stats: () => ({ ...stats }),
    flush,
    classify,
    update(next) {
      cfg = next || {};
      applyCosmetic();
      cleanCurrentUrl();
      applyFingerprinting();
      applyPrivacySignals();
      guardAutoplay(document);
    },
  };

  applyCosmetic();
  cleanCurrentUrl();
  guardAutoplay(document);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { applyCosmetic(); startObserver(); });
  }
  startObserver();
})();
