/** Vespera state — settings, bookmarks, history; local-first with account sync. */
import * as api from './api.js';
import { applyWallpaper, clampAdjust } from './wallpaper.js';
import { SEARCH_ENGINES } from '../../shared/privacy-utils.mjs';
import { isPrivateSession } from './private-window.js';

const privateSession = isPrivateSession();
const SETTINGS_KEY = 'vespera.settings';
const BOOKMARKS_KEY = 'vespera.bookmarks';
const HISTORY_KEY = 'vespera.history';
const STATS_KEY = 'vespera.stats';
const READING_KEY = 'vespera.readingList';

export const DEFAULT_SETTINGS = {
  theme: 'dark',                 // dark | light | system
  accent: 'gold',                // gold | violet | teal | rose
  density: 'comfortable',        // comfortable | compact
  searchEngine: 'startpage',
  tabLayout: 'horizontal',       // horizontal | vertical
  tabBehavior: {
    middleClickOpensTab: true,
    middleClickClosesTab: true,
    openTabsNextToCurrent: true,
    scrollableTabStrip: true,
    hideCloseButtons: false,
    tabGroupsEnabled: true,
    tabAudioMode: 'click-to-mute', // click-to-mute | indicator | hidden
    tabHoverMode: 'preview',       // preview | card | tooltip
    memoryUsageOnHover: true,
    inactiveTabAppearance: 'balanced', // balanced | dimmed | minimal
  },
  railHidden: false,             // hide the icon rail so pages get the full width
  homepage: 'vespera://newtab',
  showBookmarksBar: false,
  showProfileButton: true,       // toolbar profile / account button
  memorySaver: true,             // put tabs you haven't used for a while to sleep
  memorySaverMinutes: 15,
  reduceEffects: 'auto',         // auto | on | off — turns off blur and background animation
  shields: {
    enabled: true,
    mode: 'standard',            // standard | aggressive (first-party ads too)
    blockTrackers: true,
    blockAds: true,
    blockAnnoyances: true,
    cleanLinks: true,
    httpsOnly: true,
    gpc: true,                   // Global Privacy Control header
    dnt: true,                   // Do Not Track header
    blockPopups: true,           // sites may not open tabs without a click
    cookies: 'third-party',      // third-party | all | off
    fingerprinting: true,        // canvas/audio noise + reduced signals
    blockScripts: false,
    blockAutoplay: true,
    blockSocial: false,
    customFilters: '',           // user filter rules, one per line
  },
  allowlist: {},                 // hostname -> true (shields off for that site)
  wallpaper: { type: 'builtin', id: 'twilight' },
  wallpaperDim: 40,
  wallpaperAdjust: { zoom: 1, x: 50, y: 50, blur: 0, brightness: 100, saturation: 100 },
  wallpaperDrift: true,
  showWallpaper: true,
  customAccent: '#f6b93b',
  clockSeconds: true,
  clock24: false,
  extensions: { darkPages: false, focusMode: false, developerMode: false, pinnedIds: [] },
  downloadPath: '',
  askDownloadLocation: true,
  passwords: { offerToSave: true, autofill: true },
  startup: { mode: 'restore', pages: [] }, // restore | newtab | pages
  customSearchEngines: [],       // [{ id, name, search }] with {query} placeholder
  siteZoom: {},                  // hostname -> zoom factor
  pageZoomDefault: 1,
  fontSize: 'medium',            // small | medium | large | xlarge (browser UI text)
  fontFamily: 'system',          // system | rounded | serif | mono (whole UI font)
  spellcheck: true,
  translateLanguage: '', // '' = browser language
  newtab: { showClock: true, showShortcuts: true, showRecent: true },
  accessibility: { highContrast: false, focusHighlight: true },
  updateCheck: true,             // check for updates automatically
  onboarded: false,
};

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return structuredClone(fallback);
    return { ...fallback, ...parsed };
  } catch {
    return structuredClone(fallback);
  }
}

