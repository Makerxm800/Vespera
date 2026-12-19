'use strict';
/**
 * Vespera — Electron main process.
 *
 * Chromium everywhere (real <webview> tabs, real extension host), with the
 * renderer UI unchanged: it talks to this process only through the
 * allowlisted preload bridge. Web content gets no Node, no preload, and
 * runs in its own session partition (persist:vespera, or an in-memory
 * incognito partition for private windows).
 */
const { app, BrowserWindow, ipcMain, session, shell, dialog, Menu, nativeImage, webContents } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', '..');
const VERSION = require('../../package.json').version;
const isDev = !app.isPackaged;

// Single instance: a second launch (default-browser link click) hands its
// URL to the running window instead of opening a second browser.
let launchUrl = launchUrlFromArgs(process.argv);
function launchUrlFromArgs(argv) {
  for (const arg of argv.slice(1)) {
    const value = String(arg).trim().replace(/^"|"$/g, '');
    if (/^https?:\/\//i.test(value)) {
      try { return new URL(value).href; } catch { /* keep looking */ }
    }
    if (/\.html?$/i.test(value) && fs.existsSync(value)) {
      return pathToFileURL(path.resolve(value)).href;
    }
  }
  return null;
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const dataDir = process.env.VESPERA_DATA || app.getPath('userData');
process.env.VESPERA_DATA = dataDir;
// Keep Chromium profile storage (localStorage, partitions) inside the same
// data dir so VESPERA_DATA fully isolates a profile (smoke tests, portable).
if (process.env.VESPERA_DATA) { try { app.setPath('userData', dataDir); } catch { /* already ready */ } }
fs.mkdirSync(dataDir, { recursive: true });
const logsDir = path.join(dataDir, 'logs');
fs.mkdirSync(logsDir, { recursive: true });
const logPath = path.join(logsDir, 'vespera.log');
function log(message) {
  try { fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`); } catch { /* logs are best effort */ }
}

// Window registries: the ONLY source of truth for whether an IPC sender is
// private. Renderer-supplied flags are never trusted for that decision.
const windows = new Set();
const privateWindows = new Set();
function senderWindow(event) {
  try { return BrowserWindow.fromWebContents(event.sender); } catch { return null; }
}
/** true = private window, false = normal window, null = unknown sender. */
function senderPrivateMode(event) {
  const win = senderWindow(event);
  if (!win) return null;
  return privateWindows.has(win);
}
const PRIVATE_BLOCKED = { ok: false, private: true, message: 'This can’t be changed from a private window. Use a normal window instead.' };

// ---------------------------------------------------------------- prefs
const prefsPath = path.join(dataDir, 'preferences.json');
let prefs = {};
try { prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')); } catch { prefs = {}; }
let prefsTimer = null;
let cachedShieldSettings = null;
function savePrefs(value) {
  if (value && typeof value === 'object') {
    // The renderer mirrors settings here for private-window seeding; it does
    // not own downloadPath (the folder picker does), so never let an empty
    // settings value wipe a chosen download folder.
    const downloadPath = value.downloadPath || prefs.downloadPath;
    prefs = downloadPath ? { ...value, downloadPath } : value;
    cachedShieldSettings = null;
  }
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    try { fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2)); } catch (err) { log(`prefs save failed: ${err.message}`); }
  }, 250);
  return { ok: true };
}
function shieldSettings() {
  if (cachedShieldSettings) return cachedShieldSettings;
  const s = prefs.shields || {};
  cachedShieldSettings = {
    enabled: s.enabled !== false,
    mode: s.mode === 'aggressive' ? 'aggressive' : 'standard',
    blockTrackers: s.blockTrackers !== false,
    blockAds: s.blockAds !== false,
    blockAnnoyances: s.blockAnnoyances !== false,
    gpc: s.gpc !== false,
    httpsUpgrade: s.httpsOnly !== false,
    stripParams: s.cleanLinks !== false,
    cookies: ['third-party', 'all', 'off'].includes(s.cookies) ? s.cookies : 'third-party',
    fingerprinting: s.fingerprinting !== false,
    blockScripts: Boolean(s.blockScripts),
    blockAutoplay: s.blockAutoplay !== false,
    blockSocial: Boolean(s.blockSocial),
    customFilters: typeof s.customFilters === 'string' ? s.customFilters : '',
    allowlist: prefs.allowlist || {},
  };
  return cachedShieldSettings;
}

// ---------------------------------------------------------------- shields
const { FilterEngine } = require('../../src/shared/filter-engine');
const { defaultRules } = require('../../src/shared/blocklists');
let filterEngine = null;
let filterEngineKey = '';
const filterListsDir = path.join(dataDir, 'filter-lists');
const FILTER_LISTS = [
  { id: 'easylist', name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt' },
  { id: 'easyprivacy', name: 'EasyPrivacy', url: 'https://easylist.to/easylist/easyprivacy.txt' },
  { id: 'annoyances', name: 'Fanboy Annoyances', url: 'https://easylist.to/easylist/fanboy-annoyance.txt' },
];
let downloadedCache = null;
let downloadedCacheAt = 0;
function downloadedRules() {
  // Reading multi-MB filter lists on every request was the biggest site-speed
  // bug: engine() called this just to build its cache key. Cache for 30s and
  // invalidate explicitly after an update.
  if (downloadedCache && Date.now() - downloadedCacheAt < 30000) return downloadedCache;
  const rules = [];
  for (const list of FILTER_LISTS) {
    try { rules.push(...fs.readFileSync(path.join(filterListsDir, `${list.id}.txt`), 'utf8').split(/\r?\n/)); } catch { /* not downloaded yet */ }
  }
  downloadedCache = rules;
  downloadedCacheAt = Date.now();
  return rules;
}
function engine() {
  const custom = shieldSettings().customFilters;
  const downloaded = downloadedRules();
  const key = `${custom.length}:${custom.slice(0, 64)}:${downloaded.length}`;
  if (!filterEngine || key !== filterEngineKey) {
    filterEngineKey = key;
    filterEngine = new FilterEngine([...defaultRules(), ...downloaded, ...custom.split(/\r?\n/)]);
    log(`Shields filter engine: ${filterEngine.stats.total} rules (${filterEngine.stats.network} network, ${filterEngine.stats.cosmetic} cosmetic)`);
  }
  return filterEngine;
}
function filterStatus() {
  return FILTER_LISTS.map((list) => {
    const file = path.join(filterListsDir, `${list.id}.txt`);
    let updatedAt = null; let rules = 0;
    try {
      const stat = fs.statSync(file);
      updatedAt = stat.mtimeMs;
      rules = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('!')).length;
    } catch { /* bundled rules only */ }
    return { ...list, updatedAt, rules, bundled: true };
  });
}
async function updateFilters() {
  fs.mkdirSync(filterListsDir, { recursive: true });
  const results = [];
  for (const list of FILTER_LISTS) {
    try {
      const response = await fetch(list.url, { headers: { 'user-agent': 'Vespera Shields' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length < 1000) throw new Error('list too small');
      fs.writeFileSync(path.join(filterListsDir, `${list.id}.txt`), text);
      results.push({ id: list.id, ok: true });
    } catch (err) {
      results.push({ id: list.id, ok: false, message: err.message });
    }
  }
  filterEngine = null;
  downloadedCache = null;
  engine();
  return { ok: results.some((r) => r.ok), results, status: filterStatus() };
}
const TRACKING_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid', '_hsenc', '_hsmi', 'vero_id', 'wickedid', 'yclid', 'twclid'];
function cleanUrl(raw) {
  try {
    const url = new URL(raw);
    let changed = false;
    for (const param of TRACKING_PARAMS) {
      if (url.searchParams.has(param)) { url.searchParams.delete(param); changed = true; }
    }
    return changed ? url.href : null;
  } catch { return null; }
}
const shieldStats = new Map(); // `${private ? 'p' : 'n'}:${host}` -> {trackers, ads} (never mixed)
const SOCIAL_HOSTS = ['facebook.com', 'connect.facebook.net', 'platform.twitter.com', 'platform.linkedin.com', 'apis.google.com', 'plus.google.com', 'widgets.pinterest.com', 'platform.instagram.com', 'www.instagram.com', 'connect.tiktok.com', 'analytics.tiktok.com'];
const shieldStatQueue = new Map();
let shieldStatTimer = null;
function windowForGuestId(webContentsId) {
  try {
    const guest = webContents.fromId(Number(webContentsId));
    if (!guest) return null;
    return BrowserWindow.fromWebContents(guest.hostWebContents || guest);
  } catch { return null; }
}
/** Shield stats go only to the window that owns the guest tab — never broadcast. */
function sendShieldStat(event) {
  const win = windowForGuestId(event.webContentsId);
  if (win && !win.isDestroyed()) win.webContents.send('shield:stat', event);
}
function noteBlocked(docHost, kind, blockedHost, webContentsId, privateMode = false) {
  const statsKey = `${privateMode ? 'p' : 'n'}:${docHost}`;
  const entry = shieldStats.get(statsKey) || { trackers: 0, ads: 0 };
  entry[kind === 'ad' ? 'ads' : 'trackers']++;
  shieldStats.set(statsKey, entry);
  const key = `${webContentsId}|${docHost}|${kind}|${blockedHost}`;
  const queued = shieldStatQueue.get(key) || { host: docHost, kind, domain: blockedHost, webContentsId, count: 0 };
  queued.count++;
  shieldStatQueue.set(key, queued);
  if (!shieldStatTimer) {
    shieldStatTimer = setTimeout(() => {
      shieldStatTimer = null;
      const events = [...shieldStatQueue.values()];
      shieldStatQueue.clear();
      for (const event of events) sendShieldStat(event);
    }, 250);
  }
}
function isThirdParty(host, docHost) {
  return host !== docHost && !host.endsWith('.' + docHost) && !docHost.endsWith('.' + host);
}
function installShields(ses, privateMode = false) {
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const settings = shieldSettings();
    let url;
    try { url = new URL(details.url); } catch { return callback({}); }
    const docHost = (() => { try { return new URL(details.referrer || details.url).hostname; } catch { return url.hostname; } })();
    if (settings.enabled && !settings.allowlist[docHost]) {
      if (details.resourceType === 'mainFrame') {
        if (settings.httpsUpgrade && url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
          url.protocol = 'https:';
          return callback({ redirectURL: url.href });
        }
        if (settings.stripParams) {
          const cleaned = cleanUrl(details.url);
          if (cleaned) {
            sendShieldStat({ host: docHost, kind: 'link', count: 1, webContentsId: details.webContentsId });
            return callback({ redirectURL: cleaned });
          }
        }
      } else {
        const thirdParty = isThirdParty(url.hostname, docHost);
        if (settings.blockScripts && details.resourceType === 'script') {
          noteBlocked(docHost, 'tracker', url.hostname, details.webContentsId, privateMode);
          return callback({ cancel: true });
        }
        if (settings.blockSocial && thirdParty && SOCIAL_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) {
          noteBlocked(docHost, 'tracker', url.hostname, details.webContentsId, privateMode);
          return callback({ cancel: true });
        }
        if (settings.blockTrackers || settings.blockAds) {
          const result = engine().match(details.url, details.resourceType, {
            thirdParty: settings.mode === 'aggressive' ? true : thirdParty,
            documentHost: docHost,
          });
          if (result.blocked) {
            noteBlocked(docHost, /ad/i.test(result.rule || '') ? 'ad' : 'tracker', url.hostname, details.webContentsId, privateMode);
            return callback({ cancel: true });
          }
        }
      }
    }
    callback({});
  });
  ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const settings = shieldSettings();
    const headers = { ...details.requestHeaders };
    let url; let docHost = '';
    try { url = new URL(details.url); docHost = new URL(details.referrer || details.url).hostname; } catch { /* keep headers */ }
    if (settings.enabled && url && !settings.allowlist[docHost]) {
      if (settings.gpc) {
        headers['Sec-GPC'] = '1';
        headers.DNT = '1';
      }
      if (settings.cookies === 'all' || (settings.cookies === 'third-party' && isThirdParty(url.hostname, docHost))) {
        delete headers.Cookie;
        delete headers.cookie;
      }
      if (isThirdParty(url.hostname, docHost)) {
        headers.Referer = `https://${docHost}/`;
      }
    }
    callback({ requestHeaders: headers });
  });
  ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const settings = shieldSettings();
    const headers = { ...details.responseHeaders };
    try {
      const url = new URL(details.url);
      const docHost = new URL(details.referrer || details.url).hostname;
      if (settings.enabled && !settings.allowlist[docHost]
        && (settings.cookies === 'all' || (settings.cookies === 'third-party' && isThirdParty(url.hostname, docHost)))) {
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === 'set-cookie') delete headers[key];
        }
      }
    } catch { /* keep headers */ }
    callback({ responseHeaders: headers });
  });
}
const FINGERPRINT_SCRIPT = `(() => {
  if (window.__vesperaFp) return; window.__vesperaFp = true;
  const noise = (data) => { for (let i = 0; i < data.length; i += 97) data[i] = (data[i] + 1) % 256; };
  const origGet = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.toDataURL = new Proxy(HTMLCanvasElement.prototype.toDataURL, {
    apply(target, self, args) {
      try { const ctx = origGet.call(self, '2d'); if (ctx) { const img = ctx.getImageData(0, 0, self.width, self.height); noise(img.data); ctx.putImageData(img, 0, 0); } } catch {}
      return Reflect.apply(target, self, args);
    },
  });
  try { Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4 }); } catch {}
  try { Object.defineProperty(navigator, 'deviceMemory', { get: () => 4 }); } catch {}
  try { Object.defineProperty(navigator, 'languages', { get: () => [navigator.language || 'en'] }); } catch {}
})();`;
function applyGuestProtections(guest) {
  guest.on('dom-ready', () => {
    const settings = shieldSettings();
    if (!settings.enabled) return;
    let host = '';
    try { host = new URL(guest.getURL()).hostname; } catch { return; }
    if (!host || settings.allowlist[host]) return;
    if (settings.blockAnnoyances) {
      const { hide } = engine().cosmeticFor(host);
      if (hide.length) guest.insertCSS(`${hide.join(',\n')} { display: none !important; }`).catch(() => {});
    }
    if (settings.fingerprinting) guest.executeJavaScript(FINGERPRINT_SCRIPT).catch(() => {});
  });
}

