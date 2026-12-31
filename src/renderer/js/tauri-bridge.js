/**
 * Tauri bridge — installs `window.vespera`, the contract the renderer uses
 * in the desktop app. Browser-hosted use runs the web preview instead.
 *
 * Uses Tauri's low-level `window.__TAURI_INTERNALS__` (invoke/listen)
 * directly: no bundler, no extra npm runtime — the bridge works in both
 * `tauri dev` and packaged builds.
 *
 * Guest (child browser view) contract, one guest per website tab:
 *   vespera.guest.create(id, url, private, bounds)
 *   vespera.guest.navigate(id, url)   vespera.guest.bounds(id, bounds)
 *   vespera.guest.show(id)            vespera.guest.hide(id)
 *   vespera.guest.close(id)           vespera.guest.back(id)
 *   vespera.guest.forward(id)         vespera.guest.reload(id)
 *   vespera.guest.stop(id)            vespera.guest.eval(id, script)
 *   vespera.guest.zoom(id, factor)   vespera.guest.capture(id) -> { ok, image }
 *   bounds = { x, y, width, height } in CSS pixels relative to the window.
 *   Events (via vespera.on): 'guest:navigated' and 'guest:loaded', payload
 *   { id, url, title?, loading?, canGoBack?, canGoForward?, favicon?, error? }.
 *   'guest:login' / 'guest:login-form' are also allowed through on() so a
 *   native login bridge can forward them if one is added.
 *
 * Passwords contract (storage/encryption live in Rust, never in the
 * renderer): list(origin?), save({ origin, username, password }),
 * get(id) / get(origin, username), delete(id), never(origin),
 * isNever(origin), reveal(id), status(). list() returns masked entries
 * (no passwords); reveal()/get() are the only calls that return one, and
 * only after an explicit user action in the UI.
 */