function normalizedTabBehavior(value = {}) {
  const behavior = { ...DEFAULT_SETTINGS.tabBehavior, ...(value || {}) };
  if (!['click-to-mute', 'indicator', 'hidden'].includes(behavior.tabAudioMode)) behavior.tabAudioMode = DEFAULT_SETTINGS.tabBehavior.tabAudioMode;
  if (!['card', 'preview', 'tooltip'].includes(behavior.tabHoverMode)) behavior.tabHoverMode = DEFAULT_SETTINGS.tabBehavior.tabHoverMode;
  if (!['balanced', 'dimmed', 'minimal'].includes(behavior.inactiveTabAppearance)) behavior.inactiveTabAppearance = DEFAULT_SETTINGS.tabBehavior.inactiveTabAppearance;
  for (const key of ['middleClickOpensTab', 'middleClickClosesTab', 'openTabsNextToCurrent', 'scrollableTabStrip', 'hideCloseButtons', 'tabGroupsEnabled', 'memoryUsageOnHover']) behavior[key] = Boolean(behavior[key]);
  return behavior;
}

function normalizedExtras(settings) {
  const out = { ...settings };
  out.passwords = { ...DEFAULT_SETTINGS.passwords, ...(settings.passwords || {}) };
  out.startup = { ...DEFAULT_SETTINGS.startup, ...(settings.startup || {}) };
  if (!['restore', 'newtab', 'pages'].includes(out.startup.mode)) out.startup.mode = 'restore';
  out.startup.pages = (Array.isArray(out.startup.pages) ? out.startup.pages : []).filter((u) => typeof u === 'string').slice(0, 10);
  out.customSearchEngines = (Array.isArray(settings.customSearchEngines) ? settings.customSearchEngines : [])
    .filter((e) => e && typeof e.id === 'string' && typeof e.name === 'string' && typeof e.search === 'string' && e.search.includes('{query}') && /^https?:\/\//i.test(e.search))
    .slice(0, 20);
  out.siteZoom = (settings.siteZoom && typeof settings.siteZoom === 'object' && !Array.isArray(settings.siteZoom)) ? settings.siteZoom : {};
  out.newtab = { ...DEFAULT_SETTINGS.newtab, ...(settings.newtab || {}) };
  out.accessibility = { ...DEFAULT_SETTINGS.accessibility, ...(settings.accessibility || {}) };
if (!['small', 'medium', 'large', 'xlarge'].includes(out.fontSize)) out.fontSize = 'medium';
  if (!['system', 'rounded', 'serif', 'mono'].includes(out.fontFamily)) out.fontFamily = 'system';
  out.memorySaverMinutes = [5, 15, 30, 60].includes(Number(out.memorySaverMinutes)) ? Number(out.memorySaverMinutes) : 15;
  out.pageZoomDefault = Math.max(.5, Math.min(2, Number(out.pageZoomDefault) || 1));
  // Appearance values are normalized here so a stale/corrupt persisted value
  // (e.g. theme "Dark", a wallpaper saved as a bare string) can never leave
  // applyAppearance with nothing valid to apply.
  if (!['dark', 'light', 'system'].includes(out.theme)) out.theme = DEFAULT_SETTINGS.theme;
  if (!['gold', 'violet', 'teal', 'rose', 'custom'].includes(out.accent)) out.accent = DEFAULT_SETTINGS.accent;
  if (!/^#[0-9a-f]{6}$/i.test(out.customAccent || '')) out.customAccent = DEFAULT_SETTINGS.customAccent;
  const wp = out.wallpaper;
  out.wallpaper = (wp && typeof wp === 'object' && ['builtin', 'custom'].includes(wp.type)
    && typeof wp.id === 'string' && wp.id && wp.id.length <= 128)
    ? { type: wp.type, id: wp.id }
    : { ...DEFAULT_SETTINGS.wallpaper };
  out.wallpaperDim = Math.max(0, Math.min(85, Number.isFinite(Number(out.wallpaperDim)) ? Number(out.wallpaperDim) : DEFAULT_SETTINGS.wallpaperDim));
  out.wallpaperAdjust = clampAdjust(out.wallpaperAdjust || {});
  out.showWallpaper = out.showWallpaper !== false;
  out.wallpaperDrift = out.wallpaperDrift !== false;
  return out;
}

function save(key, value) {
  // Private windows share the renderer origin, so guard every write here:
  // only an explicitly created bookmark may persist (normal browser behavior).
  if (privateSession && key !== BOOKMARKS_KEY) return true;
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { queueMicrotask(() => bus.emit('storage-error', 'Device storage is full or unavailable. This change could not be saved.')); return false; }
}

/** Simple event emitter for UI updates. */
class Emitter {
  constructor() { this.map = new Map(); }
  on(ev, fn) {
    if (!this.map.has(ev)) this.map.set(ev, new Set());
    this.map.get(ev).add(fn);
    return () => this.map.get(ev).delete(fn);
  }
  emit(ev, data) {
    for (const fn of this.map.get(ev) || []) {
      try { fn(data); } catch (err) { console.error('[vespera]', err); }
    }
  }
}

export const bus = new Emitter();

// Native private windows run in their own in-memory UI partition, so their
// localStorage is empty (or holds only earlier private-session leftovers).
// Seed settings read-only from the normal profile's prefs instead; changes
// made in private are kept in memory only (see save()/saveSettings()).
const prefsSeed = (privateSession
  && window.vespera?.prefs?.seed && typeof window.vespera.prefs.seed === 'object'
  && !Array.isArray(window.vespera.prefs.seed))
  ? structuredClone(window.vespera.prefs.seed)
  : null;
const initialSettings = prefsSeed
  ? { ...structuredClone(DEFAULT_SETTINGS), ...prefsSeed }
  : load(SETTINGS_KEY, DEFAULT_SETTINGS);
initialSettings.shields = { ...DEFAULT_SETTINGS.shields, ...(initialSettings.shields || {}) };
delete initialSettings.shields.antiFingerprint; // legacy key; fingerprinting is the implemented setting now
initialSettings.tabBehavior = normalizedTabBehavior(initialSettings.tabBehavior);
initialSettings.extensions = { ...DEFAULT_SETTINGS.extensions, ...(initialSettings.extensions || {}) };
Object.assign(initialSettings, normalizedExtras(initialSettings));
initialSettings.allowlist = (initialSettings.allowlist && typeof initialSettings.allowlist === 'object' && !Array.isArray(initialSettings.allowlist)) ? initialSettings.allowlist : {};
// Mirror normal settings into main-process prefs so a private window opened
// later can seed from them even if no setting changed this session.
if (!privateSession) {
  try { window.vespera?.prefs?.save(structuredClone(initialSettings)); } catch { /* renderer test harness has no native prefs */ }
}

const validItems = (value, check) => (Array.isArray(value) ? value.filter(check) : []);
const cleanTombstones = (value) => {
  const out = {};
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [url, at] of Object.entries(value)) if (typeof url === 'string' && Number.isFinite(at)) out[url] = at;
  }
  return out;
};
const initialBookmarks = load(BOOKMARKS_KEY, { items: [], deleted: {} });
const initialHistory = privateSession ? { items: [], deleted: {} } : load(HISTORY_KEY, { items: [], deleted: {} });
const initialStats = privateSession ? { trackers: 0, ads: 0, linksCleaned: 0, httpsUpgrades: 0, bySite: {} } : load(STATS_KEY, { trackers: 0, ads: 0, linksCleaned: 0, httpsUpgrades: 0, bySite: {} });