// ---------------------------------------------------------------- downloads
const downloadsFile = path.join(dataDir, 'downloads.json');
let downloadItems = [];
try { downloadItems = JSON.parse(fs.readFileSync(downloadsFile, 'utf8')); } catch { downloadItems = []; }
const liveDownloads = new Map();
const downloadRecords = new Map(); // id -> record, incl. private (memory only)
function persistDownloads() {
  try { fs.writeFileSync(downloadsFile, JSON.stringify(downloadItems.slice(0, 200), null, 2)); } catch { /* best effort */ }
}
function downloadDir() {
  const chosen = prefs.downloadPath;
  if (chosen && fs.existsSync(chosen)) return chosen;
  return app.getPath('downloads');
}
function sendToWindows(channel, payload, privateMode = null) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (privateMode !== null && privateWindows.has(win) !== privateMode) continue;
    win.webContents.send(channel, payload);
  }
}
function installDownloads(ses, privateMode) {
  ses.on('will-download', (_event, item) => {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const savePath = path.join(downloadDir(), item.getFilename());
    item.setSavePath(savePath);
    const record = {
      id, url: item.getURL(), filename: item.getFilename(), path: savePath,
      total: item.getTotalBytes(), received: 0, state: 'progressing',
      private: privateMode, startedAt: Date.now(),
    };
    downloadRecords.set(id, record);
    if (!privateMode) { downloadItems.unshift(record); persistDownloads(); }
    liveDownloads.set(id, item);
    sendToWindows('download:started', record, privateMode);
    item.on('updated', () => {
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes();
      sendToWindows('download:updated', { ...record }, privateMode);
    });
    item.once('done', (_e, state) => {
      record.state = state === 'completed' ? 'completed' : state;
      record.received = item.getReceivedBytes();
      liveDownloads.delete(id);
      if (!privateMode) persistDownloads();
      sendToWindows('download:done', { ...record }, privateMode);
    });
  });
}