(() => {
  const internals = window.__TAURI_INTERNALS__;
  // Tauri v2 internals expose invoke + transformCallback only; there is
  // NO internals.listen (events go through plugin:event|listen). Requiring
  // it here silently killed window.vespera in the desktop app: guest tabs
  // showed the web placeholder, window controls/new window were dead.
  if (!internals || typeof internals.invoke !== 'function') return;

  const invoke = (cmd, args) => internals.invoke(cmd, args || {});
  const listen = (event, cb) => {
    let eventId = null;
    let callbackId = null;
    let cancelled = false;
    if (typeof internals.listen === 'function') {
      let unlisten = null;
      internals.listen(event, (e) => cb(e.payload)).then((fn) => { unlisten = fn; }).catch(() => {});
      return () => { try { unlisten?.(); } catch { /* already gone */ } };
    }
    if (typeof internals.transformCallback === 'function') {
      callbackId = internals.transformCallback((e) => cb(e?.payload));
      invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler: callbackId })
        .then((id) => { eventId = id; if (cancelled) unlistenNow(); })
        .catch(() => {});
    }
    const unlistenNow = () => {
      try { window.__TAURI_EVENT_PLUGIN_INTERNALS__?.unregisterListener?.(event, eventId); } catch {}
      if (eventId !== null) invoke('plugin:event|unlisten', { event, eventId }).catch(() => {});
      try { internals.unregisterCallback?.(callbackId); } catch {}
    };
    return () => { cancelled = true; if (eventId !== null) unlistenNow(); };
  };
  const isPrivate = window.__VESPERA_PRIVATE__ === true || new URLSearchParams(location.search).get('private') === '1';

  // Shields commands may not exist in every build. Never fake success:
  // a missing/failed command resolves to { ok:false, reason } so the UI
  // can say so honestly instead of pretending protection changed.
  const honest = (cmd, args) => invoke(cmd, args).catch((err) => {
    const reason = String(err?.message || err || 'Not available in this build.');
    return { ok: false, reason, message: reason };
  });

  invoke('app_server_origin').then((o) => { window.__VESPERA_API_ORIGIN__ = o; }).catch(() => {});
  window.vespera = {
    window: {
      isPrivate,
      minimize: () => invoke('window_minimize'),
      maximize: () => invoke('window_maximize'),
      startDragging: () => invoke('window_start_dragging'),
      close: () => invoke('window_close'),
      incognito: () => invoke('window_incognito'),
      toggleFullscreen: () => invoke('window_fullscreen_toggle'),
      openUrl: (url, privateMode) => invoke('window_open_url', { url: String(url || ''), private: Boolean(privateMode) }),
    },
    prefs: {
      save: (value) => invoke('prefs_save', { value }),
      // Private windows seed settings read-only from normal prefs,
      // injected by the shell before any renderer script runs.
      seed: (window.__VESPERA_PREFS_SEED__ && typeof window.__VESPERA_PREFS_SEED__ === 'object')
        ? window.__VESPERA_PREFS_SEED__ : null,
    },
    app: {
      version: () => invoke('app_version'),
      serverOrigin: () => invoke('app_server_origin'),
      readLog: () => invoke('app_read_log'),
      logPath: () => invoke('app_log_path'),
      openLogs: () => invoke('app_open_logs'),
      defaultBrowserStatus: () => invoke('app_default_browser_status'),
      setDefaultBrowser: () => invoke('app_default_browser'),
      openDefaultBrowserSettings: () => invoke('app_open_default_browser_settings'),
      takeLaunchUrl: () => invoke('app_take_launch_url'),
      tabMemory: () => invoke('tabs_memory'),
      checkUpdate: () => invoke('app_update_check'),
      installUpdate: (releaseInfo) => invoke('app_update_install', { releaseInfo }),
      inspectTab: (id, x, y) => invoke('app_inspect_tab', { id: id ?? null, x: x ?? null, y: y ?? null }),
      downloads: (privateMode) => invoke('downloads_list', { private: Boolean(privateMode) }),
      download: (url, options) => invoke('downloads_start', { url, private: isPrivate, options: options || null }),
      downloadAction: (action, id) => invoke('downloads_action', { action, id, private: isPrivate }),
      clearDownloads: () => invoke('downloads_clear', { private: isPrivate }),
      chooseDownloadFolder: () => invoke('downloads_choose_folder'),
      openDownloadFolder: () => invoke('downloads_folder'),
    },
    guest: {
      create: (id, url, privateMode, bounds) => invoke('guest_create', {
        id: String(id), url: String(url || ''), private: Boolean(privateMode), bounds: bounds || null,
      }),
      navigate: (id, url) => invoke('guest_navigate', { id: String(id), url: String(url || '') }),
      bounds: (id, bounds) => invoke('guest_bounds', { id: String(id), bounds: bounds || null }),
      show: (id) => invoke('guest_show', { id: String(id) }),
      hide: (id) => invoke('guest_hide', { id: String(id) }),
      close: (id) => invoke('guest_close', { id: String(id) }),
      fullscreenState: (id) => invoke('guest_fullscreen_state', { id: String(id) }),
      back: (id) => invoke('guest_back', { id: String(id) }),
      forward: (id) => invoke('guest_forward', { id: String(id) }),
      reload: (id) => invoke('guest_reload', { id: String(id) }),
      stop: (id) => invoke('guest_stop', { id: String(id) }),
      eval: (id, script) => invoke('guest_eval', { id: String(id), script: String(script || '') }),
      zoom: (id, factor) => invoke('guest_zoom', { id: String(id), factor: Number(factor) || 1 }),
      capture: (id) => invoke('guest_capture', { id: String(id) }),
    },
    passwords: {
      list: (origin) => invoke('passwords_list', { origin: origin ? String(origin) : null }),
      save: (entry, username, password) => {
        const value = entry && typeof entry === 'object'
          ? entry
          : { origin: entry, username, password };
        return invoke('passwords_save', {
          origin: String(value.origin || ''),
          username: String(value.username || ''),
          password: String(value.password || ''),
        });
      },
      get: (id, username) => invoke('passwords_get', username === undefined
        ? { id: String(id), origin: null, username: null }
        : { id: null, origin: String(id || ''), username: String(username || '') }),
      delete: (id) => invoke('passwords_delete', { id: String(id) }),
      never: (origin) => invoke('passwords_never', { origin: String(origin || '') }),
      isNever: (origin) => invoke('passwords_is_never', { origin: String(origin || '') }),
      removeNever: (origin) => honest('passwords_remove_never', { origin: String(origin || '') }),
      reveal: (id) => invoke('passwords_reveal', { id: String(id) }),
      status: () => invoke('passwords_status'),
      // Only the shell may export (with its own confirmation); if the
      // command is missing this resolves { ok:false, reason }.
      export: () => honest('passwords_export'),
    },
    shields: {
      filterStatus: () => honest('shields_filter_status'),
      updateFilters: () => honest('shields_update_filters'),
      clearSiteData: (host) => honest('shields_clear_site_data', { host: String(host || ''), origin: String(host || '') }),
      pickElement: (id) => honest('shields_pick_element', { id: id ?? null, tabId: id ?? null }),
    },
    permissions: {
      list: () => invoke('permissions_list'),
      reset: () => invoke('permissions_reset'),
      set: (origin, permission, value) => honest('permissions_set', { origin: String(origin || ''), permission: String(permission || ''), value: String(value || '') }),
      resetOrigin: (origin) => honest('permissions_reset_origin', { origin: String(origin || '') }),
    },
    extensions: {
      list: () => invoke('extensions_list'),
      install: () => invoke('extensions_install'),
      loadUnpacked: () => invoke('extensions_load_unpacked'),
      installFromStore: (url) => invoke('extensions_install_store', { url }),
      enable: (id) => invoke('extensions_enable', { id }),
      disable: (id) => invoke('extensions_disable', { id }),
      remove: (id) => invoke('extensions_remove', { id }),
    },
    on: (channel, fn) => {
      const allowed = [
        'download:started', 'download:updated', 'download:done', 'shield:stat',
        'window:maximized', 'menu:action', 'browser:new-tab', 'browser:shortcut',
        'browser:fullscreen', 'browser:zoom-changed', 'browser:new-tab-background',
        'browser:search-selection', 'browser:extensions-changed',
        // "Add to Vespera" clicked on a Chrome Web Store page (guest.rs
        // intercepts vespera-extension://<id>); payload { id }.
        'extension:store-install', 'update:progress',
      ];
      // Guest events: guest:navigated, guest:loaded, and any future
      // guest:* signal (login detection, title, error) from the shell.
      const isGuestEvent = typeof channel === 'string' && /^guest:[a-z][a-z-]*$/.test(channel);
      if ((!allowed.includes(channel) && !isGuestEvent) || typeof fn !== 'function') return () => {};
      return listen(channel, fn);
    },
  };
})();