const initialReading = privateSession ? { items: [] } : load(READING_KEY, { items: [] });

export const state = {
  private: isPrivateSession(),
  settings: initialSettings,
  bookmarks: validItems(initialBookmarks.items, (b) => b && typeof b.url === 'string' && /^https?:/.test(b.url)),
  deletedBookmarks: cleanTombstones(initialBookmarks.deleted),
  history: validItems(initialHistory.items, (h) => h && typeof h.url === 'string' && /^https?:/.test(h.url)),
  deletedHistory: cleanTombstones(initialHistory.deleted),
  stats: { trackers: 0, ads: 0, linksCleaned: 0, httpsUpgrades: 0, bySite: {}, ...initialStats,
    bySite: (initialStats.bySite && typeof initialStats.bySite === 'object' && !Array.isArray(initialStats.bySite)) ? initialStats.bySite : {} },
  readingList: validItems(initialReading.items, (r) => r && typeof r.url === 'string' && /^https?:/.test(r.url)),
  user: !privateSession && api.getToken() ? api.getCachedUser() : null,

  saveSettings() {
    // Deep-merge shields so partial objects don't drop keys.
    // Unknown engine ids fall back to the default instead of breaking search.
    const customIds = (Array.isArray(this.settings.customSearchEngines) ? this.settings.customSearchEngines : []).map((e) => e?.id);
    if (!SEARCH_ENGINES[this.settings.searchEngine] && !customIds.includes(this.settings.searchEngine)) this.settings.searchEngine = 'startpage';
    const extensions = { ...DEFAULT_SETTINGS.extensions, ...(this.settings.extensions || {}) };
    extensions.pinnedIds = [...new Set((Array.isArray(extensions.pinnedIds) ? extensions.pinnedIds : []).filter((id) => typeof id === 'string' && id.length <= 128))];
    const shields = { ...DEFAULT_SETTINGS.shields, ...(this.settings.shields || {}) };
    delete shields.antiFingerprint;
    const merged = { ...DEFAULT_SETTINGS, ...normalizedExtras(this.settings),
      shields,
      extensions,
      tabBehavior: normalizedTabBehavior(this.settings.tabBehavior),
      allowlist: { ...(this.settings.allowlist || {}) },
    };
    this.settings = merged;
    const saved = save(SETTINGS_KEY, merged);
    // A throwing native prefs bridge must not stop the theme/wallpaper from
    // applying live — appearance first, then notify listeners.
    if (!this.private) { try { window.vespera?.prefs?.save(merged); } catch { /* prefs mirror is best-effort */ } }
    try { applyAppearance(); } catch { /* DOM not ready in harness */ }
    bus.emit('settings', merged);
    // Developer mode is a local security control; never enable it on another
    // device just because that account syncs ordinary appearance preferences.
    const syncSettings = { ...merged, extensions: { ...merged.extensions, developerMode: false } };
    this.pushSync('settings', syncSettings);
    return saved;
  },

  set(path, value) {
    const parts = path.split('.');
    let obj = this.settings;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof obj[parts[i]] !== 'object' || obj[parts[i]] === null) obj[parts[i]] = {};
      obj = obj[parts[i]];
    }
    obj[parts.at(-1)] = value;
    return this.saveSettings();
  },

  // ---- bookmarks ----
  saveBookmarks() {
    save(BOOKMARKS_KEY, { items: this.bookmarks, deleted: this.deletedBookmarks });
    bus.emit('bookmarks', this.bookmarks);
    this.pushSync('bookmarks', { items: this.bookmarks, deleted: this.deletedBookmarks });
  },
  addBookmark({ title, url, favicon } = {}) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 4096) return false;
    if (this.bookmarks.some((b) => b.url === url)) return false;
    delete this.deletedBookmarks[url];
    // Cap title/favicon: a hostile page title or a giant data-URL favicon
    // must not blow up storage/rendering when bookmarked.
    const safeFavicon = typeof favicon === 'string' && favicon.length <= 2048 ? favicon : '';
    this.bookmarks.unshift({ id: 'b_' + Math.random().toString(36).slice(2, 10), title: String(title || url).slice(0, 300), url, favicon: safeFavicon, createdAt: Date.now() });
    this.saveBookmarks();
    return true;
  },
  removeBookmark(id) {
    const removed = this.bookmarks.find((b) => b.id === id);
    this.bookmarks = this.bookmarks.filter((b) => b.id !== id);
    if (removed) this.deletedBookmarks[removed.url] = Date.now(); // tombstone: sync must not resurrect it
    this.saveBookmarks();
  },
  isBookmarked(url) {
    return this.bookmarks.some((b) => b.url === url);
  },
  updateBookmark(id, { title, url }) {
    const item = this.bookmarks.find((b) => b.id === id);
    if (!item || !/^https?:\/\//i.test(url || '')) return false;
    if (this.bookmarks.some((b) => b.id !== id && b.url === url)) return false;
    delete this.deletedBookmarks[url];
    if (item.url !== url) this.deletedBookmarks[item.url] = Date.now();
    item.title = String(title || url).slice(0, 300);
    item.url = url;
    this.saveBookmarks();
    return true;
  },
  importBookmarks(items) {
    let added = 0;
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || !/^https?:\/\//i.test(item.url || '') || this.bookmarks.some((b) => b.url === item.url)) continue;
      delete this.deletedBookmarks[item.url];
      this.bookmarks.push({ id: 'b_' + Math.random().toString(36).slice(2, 10), title: String(item.title || item.url).slice(0, 300), url: item.url, favicon: '', createdAt: Date.now() });
      added++;
      if (added >= 2000) break;
    }
    if (added) this.saveBookmarks();
    return added;
  },

  // ---- reading list ----
  saveReadingList() {
    save(READING_KEY, { items: this.readingList });
    bus.emit('reading-list', this.readingList);
  },
  addToReadingList({ title, url }) {
    if (!/^https?:\/\//i.test(url || '') || this.readingList.some((r) => r.url === url)) return false;
    this.readingList.unshift({ id: 'r_' + Math.random().toString(36).slice(2, 10), title: String(title || url).slice(0, 300), url, addedAt: Date.now(), read: false });
    this.saveReadingList();
    return true;
  },
  removeFromReadingList(id) {
    this.readingList = this.readingList.filter((r) => r.id !== id);
    this.saveReadingList();
  },
  markReadingListRead(id, read = true) {
    const item = this.readingList.find((r) => r.id === id);
    if (item) { item.read = Boolean(read); this.saveReadingList(); }
  },

  // ---- history ----
  addHistory({ title, url }) {
    if (this.private || url.startsWith('vespera://') || !/^https?:/.test(url)) return;
    const previous = this.history.find((h) => h.url === url);
    this.history = this.history.filter((h) => h.url !== url);
    delete this.deletedHistory[url];
    this.history.unshift({ title: title && title !== url ? title : (previous?.title || url), url, visitedAt: Date.now() });
    if (this.history.length > 500) this.history.length = 500;
    save(HISTORY_KEY, { items: this.history, deleted: this.deletedHistory });
    bus.emit('history', this.history);
    this.pushSync('history', { items: this.history.slice(0, 200), deleted: this.deletedHistory });
  },
  removeHistory(url) {
    this.history = this.history.filter((h) => h.url !== url);
    this.deletedHistory[url] = Date.now();
    save(HISTORY_KEY, { items: this.history, deleted: this.deletedHistory });
    bus.emit('history', this.history);
    this.pushSync('history', { items: this.history, deleted: this.deletedHistory });
  },
  clearHistoryRange(sinceMs) {
    const since = Number(sinceMs) || 0;
    const removed = this.history.filter((h) => (Number(h.visitedAt) || 0) >= since);
    for (const h of removed) this.deletedHistory[h.url] = Date.now();
    this.history = this.history.filter((h) => (Number(h.visitedAt) || 0) < since);
    save(HISTORY_KEY, { items: this.history, deleted: this.deletedHistory });
    bus.emit('history', this.history);
    this.pushSync('history', { items: this.history, deleted: this.deletedHistory });
    return removed.length;
  },
  clearHistory() {
    for (const h of this.history) this.deletedHistory[h.url] = Date.now();
    this.history = [];
    save(HISTORY_KEY, { items: [], deleted: this.deletedHistory });
    bus.emit('history', []);
    this.pushSync('history', { items: [], deleted: this.deletedHistory });
  },

  // ---- privacy stats (session lifetime, per browser) ----
  recordBlock(kind, host, count = 1) {
    const n = Math.max(1, Number(count) || 1);
    if (kind === 'tracker') this.stats.trackers += n;
    else if (kind === 'ad') this.stats.ads += n;
    else if (kind === 'link') this.stats.linksCleaned += n;
    else if (kind === 'https') this.stats.httpsUpgrades += n;
    if (host && (kind === 'tracker' || kind === 'ad')) {
      this.stats.bySite[host] = (this.stats.bySite[host] || 0) + n;
    }
    // Throttle disk writes + UI events: busy pages block hundreds of requests.
    if (!this._statsTimer) {
      this._statsTimer = setTimeout(() => {
        this._statsTimer = null;
        if (!this.private) save(STATS_KEY, this.stats);
        bus.emit('stats', this.stats);
      }, 400);
    }
  },

  // ---- account sync (last-write-wins) ----
  syncTimers: {},
  pushSync(part, value) {
    if (!this.user || this.private) return;
    clearTimeout(this.syncTimers[part]);
    this.syncTimers[part] = setTimeout(async () => {
      const r = await api.sync.putPart(part, value);
      if (r.status === 401) this.clearSession();
      else if (!r.ok) bus.emit('sync-error', r.message || 'Sync is unavailable right now.');
    }, 700);
  },

  clearSession() {
    for (const timer of Object.values(this.syncTimers)) clearTimeout(timer);
    this.syncTimers = {};
    api.setSession(null, null);
    this.user = null;
    bus.emit('user', null);
  },

  async pullSync() {
    if (!this.user || this.private) return { ok: false, skipped: true };
    const r = await api.sync.get();
    if (r.status === 401) { this.clearSession(); return { ok: false, message: 'Your session expired. Please sign in again.' }; }
    if (!r.ok || !r.collections) return { ok: false, message: r.message || 'Could not reach your sync store.' };
    const { settings, bookmarks, history } = r.collections;
    if (settings && typeof settings === 'object' && Object.keys(settings).length) {
      const localDeveloperMode = this.settings.extensions?.developerMode === true;
      this.settings = {
        ...DEFAULT_SETTINGS, ...normalizedExtras(settings),
        shields: { ...DEFAULT_SETTINGS.shields, ...(settings.shields || {}) },
        extensions: { ...DEFAULT_SETTINGS.extensions, ...(settings.extensions || {}), developerMode: localDeveloperMode },
        tabBehavior: normalizedTabBehavior(settings.tabBehavior),
        allowlist: { ...(settings.allowlist || {}) },
      };
      save(SETTINGS_KEY, this.settings);
      if (!this.private) { try { window.vespera?.prefs?.save(structuredClone(this.settings)); } catch { /* renderer test harness has no native prefs */ } }
      try { applyAppearance(); } catch { /* DOM not ready in harness */ }
      bus.emit('settings', this.settings);
    }
    if (bookmarks && Array.isArray(bookmarks.items)) {
      this.deletedBookmarks = { ...cleanTombstones(bookmarks.deleted), ...this.deletedBookmarks };
      const alive = (b) => !(this.deletedBookmarks[b.url] && this.deletedBookmarks[b.url] >= (b.createdAt || 0));
      const remote = bookmarks.items.filter((b) => b && typeof b.url === 'string' && alive(b));
      const seen = new Set(remote.map((b) => b.url));
      this.bookmarks = [...remote, ...this.bookmarks.filter((b) => !seen.has(b.url) && alive(b))];
      save(BOOKMARKS_KEY, { items: this.bookmarks, deleted: this.deletedBookmarks });
      bus.emit('bookmarks', this.bookmarks);
    }
    if (history && Array.isArray(history.items)) {
      this.deletedHistory = { ...cleanTombstones(history.deleted), ...this.deletedHistory };
      const alive = (h) => !(this.deletedHistory[h.url] && this.deletedHistory[h.url] >= (h.visitedAt || 0));
      const remote = history.items.filter((h) => h && typeof h.url === 'string' && Number.isFinite(h.visitedAt) && alive(h));
      this.history = [...remote, ...this.history.filter((h) => alive(h) && !remote.some((r2) => r2.url === h.url))]
        .sort((a, b) => b.visitedAt - a.visitedAt).slice(0, 500);
      save(HISTORY_KEY, { items: this.history, deleted: this.deletedHistory });
      bus.emit('history', this.history);
    }
    return { ok: true };
  },

  async syncNow() {
    if (!this.user || this.private) return { ok: false, message: 'Sign in to sync your data.' };
    const pulled = await this.pullSync();
    if (!pulled.ok) return pulled;
    const parts = [
      ['settings', this.settings],
      ['bookmarks', { items: this.bookmarks, deleted: this.deletedBookmarks }],
      ['history', { items: this.history.slice(0, 200), deleted: this.deletedHistory }],
    ];
    for (const [part, value] of parts) {
      clearTimeout(this.syncTimers[part]);
      const r = await api.sync.putPart(part, value);
      if (!r.ok) {
        if (r.status === 401) this.clearSession();
        return { ok: false, message: r.message || 'Sync failed. Please try again.' };
      }
    }
    return { ok: true };
  },

  async setUser(user) {
    if (this.private && user) {
      // Sign-in is paused in private windows: drop any token a caller just
      // stored and never load/sync account data here.
      api.setSession(null, null);
      this.user = null;
      bus.emit('user', null);
      return { ok: false, skipped: true, message: 'Sign-in is paused in private windows.' };
    }
    this.user = user;
    api.setSession(api.getToken(), user);
    if (!user) {
      for (const timer of Object.values(this.syncTimers)) clearTimeout(timer);
      this.syncTimers = {};
    }
    bus.emit('user', user);
    if (user && !this.private) return this.pullSync();
    return { ok: true };
  },
};