// ---------------------------------------------------------------- permissions
const permissionsFile = path.join(dataDir, 'permissions.json');
let sitePermissions = {};
try { sitePermissions = JSON.parse(fs.readFileSync(permissionsFile, 'utf8')); } catch { sitePermissions = {}; }
function persistPermissions() {
  try { fs.writeFileSync(permissionsFile, JSON.stringify(sitePermissions, null, 2)); } catch { /* best effort */ }
}
let incognitoPermissions = {}; // memory only: never read from or written to disk
function installPermissions(ses, privateMode = false) {
  const store = () => (privateMode ? incognitoPermissions : sitePermissions);
  ses.setPermissionRequestHandler(async (webContents, permission, callback, details) => {
    const origin = (() => { try { return new URL(details.requestingUrl || webContents.getURL()).origin; } catch { return ''; } })();
    const remembered = store()[origin]?.[permission];
    if (typeof remembered === 'boolean') return callback(remembered);
    const labels = { media: 'camera/microphone', geolocation: 'location', notifications: 'notifications', 'display-capture': 'screen sharing', midiSysex: 'MIDI devices', pointerLock: 'pointer lock', fullscreen: 'fullscreen' };
    if (permission === 'fullscreen' || permission === 'pointerLock') return callback(true);
    const win = BrowserWindow.fromWebContents(webContents) || BrowserWindow.getFocusedWindow();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'Permission request',
      message: `${origin || 'This site'} wants to use your ${labels[permission] || permission}.`,
      buttons: ['Allow', 'Block'],
      defaultId: 1,
      cancelId: 1,
    }).catch(() => ({ response: 1 }));
    const granted = response === 0;
    if (origin) {
      const target = store();
      target[origin] = { ...(target[origin] || {}), [permission]: granted };
      if (!privateMode) persistPermissions();
    }
    callback(granted);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (permission === 'fullscreen' || permission === 'pointerLock') return true;
    return store()[requestingOrigin]?.[permission] === true;
  });
}

