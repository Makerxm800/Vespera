'use strict';
/** Preload bridge — the only surface the browser UI can reach.
 * contextIsolation is on, nodeIntegration is off, and every call goes
 * through the allowlisted IPC channels registered in main.js. */
const { contextBridge, ipcRenderer } = require('electron');

// UI hint only (identity/copy). Main re-derives private mode from the sender
// window for every IPC decision; this flag is never sent as proof.
const isPrivate = new URLSearchParams(location.search).get('private') === '1';
// Private windows seed settings read-only from normal prefs. Main only
// returns the seed to a sender window it knows is private; normal windows
// get null and keep using their own stored settings.
let prefsSeed = null;
try { prefsSeed = ipcRenderer.sendSync('prefs:seed'); } catch { prefsSeed = null; }
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('process', { versions: { electron: process.versions.electron } });
contextBridge.exposeInMainWorld('vespera', {
  window: {
    isPrivate,
    minimize: () => invoke('window:minimize'),
    maximize: () => invoke('window:maximize'),
    close: () => invoke('window:close'),
    incognito: () => invoke('window:incognito'),
    openUrl: (url, privateMode) => invoke('window:open-url', url, Boolean(privateMode)),
    toggleFullscreen: () => invoke('window:fullscreen'),
  },
  prefs: { save: (value) => invoke('prefs:save', value), seed: prefsSeed },
  app: {
    version: () => invoke('app:version'),
    readLog: () => invoke('app:read-log'),
    logPath: () => invoke('app:log-path'),
    openLogs: () => invoke('app:open-logs'),
    defaultBrowserStatus: () => invoke('app:default-browser-status'),
    setDefaultBrowser: () => invoke('app:set-default-browser'),
    openDefaultBrowserSettings: () => invoke('app:open-default-browser-settings'),
    takeLaunchUrl: () => invoke('app:take-launch-url'),
    tabMemory: (contentsId) => invoke('tabs:memory', contentsId),
    checkUpdate: () => invoke('app:check-update'),
    installUpdate: (releaseInfo) => invoke('app:install-update', releaseInfo),
    inspectTab: () => invoke('app:inspect-tab'),
    downloads: () => invoke('downloads:list'),
    download: (url, options) => invoke('downloads:start', url, options || null),
    downloadAction: (action, id) => invoke('downloads:action', action, id),
    clearDownloads: () => invoke('downloads:clear'),
    chooseDownloadFolder: () => invoke('downloads:choose-folder'),
    openDownloadFolder: () => invoke('downloads:folder'),
  },
  shields: {
    filterStatus: () => invoke('shields:filter-status'),
    updateFilters: () => invoke('shields:update-filters'),
    clearSiteData: (host) => invoke('shields:clear-site-data', host),
    pickElement: (contentsId) => invoke('shields:pick-element', contentsId),
  },
  permissions: {
    list: () => invoke('permissions:list'),
    reset: () => invoke('permissions:reset'),
  },
  extensions: {
    list: () => invoke('extensions:list'),
    install: () => invoke('extensions:install'),
    loadUnpacked: () => invoke('extensions:load-unpacked'),
    installFromStore: (url) => invoke('extensions:install-store', url),
    enable: (id) => invoke('extensions:enable', id),
    disable: (id) => invoke('extensions:disable', id),
    remove: (id) => invoke('extensions:remove', id),
  },
  on: (channel, fn) => {
    const allowed = [
      'download:started', 'download:updated', 'download:done', 'shield:stat',
      'window:maximized', 'menu:action', 'browser:new-tab', 'browser:shortcut',
      'browser:fullscreen', 'browser:zoom-changed', 'browser:new-tab-background',
      'browser:search-selection', 'browser:extensions-changed',
    ];
    if (!allowed.includes(channel) || typeof fn !== 'function') return () => {};
    const handler = (_event, payload) => fn(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