/* Boot watchdog (classic script, runs even if the module graph fails):
   the bundled Tauri asset protocol serves unknown extensions with a non-JS
   MIME type, and a single blocked module import (the old api.jsx) left the
   static HTML shell on screen — blank content, no tab rows, stale count.
   Never show that silently again: if app.js has not booted shortly after
   load, say so with a reload button instead of a blank window. */
(function bootWatchdog() {
  var show = function () {
    if (window.__vesperaBooted || document.getElementById('boot-failed')) return;
    var box = document.createElement('div');
    box.id = 'boot-failed';
    box.setAttribute('role', 'alert');
    box.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:#0a0e1c;color:#e8ecf8;font:15px system-ui,sans-serif;text-align:center;padding:24px';
    box.innerHTML = '<div><h1 style="font-size:20px;margin:0 0 8px">Vespera could not start</h1>'
      + '<p style="opacity:.75;margin:0 0 16px">The browser interface failed to load. Reloading usually fixes it.</p>'
      + '<button id="boot-reload" style="padding:9px 22px;border-radius:10px;border:1px solid #3a4568;background:#1b2340;color:inherit;cursor:pointer;font:inherit">Reload Vespera</button></div>';
    document.body.appendChild(box);
    document.getElementById('boot-reload').onclick = function () { location.reload(); };
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(show, 4000); });
  else setTimeout(show, 4000);
})();