// ---------------------------------------------------------------- extensions
const extensionsDir = path.join(dataDir, 'extensions');
fs.mkdirSync(extensionsDir, { recursive: true });
const disabledFile = path.join(dataDir, 'disabled-extensions.json');
let disabledIds = [];
try { disabledIds = JSON.parse(fs.readFileSync(disabledFile, 'utf8')); } catch { disabledIds = []; }
function persistDisabled() {
  try { fs.writeFileSync(disabledFile, JSON.stringify(disabledIds)); } catch { /* best effort */ }
}
function readManifest(dir) {
  const text = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replace(/^\uFEFF/, '');
  const manifest = JSON.parse(text);
  if (!manifest.name || !manifest.version) throw new Error('manifest.json must have a name and a version.');
  if (manifest.manifest_version && ![2, 3].includes(manifest.manifest_version)) throw new Error('manifest_version must be 2 or 3.');
  return manifest;
}
function localizeName(dir, manifest) {
  const raw = String(manifest.name || 'Extension');
  const match = raw.match(/^__MSG_(.+)__$/);
  if (!match) return raw;
  for (const locale of [manifest.default_locale, 'en', 'en_US'].filter(Boolean)) {
    try {
      const messages = JSON.parse(fs.readFileSync(path.join(dir, '_locales', locale, 'messages.json'), 'utf8'));
      const entry = Object.entries(messages).find(([k]) => k.toLowerCase() === match[1].toLowerCase());
      if (entry?.[1]?.message) return entry[1].message;
    } catch { /* try next locale */ }
  }
  return raw;
}
function extensionWarnings(manifest, dir) {
  const warnings = [];
  const permissions = [...(manifest.permissions || []), ...(manifest.optional_permissions || [])];
  const unsupported = {
    webRequestBlocking: 'webRequest blocking is limited in Electron; declarative rules may not apply',
    nativeMessaging: 'native messaging needs a host app Vespera does not install',
    debugger: 'the debugger API is not supported',
    proxy: 'the proxy API is not supported',
    management: 'the management API is not supported',
    privacy: 'the privacy API is not supported',
  };
  for (const [perm, note] of Object.entries(unsupported)) {
    if (permissions.includes(perm)) warnings.push(`${note}; parts of this extension may not work.`);
  }
  const popup = manifest.action?.default_popup || manifest.browser_action?.default_popup;
  if (popup && !fs.existsSync(path.join(dir, popup))) warnings.push(`Popup file '${popup}' is missing from the package.`);
  return warnings;
}
function describeExtension(id, dir, manifest) {
  const hostPermissions = [...(manifest.host_permissions || [])];
  const permissions = [];
  for (const p of [...(manifest.permissions || []), ...(manifest.optional_permissions || [])]) {
    if (p === '<all_urls>' || p.includes('://')) hostPermissions.push(p); else permissions.push(p);
  }
  const contentMatches = (manifest.content_scripts || []).flatMap((entry) => entry.matches || []);
  let icon = null;
  const iconPath = manifest.icons?.['128'] || manifest.icons?.['64'] || manifest.icons?.['48'] || manifest.action?.default_icon?.['32'] || (typeof manifest.action?.default_icon === 'string' ? manifest.action.default_icon : null);
  if (iconPath) {
    try {
      const bytes = fs.readFileSync(path.join(dir, iconPath));
      if (bytes.length < 300 * 1024) icon = `data:image/png;base64,${bytes.toString('base64')}`;
    } catch { /* icon is optional */ }
  }
  return {
    id,
    name: localizeName(dir, manifest),
    version: String(manifest.version),
    description: String(manifest.description || '').replace(/^__MSG_.+__$/, ''),
    manifestVersion: manifest.manifest_version || 2,
    permissions,
    hostPermissions,
    contentMatches,
    icon,
    enabled: !disabledIds.includes(id),
    runsOnPages: contentMatches.length > 0,
    popup: manifest.action?.default_popup || manifest.browser_action?.default_popup || null,
    options: manifest.options_ui?.page || manifest.options_page || null,
    hasBackground: Boolean(manifest.background?.service_worker || manifest.background?.page || manifest.background?.scripts?.length),
    author: typeof manifest.author === 'string' ? manifest.author : '',
    homepage: manifest.homepage_url || '',
    warnings: extensionWarnings(manifest, dir),
    actionTitle: manifest.action?.default_title || manifest.browser_action?.default_title || localizeName(dir, manifest),
  };
}
function installedExtensions() {
  const out = [];
  for (const entry of fs.readdirSync(extensionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(extensionsDir, entry.name);
    try { out.push({ ...describeExtension(entry.name, dir, readManifest(dir)), dir }); } catch { /* skip broken folders */ }
  }
  return out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}
async function loadEnabledExtensions() {
  const ses = session.fromPartition('persist:vespera');
  for (const ext of installedExtensions()) {
    if (!ext.enabled) continue;
    try {
      await ses.extensions.loadExtension(ext.dir, { allowFileAccess: false });
    } catch (err) {
      log(`extension ${ext.id} failed to load: ${err.message}`);
    }
  }
}
async function syncExtensions() {
  const ses = session.fromPartition('persist:vespera');
  for (const loaded of ses.extensions.getAllExtensions()) {
    const still = installedExtensions().find((ext) => ext.dir === loaded.path);
    if (!still || !still.enabled) {
      try { ses.extensions.removeExtension(loaded.id); } catch { /* already gone */ }
    }
  }
  await loadEnabledExtensions();
  const loadedByPath = new Map(ses.extensions.getAllExtensions().map((loaded) => [loaded.path, loaded.id]));
  const list = installedExtensions().map(({ dir, ...rest }) => ({ ...rest, electronId: loadedByPath.get(dir) || null }));
  sendToWindows('browser:extensions-changed', list, false);
  return list;
}
function slugId(name, manifestText) {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(manifestText)) { hash ^= byte; hash = Math.imul(hash, 0x01000193) >>> 0; }
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'extension';
  return `${slug}-${hash.toString(16).padStart(8, '0')}`;
}
async function finishInstall(sourceDir, preferredId) {
  const manifest = readManifest(sourceDir);
  const name = localizeName(sourceDir, manifest);
  const id = preferredId && /^[a-z0-9_-]{1,64}$/i.test(preferredId)
    ? preferredId
    : slugId(name, fs.readFileSync(path.join(sourceDir, 'manifest.json'), 'utf8'));
  const target = path.join(extensionsDir, id);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(sourceDir, target, { recursive: true, filter: (src) => !src.includes('node_modules') && !src.includes(`${path.sep}.git`) });
  disabledIds = disabledIds.filter((d) => d !== id);
  persistDisabled();
  const extensions = await syncExtensions();
  const installed = extensions.find((ext) => ext.id === id);
  const note = installed?.warnings?.length ? `${name} installed with compatibility notes: ${installed.warnings.join(' ')}` : null;
  log(`Extension installed: ${name} (${id})`);
  return { ok: true, id, name, note, extensions };
}
function stripCrx(buffer) {
  if (buffer.length < 4 || buffer.toString('ascii', 0, 4) !== 'Cr24') return buffer;
  const version = buffer.readUInt32LE(4);
  if (version === 3) return buffer.subarray(12 + buffer.readUInt32LE(8));
  if (version === 2) return buffer.subarray(16 + buffer.readUInt32LE(8) + buffer.readUInt32LE(12));
  throw new Error('This CRX version is not supported.');
}
async function installPackageBytes(bytes, preferredId) {
  const { extractZip } = require('../../src/shared/zip-extract');
  const staging = path.join(extensionsDir, `.staging-${Date.now().toString(36)}`);
  fs.mkdirSync(staging, { recursive: true });
  try {
    const packageFile = path.join(staging, 'package.crx');
    fs.writeFileSync(packageFile, bytes);
    await extractZip(packageFile, staging);
    fs.rmSync(packageFile, { force: true });
    let root = staging;
    if (!fs.existsSync(path.join(root, 'manifest.json'))) {
      const sub = fs.readdirSync(staging, { withFileTypes: true }).find((e) => e.isDirectory() && fs.existsSync(path.join(staging, e.name, 'manifest.json')));
      if (!sub) throw new Error('This package has no manifest.json, so it is not a Chrome extension.');
      root = path.join(staging, sub.name);
    }
    return await finishInstall(root, preferredId);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- default browser
function execFileAsync(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 8000 }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout || '') }));
  });
}
async function defaultBrowserStatus() {
  const platform = process.platform;
  if (platform === 'win32') {
    const check = async (scheme) => {
      const { ok, stdout } = await execFileAsync('reg', ['query', `HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\URLAssociations\\${scheme}\\UserChoice`, '/v', 'ProgId']);
      return ok && /vespera/i.test(stdout);
    };
    const [http, https] = [await check('http'), await check('https')];
    return { supported: true, registered: http && https, http, https, platform, message: http && https ? 'Vespera is the default browser for HTTP and HTTPS.' : 'Choose Vespera under Default apps in Windows Settings to finish.' };
  }
  if (platform === 'darwin') {
    const { ok, stdout } = await execFileAsync('defaults', ['read', 'com.apple.LaunchServices/com.apple.launchservices.secure', 'LSHandlers']);
    const registered = ok && /app\.vespera\.browser/i.test(stdout) && /LSHandlerURLScheme = https?/i.test(stdout);
    return { supported: true, registered, http: registered, https: registered, platform, message: registered ? 'Vespera is the default browser for HTTP and HTTPS.' : 'Choose Vespera in System Settings → Desktop & Dock → Default web browser.' };
  }
  if (platform === 'linux') {
    const browser = await execFileAsync('xdg-settings', ['get', 'default-web-browser']);
    const http = await execFileAsync('xdg-mime', ['query', 'default', 'x-scheme-handler/http']);
    const https = await execFileAsync('xdg-mime', ['query', 'default', 'x-scheme-handler/https']);
    const registered = /vespera/i.test(browser.stdout) && /vespera/i.test(http.stdout) && /vespera/i.test(https.stdout);
    return { supported: true, registered, http: /vespera/i.test(http.stdout), https: /vespera/i.test(https.stdout), platform };
  }
  return { supported: false, registered: false, platform, message: 'Default-browser registration is not available on this platform.' };
}
async function openDefaultBrowserSettings() {
  try {
    if (process.platform === 'win32') await shell.openExternal('ms-settings:defaultapps?registeredAppUser=Vespera');
    else if (process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.Desktop-Settings.extension');
    else {
      const gnome = await execFileAsync('gnome-control-center', ['default-apps']);
      if (!gnome.ok) await shell.openExternal('xdg-settings:default-applications');
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, message: `Could not open the system settings. (${err.message})` };
  }
}
async function setDefaultBrowser() {
  const exe = process.execPath;
  try {
    if (process.platform === 'win32') {
      const add = async (key, name, value) => {
        const args = ['add', key, ...(name ? ['/v', name] : ['/ve']), '/t', 'REG_SZ', '/d', value, '/f'];
        const { ok } = await execFileAsync('reg', args);
        if (!ok) throw new Error('Windows declined to register Vespera\u2019s URL handlers.');
      };
      const command = `"${exe}" "%1"`;
      const icon = `"${exe}",0`;
      await add('HKCU\\Software\\Classes\\VesperaURL', '', 'Vespera URL');
      await add('HKCU\\Software\\Classes\\VesperaURL', 'URL Protocol', '');
      await add('HKCU\\Software\\Classes\\VesperaURL\\shell\\open\\command', '', command);
      await add('HKCU\\Software\\Classes\\VesperaURL\\DefaultIcon', '', icon);
      await add('HKCU\\Software\\Classes\\VesperaHTML', '', 'Vespera HTML Document');
      await add('HKCU\\Software\\Classes\\VesperaHTML\\shell\\open\\command', '', command);
      await add('HKCU\\Software\\Classes\\VesperaHTML\\DefaultIcon', '', icon);
      const caps = 'HKCU\\Software\\Vespera\\Capabilities';
      await add(caps, 'ApplicationName', 'Vespera');
      await add(caps, 'ApplicationDescription', 'Vespera Browser');
      await add(caps, 'ApplicationIcon', icon);
      await add(`${caps}\\URLAssociations`, 'http', 'VesperaURL');
      await add(`${caps}\\URLAssociations`, 'https', 'VesperaURL');
      for (const ext of ['.htm', '.html', '.shtml']) await add(`${caps}\\FileAssociations`, ext, 'VesperaHTML');
      await add('HKCU\\Software\\RegisteredApplications', 'Vespera', 'Software\\Vespera\\Capabilities');
      const status = await defaultBrowserStatus();
      if (!status.registered) await openDefaultBrowserSettings();
      return { ok: true, registered: status.registered, platform: process.platform, message: status.registered ? 'Vespera is already the default browser for HTTP and HTTPS.' : 'Windows Settings is open at Default apps. Choose Vespera for HTTP and HTTPS, then come back — Vespera re-checks automatically.' };
    }
    if (process.platform === 'darwin') {
      const status = await defaultBrowserStatus();
      if (status.registered) return { ok: true, registered: true, platform: process.platform, message: 'Vespera is already the default browser for HTTP and HTTPS.' };
      await openDefaultBrowserSettings();
      return { ok: true, registered: false, platform: process.platform, message: 'System Settings is open at Desktop & Dock. Choose Vespera as the Default web browser, then come back — Vespera re-checks automatically.' };
    }
    if (process.platform === 'linux') {
      const appImage = process.env.APPIMAGE || exe;
      const dir = path.join(os.homedir(), '.local', 'share', 'applications');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'vespera.desktop'), `[Desktop Entry]\nType=Application\nName=Vespera\nComment=Private web browser\nExec="${appImage}" %U\nTerminal=false\nCategories=Network;WebBrowser;\nMimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;\nIcon=vespera\nStartupWMClass=Vespera\nStartupNotify=true\n`);
      await execFileAsync('update-desktop-database', [dir]);
      for (const mime of ['x-scheme-handler/http', 'x-scheme-handler/https', 'text/html']) {
        await execFileAsync('xdg-mime', ['default', 'vespera.desktop', mime]);
      }
      const set = await execFileAsync('xdg-settings', ['set', 'default-web-browser', 'vespera.desktop']);
      const status = await defaultBrowserStatus();
      if (!set.ok && !status.registered) return { ok: false, registered: false, platform: process.platform, message: 'The desktop environment declined the registration. Set Vespera in your system\u2019s default-applications settings.' };
      return { ok: status.registered, registered: status.registered, platform: process.platform, message: status.registered ? 'Vespera is now the default browser.' : 'Registered with the desktop; confirm Vespera in default-applications settings.' };
    }
    return { ok: false, registered: false, platform: process.platform, message: 'Default-browser registration is not available on this platform.' };
  } catch (err) {
    return { ok: false, registered: false, platform: process.platform, message: err.message };
  }
}