/** Write a data attribute only when it actually changes: redundant writes
 *  still invalidate style for the whole document in some engines, which is
 *  part of the settings-page redraw glitch when saves fire in bursts. */
function setData(root, key, value) {
  if (root.dataset[key] !== value) root.dataset[key] = value;
}

/** Apply theme + accent to <html>. Custom image bytes never enter settings/sync. */
export function applyAppearance() {
  const s = state.settings;
  const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : null;
  const theme = s.theme === 'system' ? (media?.matches ? 'light' : 'dark') : s.theme;
  const root = document.documentElement;
  const resolvedTheme = ['light', 'dark'].includes(theme) ? theme : 'dark';
  setData(root, 'theme', resolvedTheme);
  setData(root, 'themePreference', ['dark', 'light', 'system'].includes(s.theme) ? s.theme : 'dark');
  if (root.style.colorScheme !== resolvedTheme) root.style.colorScheme = resolvedTheme;
  setData(root, 'accent', ['gold', 'violet', 'teal', 'rose'].includes(s.accent) ? s.accent : 'custom');
  setData(root, 'density', s.density === 'compact' ? 'compact' : 'comfortable');
  if (s.accent === 'custom' && /^#[0-9a-f]{6}$/i.test(s.customAccent || '')) {
    const hex = s.customAccent;
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const ink = rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 > 150 ? '#101522' : '#ffffff';
    root.style.setProperty('--accent', hex);
    root.style.setProperty('--accent-2', hex);
    root.style.setProperty('--accent-ink', ink);
    root.style.setProperty('--accent-soft', `rgba(${rgb.join(',')}, .17)`);
  } else {
    for (const key of ['--accent', '--accent-2', '--accent-ink', '--accent-soft']) root.style.removeProperty(key);
  }
  document.body.classList.toggle('vertical-tabs', s.tabLayout === 'vertical');
  document.body.classList.toggle('focus-mode', Boolean(s.extensions?.focusMode));
  setData(root, 'fontSize', s.fontSize || 'medium');
  setData(root, 'fontFamily', ['rounded', 'serif', 'mono'].includes(s.fontFamily) ? s.fontFamily : 'system');
  setData(root, 'contrast', s.accessibility?.highContrast ? 'high' : 'normal');
  setData(root, 'focusHighlight', s.accessibility?.focusHighlight === false ? 'off' : 'on');
  // Spellcheck applies to every Vespera text field (except fields that
  // explicitly opt out with spellcheck="false" in markup, e.g. URLs),
  // and re-applies live when the setting toggles.
  document.querySelectorAll('input:not([type="password"]):not([type="url"]):not([type="email"]), textarea')
    .forEach((el) => { if (el.getAttribute('spellcheck') !== 'false' || el.dataset.spellcheckManaged) { el.spellcheck = s.spellcheck !== false; el.dataset.spellcheckManaged = '1'; } });
  setData(root, 'wpDrift', s.wallpaperDrift === false ? 'off' : 'on');
  // The cache key must describe the actual wallpaper choice. The old key
  // joined the wallpaper *object* ("[object Object]") plus fields that do
  // not exist (stale fields), so it never changed after
  // the first apply: preset picks, custom uploads, dimming and the
  // show-wallpaper toggle saved but never appeared until restart.
  const wpKey = JSON.stringify([
    s.wallpaper?.type || 'builtin', s.wallpaper?.id || 'twilight',
    s.showWallpaper !== false, s.wallpaperDim ?? 40,
    clampAdjust(s.wallpaperAdjust || {}),
  ]);
  if (wpKey !== applyAppearance._wpKey) { applyAppearance._wpKey = wpKey; void applyWallpaper(s); }
}

/** Cheap live accent preview: CSS variables only, no persist/wallpaper. */
export function applyAccentOnly() {
  const s = state.settings; const root = document.documentElement;
  root.dataset.accent = 'custom';
  if (!/^#[0-9a-f]{6}$/i.test(s.customAccent || '')) return;
  const hex = s.customAccent;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-2', hex);
  root.style.setProperty('--accent-ink', rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 > 150 ? '#101522' : '#ffffff');
  root.style.setProperty('--accent-soft', `rgba(${rgb.join(',')}, .17)`);
}