// ---------------------------------------------------------------- updater
async function checkUpdate() {
  try {
    const response = await fetch('https://api.github.com/repos/Makerxm800/Vespera/releases/latest', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'Vespera' },
    });
    if (!response.ok) return { ok: false, message: `Update check failed (HTTP ${response.status}).` };
    const release = await response.json();
    const latest = String(release.tag_name || '').replace(/^v/, '');
    const newer = latest && latest !== VERSION && latest.split('.').map(Number).join('.') > VERSION.split('.').map(Number).join('.');
    return {
      ok: true,
      current: VERSION,
      latest,
      updateAvailable: Boolean(newer),
      url: release.html_url,
      notes: String(release.body || '').slice(0, 4000),
      assets: (release.assets || []).map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size })),
    };
  } catch (err) {
    return { ok: false, message: `Could not check for updates. (${err.message})` };
  }
}

// ---------------------------------------------------------------- windows
let serverOrigin = null;
function createWindow({ privateMode = false } = {}) {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 720,
    minHeight: 500,
    frame: false,
    backgroundColor: '#0a0e1c',
    title: privateMode ? 'Vespera (Private)' : 'Vespera',
    icon: path.join(ROOT, 'build', 'icons', '512x512.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      partition: privateMode ? 'incognito-ui' : 'persist:vespera-ui', // UI storage stays separate from private web content ('incognito')
    },
  });
  windows.add(win);
  if (privateMode) privateWindows.add(win);
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    windows.delete(win);
    if (privateMode) {
      privateWindows.delete(win);
      if (!privateWindows.size) {
        // Last private window closed: wipe cookies, cache and site data so
        // nothing from the private session survives — web content and the
        // separate private UI partition alike, plus in-memory permissions.
        incognitoPermissions = {};
        for (const [id, record] of downloadRecords) if (record.private) downloadRecords.delete(id);
        for (const partition of ['incognito', 'incognito-ui']) {
          const ses = session.fromPartition(partition);
          ses.clearStorageData().catch(() => {});
          ses.clearCache().catch(() => {});
          ses.clearAuthCache().catch(() => {});
        }
      }
    }
  });
  win.on('maximize', () => win.webContents.send('window:maximized', true));
  win.on('unmaximize', () => win.webContents.send('window:maximized', false));
  win.on('enter-full-screen', () => win.webContents.send('browser:fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('browser:fullscreen', false));
  // The browser UI itself never navigates away or opens raw windows.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (serverOrigin && !url.startsWith(serverOrigin)) event.preventDefault();
  });
  // Guest <webview> hardening: no preload, no Node, popups become tabs.
  win.webContents.on('will-attach-webview', (_event, webPreferences, params) => {
    params.partition = privateMode ? 'incognito' : 'persist:vespera';
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (shieldSettings().blockAutoplay) webPreferences.autoplayPolicy = 'user-gesture-required';
  });
  win.webContents.on('did-attach-webview', (_event, guest) => {
    applyGuestProtections(guest);
    guest.setWindowOpenHandler(({ url, disposition }) => {
      if (/^https?:\/\//i.test(url)) {
        win.webContents.send(disposition === 'background-tab' ? 'browser:new-tab-background' : 'browser:new-tab', { url, foreground: disposition !== 'background-tab', sourceWebContentsId: guest.id });
      } else if (/^(mailto|tel|sms):/i.test(url)) {
        shell.openExternal(url).catch(() => {});
      }
      return { action: 'deny' };
    });
    guest.on('context-menu', (_e, params) => {
      const { clipboard } = require('electron');
      const template = [];
      const newTab = (url, foreground = true) => win.webContents.send('browser:new-tab', { url, foreground, sourceWebContentsId: guest.id });
      if (params.linkURL) {
        template.push(
          { label: 'Open link in new tab', click: () => newTab(params.linkURL) },
          { label: 'Open link in private window', click: () => { const w = createWindow({ privateMode: true }); w.webContents.once('did-finish-load', () => setTimeout(() => w.webContents.send('browser:new-tab', { url: params.linkURL, foreground: true }), 600)); } },
          { label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) },
          { label: 'Save link as…', click: () => guest.downloadURL(params.linkURL) },
          { type: 'separator' },
        );
      }
      if (params.mediaType === 'image' && params.srcURL) {
        template.push(
          { label: 'Open image in new tab', click: () => newTab(params.srcURL) },
          { label: 'Copy image', click: () => guest.copyImageAt(params.x, params.y) },
          { label: 'Copy image address', click: () => clipboard.writeText(params.srcURL) },
          { label: 'Save image as…', click: () => guest.downloadURL(params.srcURL) },
          { type: 'separator' },
        );
      }
      if (params.selectionText) {
        template.push(
          { role: 'copy' },
          { label: `Search for “${params.selectionText.slice(0, 40)}”`, click: () => win.webContents.send('browser:search-selection', params.selectionText) },
          { type: 'separator' },
        );
      }
      if (params.isEditable) template.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
      const shortcut = (action) => () => win.webContents.send('browser:shortcut', action);
      template.push(
        { label: 'Back', accelerator: 'Alt+Left', enabled: guest.navigationHistory?.canGoBack(), click: shortcut('back') },
        { label: 'Forward', accelerator: 'Alt+Right', enabled: guest.navigationHistory?.canGoForward(), click: shortcut('forward') },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: shortcut('reload') },
        { type: 'separator' },
        { label: 'Save page as…', accelerator: 'CmdOrCtrl+S', click: () => guest.downloadURL(guest.getURL()) },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: shortcut('print') },
        { label: 'Bookmark page', accelerator: 'CmdOrCtrl+D', click: shortcut('bookmark') },
        { label: 'View page source', click: () => newTab('view-source:' + guest.getURL()) },
        { type: 'separator' },
        { label: 'Inspect element', click: () => guest.inspectElement(params.x, params.y) },
      );
      Menu.buildFromTemplate(template).popup({ window: win });
    });
    guest.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const mod = input.control || input.meta;
      const key = input.key.toLowerCase();
      // Names must match the renderer's browser:shortcut handler exactly.
      const action = mod && input.shift && key === 'n' ? 'private'
        : mod && input.shift && key === 't' ? 'reopen'
        : mod && input.shift && key === 'b' ? 'bookmarks-bar'
        : mod && key === 'tab' ? (input.shift ? 'tab-prev' : 'tab-next')
        : mod && /^[1-9]$/.test(key) ? 'tab-' + key
        : mod && input.shift && key === 'pageup' ? 'tab-move-left'
        : mod && input.shift && key === 'pagedown' ? 'tab-move-right'
        : mod && key === 'pageup' ? 'tab-prev'
        : mod && key === 'pagedown' ? 'tab-next'
        : mod && key === 't' ? 'newtab'
        : mod && key === 'w' ? 'closetab'
        : mod && key === 'l' ? 'focus-address'
        : mod && key === 'k' ? 'palette'
        : mod && key === 'r' ? 'reload'
        : mod && key === 'f' ? 'find'
        : mod && key === 'd' ? 'bookmark'
        : mod && key === 'h' ? 'history'
        : mod && key === 'j' ? 'downloads'
        : mod && (key === '=' || key === '+') ? 'zoom-in'
        : mod && key === '-' ? 'zoom-out'
        : mod && key === '0' ? 'zoom-reset'
        : key === 'f5' ? 'reload'
        : key === 'f11' ? 'fullscreen'
        : input.alt && key === 'arrowleft' ? 'back'
        : input.alt && key === 'arrowright' ? 'forward'
        : null;
      if (action) {
        event.preventDefault();
        win.webContents.send('browser:shortcut', action);
      }
    });
  });
  const query = privateMode ? '?private=1' : '';
  win.loadURL(`${serverOrigin}/index.html${query}`);
  return win;
}
function focusMainWindow() {
  const win = [...windows].find((w) => !privateWindows.has(w)) || [...windows][0];
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

// ---------------------------------------------------------------- IPC
// Every handler below derives private mode from the sender window
// (senderPrivateMode), never from a renderer-supplied flag.
function registerIpc() {
  ipcMain.handle('window:minimize', (e) => senderWindow(e)?.minimize());
  ipcMain.handle('window:maximize', (e) => { const win = senderWindow(e); if (win?.isMaximized()) win.unmaximize(); else win?.maximize(); });
  ipcMain.handle('window:close', (e) => senderWindow(e)?.close());
  ipcMain.handle('window:fullscreen', (e) => { const win = senderWindow(e); win?.setFullScreen(!win.isFullScreen()); });
  ipcMain.handle('window:incognito', () => { createWindow({ privateMode: true }); return { ok: true }; });
  ipcMain.handle('window:open-url', (_e, url, privateMode) => {
    if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false };
    const win = createWindow({ privateMode: Boolean(privateMode) });
    win.webContents.once('did-finish-load', () => setTimeout(() => win.webContents.send('browser:new-tab', { url, foreground: true }), 600));
    return { ok: true };
  });
  // Private windows are seeded read-only from normal prefs; their changes
  // never persist back. The seed is only handed to a private sender window.
  ipcMain.on('prefs:seed', (e) => {
    e.returnValue = senderPrivateMode(e) === true ? JSON.parse(JSON.stringify(prefs || {})) : null;
  });
  ipcMain.handle('prefs:save', (e, value) => (senderPrivateMode(e) === false ? savePrefs(value) : { ...PRIVATE_BLOCKED }));
  ipcMain.handle('app:version', () => VERSION);
  ipcMain.handle('app:read-log', () => { try { return fs.readFileSync(logPath, 'utf8').slice(-200000); } catch { return ''; } });
  ipcMain.handle('app:log-path', () => logPath);
  ipcMain.handle('app:open-logs', () => shell.openPath(logsDir));
  ipcMain.handle('app:default-browser-status', () => defaultBrowserStatus());
  ipcMain.handle('app:set-default-browser', () => setDefaultBrowser());
  ipcMain.handle('app:open-default-browser-settings', () => openDefaultBrowserSettings());
  ipcMain.handle('app:take-launch-url', () => { const url = launchUrl; launchUrl = null; return url; });
  ipcMain.handle('tabs:memory', (_e, contentsId) => {
    const metrics = app.getAppMetrics();
    const total = metrics.reduce((sum, m) => sum + (m.memory?.workingSetSize || 0) * 1024, 0);
    return { ok: true, bytes: total, contentsId: contentsId || null };
  });
  ipcMain.handle('app:check-update', () => checkUpdate());
  ipcMain.handle('app:install-update', async (_e, releaseInfo) => {
    const url = releaseInfo?.url || 'https://github.com/Makerxm800/Vespera/releases/latest';
    await shell.openExternal(url);
    return { ok: true, message: 'Opened the release page. Download the installer for your system to update.' };
  });
  ipcMain.handle('app:inspect-tab', (e) => { senderWindow(e)?.webContents.openDevTools({ mode: 'detach' }); return { ok: true }; });
  ipcMain.handle('downloads:list', (e) => (senderPrivateMode(e) === false ? downloadItems : []));
  ipcMain.handle('downloads:start', (e, url) => {
    const privateMode = senderPrivateMode(e);
    if (privateMode === null) return { ok: false, message: 'Unknown window.' };
    const ses = session.fromPartition(privateMode ? 'incognito' : 'persist:vespera');
    ses.downloadURL(String(url));
    return { ok: true };
  });
  ipcMain.handle('downloads:action', (e, action, id) => {
    const privateMode = senderPrivateMode(e);
    const record = downloadRecords.get(id) || downloadItems.find((d) => d.id === id);
    // A window may only act on downloads from its own privacy mode.
    if (privateMode === null || !record || Boolean(record.private) !== privateMode) {
      return { ok: false, message: 'That download belongs to another window.', downloads: privateMode === false ? downloadItems : [] };
    }
    const item = liveDownloads.get(id);
    if (action === 'pause') item?.pause();
    else if (action === 'resume') item?.resume();
    else if (action === 'cancel') item?.cancel();
    else if (action === 'open' && record?.path) shell.openPath(record.path);
    else if (action === 'show' && record?.path) shell.showItemInFolder(record.path);
    else if (action === 'remove') {
      downloadRecords.delete(id);
      if (!privateMode) {
        downloadItems = downloadItems.filter((d) => d.id !== id);
        persistDownloads();
      }
    }
    return { ok: true, downloads: privateMode ? [] : downloadItems };
  });
  ipcMain.handle('downloads:clear', (e) => {
    if (senderPrivateMode(e) !== false) return { ok: true, downloads: [] }; // never clears the normal list from private
    downloadItems = downloadItems.filter((d) => d.state === 'progressing');
    persistDownloads();
    return { ok: true, downloads: downloadItems };
  });
  ipcMain.handle('downloads:choose-folder', async (e) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED, canceled: true };
    const result = await dialog.showOpenDialog(senderWindow(e), { properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    prefs.downloadPath = result.filePaths[0];
    savePrefs(prefs);
    return { ok: true, path: result.filePaths[0] };
  });
  ipcMain.handle('downloads:folder', async (e) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED };
    const error = await shell.openPath(downloadDir());
    return error ? { ok: false, message: error } : { ok: true };
  });
  ipcMain.handle('shields:filter-status', () => filterStatus());
  ipcMain.handle('shields:update-filters', (e) => (senderPrivateMode(e) === false
    ? updateFilters()
    : { ...PRIVATE_BLOCKED, status: filterStatus() }));
  ipcMain.handle('shields:clear-site-data', async (e, host) => {
    const privateMode = senderPrivateMode(e);
    if (privateMode === null || !/^[a-z0-9.-]+$/i.test(String(host || ''))) return { ok: false };
    // Clear only the sender's own session: private clears incognito data,
    // never the normal profile's, and vice versa.
    const ses = session.fromPartition(privateMode ? 'incognito' : 'persist:vespera');
    await ses.clearStorageData({ origin: `https://${host}` }).catch(() => {});
    await ses.clearStorageData({ origin: `http://${host}` }).catch(() => {});
    const cookies = await ses.cookies.get({ domain: host }).catch(() => []);
    for (const cookie of cookies) {
      await ses.cookies.remove(`https://${cookie.domain.replace(/^\./, '')}${cookie.path}`, cookie.name).catch(() => {});
    }
    return { ok: true };
  });
  ipcMain.handle('shields:pick-element', async (e, contentsId) => {
    const privateMode = senderPrivateMode(e);
    const guest = webContents.fromId(Number(contentsId));
    if (!guest || privateMode === null) return { ok: false, message: 'Open a website first.' };
    // The guest must belong to the sender window, not another (e.g. private) one.
    if ((guest.hostWebContents || guest) !== e.sender) return { ok: false, message: 'That tab belongs to another window.' };
    const selector = await guest.executeJavaScript(`new Promise((resolve) => {
      const banner = document.createElement('div');
      banner.textContent = 'Click an element to hide it with Shields · Esc to cancel';
      banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#141a2e;color:#fff;padding:8px 14px;border-radius:10px;font:13px system-ui;box-shadow:0 8px 30px rgba(0,0,0,.4)';
      document.documentElement.appendChild(banner);
      const cleanup = () => { banner.remove(); document.removeEventListener('click', onClick, true); document.removeEventListener('keydown', onKey, true); };
      const onKey = (e) => { if (e.key === 'Escape') { cleanup(); resolve(null); } };
      const onClick = (e) => {
        e.preventDefault(); e.stopPropagation(); cleanup();
        const el = e.target;
        let sel = el.tagName.toLowerCase();
        if (el.id) sel = '#' + CSS.escape(el.id);
        else if (el.className && typeof el.className === 'string') sel += '.' + el.className.trim().split(/\s+/).map((c) => CSS.escape(c)).join('.');
        resolve(sel);
      };
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
    })`).catch(() => null);
    if (!selector) return { ok: false, canceled: true };
    let host = '';
    try { host = new URL(guest.getURL()).hostname; } catch { /* ignore */ }
    const rule = `${host}##${selector}`;
    guest.insertCSS(`${selector} { display: none !important; }`).catch(() => {});
    if (privateMode) return { ok: true, rule, persisted: false }; // session-only in private; never written to normal prefs
    const current = shieldSettings().customFilters;
    prefs.shields = { ...(prefs.shields || {}), customFilters: (current ? current + '\n' : '') + rule };
    savePrefs(prefs);
    filterEngine = null;
    return { ok: true, rule, persisted: true };
  });
  ipcMain.handle('permissions:list', (e) => {
    const privateMode = senderPrivateMode(e);
    if (privateMode === null) return {};
    return JSON.parse(JSON.stringify(privateMode ? incognitoPermissions : sitePermissions));
  });
  ipcMain.handle('permissions:reset', (e) => {
    const privateMode = senderPrivateMode(e);
    if (privateMode === null) return { ok: false };
    if (privateMode) incognitoPermissions = {}; // memory only; normal choices untouched
    else { sitePermissions = {}; persistPermissions(); }
    return { ok: true };
  });

  ipcMain.handle('extensions:list', (e) => {
    if (senderPrivateMode(e) !== false) return []; // extensions are disabled in private windows
    const ses = session.fromPartition('persist:vespera');
    const loadedByPath = new Map(ses.extensions.getAllExtensions().map((loaded) => [loaded.path, loaded.id]));
    return installedExtensions().map(({ dir, ...rest }) => ({ ...rest, electronId: loadedByPath.get(dir) || null }));
  });
  ipcMain.handle('extensions:install', async (e) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED };
    const result = await dialog.showOpenDialog(senderWindow(e), {
      title: 'Choose an extension package',
      filters: [{ name: 'Extension package', extensions: ['zip', 'crx'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    try { return await installPackageBytes(fs.readFileSync(result.filePaths[0])); }
    catch (err) { return { ok: false, message: err.message }; }
  });
  ipcMain.handle('extensions:load-unpacked', async (e) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED };
    const result = await dialog.showOpenDialog(senderWindow(e), {
      title: 'Choose an unpacked extension folder',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    try { return await finishInstall(result.filePaths[0]); }
    catch (err) { return { ok: false, message: err.message }; }
  });
  ipcMain.handle('extensions:install-store', async (e, url) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED };
    const match = String(url || '').match(/\b([a-p]{32})\b/i);
    try {
      if (match) {
        const id = match[1].toLowerCase();
        const downloadUrl = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=131.0.0.0&acceptformat=crx2,crx3&x=id%3D${id}%26installsource%3Dondemand%26uc`;
        const response = await fetch(downloadUrl, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' } });
        if (!response.ok) return { ok: false, message: `The download failed (HTTP ${response.status}). The extension may be unavailable.` };
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length) return { ok: false, message: 'The store returned nothing for this extension.' };
        return await installPackageBytes(bytes, id);
      }
      if (/^https:\/\//i.test(url) && /\.(zip|crx)(\?|#|$)/i.test(url)) {
        const response = await fetch(url);
        if (!response.ok) return { ok: false, message: `The download failed (HTTP ${response.status}).` };
        return await installPackageBytes(Buffer.from(await response.arrayBuffer()));
      }
      return { ok: false, message: 'Paste a Chrome Web Store link, or a direct https link to a .zip or .crx package.' };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });
  ipcMain.handle('extensions:enable', async (e, id) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED, extensions: [] };
    disabledIds = disabledIds.filter((d) => d !== id);
    persistDisabled();
    return { ok: true, extensions: await syncExtensions() };
  });
  ipcMain.handle('extensions:disable', async (e, id) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED, extensions: [] };
    if (!disabledIds.includes(id)) disabledIds.push(id);
    persistDisabled();
    return { ok: true, extensions: await syncExtensions() };
  });
  ipcMain.handle('extensions:remove', async (e, id) => {
    if (senderPrivateMode(e) !== false) return { ...PRIVATE_BLOCKED, extensions: [] };
    if (!/^[a-z0-9_-]{1,64}$/i.test(String(id))) return { ok: false, message: 'That extension is not installed.' };
    fs.rmSync(path.join(extensionsDir, id), { recursive: true, force: true });
    disabledIds = disabledIds.filter((d) => d !== id);
    persistDisabled();
    return { ok: true, extensions: await syncExtensions() };
  });
}

// ---------------------------------------------------------------- lifecycle
app.on('second-instance', (_event, argv) => {
  const url = launchUrlFromArgs(argv);
  const win = focusMainWindow();
  if (url) win.webContents.send('browser:new-tab', { url, foreground: true });
});
app.on('open-url', (event, url) => {
  event.preventDefault();
  if (!serverOrigin) { launchUrl = url; return; }
  focusMainWindow().webContents.send('browser:new-tab', { url, foreground: true });
});
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  const url = 'file://' + filePath.split(path.sep).map(encodeURIComponent).join('/');
  if (!serverOrigin) { launchUrl = url; return; }
  focusMainWindow().webContents.send('browser:new-tab', { url, foreground: true });
});
app.setAsDefaultProtocolClient('vespera');

app.whenReady().then(async () => {
  const startedAt = Date.now();
  // Local UI/API server (accounts, sync, community, reader, preview proxy).
  const { createServer } = require('../../server/server');
  const { port } = await createServer({ port: 4600, host: '127.0.0.1' });
  serverOrigin = `http://127.0.0.1:${port}`;

  for (const [partition, privateMode] of [['persist:vespera', false], ['incognito', true]]) {
    const ses = session.fromPartition(partition);
    installShields(ses, privateMode);
    installDownloads(ses, privateMode);
    installPermissions(ses, privateMode);
    ses.setUserAgent(ses.getUserAgent().replace(/Electron\/[\d.]+ /, '').replace(/vespera-browser\/[\d.]+ /, ''));
  }
  registerIpc();
  createWindow();
  // Extensions load after first paint so startup stays fast.
  loadEnabledExtensions().catch((err) => log(`extension load failed: ${err.message}`));
  log(`Vespera ${VERSION} ready in ${Date.now() - startedAt}ms (Electron ${process.versions.electron}, Chromium ${process.versions.chrome})`);
  if (process.env.VESPERA_SMOKE === '1') {
    // Headless verification used by scripts/check-electron.mjs.
    const win = [...windows][0];
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const ui = await win.webContents.executeJavaScript(`({
      title: document.title,
      hasVespera: typeof window.vespera === 'object',
      hasWebview: typeof window.process?.versions?.electron === 'string',
      tabCount: document.querySelectorAll('.tab').length,
      bodyText: document.body.innerText.slice(0, 200),
    })`);
    const sample = await finishInstall(path.join(ROOT, 'fixtures', 'sample-extension')).catch((err) => ({ ok: false, message: err.message }));
    const status = await defaultBrowserStatus();
    const shields = {
      tracker: engine().match('https://www.google-analytics.com/analytics.js', 'script', { thirdParty: true, documentHost: 'example.com' }).blocked,
      firstParty: engine().match('https://example.com/app.js', 'script', { thirdParty: false, documentHost: 'example.com' }).blocked,
      rules: engine().stats.total,
    };
    // Extended chrome probes: tour-once, new-tab +, right-click, saved
    // groups reopen, sidebar toggle, mouse fixture, incognito isolation.
    const extra = { debug: { console: [] } };
    win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) extra.debug.console.push(String(message).slice(0, 300)); });
    const probe = async (name, fn) => { try { extra[name] = await fn(); } catch (err) { extra[name] = false; extra.debug[name + 'Error'] = String(err.message).slice(0, 300); log(`smoke probe ${name} failed: ${err.message}`); } };
    const js = (code) => win.webContents.executeJavaScript(code);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await probe('tourOnce', async () => {
      const before = await js(`localStorage.getItem('vespera.tourSeen')`);
      await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Skip')?.click()`);
      await wait(400);
      const after = await js(`localStorage.getItem('vespera.tourSeen')`);
      extra.debug.tourOnce = { before, after }; return before === null && Boolean(after);
    });
    await probe('newTabPlus', async () => {
      const before = await js(`document.querySelectorAll('.tab').length`);
      const adjacent = await js(`(() => { const strip = document.getElementById('tabstrip'); const btn = document.getElementById('btn-newtab'); return Boolean(strip && btn && strip.nextElementSibling === btn); })()`);
      await js(`document.getElementById('btn-newtab').click()`);
      await wait(500);
      const after = await js(`document.querySelectorAll('.tab').length`);
      extra.debug.newTabPlus = { before, after, adjacent }; return adjacent && after === before + 1;
    });
    await probe('tabRightClick', async () => {
      await js(`document.querySelector('.tab')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 24 }))`);
      await wait(500);
      const text = await js(`document.querySelector('.popover, .context-menu, .menu')?.innerText || ''`);
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      return /close tab|new tab|group/i.test(text);
    });
    await probe('savedGroupReopen', async () => {
      await js(`localStorage.setItem('vespera.savedGroups', JSON.stringify([{ group: { title: 'Smoke group', color: 'blue' }, tabs: [{ url: 'https://example.com/', title: 'Example' }, { url: 'https://example.org/', title: 'Example Org' }] }]))`);
      const before = await js(`document.querySelectorAll('.tab').length`);
      await js(`document.getElementById('btn-tab-search').click()`);
      await wait(500);
      const clicked = await js(`(() => { const b = document.querySelector('[data-saved-open="0"]'); if (!b) return false; b.click(); return true; })()`);
      await wait(900);
      const after = await js(`document.querySelectorAll('.tab').length`);
      const chip = await js(`document.body.innerText.includes('Smoke group')`);
      extra.debug.savedGroupReopen = { before, after, clicked, chip, titles: await js(`[...document.querySelectorAll('.tab')].map((t) => t.innerText)`), toast: await js(`document.querySelector('.toasts, .toast')?.innerText || ''`) }; return clicked && after >= before + 2 && chip;
    });
    await probe('sidebarToggle', async () => {
      await js(`document.querySelector('[data-rail-collapse]')?.click()`);
      await wait(400);
      const hidden = await js(`document.getElementById('rail').classList.contains('hidden') && !document.getElementById('btn-show-rail').hidden`);
      await js(`document.getElementById('btn-show-rail').click()`);
      await wait(400);
      const shown = await js(`!document.getElementById('rail').classList.contains('hidden')`);
      return hidden && shown;
    });
    await probe('mouseFixture', async () => {
      const fixturePath = path.join(dataDir, 'mouse-fixture.html');
      fs.writeFileSync(fixturePath, '<title>Mouse fixture</title><button id="b" style="position:absolute;left:40px;top:40px;width:160px;height:60px" onclick="document.title=\'mouse-clicked\';this.textContent=\'clicked\'">Click me</button>');
      // pathToFileURL, not 'file://' + path: on Windows the raw path is
      // C:\... and 'file://C:\...' is not a valid URL, so the tab never
      // opened there. Omnibox deliberately refuses file: (search instead);
      // OS file-open arrives through browser:new-tab, the path under test.
      const fixture = pathToFileURL(fixturePath).href;
      win.webContents.send('browser:new-tab', { url: fixture, foreground: true });
      // Poll for the guest view + button instead of one fixed sleep: slower
      // Windows CI runners may take longer to create/paint the webview.
      let point = null;
      for (let attempt = 0; attempt < 24 && !point; attempt++) {
        await wait(500);
        point = await js(`(async () => {
          const view = [...document.querySelectorAll('webview')].find((v) => (v.getAttribute('src') || '').includes('mouse-fixture'));
          if (!view) return null;
          const rect = view.getBoundingClientRect();
          if (rect.width < 50 || rect.height < 50) return null;
          try {
            const inner = await view.executeJavaScript("(() => { const el = document.getElementById('b'); if (!el) return null; el.scrollIntoView(); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, title: document.title }; })()");
            if (!inner) return null;
            return { x: Math.round(rect.left + inner.x), y: Math.round(rect.top + inner.y), guestX: Math.round(inner.x), guestY: Math.round(inner.y), guestTitle: inner.title };
          } catch { return null; }
        })()`).catch(() => null);
      }
      extra.debug.mouseFixture = { views: await js(`[...document.querySelectorAll('webview')].map((v) => v.getAttribute('src'))`), omni: await js(`document.getElementById('omni-input').value`), tabs: await js(`[...document.querySelectorAll('.tab')].map((t) => t.innerText)`), point };
      if (!point) return false;
      const guest = webContents.getAllWebContents().find((wc) => wc.getURL().includes('mouse-fixture'));
      if (!guest) return false;
      // Real input events only; retry the click (with focus + settle delays)
      // because a single synthetic press can race webview focus on Windows.
      let title = '';
      for (let attempt = 0; attempt < 3 && title !== 'mouse-clicked'; attempt++) {
        win.focus(); guest.focus();
        await wait(250);
        guest.sendInputEvent({ type: 'mouseMove', x: point.guestX, y: point.guestY });
        await wait(120);
        guest.sendInputEvent({ type: 'mouseDown', x: point.guestX, y: point.guestY, button: 'left', clickCount: 1 });
        await wait(80);
        guest.sendInputEvent({ type: 'mouseUp', x: point.guestX, y: point.guestY, button: 'left', clickCount: 1 });
        await wait(700);
        title = await guest.executeJavaScript('document.title').catch(() => '');
      }
      extra.debug.mouseFixture.title = title; return title === 'mouse-clicked';
    });
    await probe('incognitoIsolation', async () => {
      const priv = createWindow({ privateMode: true });
      await new Promise((resolve) => priv.webContents.once('did-finish-load', resolve));
      await wait(1800);
      const result = await priv.webContents.executeJavaScript(`(async () => ({
        privateUi: /private/i.test(document.body.innerText),
        tourSeen: localStorage.getItem('vespera.tourSeen'),
        prefsSave: await window.vespera.prefs.save({ smoke: true }).catch(() => null),
        extensions: await window.vespera.extensions.list().catch(() => null),
      }))()`);
      const shotsDir = process.env.VESPERA_SMOKE_SHOTS;
      if (shotsDir) {
        fs.mkdirSync(shotsDir, { recursive: true });
        const img = await priv.webContents.capturePage();
        fs.writeFileSync(path.join(shotsDir, 'incognito.png'), img.toPNG());
      }
      priv.close();
      await wait(600);
      return result.privateUi && result.tourSeen === null
        && result.prefsSave && result.prefsSave.ok === false
        && Array.isArray(result.extensions?.extensions ?? result.extensions)
        && ((result.extensions?.extensions ?? result.extensions).length === 0)
        && privateWindows.size === 0;
    });
    // Demo screenshot set: dismiss tour, visit internal pages, open Shields.
    const shotsDir = process.env.VESPERA_SMOKE_SHOTS;
    if (shotsDir) {
      fs.mkdirSync(shotsDir, { recursive: true });
      const shot = async (name) => {
        await new Promise((resolve) => setTimeout(resolve, 900));
        const img = await win.webContents.capturePage();
        fs.writeFileSync(path.join(shotsDir, name), img.toPNG());
      };
      const go = async (url) => win.webContents.executeJavaScript(`(() => {
        const input = document.getElementById('omni-input');
        input.focus(); input.value = ${JSON.stringify('__URL__')};
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`.replace('__URL__', url));
      await go('vespera://newtab');
      await shot('tabs-groups.png');
      await win.webContents.executeJavaScript(`document.querySelector('[data-rail-collapse]')?.click()`);
      await shot('sidebar-off.png');
      await win.webContents.executeJavaScript(`document.getElementById('btn-show-rail')?.click()`);
      await shot('sidebar-on.png');
      await shot('home.png');
      await go('vespera://privacy'); await shot('privacy.png');
      await go('vespera://settings'); await shot('settings.png');
      await go('vespera://updates'); await shot('about-updates.png');
      await go('vespera://extensions'); await shot('extensions.png');
      await go('vespera://history'); await shot('history.png');
      await go('vespera://downloads'); await shot('downloads.png');
      await go('https://example.com');
      await new Promise((resolve) => setTimeout(resolve, 3500));
      await win.webContents.executeJavaScript(`document.getElementById('btn-shields')?.click()`);
      await shot('shields.png');
    }
    const image = await win.webContents.capturePage();
    fs.writeFileSync(process.env.VESPERA_SMOKE_SHOT || '/tmp/vespera-electron.png', image.toPNG());
    console.log('VESPERA_SMOKE ' + JSON.stringify({ ui, sample: { ok: sample.ok, name: sample.name, note: sample.note }, defaultBrowser: status, shields, extra, readyMs: Date.now() - startedAt }));
    app.quit();
  }
  app.on('activate', () => { if (!windows.size) createWindow(); });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
