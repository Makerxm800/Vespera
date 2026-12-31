/** Vespera browser controller. Every page action is bound to its owning tab. */
import { state, applyAppearance, bus } from './state.js';
import { platform } from './platform.js';
import { TabManager, TAB_GROUP_COLORS, animateViewEntry } from './tabs.js';
import { initTabHover } from './tab-hover.js';
import { initTooltips } from './tooltips.js';
import { initOmnibox } from './omnibox.js';
import { toggleShields, updateShieldBadge, hostOf } from './shields.js';
import { openPalette, closePalette, paletteOpen } from './palette.js';
import { toast, escapeHtml } from './toasts.js';
import { icon } from './icons.js';
import { createNavGuard } from '../../shared/nav-guard.mjs';
import { classifyInput, buildSearchUrl, encodeSearchQuery, isInternal, internalPageKey, INTERNAL_PAGES, cleanTrackingParams, safeTabUrl, SEARCH_ENGINES } from '../../shared/privacy-utils.mjs';
import { droppedLink, isLinkDrag } from '../../shared/link-input.mjs';
import { closePopover, openPopover } from './popover.js';
import { confirmAction } from './dialog.js';
import { initDownloads, downloadUrl, downloads, downloadAction, formatBytes, formatSpeed, formatEta, downloadProgress, clearDownloads, activeDownloads } from './downloads.js';
import * as api from './api.js';
import { renderWelcome } from './pages/welcome.js';
import { renderNewtab } from './pages/newtab.js';
import { renderPrivate } from './pages/private.js';
import { renderSettings } from './pages/settings.js';
import { renderPrivacy } from './pages/privacy.js';
import { renderCommunity } from './pages/community.js';
import { renderAccount } from './pages/account.js';
import { renderHistory, renderBookmarks, renderDownloads, renderReadingList } from './pages/library.js';
import { initPasswords, handleLoginSubmit, maybeOfferAutofill } from './passwords.js';
import { renderLogs } from './pages/logs.js';
import { renderExtensions, extensionPermissionsPopover } from './pages/extensions.js';
import { extensionSiteAccess } from '../../shared/extensions.mjs';
import { renderReader, renderNotFound } from './pages/tools.js';
import { renderUpdates } from './pages/updates.js';
import { renderAbout } from './pages/about.js';
import { renderTaskManager } from './pages/task-manager.js';
import { bridge } from './app-bridge.js';
import { initProfileMenu } from './profile-menu.js';
import { maybeShowWhatsNew, compareVersions, APP_VERSION } from './whats-new.js';
import { maybeShowTour, showTour, setTourPrivate } from './tour.js';
import { openPrivateWindow } from './private-window.js';

const PAGE_RENDERERS = {
  'vespera://newtab': renderNewtab, 'vespera://private': renderPrivate, 'vespera://welcome': renderWelcome,
  'vespera://settings': renderSettings, 'vespera://privacy': renderPrivacy,
  'vespera://community': renderCommunity, 'vespera://account': renderAccount,
  'vespera://history': renderHistory, 'vespera://bookmarks': renderBookmarks, 'vespera://reading-list': renderReadingList,
  'vespera://downloads': renderDownloads, 'vespera://shields': renderPrivacy,
  'vespera://logs': renderLogs, 'vespera://extensions': renderExtensions,
  'vespera://reader': renderReader,
  'vespera://updates': renderUpdates, 'vespera://about': renderAbout,
  'vespera://task-manager': renderTaskManager,
};
let tabs, omnibox, saveTimer, serviceVersion = '1.4.2';
let tabHover;
let previousDark = false;
let previousShieldPrefs = '';
let extensionActionRequest = 0;
let updateAvailable = false;
let storeDismissed = null;
/** id -> extension details, kept fresh for the toolbar menu and page "Open" buttons. */
const extensionCache = new Map();
const contentEl = document.getElementById('content');
const $ = (id) => document.getElementById(id);
const DESKTOP_RELEASES = 'https://github.com/Makerxm800/Vespera/releases/latest';
const diagnostics = [];
function diagnostic(message) { diagnostics.unshift({ at: Date.now(), message: String(message) }); if (diagnostics.length > 100) diagnostics.pop(); }
window.addEventListener('error', (e) => diagnostic(e.message));
window.addEventListener('unhandledrejection', (e) => diagnostic(e.reason?.message || e.reason));

function navigate(input, opts = {}) {
  const value = String(input?.value ?? input ?? '').trim();
  if (!value) return;
  if (/^(mailto|tel|sms):/i.test(value)) return toast('Mail and phone links open in another app, and Vespera cannot hand them over yet. Copy the address instead.', 'info', 6500);
  const tab = opts.tab || tabs.active;
  if (!tab) return;
  const target = opts.kind === 'search' ? { kind: 'search', value } : opts.kind === 'url' ? classifyInput(value) : classifyInput(value);
  let url = target.kind === 'search' ? buildSearchUrl(target.value, state.settings.searchEngine, state.settings.customSearchEngines) : target.value;
  if (!safeTabUrl(url)) return toast('That address is not a safe web page. Use an http:// or https:// address.', 'error');
  const sh = state.settings.shields;
  if (sh.enabled && sh.cleanLinks && !isInternal(url)) {
    const clean = cleanTrackingParams(url);
    if (clean.removed.length) { tab.shields.cleaned += clean.removed.length; state.recordBlock('link', hostOf(clean.url)); url = clean.url; }
  }
  if (sh.enabled && sh.httpsOnly && url.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/)/i.test(url)) {
    url = 'https://' + url.slice(7); state.recordBlock('https', hostOf(url));
  }
  openInTab(tab, url);
}

/** Settings is a regular internal page so it stays in the tab's navigation history. */
function openSettingsPage(section = '', tab = tabs?.active) {
  if (!tab) return;
  const route = `vespera://settings${section ? '#' + encodeURIComponent(section) : ''}`;
  if (tab.url === route || (!section && tab.url.split('#')[0] === 'vespera://settings')) return;
  navigate(route, { tab });
}
/** Settings popup over the current page (gear button): close with X, Esc or click-outside. */
function openSettingsPopup(section = '') {
  if (document.querySelector('dialog.settings-popup')) return;
  closePopover();
  const dialog = document.createElement('dialog');
  dialog.className = 'settings-popup';
  dialog.setAttribute('aria-label', 'Settings');
  dialog.innerHTML = `<div class="settings-popup-head"><span class="settings-popup-title">${icon('gear')} Settings</span><span class="grow"></span><button class="btn btn-ghost btn-sm" data-settings-full>Open full page</button><button class="icon-btn" data-settings-close aria-label="Close settings">${icon('x')}</button></div><div class="settings-popup-body page-scroll"></div>`;
  document.body.appendChild(dialog);
  const body = dialog.querySelector('.settings-popup-body');
  const close = () => { if (dialog.open) dialog.close(); dialog.remove(); window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed')); platform.syncGuests(); };
  const ctx = {
    navigate: (v, o = {}) => { close(); navigate(v, o); },
    openTab: (v) => { close(); tabs.add(v); },
    toast, getActiveTab: () => tabs.active, getActiveSite: () => tabs.tabs.find((t) => t.id === tabs.activeId && !t._internal) || null,
    refreshChrome: (rebuildTabs) => { applyAppearance(); omnibox?.refreshEngine(); if (rebuildTabs) { positionTabUI(); tabs.render(); } },
    rerenderPage: () => renderSettings(body, ctx),
    refreshPage: () => renderSettings(body, ctx),
    reload: () => reload(), reader: () => openReader(),
    version: () => serviceVersion, diagnostics: () => diagnostics,
    getAllTabs: () => tabs.tabs,
    closeTabById: (id) => tabs.close(id),
    activateTab: (id) => tabs.activate(id),
    download: downloadUrl, back: () => goBack(),
  };
  dialog.querySelector('[data-settings-close]').onclick = close;
  // Explicit Escape handling: native dialog cancel can be swallowed when
  // another overlay's keydown handler calls preventDefault first (seen in
  // headless CI), leaving the popup stuck open.
  dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
  dialog.querySelector('[data-settings-full]').onclick = () => { close(); openSettingsPage(section); };
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  dialog.addEventListener('cancel', () => { dialog.remove(); window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed')); platform.syncGuests(true); });
  // Open FIRST, render second. Rendering the whole settings page into a
  // closed (display:none) dialog and only then showModal() left the
  // first open clipped at the top with the native guest still covering
  // the body — only the header, above the guest, was visible. Opening
  // and hiding the guest immediately, before the heavy render, makes
  // the first open identical to every later one.
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
  platform.syncGuests(true);
  try { renderSettings(body, ctx); } catch (err) { diagnostic(err.stack || err.message); }
  if (section) requestAnimationFrame(() => { const link = body.querySelector(`.settings-nav [data-section="${CSS.escape(section)}"]`); if (link) link.click(); else body.querySelector('#' + CSS.escape(section))?.scrollIntoView({ block: 'start' }); });
  dialog.querySelector('[data-settings-close]')?.focus({ preventScroll: true });
}
/** A sleeping tab keeps its place, title and history but frees the page it was showing. */
function wakeTab(tab) {
  if (!tab?.sleeping) return;
  tab.sleeping = false;
  openInTab(tab, tab.url, { push: false });
  tabs.update(tab);
}
function sleepIdleTabs() {
  const s = state.settings;
  if (s.memorySaver === false || !tabs) return;
  const now = Date.now(), limit = Math.max(1, Number(s.memorySaverMinutes) || 15) * 60000;
  const active = tabs.active;
  if (active) active.lastActiveAt = now;
  for (const tab of tabs.tabs) {
    if (tab === active || tab.sleeping || tab._internal || !tab.view || tab.audible || tab.loading) continue;
    if (!tab.lastActiveAt) { tab.lastActiveAt = now; continue; }
    if (now - tab.lastActiveAt < limit) continue;
    disposeView(tab, { closeGuest: true }); tab.sleeping = true; tabs.update(tab);
  }
}
/** Blur and background animation cost real CPU/GPU time; ease off on slower computers or when asked. */
function applyEffectsMode() {
  const mode = state.settings.reduceEffects || 'auto';
  let slow = false;
  try { slow = (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4 || matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* keep full effects */ }
  document.documentElement.dataset.effects = mode === 'on' || (mode === 'auto' && slow) ? 'lite' : 'full';
}
function disposeView(tab, { closeGuest = false } = {}) {
  clearTimeout(tab.loadTimer);
  if (closeGuest) platform.closeGuest(tab.id);
  try { tab.pageCleanup?.(); } catch (err) { diagnostic(err.message); }
  tab.pageCleanup = null;
  tab.disposeView?.();
  tab.disposeView = null;
  tab.view?.remove(); tab.view = null;
}
function openInTab(tab, url, { push = true, reuseGuest = false } = {}) {
  // Local files are accepted only by the desktop browser. The public
  // omnibox/search path deliberately keeps file: disabled.
  url = safeTabUrl(url, { allowFile: platform.isDesktop });
  if (!url) return;
  tab.sleeping = false;
  closePopover(); closeFind();
  disposeView(tab);
  if (push) {
    tab.entries = tab.entries.slice(0, tab.entryIndex + 1);
    tab.entries.push({ url, title: INTERNAL_PAGES[internalPageKey(url)]?.title || url });
    if (tab.entries.length > 100) tab.entries.shift();
    tab.entryIndex = tab.entries.length - 1;
  }
  tab.url = url;
  tab._internal = isInternal(url);
  tab.audible = false;
  tab.error = null; tab.favicon = null; tab.reader ||= null;
  tab.shields = { blocked: 0, ads: 0, trackers: 0, cosmetic: 0, cleaned: tab.shields?.cleaned || 0, domains: {} };
  if (tab._internal) {
    tab.title = INTERNAL_PAGES[internalPageKey(url)]?.title || 'Page not found';
    tab.loading = false;
    tab.view = document.createElement('div'); tab.view.className = 'page-scroll';
    contentEl.appendChild(tab.view);
    renderInternalPage(tab.view, url, tab);
  } else {
    tab.title = hostOf(url) || url; tab.loading = true;
    tab.view = platform.createView(tab);
    tab.disposeView = platform.bindView(tab.view, tab, {
      onLoading: (loading) => {
        tab.loading = loading;
        if (!loading) { clearTimeout(tab.loadTimer); applyPageExtensions(tab); state.addHistory({ title: tab.title, url: tab.url }); }
        tabs.update(tab);
      },
      onTitle: (title) => { tab._guestProgressAt = Date.now(); if (title) { tabs.update(tab, { title }); state.addHistory({ title, url: tab.url }); } },
      onUrl: (next) => {
        tab._guestProgressAt = Date.now();
        if (!safeTabUrl(next, { allowFile: platform.isDesktop }) || isInternal(next)) return;
        // Native back/forward: move the entry pointer instead of
        // rewriting the current entry.
        if (tab.entries[tab.entryIndex - 1]?.url === next) tab.entryIndex -= 1;
        else if (tab.entries[tab.entryIndex + 1]?.url === next) tab.entryIndex += 1;
        // A new host must not keep the previous site's favicon: clear it
        // so the strip renders the new host's /favicon.ico (or letter)
        // until the guest reports a real one.
        if (hostOf(next) !== hostOf(tab.url)) tab.favicon = null;
        tab.url = next; tab.entries[tab.entryIndex] = { url: next, title: tab.title };
        tabs.update(tab);
      },
      onFavicon: (favicon) => {
        if (typeof favicon === 'string' && /^(https?:|data:image\/)/.test(favicon)) tabs.update(tab, { favicon });
      },
      onLoaded: ({ url: loadedUrl } = {}) => {
        tab._guestProgressAt = Date.now();
        applySiteZoom(tab, loadedUrl || tab.url);
        applyPageExtensions(tab);
        // Real tab-hover thumbnail: capture the page once it has loaded
        // (captureForTab was defined but never called, so native tabs
        // only ever showed the letter fallback).
        clearTimeout(tab._previewCaptureTimer);
        tab._previewCaptureTimer = setTimeout(() => tabHover?.captureForTab(tab), 700);
        platform.evalInPage(tab.view, `document.querySelectorAll('input,textarea,[contenteditable]').forEach((el) => { el.spellcheck = ${state.settings.spellcheck !== false}; })`).catch(() => {});
      },
      onLogin: (data) => { void handleLoginSubmit(tab, data); },
      onLoginForm: (data) => { if (tab.id === tabs.activeId) void maybeOfferAutofill(tab, data?.url || tab.url); },
      onAudioState: ({ audible }) => { const next = Boolean(audible); if (tab.audible !== next) tabs.update(tab, { audible: next }); },
      onError: (message) => showLoadError(tab, message),
      onLink: (link, newTab, foreground = true, gesture = '') => {
        if (!newTab) return navigate(link, { tab, kind: 'url' });
        if (state.settings.shields.blockPopups && !gesture && foreground) {
          toast('A site tried to open a new tab without a click. Pop-ups are blocked in Settings → Privacy & Shields.', 'info', 6000);
          return;
        }
        if (gesture === 'middle' && state.settings.tabBehavior.middleClickOpensTab === false) {
          return link.startsWith('file:') ? openInTab(tab, link) : navigate(link, { tab, kind: 'url' });
        }
        tabs.add(link, { activate: foreground, besideId: tab.id, groupId: tab.groupId || null });
      },
      onDownload: (link, name) => downloadUrl(link, name),
      onShield: (kind, count) => { if (!count) return; tab.shields[kind === 'tracker' ? 'trackers' : 'ads'] += count; tab.shields.blocked += count; for (let i = 0; i < count; i++) state.recordBlock(kind, hostOf(tab.url)); tabs.update(tab); },
      onFound: (result) => { $('find-count').textContent = result.matches ? `${result.activeMatchOrdinal} / ${result.matches}` : result.query === '' ? '' : 'No matches'; },
      onShortcut: (action) => handlePageShortcut(tab, action),
      onContext: (info, x, y) => showContextMenu(tab, x, y, info),
    });
    // Bind and attach first so the guest placeholder has real bounds,
    // then start the navigation.
    contentEl.appendChild(tab.view);
    platform.navigateView(tab.view, url, { reuseIfSame: reuseGuest });
    state.addHistory({ title: tab.title, url });
    tab._guestProgressAt = Date.now();
    const armLoadTimer = () => {
      clearTimeout(tab.loadTimer);
      tab.loadTimer = setTimeout(() => {
        if (!tab.loading || !tab.view) return;
        // A native guest that is still reporting progress (navigated /
        // title / loaded) is not a failed page — re-arm instead of
        // dropping the error fallback over a slow search result.
        if (Date.now() - (tab._guestProgressAt || 0) < 20000) { armLoadTimer(); return; }
        showLoadError(tab, 'This page is taking longer than expected. You can retry or open the original site.');
      }, 25000);
    };
    armLoadTimer();
  }
  tab.view.classList.toggle('hidden', tabs.activeId !== tab.id);
  if (tabs.activeId === tab.id) animateViewEntry(tab.view);
  tabs.update(tab);
  applyPageExtensions(tab);
  platform.syncGuests();
}
function showLoadError(tab, message) {
  clearTimeout(tab.loadTimer);
  tab.loading = false; tab.error = message;
  tabs.update(tab);
  if (!tab.view?.classList.contains('web-frame') || tab.view.querySelector('.load-error')) return;
  const overlay = document.createElement('div'); overlay.className = 'load-error';
  overlay.innerHTML = `<div class="error-symbol">${icon('globe')}</div><span class="chip">Let’s try that again</span><h1>This page couldn’t be opened</h1>
    <p>${escapeHtml(message)}</p><div class="error-host">${escapeHtml(hostOf(tab.url) || tab.url)}</div>
    <div class="hero-actions"><button class="btn btn-primary" data-retry>${icon('refresh')} Try again</button><a class="btn" href="${escapeHtml(tab.url)}" target="_blank" rel="noopener noreferrer">Open original ${icon('external')}</a><button class="btn btn-ghost" data-home>Back home</button></div>
    <p class="small faint">Some websites limit embedded browsing. “Open original” visits the site directly.</p>`;
  tab.view.appendChild(overlay);
  overlay.querySelector('[data-retry]').onclick = () => reload(tab);
  overlay.querySelector('[data-home]').onclick = () => navigate('vespera://newtab', { tab });
}
function renderInternalPage(page, url, tab) {
  try { tab.pageCleanup?.(); } catch { /* stale page */ }
  tab.pageCleanup = null;
  const key = internalPageKey(url);
  const renderer = PAGE_RENDERERS[key] || renderNotFound;
  const activeWebsiteTab = () => tabs.tabs.find((item) => item.id === tabs.activeId && !item._internal) || tabs.tabs.filter((item) => !item._internal).at(-1) || null;
  const ctx = {
    navigate: (v, o = {}) => navigate(v, { ...o, tab }),
    openTab: (v) => tabs.add(v), toast, getActiveTab: () => tab,
    // The website the user is currently looking at — the Access panel and
    // Reader View action can use it even while an internal page is open.
    getActiveSite: activeWebsiteTab,
    refreshChrome: (rebuildTabs) => { applyAppearance(); omnibox?.refreshEngine(); if (rebuildTabs) { positionTabUI(); tabs.render(); } },
    rerenderPage: () => renderInternalPage(page, url, tab),
    refreshPage: () => openInTab(tab, tab.url, { push: false }),
    reload: () => reload(tab), reader: () => {
      const website = activeWebsiteTab();
      if (website && website.id !== tabs.activeId) tabs.activate(website.id);
      return openReader(website || tab);
    },
    version: () => serviceVersion, diagnostics: () => diagnostics,
    download: downloadUrl,
    back: () => goBack(tab),
  };
  try { tab.pageCleanup = renderer(page, ctx) || null; }
  catch (err) { diagnostic(err.stack || err.message); page.innerHTML = `<div class="page"><h1>Something went wrong</h1><p>${escapeHtml(err.message)}</p><button class="btn" id="page-retry">Try again</button></div>`; page.querySelector('#page-retry').onclick = ctx.rerenderPage; }
  const section = url.includes('#') ? url.split('#')[1] : '';
  if (section) requestAnimationFrame(() => { const link = page.querySelector(`.settings-nav [data-section="${CSS.escape(section)}"]`); if (link) link.click(); else page.querySelector('#' + CSS.escape(section))?.scrollIntoView({ block: 'start' }); });
}

function updateChromeFor(tab) {
  if (!tab || tabs.active !== tab) return;
  tab.lastActiveAt = Date.now();
  if (tab.sleeping) { wakeTab(tab); return; }
  omnibox?.setUrl(tab.url, tab._internal);
  updateShieldBadge(tab);
  $('btn-back').disabled = tab.entryIndex <= 0 && !platform.canGoBack(tab.view);
  $('btn-forward').disabled = tab.entryIndex >= tab.entries.length - 1 && !platform.canGoForward(tab.view);
  platform.syncGuests();
  $('btn-reload').innerHTML = icon(tab.loading ? 'x' : 'refresh');
  $('btn-reload').title = tab.loading ? 'Stop loading' : 'Reload (Ctrl+R)';
  const marked = state.isBookmarked(tab.url);
  $('btn-bookmark').innerHTML = icon(marked ? 'bookmarkFill' : 'bookmark');
  $('btn-bookmark').classList.toggle('is-active', marked);
  $('btn-bookmark').title = marked ? 'Remove bookmark' : 'Bookmark this page (Ctrl+D)';
  document.title = (tab.title || 'New Tab') + ' — Vespera' + (state.private ? ' (Private)' : '');
  document.querySelectorAll('[data-nav]').forEach((el) => el.classList.toggle('active',
    Boolean(tab._internal && el.dataset.nav === internalPageKey(tab.url))));
  syncStoreBanner(tab);
  // Refresh the hover thumbnail for the tab now in front (guarded
  // inside captureForTab against repeats for the same URL).
  if (!tab._internal && !tab.loading) {
    clearTimeout(tab._previewCaptureTimer);
    tab._previewCaptureTimer = setTimeout(() => tabHover?.captureForTab(tab), 900);
  }
  const zp = $('zoom-pill');
  if (zp) { const pct = Math.round((tab.zoom || 1) * 100); zp.textContent = pct + '%'; zp.classList.toggle('hidden', pct === 100 || tab._internal); }
 
}
/** Chrome Web Store detail URLs carry a 32-character extension id in the path. */
function storeExtId(url) {
  const value = String(url || '');
  const match = value.match(/chromewebstore\.google\.com\/detail\/[^/?#]*\/([a-p]{32})/i)
    || value.match(/chromewebstore\.google\.com\/([a-p]{32})/i)
    || value.match(/chrome\.google\.com\/webstore\/detail\/[^/?#]*\/([a-p]{32})/i);
  return match ? match[1].toLowerCase() : null;
}
function extensionRuntimeAvailable() {
  return Boolean(window.vespera?.extensions);
}
/**
 * Google's store refuses to install anything outside Chrome ("Download Chrome"
 * is its only suggestion), so on a detail page Vespera offers the install itself.
 */
function syncStoreBanner(tab) {
  const banner = document.getElementById('store-banner');
  if (!banner) return;
  const id = (extensionRuntimeAvailable() && !state.private) ? storeExtId(tab?.url) : null;
  const show = Boolean(id) && storeDismissed !== id;
  banner.classList.toggle('hidden', !show);
  if (!show) return;
  const title = tab?.title && !/^https?:/i.test(tab.title) ? tab.title : '';
  document.getElementById('store-banner-copy').textContent = title
    ? `“${title}” cannot be added from this page — Google only lets Chrome install extensions. Vespera can install it for you.`
    : 'Google only lets Chrome install extensions — Vespera can install this one for you.';
}
const storeInstallsInFlight = new Set();
/**
 * Shared Web Store install flow ("Add to Vespera" button on the store page
 * and the store banner): Vespera confirm dialog first — nothing downloads
 * before it — then a progress toast, a ~100s timeout, and success/error
 * toasts. The .crx is fetched in Rust, so no downloads-list entry appears.
 * Permissions are only readable once the package is unpacked, so the
 * confirm is by name/id and the granted permissions land in the
 * Extensions page details panel after install.
 */
async function installExtensionFromStore({ id, url, name } = {}) {
  if (!extensionRuntimeAvailable() || state.private) return toast('Third-party extensions are unavailable in this runtime.', 'info');
  const extId = String(id || storeExtId(url) || '').toLowerCase();
  if (!/^[a-p]{32}$/.test(extId)) return toast('That does not look like a Chrome Web Store extension.', 'error', 6000);
  if (storeInstallsInFlight.has(extId)) return toast('That extension is already installing…', 'info');
  const already = extensionCache.get(extId);
  const label = name || already?.ext?.name || 'this extension';
  const confirmed = await confirmAction({
    title: already ? `Reinstall ${label}?` : `Add ${label} to Vespera?`,
    message: `Extension ID: ${extId}. Extensions can read or change website content, and Vespera runs a subset of Chrome extension APIs, so some may not work as expected. Only add extensions you trust. Nothing has been downloaded yet.`,
    confirmText: already ? 'Reinstall' : 'Add to Vespera',
  });
  if (!confirmed) return;
  storeInstallsInFlight.add(extId);
  toast(`Installing ${label}… downloading from the Chrome Web Store.`, 'info', 12000);
  let timer = null;
  try {
    const result = await Promise.race([
      window.vespera.extensions.installFromStore(url || `https://chromewebstore.google.com/detail/${extId}`),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The install timed out. Check your connection and try again.')), 100000); }),
    ]);
    if (result?.ok) {
      storeDismissed = extId;
      document.getElementById('store-banner')?.classList.add('hidden');
      // Refreshes the toolbar actions and, via the bus, the Installed
      // list if the Extensions page is open.
      if (result.extensions) bus.emit('extensions', result.extensions);
      else window.vespera.extensions.list().then((items) => bus.emit('extensions', Array.isArray(items) ? items : [])).catch(() => {});
      toast(result.note || `${result.name || label} installed. Review its permissions in Extensions.`, result.note ? 'info' : 'ok', result.note ? 9000 : 5000);
    } else {
      toast(result?.message || 'This extension could not be installed.', 'error', 7000);
    }
  } catch (err) {
    toast(err.message || 'This extension could not be installed.', 'error', 7000);
  } finally {
    if (timer) clearTimeout(timer);
    storeInstallsInFlight.delete(extId);
  }
}
/** "Add to Vespera" clicked on a store page (guest.rs event, payload {id}). */
function handleStoreInstallRequest(payload) {
  const id = String(payload?.id || '').toLowerCase();
  if (!/^[a-p]{32}$/.test(id)) return;
  const tab = tabs?.tabs?.find((t) => storeExtId(t.url) === id) || tabs?.active;
  const title = tab?.title && !/^https?:/i.test(tab.title)
    ? tab.title.replace(/\s*[-–|]\s*Chrome Web Store\s*$/i, '').trim() : '';
  installExtensionFromStore({ id, url: tab?.url, name: title || undefined });
}
async function installFromStorePage() {
  const tab = tabs.active;
  const id = storeExtId(tab?.url);
  const banner = document.getElementById('store-banner');
  const btn = document.getElementById('store-install');
  if (!id || !btn || btn.disabled) return;
  const title = tab?.title && !/^https?:/i.test(tab.title)
    ? tab.title.replace(/\s*[-–|]\s*Chrome Web Store\s*$/i, '').trim() : '';
  banner.classList.add('is-installing');
  btn.disabled = true;
  btn.textContent = 'Installing…';
  try {
    await installExtensionFromStore({ id, url: tab.url, name: title || undefined });
  } finally {
    banner.classList.remove('is-installing');
    btn.disabled = false;
    btn.innerHTML = `${icon('puzzle')} Add to Vespera`;
  }
}
async function applyPageExtensions(tab) {
  if (!platform.isGuestView(tab.view) || tab._internal) return;
  try {
    await platform.injectCss(tab.view, state.settings.extensions.darkPages
      ? 'html{filter:invert(1) hue-rotate(180deg)!important;background:#111!important}img,video,canvas{filter:invert(1) hue-rotate(180deg)}'
      : '');
  } catch { /* Page navigated while CSS was being applied. */ }
}
/** Per-site zoom wins, then the default page zoom. */
function applySiteZoom(tab, url) {
  if (!tab || tab._internal) return;
  const host = hostOf(url || tab.url);
  const factor = (host && state.settings.siteZoom?.[host]) || state.settings.pageZoomDefault || 1;
  if (tab.zoom !== factor) { tab.zoom = factor; platform.setZoom(tab.view, factor); if (tab.id === tabs?.activeId) updateChromeFor(tab); }
}
function positionTabUI() {
  const vertical = state.settings.tabLayout === 'vertical';
  const railHidden = Boolean(state.settings.railHidden) && !vertical;
  const behavior = state.settings.tabBehavior || {};
  document.body.classList.toggle('vertical-tabs', vertical);
  document.body.classList.toggle('rail-hidden', railHidden);
  document.body.classList.toggle('tabs-no-scroll', behavior.scrollableTabStrip === false);
  document.body.classList.toggle('tabs-hide-close', behavior.hideCloseButtons === true);
  document.body.classList.toggle('tab-groups-disabled', behavior.tabGroupsEnabled === false);
  document.body.classList.toggle('tabs-inactive-dimmed', behavior.inactiveTabAppearance === 'dimmed');
  document.body.classList.toggle('tabs-inactive-minimal', behavior.inactiveTabAppearance === 'minimal');
  $('vtabs').classList.toggle('hidden', !vertical);
  $('rail').classList.toggle('hidden', vertical || railHidden);
  // The layout toggle lives in whichever panel is currently visible.
  document.querySelector('[data-vtabs]')?.classList.toggle('active', vertical);
  const hideBtn = $('btn-hide-vt');
  if (hideBtn) { hideBtn.title = vertical ? 'Show tabs on top' : 'Hide tab sidebar'; hideBtn.setAttribute('aria-label', hideBtn.title); }
  const reveal = $('btn-show-rail');
  if (reveal) { reveal.hidden = !railHidden; reveal.setAttribute('aria-expanded', String(!railHidden)); }
  const toolbar = $('toolbar');
  if (vertical) $('toolbar-vt').appendChild(toolbar);
  else $('app').insertBefore(toolbar, $('main-row'));
}
function buildRail() {
  // Slim rail: only quick actions that are not already in the toolbar/menu.
  // Extensions, downloads, account and community live in the toolbar, profile
  // menu and browser menu — duplicating them here was clutter.
  const items = [
    ['vespera://newtab', 'sparkle', 'Home'],
    ['vespera://bookmarks', 'bookmark', 'Bookmarks'],
    ['vespera://history', 'history', 'History'],
    ['vespera://privacy', 'shield', 'Privacy Hub'],
  ];
  $('rail').innerHTML = items.map(([url, ic, title]) => `<button class="icon-btn" data-nav="${url}" title="${title}" aria-label="${title}">${icon(ic)}</button>`).join('')
    + `<div class="rail-sep"></div><button class="icon-btn" data-vtabs title="Show tabs on the side" aria-label="Show tabs on the side">${icon('panel')}</button>`
    + `<button class="icon-btn rail-collapse" data-rail-collapse title="Hide sidebar" aria-label="Hide sidebar">${icon('x')}</button>`;
  // Settings lives in the browser menu (and Ctrl+,) — not duplicated here.
  $('vtabs-foot').innerHTML = items.slice(1).map(([url, ic, title]) => `<button class="vtab-nav" data-nav="${url}">${icon(ic)} ${title}</button>`).join('');
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
    btn.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); tabs.add(btn.dataset.nav); } });
  });
  $('rail').querySelector('[data-rail-collapse]')?.addEventListener('click', () => state.set('railHidden', true));
}
function renderBookmarksBar() {
  const bar = $('bookmarks-bar');
  if (!bar) return;
  bar.classList.toggle('hidden', !state.settings.showBookmarksBar);
  syncSavedGroups();
  const groupChips = savedGroups().map((g, i) => `<button class="bookmark-chip saved-group-chip" data-saved-group="${i}" title="Saved group: ${escapeHtml(g.group.title)} (${g.tabs.length} tabs)"><span class="group-dot" data-group-color="${escapeHtml(g.group.color)}"></span><span>${escapeHtml(g.group.title)}</span></button>`).join('');
  bar.innerHTML = groupChips + (state.bookmarks.length ? state.bookmarks.map((b) => `<button class="bookmark-chip" data-bookmark-url="${escapeHtml(b.url)}" data-bookmark-id="${escapeHtml(b.id || '')}" title="${escapeHtml(b.title || b.url)}\n${escapeHtml(b.url)}">${b.favicon ? `<img class="bookmark-favicon" src="${escapeHtml(b.favicon)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : icon('globe')}<span>${escapeHtml(b.title || b.url)}</span></button>`).join('') : '<button class="text-btn" data-open-bookmarks>Manage bookmarks</button>');
  bar.querySelectorAll('[data-bookmark-url]').forEach((b) => {
    b.onclick = (e) => { if (e.ctrlKey || e.metaKey) tabs.add(b.dataset.bookmarkUrl, { activate: false }); else navigate(b.dataset.bookmarkUrl); };
    b.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); tabs.add(b.dataset.bookmarkUrl, { activate: false }); } };
    b.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); openBookmarkMenu(b.dataset.bookmarkUrl, b.dataset.bookmarkId, e.clientX, e.clientY); };
  });
  bar.querySelector('[data-open-bookmarks]')?.addEventListener('click', () => navigate('vespera://bookmarks'));
  bar.querySelectorAll('[data-saved-group]').forEach((chip) => {
    chip.onclick = () => {
      const saved = savedGroups()[Number(chip.dataset.savedGroup)];
      const live = saved && tabs.groups?.find?.((g) => g.title === saved.group.title && g.color === saved.group.color);
      const liveTabs = live ? tabs.groupTabs(live.id) : [];
      if (liveTabs.length) tabs.activate(liveTabs[0].id);
      else reopenSavedGroup(Number(chip.dataset.savedGroup));
    };
    chip.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); const list = savedGroups(); const g = list[Number(chip.dataset.savedGroup)]; if (g) { list.splice(Number(chip.dataset.savedGroup), 1); writeSavedGroups(list); toast(`Removed “${g.group.title}” from saved groups.`, 'info'); renderBookmarksBar(); } };
  });
}
const navGuard = createNavGuard(300);
function guardedNav(tab, direction) {
  if (!tab) return;
  const decision = navGuard.press(tab.id, direction);
  if (decision === 'run') { direction === 'back' ? goBackNow(tab) : goForwardNow(tab); return; }
  if (decision === 'queue') {
    clearTimeout(tab._navPendingTimer);
    tab._navPendingTimer = setTimeout(() => {
      const dir = navGuard.takePending(tab.id);
      if (dir && tabs.tabs.includes(tab)) dir === 'back' ? goBackNow(tab) : goForwardNow(tab);
    }, 320);
  }
}
function goBack(tab = tabs.active) { guardedNav(tab, 'back'); }
function goForward(tab = tabs.active) { guardedNav(tab, 'forward'); }
function goBackNow(tab) {
  if (!tab) return;
  const target = tab.entries[tab.entryIndex - 1];
  if (target && !isInternal(target.url) && platform.back(tab.view)) return;
  if (tab.entryIndex <= 0) return;
  tab.entryIndex--; openInTab(tab, tab.entries[tab.entryIndex].url, { push: false, reuseGuest: true });
}
function goForwardNow(tab) {
  if (!tab) return;
  const target = tab.entries[tab.entryIndex + 1];
  if (target && !isInternal(target.url) && platform.forward(tab.view)) return;
  if (tab.entryIndex >= tab.entries.length - 1) return;
  tab.entryIndex++; openInTab(tab, tab.entries[tab.entryIndex].url, { push: false, reuseGuest: true });
}
function reload(tab = tabs.active) {
  if (!tab) return;
  if (tab.sleeping) { wakeTab(tab); return; }
  closeFind();
  if (tab._internal) { renderInternalPage(tab.view, tab.url, tab); toast('Page refreshed', 'ok', 1400); return; }
  tab.view?.querySelector('.load-error')?.remove(); tab.error = null; tab.loading = true;
  // "Requests blocked on this page" is per load: a reload recounts from
  // zero instead of stacking the previous load's blocks on top.
  tab.shields = { blocked: 0, ads: 0, trackers: 0, cosmetic: 0, cleaned: tab.shields?.cleaned || 0, domains: {} };
  if (platform.isGuestView(tab.view)) platform.reload(tab.view);
  else openInTab(tab, tab.url, { push: false, reuseGuest: true });
  tabs.update(tab);
  clearTimeout(tab.loadTimer);
  tab.loadTimer = setTimeout(() => { if (tab.loading) showLoadError(tab, 'The site did not respond. Try again or open the original.'); }, 25000);
}
function bookmarkActive() {
  try {
  const tab = tabs.active;
  if (!tab || tab._internal || !/^https?:\/\//i.test(tab.url || '')) return toast('Open a website to bookmark it.', 'info');
  const existing = state.bookmarks.find((b) => b.url === tab.url);
  if (existing) {
    state.removeBookmark(existing.id);
    toast('Bookmark removed', { kind: 'ok', key: 'bookmark', actionLabel: 'Undo',
      onAction: () => { state.addBookmark({ title: existing.title, url: existing.url, favicon: existing.favicon }); updateChromeFor(tab); } });
  } else {
    state.addBookmark({ title: tab.title, url: tab.url });
    toast('Page saved to bookmarks', { kind: 'ok', key: 'bookmark', actionLabel: 'Undo',
      onAction: () => { const b = state.bookmarks.find((x) => x.url === tab.url); if (b) state.removeBookmark(b.id); updateChromeFor(tab); } });
  }
  updateChromeFor(tab);
  } catch (err) {
    // Bookmarking must never take the browser down with it.
    diagnostic('bookmark: ' + (err?.message || err));
    toast('That bookmark could not be saved. The page is still open.', 'error');
  }
}
async function setZoom(delta, reset = false) {
  const tab = tabs.active;
  tab.zoom = reset ? (state.settings.pageZoomDefault || 1) : Math.max(.5, Math.min(2, Math.round((tab.zoom + delta) * 10) / 10));
  const host = hostOf(tab.url);
  if (host && !tab._internal) {
    const siteZoom = { ...(state.settings.siteZoom || {}) };
    if (reset || tab.zoom === (state.settings.pageZoomDefault || 1)) delete siteZoom[host];
    else siteZoom[host] = tab.zoom;
    state.settings.siteZoom = siteZoom;
    state.saveSettings();
  }
  await platform.setZoom(tab.view, tab.zoom); updateChromeFor(tab);
  const value = $('zoom-value'); if (value) value.textContent = Math.round(tab.zoom * 100) + '%';
  const zp = $('zoom-pill'); if (zp) { zp.textContent = Math.round(tab.zoom * 100) + '%'; zp.classList.toggle('hidden', Math.round(tab.zoom * 100) === 100); }
}
function toggleTabMute(id) {
  const tab = tabs.tabs.find((item) => item.id === id);
  if (!tab || tab._internal) return;
  tab.muted = !tab.muted;
  platform.setAudioMuted(tab.view, tab.muted);
  tabs.update(tab, { muted: tab.muted });
}
window.addEventListener('vespera:private-window-failed', (e) => toast(e.detail || 'Could not open a private window.', 'error'));
function createPrivateSession() {
  if (!openPrivateWindow()) {
    toast('Private windows open in the Vespera desktop app.', 'info');
    return false;
  }
  return true;
}
function closeFind() { $('find-bar').classList.add('hidden'); platform.stopFind(tabs?.active?.view); }
function openFind() {
  if (!tabs.active || tabs.active._internal) return toast('Find in page is available on website tabs.', 'info');
  $('find-bar').classList.remove('hidden'); $('find-input').focus(); $('find-input').select();
}
function handlePageShortcut(tab, action) {
  switch (action) {
    case 'newtab': tabs.add('vespera://newtab', { besideId: tab?.id, groupId: tab?.groupId || null }); break;
    case 'closetab': tabs.close(tab?.id || tabs.activeId); break;
    case 'reopen': tabs.reopenClosed(); break;
    case 'private': createPrivateSession(); break;
    case 'reload': reload(tab); break;
    case 'find': openFind(); break;
      case 'newwindow': if (platform.isDesktop) window.vespera.window.openUrl('vespera://newtab', false); else window.open(location.href, '_blank'); break;
      case 'tab-groups': { const g = tabs.createGroup('New group', tabs.activeId); if (g) toast('Tab group created — right-click the group to save it.', 'ok'); break; }
      case 'delete-data': navigate('vespera://settings#privacy'); break;
      case 'fullscreen': toggleFullscreen(); break;
      case 'share': { const t = tabs.active; if (t && !t._internal) { navigator.clipboard?.writeText(t.url).then(() => toast('Link copied — share it anywhere.', 'ok')).catch(() => toast(t.url, 'info')); } else toast('Open a website to share it.', 'info'); break; }
      case 'more-tools': navigate('vespera://settings#system'); break;
    case 'print': if (tab && !tab._internal) platform.print(tab.view); break;
    case 'focus-address': omnibox?.focus(); break;
    case 'bookmark': if (tab?.id === tabs.activeId) bookmarkActive(); break;
    case 'back': goBack(tab); break;
    case 'forward': goForward(tab); break;
    case 'tab-next': tabs.next(); break;
    case 'tab-prev': tabs.prev(); break;
    case 'zoom-in': setZoom(.1); break;
    case 'zoom-out': setZoom(-.1); break;
    case 'zoom-reset': setZoom(0, true); break;
    case 'palette': openPalette({ actions: paletteActions() }); break;
    case 'settings': openSettingsPopup(); break;
    case 'history': navigate('vespera://history'); break;
    case 'downloads': navigate('vespera://downloads'); break;
    case 'home': navigate(state.settings.homepage, { tab }); break;
    case 'bookmarks-bar': tabShortcut('bookmarks-bar'); break;
    case 'tab-move-left': tabs.moveActive(-1); break;
    case 'tab-move-right': tabs.moveActive(1); break;
    default: if (/^tab-[1-9]$/.test(action)) tabShortcut(action);
  }
}
/** Open the page inspector for any tab's site — right-click, tab menu or keyboard. */
function inspectTab(tab = tabs.active, x, y) {
  if (!tab) return;
  if (!platform.isDesktop) return toast('The page inspector is available in the desktop app.', 'info');
  if (tab._internal) return toast('The page inspector opens for websites, not Vespera pages.', 'info');
  const frame = platform.inner(tab.view);
  const contentsId = platform.contentsId(tab.view) || tab.id;
  // Coordinates are page-relative for the guest web contents.
  const rect = frame?.getBoundingClientRect?.();
  const relX = Number.isFinite(x) && rect ? Math.round(x - rect.left) : undefined;
  const relY = Number.isFinite(y) && rect ? Math.round(y - rect.top) : undefined;
  window.vespera.app.inspectTab(contentsId, relX, relY).then((result) => {
    if (!result?.ok) toast(result?.message || 'The page inspector could not be opened.', 'error');
  }).catch((err) => toast(err.message || 'The page inspector could not be opened.', 'error'));
}
async function openReader(tab = tabs.active) {
  const previousArticle = tab?.entries.slice(0, tab.entryIndex).reverse().find((e) => /^https?:/.test(e.url));
  const sourceUrl = tab?._internal ? previousArticle?.url : tab?.url;
  if (!sourceUrl) return toast('Open a website first, then choose Reader View.', 'info');
  toast('Preparing a quiet reading view…', 'info');
  try {
    if (platform.hasGuest && !tab._internal) {
      tab.reader = await platform.readerText(tab.view);
      if (!tab.reader) throw new Error('Reader View could not read this page from the browser view yet.');
    } else {
      // Previous article in this tab: the app's local service extracts it.
      const response = await fetch((await api.apiOrigin()) + '/api/reader?url=' + encodeURIComponent(sourceUrl));
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'This article is not reachable.');
      tab.reader = result;
    }
    if (!tab.reader?.text || tab.reader.text.length < 80) throw new Error('No readable article was found on this page.');
    navigate('vespera://reader', { tab });
  } catch (err) { toast(err.message || 'Reader View is unavailable for this page.', 'error', 5500); }
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard', 'ok', 1600); }
  catch { toast('Clipboard access was blocked by your browser.', 'error'); }
}

function showSiteInfoMenu(anchor, tab = tabs.active) {
  if (!tab) return;
  let origin = '', secure = false, host = 'Vespera internal page', internal = Boolean(tab._internal);
  try {
    const url = new URL(tab.url);
    // vespera:// URLs parse with hostname 'newtab' etc. and origin 'null',
    // which used to fall through to 'Connection is not secure'.
    internal = internal || url.protocol === 'vespera:';
    origin = url.origin === 'null' ? '' : url.origin; host = url.hostname; secure = url.protocol === 'https:';
  } catch { internal = true; }
  const connection = internal ? 'Vespera page' : secure ? 'Connection is secure' : origin ? 'Connection is not secure' : 'Vespera page';
  const subtitle = internal ? 'Secure · local to this device' : host;
  const body = internal ? `
      <div class="site-info-note">This page is part of Vespera and runs locally on this device. It is not a website, so there is no connection, fingerprinting, or site cookies to report.</div>
      <button class="btn btn-sm btn-ghost" data-site-action="privacy">${icon('gear')} Privacy settings</button>` : `
      <div class="site-info-row"><span>${icon('shield')} Fingerprint spoofing</span><b>Not active</b></div>
      <div class="site-info-row"><span>${icon('lock')} Cookies &amp; site data</span><b>${origin ? 'Stored per site' : 'Not applicable'}</b></div>
      <div class="site-info-note">Vespera blocks known requests that match its lists, but does not currently spoof or randomize browser fingerprint signals. Site data stays in this browser profile; this panel never exposes saved passwords or authentication tokens.</div>
      <button class="btn btn-sm" data-site-action="shields">${icon('shield')} Vespera Shields</button>
      <button class="btn btn-sm btn-ghost" data-site-action="privacy">${icon('gear')} Site privacy settings</button>`;
  const pop = openPopover(anchor, `
    <div class="site-info-panel-head">
      <div class="site-info-mark">${icon(internal || secure ? 'lock' : 'shield')}</div>
      <div><b>${connection}</b><div class="small muted">${escapeHtml(subtitle)}</div></div>
    </div>
    <div class="site-info-panel-body">${body}
    </div>`, { className: 'popover site-info-popover', label: 'Connection and site information' });
  if (!pop) return;
  pop.el.addEventListener('click', (event) => {
    const action = event.target.closest('[data-site-action]')?.dataset.siteAction;
    if (!action) return;
    pop.close();
    if (action === 'shields') toggleShields($('btn-shields'), tab, { onNavigate: navigate, onReload: () => reload(tab) });
    if (action === 'privacy') navigate('vespera://settings#privacy', { tab });
  });
}
let downloadsPop = null;
let unseenDownloads = 0;
function updateDownloadBadge() {
  const badge = $('download-badge');
  if (!badge) return;
  const active = activeDownloads().length;
  badge.textContent = active ? String(active) : (unseenDownloads ? '✓' : '');
  badge.classList.toggle('hidden', !active && !unseenDownloads);
  badge.classList.toggle('is-done', !active && unseenDownloads > 0);
  const btn = $('btn-downloads');
  if (btn) btn.title = active ? `${active} download${active === 1 ? '' : 's'} in progress` : 'Downloads';
}
function downloadRowHtml(entry) {
  const { percent, speed } = downloadProgress(entry);
  const active = entry.status === 'progressing';
  const paused = entry.status === 'paused';
  const status = { completed: 'Downloaded', browser: 'Saved by browser', progressing: 'Downloading', paused: 'Paused', interrupted: 'Download failed', cancelled: 'Cancelled' }[entry.status] || entry.status;
  const detail = [status,
    active && percent !== null ? `${percent}%` : '',
    `${formatBytes(entry.received || 0)}${entry.size ? ' / ' + formatBytes(entry.size) : ''}`,
    active && speed ? formatSpeed(speed) : '',
    active ? formatEta(entry) : '',
  ].filter(Boolean).join(' · ');
  const actions = [
    entry.status === 'completed' ? `<button class="btn btn-sm" data-dl-action="open" data-id="${escapeHtml(entry.id)}">Open</button><button class="icon-btn" data-dl-action="show" data-id="${escapeHtml(entry.id)}" title="Show in folder" aria-label="Show ${escapeHtml(entry.name)} in folder">${icon('external')}</button>` : '',
    active ? `<button class="icon-btn" data-dl-action="pause" data-id="${escapeHtml(entry.id)}" title="Pause" aria-label="Pause ${escapeHtml(entry.name)}">Ⅱ</button><button class="icon-btn" data-dl-action="cancel" data-id="${escapeHtml(entry.id)}" title="Cancel" aria-label="Cancel ${escapeHtml(entry.name)}">${icon('x')}</button>` : '',
    paused ? `<button class="icon-btn" data-dl-action="resume" data-id="${escapeHtml(entry.id)}" title="Resume" aria-label="Resume ${escapeHtml(entry.name)}">▶</button><button class="icon-btn" data-dl-action="cancel" data-id="${escapeHtml(entry.id)}" title="Cancel" aria-label="Cancel ${escapeHtml(entry.name)}">${icon('x')}</button>` : '',
    ['interrupted', 'cancelled'].includes(entry.status) && entry.url ? `<button class="icon-btn" data-dl-action="retry" data-id="${escapeHtml(entry.id)}" title="Retry" aria-label="Retry ${escapeHtml(entry.name)}">${icon('refresh')}</button>` : '',
    !active && !paused ? `<button class="icon-btn" data-dl-action="remove" data-id="${escapeHtml(entry.id)}" title="Remove from list" aria-label="Remove ${escapeHtml(entry.name)} from list">${icon('x')}</button>` : '',
  ].join('');
  return `<div class="recent-download-row" data-download-row="${escapeHtml(entry.id)}">
    <span class="recent-download-icon">${icon(entry.status === 'completed' ? 'check' : 'download')}</span>
    <span class="recent-download-copy"><b title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</b><small>${escapeHtml(detail)}</small>
    ${active || paused ? `<progress max="100"${percent !== null ? ` value="${percent}"` : ''} aria-label="Download progress${percent !== null ? ' ' + percent + '%' : ''}"></progress>` : ''}
    ${entry.error ? `<small class="form-error">${escapeHtml(entry.error)}</small>` : ''}</span>
    <span class="recent-download-actions">${actions}</span></div>`;
}
function downloadsPopoverHtml() {
  const recent = downloads.items.slice(0, 6);
  const rows = recent.length ? recent.map(downloadRowHtml).join('')
    : '<div class="popover-copy">Files you download will appear here.</div>';
  const clearable = downloads.items.some((d) => !['progressing', 'paused'].includes(d.status));
  return `<div class="menu-label">Downloads</div>${rows}<div class="menu-sep"></div>
    <button class="menu-item" data-open-downloads>${icon('download')} Show all downloads</button>
    ${clearable ? `<button class="menu-item" data-clear-downloads>${icon('trash')} Clear list</button>` : ''}`;
}
function showRecentDownloadsMenu(anchor) {
  unseenDownloads = 0;
  updateDownloadBadge();
  if (downloadsPop?.el?.isConnected) { downloadsPop.el.innerHTML = downloadsPopoverHtml(); return downloadsPop; }
  const pop = openPopover(anchor, downloadsPopoverHtml(), { className: 'menu recent-downloads-menu', label: 'Downloads' });
  if (!pop) return null;
  downloadsPop = pop;
  pop.el.addEventListener('click', async (event) => {
    const actionBtn = event.target.closest('[data-dl-action]');
    if (actionBtn) {
      const { dlAction, id } = actionBtn.dataset;
      if (dlAction === 'retry') {
        const entry = downloads.items.find((d) => d.id === id);
        if (entry) await downloadAction('resume', id).catch(() => downloadUrl(entry.url, entry.name));
      } else {
        await downloadAction(dlAction, id);
      }
      if (downloadsPop?.el?.isConnected) downloadsPop.el.innerHTML = downloadsPopoverHtml();
      return;
    }
    if (event.target.closest('[data-clear-downloads]')) {
      clearDownloads();
      if (downloadsPop?.el?.isConnected) downloadsPop.el.innerHTML = downloadsPopoverHtml();
      return;
    }
    if (event.target.closest('[data-open-downloads]')) { pop.close(); downloadsPop = null; navigate('vespera://downloads'); }
  });
  return pop;
}
function showContextMenu(tab, x, y, info = {}) {
  if (!tab) return;
  const item = (act, ic, label, disabled = false) => `<button class="menu-item" data-ctx="${act}" ${disabled ? 'disabled' : ''}>${icon(ic)} ${label}</button>`;
  const sep = '<div class="menu-sep"></div>';
  let html = '';
  if (info.link) html += item('open-link', 'plus', 'Open link in new tab') + item('copy-link', 'link', 'Copy link address') + item('save-link', 'download', 'Save link as…') + sep;
  if (info.image) html += item('open-image', 'image', 'Open image in new tab') + item('copy-image', 'link', 'Copy image address') + item('save-image', 'download', 'Save image as…') + sep;
  if (info.selection) html += item('copy-selection', 'copy', 'Copy selection') + item('search-selection', 'search', 'Search for “' + escapeHtml(info.selection.slice(0, 28)) + (info.selection.length > 28 ? '…' : '') + '”') + sep;
  html += item('back', 'arrowLeft', 'Back', tab.entryIndex <= 0) + item('forward', 'arrowRight', 'Forward', tab.entryIndex >= tab.entries.length - 1) + item('reload', 'refresh', 'Reload') + sep;
  if (!tab._internal) html += item('save-page', 'download', 'Save page as…') + item('reader', 'eye', 'Reader View') + item('reading-list', 'reader', 'Add to reading list') + item('print', 'print', 'Print…') + item('view-source', 'code', 'View page source') + item('bookmark', 'bookmark', state.isBookmarked(tab.url) ? 'Remove bookmark' : 'Bookmark page') + sep + item('inspect', 'inspect', 'Inspect', !platform.isDesktop) + sep;
  if (internalPageKey(tab.url) === 'vespera://newtab') html += item('customize', 'palette', 'Customize home') + sep;
  html += item('copy-address', 'link', 'Copy page address') + item('home', 'sparkle', 'Home') + item('settings', 'gear', 'Settings');
  const anchor = document.createElement('span');
  anchor.className = 'context-anchor'; anchor.tabIndex = -1;
  anchor.style.left = Math.max(0, x) + 'px'; anchor.style.top = Math.max(0, y) + 'px';
  document.body.appendChild(anchor);
  const pop = openPopover(anchor, html, { className: 'menu context-menu', label: 'Page context menu', align: 'context', onClose: () => anchor.remove() });
  if (!pop) { anchor.remove(); return; }
  pop.el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-ctx]')?.dataset.ctx; if (!act) return;
    pop.close();
    switch (act) {
      case 'open-link': tabs.add(info.link); break;
      case 'copy-link': copyText(info.link); break;
      case 'save-link': downloadUrl(info.link); break;
      case 'open-image': tabs.add(info.image); break;
      case 'copy-image': copyText(info.image); break;
      case 'save-image': downloadUrl(info.image); break;
      case 'copy-selection': copyText(info.selection); break;
      case 'search-selection': tabs.add(buildSearchUrl(info.selection, state.settings.searchEngine, state.settings.customSearchEngines)); break;
      case 'back': goBack(tab); break;
      case 'forward': goForward(tab); break;
      case 'reload': reload(tab); break;
      case 'save-page': downloadUrl(tab.url, (tab.title || 'page') + '.html'); break;
      case 'view-source': tabs.add('view-source:' + tab.url); break;
      case 'reader': openReader(tab); break;
      case 'reading-list': toast(state.addToReadingList({ title: tab.title, url: tab.url }) ? 'Added to reading list' : 'Already in your reading list', 'ok'); break;
      case 'print': if (!platform.print(tab.view)) toast('Open a website tab to print it.', 'info'); break;
      case 'bookmark': tabs.activate(tab.id); bookmarkActive(); break;
      case 'customize': navigate('vespera://settings#appearance', { tab }); break;
      case 'copy-address': copyText(tab.url); break;
      case 'inspect': inspectTab(tab, x, y); break;
      case 'home': navigate(state.settings.homepage || 'vespera://newtab', { tab }); break;
      case 'settings': openSettingsPage('', tab); break;
    }
  });
}
/** Paste and go: clipboard link/text opens in the current tab (Ctrl+Shift+V). */
async function pasteAndGo() {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (!text) return toast('Clipboard is empty — copy a link first.', 'info');
    navigate(text, { kind: 'auto' });
  } catch { toast('Clipboard access was blocked. Focus the address bar and press Ctrl+V, then Enter.', 'info', 6000); }
}
/** Drag a link/text from anywhere (another browser, chat, suggestion row)
 * onto the window, address bar or tab strip: opens in a new tab. Internal
 * tab/group drags are ignored here so reordering keeps working. */
function wireLinkDrop() {
  document.addEventListener('dragover', (e) => {
    if (!isLinkDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('drop', (e) => {
    if (!isLinkDrag(e.dataTransfer)) return;
    const target = droppedLink(e.dataTransfer);
    if (!target) return;
    e.preventDefault(); e.stopPropagation();
    const active = tabs.active;
    const value = target.kind === 'search'
      ? buildSearchUrl(target.value, state.settings.searchEngine, state.settings.customSearchEngines)
      : target.value;
    tabs.add(value, { activate: true, besideId: active?.id, groupId: active?.groupId || null });
  });
}
function wireMiddleClickLinks() {
  document.addEventListener('auxclick', (e) => {
    if (e.button !== 1 || e.target.closest('#tabstrip,#vtabs-list')) return;
    const link = e.target.closest('a[href]');
    if (!link) return;
    const raw = link.getAttribute('href') || '';
    if (!raw || raw.startsWith('#') || raw.startsWith('javascript:')) return;
    let url;
    try { url = raw.startsWith('vespera://') ? raw : new URL(raw, location.href).href; } catch { return; }
    if (!safeTabUrl(url)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const active = tabs.active;
    if (state.settings.tabBehavior.middleClickOpensTab === false) navigate(url, { tab: active, kind: 'url' });
    else tabs.add(url, { activate: false, besideId: active?.id, groupId: active?.groupId || null, title: link.textContent?.trim() || undefined });
  }, true);
}
/** Links inside Vespera's own pages stay in Vespera instead of leaving the app. */
function wireInAppLinks() {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const link = e.target.closest('a[href]');
    if (!link || !link.closest('#content')) return;
    // "Open original" is the deliberate escape hatch to the system browser.
    if (link.hasAttribute('download')) return;
    const raw = link.getAttribute('href') || '';
    if (!raw || raw.startsWith('#') || /^(javascript|data|blob):/i.test(raw)) return;
    if (/^(mailto|tel|sms):/i.test(raw)) {
      e.preventDefault();
      toast('Mail and phone links open in another app, and Vespera cannot hand them over yet. Copy the address instead.', 'info', 6500);
      return;
    }
    let url;
    try { url = /^vespera:\/\//i.test(raw) ? raw : new URL(raw, location.href).href; } catch { return; }
    if (/^vespera:\/\//i.test(url)) {
      e.preventDefault();
      navigate(url, { kind: 'internal' });
      return;
    }
    if (!safeTabUrl(url)) { e.preventDefault(); toast('That link cannot be opened in Vespera.', 'info'); return; }
    e.preventDefault();
    const active = tabs.active;
    const beside = { besideId: active?.id, groupId: active?.groupId || null, title: link.textContent?.trim() || undefined };
    if ((e.ctrlKey || e.metaKey) && state.settings.tabBehavior.middleClickOpensTab !== false) {
      tabs.add(url, { ...beside, activate: false });
      return;
    }
    // A link that asked for a new window keeps that promise inside Vespera
    // instead of dumping the reader out of the app.
    if (link.target === '_blank') {
      tabs.add(url, { ...beside, activate: true });
      return;
    }
    navigate(url, { kind: 'url' });
  }, true);
}
function wireContextMenus() {
  document.addEventListener('contextmenu', (e) => {
    const omni = e.target.closest('#omni-input');
    if (omni) {
      e.preventDefault();
      const item = (act, ic, label, disabled = false) => `<button class="menu-item" data-omni-act="${act}" ${disabled ? 'disabled' : ''}>${icon(ic)} ${label}</button>`;
      const hasSelection = omni.selectionStart !== omni.selectionEnd;
      const pop = openMenuAtCursor(e.clientX, e.clientY,
        item('cut', 'copy', 'Cut', !hasSelection) + item('copy', 'copy', 'Copy', !hasSelection)
        + item('paste', 'copy', 'Paste') + item('paste-go', 'search', 'Paste and go')
        + '<div class="menu-sep"></div>' + item('select-all', 'check', 'Select all')
        + item('edit-engines', 'gear', 'Manage search engines'), 'Address bar menu');
      pop?.el.addEventListener('click', async (ev) => {
        const act = ev.target.closest('[data-omni-act]')?.dataset.omniAct; if (!act) return;
        pop.close(); omni.focus();
        if (act === 'cut') document.execCommand('cut');
        else if (act === 'copy') document.execCommand('copy');
        else if (act === 'select-all') omni.select();
        else if (act === 'edit-engines') navigate('vespera://settings#search');
        else if (act === 'paste' || act === 'paste-go') {
          try {
            const text = await navigator.clipboard.readText();
            if (act === 'paste-go' && text.trim()) navigate(text.trim(), { kind: 'auto' });
            else { document.execCommand('insertText', false, text); }
          } catch { toast('Clipboard access was blocked. Press Ctrl+V instead.', 'info'); }
        }
      });
      return;
    }
    const extAction = e.target.closest('.extension-toolbar-action');
    if (extAction) {
      e.preventDefault();
      const extId = extAction.dataset.extensionAction;
      const item = (act, ic, label) => `<button class="menu-item" data-ext-act="${act}">${icon(ic)} ${label}</button>`;
      const pop = openMenuAtCursor(e.clientX, e.clientY,
        item('unpin', 'x', 'Unpin from toolbar') + item('manage', 'puzzle', 'Manage extensions') + item('remove', 'trash', 'Remove extension'), 'Extension menu');
      pop?.el.addEventListener('click', async (ev) => {
        const act = ev.target.closest('[data-ext-act]')?.dataset.extAct; if (!act) return;
        pop.close();
        if (act === 'unpin') { state.set('extensions.pinnedIds', (state.settings.extensions.pinnedIds || []).filter((id) => id !== extId)); updateExtensionActions(); }
        else if (act === 'manage') navigate('vespera://extensions');
        else if (act === 'remove' && window.vespera?.extensions) { const r = await window.vespera.extensions.remove(extId); if (r?.extensions) bus.emit('extensions', r.extensions); toast('Extension removed', 'ok'); }
      });
      return;
    }
    if (e.target.closest('#tabstrip,#vtabs-list')) return; // tab-specific menu
    e.preventDefault(); // Vespera menu everywhere — never the native Edge menu
    const editable = e.target.closest('input,textarea,select,[contenteditable="true"],[contenteditable=""]');
    if (editable) {
      const item = (act, label) => `<button class="menu-item" data-edit-act="${act}">${icon('copy')} ${label}</button>`;
      const pop = openMenuAtCursor(e.clientX, e.clientY,
        item('cut', 'Cut') + item('copy', 'Copy') + item('paste', 'Paste') + '<div class="menu-sep"></div>' + item('select-all', 'Select all'), 'Edit menu');
      pop?.el.addEventListener('click', async (ev) => {
        const act = ev.target.closest('[data-edit-act]')?.dataset.editAct; if (!act) return;
        pop.close(); editable.focus();
        if (act === 'select-all') editable.select?.();
        else if (act === 'paste') { try { document.execCommand('insertText', false, await navigator.clipboard.readText()); } catch { toast('Clipboard access was blocked. Press Ctrl+V instead.', 'info'); } }
        else document.execCommand(act);
      });
      return;
    }
    const linkEl = e.target.closest('a[href],[data-url],[data-bookmark-url]');
    const imgEl = e.target.closest('img[src]');
    showContextMenu(tabs.active, e.clientX, e.clientY, {
      selection: String(window.getSelection() || '').slice(0, 2000),
      link: linkEl ? (linkEl.getAttribute('href') || linkEl.dataset.url || linkEl.dataset.bookmarkUrl || '') : '',
      image: imgEl ? imgEl.src : '',
    });
  });
}

async function pagePictureInPicture() {
  const t = tabs.active;
  if (!t || t._internal) return toast('Open a website with a video first.', 'info');
  const r = await platform.evalInPage(t.view, `(async () => { const v = [...document.querySelectorAll('video')].sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight)[0]; if (!v) return 'novideo'; try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await v.requestPictureInPicture(); return 'ok'; } catch(e) { return 'err:' + e.message; } })()`).catch(() => null);
  toast(r === 'ok' ? 'Picture-in-picture toggled.' : r === 'novideo' ? 'No video found on this page.' : 'Picture-in-picture is not available for this video.', r === 'ok' ? 'ok' : 'info');
}
function translatePage() {
  const t = tabs.active;
  if (!t || t._internal || !/^https?:/.test(t.url)) return toast('Open a website to translate it.', 'info');
  const rawTl = state.settings.translateLanguage || navigator.language || 'en';
  const tl = /^zh/i.test(rawTl) ? 'zh-CN' : rawTl.split('-')[0];
  tabs.add('https://translate.google.com/translate?sl=auto&tl=' + encodeURIComponent(tl) + '&u=' + encodeURIComponent(t.url));
  toast('Translating via Google Translate — the page URL is sent to Google.', 'info', 5000);
}
async function savePageScreenshot() {
  const t = tabs.active;
  if (!t) return;
  const shot = await platform.capturePreview(t.view).catch(() => null);
  if (!shot) return toast('Screenshot is not available for native website views yet — internal and preview pages work.', 'info', 6000);
  const a = document.createElement('a');
  a.href = shot; a.download = 'vespera-' + (t.title || 'page').replace(/[^a-z0-9]+/gi, '-').slice(0, 40) + '.svg';
  a.click(); toast('Screenshot saved.', 'ok');
}
function toggleSplitView() {
  const r = tabs.toggleSplit();
  if (r === false) toast('Open another tab to split the view.', 'info');
  else toast(r ? 'Split view on — ' + (r.title || 'tab') + ' beside this tab.' : 'Split view off.', 'ok');
  syncGuestsSoon();
}
function syncGuestsSoon() { requestAnimationFrame(() => platform.syncGuests?.()); }
function toggleDarkPages() {
  const next = !state.settings.extensions.darkPages;
  state.set('extensions.darkPages', next);
  for (const t of tabs.tabs) applyPageExtensions(t);
  toast(next ? 'Force dark mode on for pages.' : 'Force dark mode off.', 'ok');
  return next;
}
function openMenu(anchor) {
  const s = state.settings;
  const item = (act, ic, label, kbd = '') => `<button class="menu-item" data-act="${act}">${icon(ic)} ${label}${kbd ? `<span class="kbd">${kbd}</span>` : ''}</button>`;
  const toggle = (act, ic, label, on) => `<button class="menu-item menu-toggle-row" role="menuitemcheckbox" aria-checked="${Boolean(on)}" data-menu-toggle="${act}">${icon(ic)}<span class="menu-toggle-label">${label}</span><span class="menu-switch" aria-hidden="true"><i></i></span></button>`;
  const pop = openPopover(anchor, `
    ${item('newtab', 'plus', 'New tab', 'Ctrl+T')}${item('newwindow', 'window', 'New window', 'Ctrl+N')}
    ${item('private', 'eyeOff', state.private ? 'Private window' : 'New private window', 'Ctrl+Shift+N')}
    <div class="menu-sep"></div>
    ${item('history', 'history', 'History')}${item('downloads', 'download', 'Downloads', 'Ctrl+J')}${item('bookmarks', 'bookmark', 'Bookmarks')}${item('tab-groups', 'split', 'New tab group')}${item('extensions', 'puzzle', 'Extensions')}${item('task-manager', 'activity', 'Task Manager', 'Shift+Esc')}${item('reading-list', 'reader', 'Reading list')}${item('delete-data', 'trash', 'Delete browsing data…', 'Ctrl+Shift+Del')}
    <div class="menu-sep"></div>
    <div class="zoom-row"><span>Zoom</span><button class="icon-btn" data-act="zoom-out" title="Zoom out">−</button><b id="zoom-value">${Math.round(tabs.active.zoom * 100)}%</b><button class="icon-btn" data-act="zoom-in" title="Zoom in">+</button><button class="icon-btn" data-act="zoom-reset" title="Reset zoom">${icon('refresh')}</button><button class="icon-btn" data-act="fullscreen" title="Fullscreen (F11)">${icon('expand')}</button></div>
    ${item('find', 'search', 'Find in page', 'Ctrl+F')}${item('print', 'print', 'Print…', 'Ctrl+P')}${item('share', 'share', 'Copy link to share')}
    ${item('split-view', 'split', tabs.splitId ? 'Exit split view' : 'Split view', 'Ctrl+Shift+S')}${item('pip', 'pip', 'Picture-in-picture')}${item('translate', 'languages', 'Translate page')}${item('screenshot', 'camera', 'Save page screenshot')}${toggle('darkpages', 'moon', 'Force dark pages', s.extensions.darkPages)}
    <div class="menu-sep"></div>
    <div class="menu-label">Tabs</div>
    ${item('tab-settings', 'split', 'Tab settings')}
    <div class="menu-sep"></div>
    ${item('customize', 'palette', 'Customize Vespera')}${item('theme', s.theme === 'dark' ? 'sun' : 'moon', s.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme')}
    ${toggle('vertical', 'split', 'Vertical tabs', s.tabLayout === 'vertical')}${toggle('railhide', 'panel', 'Hide sidebar', s.railHidden && s.tabLayout !== 'vertical')}${toggle('bookbar', 'bookmark', 'Bookmarks bar', s.showBookmarksBar)}${toggle('focus', 'eye', 'Focus mode', s.extensions.focusMode)}
    <div class="menu-sep"></div>
    ${item('palette', 'keyboard', 'Command palette', 'Ctrl+K')}${item('privacy', 'shield', 'Privacy Hub')}${item('community', 'users', 'Community')}${item('account', 'user', state.user ? 'Account · ' + escapeHtml(state.user.displayName) : 'Sign in / create account')}${item('settings', 'gear', 'Settings')}
    <div class="menu-sep"></div>
    <div class="menu-label">About Vespera <span id="menu-version">${escapeHtml(serviceVersion || APP_VERSION)}</span></div>
    ${item('check-update', 'update', 'Check for updates')}<span class="menu-update-flag ${updateAvailable ? '' : 'hidden'}" id="menu-update-flag" title="New Vespera version available" aria-label="Update available">${icon('update')}</span>${item('updates', 'sparkle', 'What’s new')}${item('about', 'info', 'About Vespera')}${item('welcome', 'info', 'Welcome & help')}${item('tour', 'sparkle', 'Product tour')}
  `, { label: 'Menu', className: 'menu browser-menu' });
  if (!pop) return;
  Promise.resolve(window.vespera?.app?.version?.()).then((v) => {
    const version = typeof v === 'string' ? v : v?.version;
    const el = pop.el.querySelector('#menu-version');
    if (version && el?.isConnected) el.textContent = version;
  }).catch(() => {});
  pop.el.addEventListener('click', async (e) => {
    const menuToggle = e.target.closest('[data-menu-toggle]');
    if (menuToggle) {
      const next = menuToggle.getAttribute('aria-checked') !== 'true';
      const act = menuToggle.dataset.menuToggle;
      if (act === 'vertical') state.set('tabLayout', next ? 'vertical' : 'horizontal');
      else if (act === 'railhide') state.set('railHidden', next);
      else if (act === 'bookbar') state.set('showBookmarksBar', next);
      else if (act === 'focus') state.set('extensions.focusMode', next);
      else if (act === 'darkpages') { if (Boolean(state.settings.extensions.darkPages) !== next) toggleDarkPages(); }
      menuToggle.setAttribute('aria-checked', String(next));
      return; // toggles keep the menu open so the new state is visible
    }
    const pref = e.target.closest('[data-pref]');
    if (pref) {
      const path = pref.dataset.pref;
      const next = pref.getAttribute('aria-checked') !== 'true';
      if (state.set(path, next)) pref.setAttribute('aria-checked', String(next));
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (!act.startsWith('zoom')) pop.close();
    switch (act) {
      case 'newtab': tabs.add('vespera://newtab', { besideId: null }); break;
      case 'tab-settings': navigate('vespera://settings#tabs'); break;
      case 'tour': showTour(); break;
      case 'private': createPrivateSession(); break;
      case 'history': case 'bookmarks': case 'reading-list': case 'downloads': case 'extensions': case 'privacy': case 'community': case 'account': case 'logs': case 'welcome': case 'updates': case 'about': case 'task-manager': tabs.add('vespera://' + act); break;
      case 'settings': openSettingsPage(); break;
      case 'check-update': navigate('vespera://updates'); break;
      case 'customize': navigate('vespera://settings#appearance'); break;
      case 'theme': state.set('theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); break;
      case 'vertical': state.set('tabLayout', s.tabLayout === 'vertical' ? 'horizontal' : 'vertical'); break;
      case 'railhide': state.set('railHidden', !s.railHidden); break;
      case 'bookbar': state.set('showBookmarksBar', !s.showBookmarksBar); break;
      case 'focus': state.set('extensions.focusMode', !s.extensions.focusMode); break;
      case 'palette': openPalette({ actions: paletteActions() }); break;
      case 'zoom-in': setZoom(.1); break;
      case 'zoom-out': setZoom(-.1); break;
      case 'zoom-reset': setZoom(0, true); break;
      case 'find': openFind(); break;
      case 'print': if (tabs.active && !tabs.active._internal) platform.print(tabs.active.view); else toast('Open a website tab to print it.', 'info'); break;
      case 'newwindow': if (platform.isDesktop) window.vespera.window.openUrl('vespera://newtab', false); else window.open(location.href, '_blank'); break;
      case 'tab-groups': { const g = tabs.createGroup('New group', tabs.activeId); if (g) toast('Tab group created — right-click the group to save it.', 'ok'); break; }
      case 'delete-data': navigate('vespera://settings#privacy'); break;
      case 'fullscreen': toggleFullscreen(); break;
      case 'share': { const t = tabs.active; if (t && !t._internal) { navigator.clipboard?.writeText(t.url).then(() => toast('Link copied — share it anywhere.', 'ok')).catch(() => toast(t.url, 'info')); } else toast('Open a website to share it.', 'info'); break; }
      case 'more-tools': navigate('vespera://settings#system'); break;
      case 'split-view': toggleSplitView(); break;
      case 'pip': pagePictureInPicture(); break;
      case 'translate': translatePage(); break;
      case 'screenshot': savePageScreenshot(); break;
    }
  });
}
/** Fullscreen goes through the native window in the desktop app. */
function toggleFullscreen() {
  if (platform.isDesktop) { window.vespera.window.toggleFullscreen(); return; }
  if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
  document.documentElement.requestFullscreen().catch(() => toast('Fullscreen is unavailable in this browser tab.', 'info'));
}
function wireWindowControls() {
  document.body.classList.add(platform.isDesktop ? 'desktop' : 'renderer-test');
  if (platform.hasGuest) document.body.classList.add('guest-mode');
  if (state.private) document.body.classList.add('private-mode');
  $('private-badge')?.classList.toggle('hidden', !state.private);
  const min = $('wc-min'), max = $('wc-max'), close = $('wc-close');
  if (platform.isDesktop) {
    // Windows-style window buttons: a squared maximize glyph that becomes the
    // overlapping restore glyph once the window is maximized, like Chrome.
    const MAXIMIZE_ICON = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.1"><rect x="2.4" y="2.4" width="7.2" height="7.2"/></svg>';
    const RESTORE_ICON = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.1"><rect x="2.2" y="3.8" width="6" height="6"/><path d="M4.3 3.8V2.2h5.5v5.5H8.2"/></svg>';
    const paintMaximize = (value) => {
      const maximized = Boolean(value);
      max.innerHTML = maximized ? RESTORE_ICON : MAXIMIZE_ICON;
      max.title = maximized ? 'Restore down' : 'Maximize window';
      max.setAttribute('aria-label', max.title);
      max.setAttribute('aria-pressed', String(maximized));
      max.classList.toggle('is-maximized', maximized);
    };
    paintMaximize(false);
    // Instant feedback: act on pointerdown (not click-release) and flip the
    // maximize glyph optimistically; the native window:maximized event
    // confirms/corrects it. Slow systems no longer feel unresponsive.
    let maximizedNow = false;
    const wireInstant = (btn, action, optimistic) => {
      let firedAt = 0;
      const fire = () => {
        firedAt = Date.now();
        optimistic?.();
        // A failed window command must not look like a dead button:
        // say so (the old code swallowed it into the console).
        Promise.resolve(action()).then((ok) => {
          if (ok === false) toast('That window control is not available right now.', 'error');
        }).catch(() => toast('That window control is not available right now.', 'error'));
      };
      // Instant: act on pointerdown, in the capture phase, and stop the
      // event there — titlebar drag handling and the tab hover card's
      // document pointerdown must never swallow a window-button press.
      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        btn.classList.add('wc-pressed');
        fire();
      }, { capture: true });
      const release = () => btn.classList.remove('wc-pressed');
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('pointerleave', release);
      // Keyboard (Enter/Space) and any pointer path that missed
      // pointerdown still fire via click, deduped against the press.
      btn.onclick = () => { if (Date.now() - firedAt > 350) fire(); };
    };
    wireInstant(min, () => platform.minimize());
    wireInstant(max, () => platform.maximize(), () => { maximizedNow = !maximizedNow; paintMaximize(maximizedNow); });
    wireInstant(close, () => platform.close());
    window.vespera.on('window:maximized', (v) => { maximizedNow = Boolean(v); paintMaximize(v); });
    // Drag window by empty titlebar/tab-strip space; tabs/buttons excluded.
    // Native data-tauri-drag-region covers the spacer; this JS path covers
    // empty strip/header area and double-click maximize like Chrome.
    const titlebar = $('titlebar');
    const isDragArea = (e) => e.target === titlebar || e.target.classList?.contains('titlebar-spacer') || e.target.id === 'tabstrip';
    titlebar?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !isDragArea(e)) return;
      if (e.detail === 2) { maximizedNow = !maximizedNow; paintMaximize(maximizedNow); platform.maximize(); return; }
      window.vespera.window.startDragging?.().catch(() => {});
    });
    return;
  }
  // Web preview: keep all three controls present. Maximize toggles
  // fullscreen; minimize/close belong to the host browser tab.
  max.onclick = () => toggleFullscreen();
  max.title = 'Fullscreen';
  for (const btn of [min, close]) {
    btn.disabled = true;
    btn.title = 'Window controls are available in the Vespera app';
  }
}
function paletteActions() {
  // Utility destinations opened from the palette live in a new tab so running
  // a command never discards the page the user was working in.
  const go = (url) => () => tabs.add(url);
  return [
    { title: 'New Tab', icon: 'plus', kbd: 'Ctrl+T', run: () => tabs.add('vespera://newtab') },
    { title: 'Close Tab', icon: 'x', kbd: 'Ctrl+W', run: () => tabs.close(tabs.activeId) },
    { title: 'Reopen Closed Tab', icon: 'refresh', kbd: 'Ctrl+Shift+T', run: () => tabs.reopenClosed() || toast('No recently closed tabs.', 'info') },
    { title: 'Take the Vespera Tour', icon: 'sparkle', run: showTour },
    { title: 'New Private Window', icon: 'eyeOff', kbd: 'Ctrl+Shift+N', run: createPrivateSession },
    ...['settings', 'extensions', 'task-manager', 'privacy', 'community', 'history', 'bookmarks', 'reading-list', 'downloads', 'account', 'welcome', 'updates', 'about'].map((page) => ({ title: 'Open ' + (INTERNAL_PAGES['vespera://' + page]?.title || page), icon: INTERNAL_PAGES['vespera://' + page]?.icon || 'sparkle', run: go('vespera://' + page) })),
    { title: 'Customize wallpaper & colors', icon: 'palette', run: go('vespera://settings#appearance') },
    { title: 'Toggle Theme', icon: 'moon', run: () => state.set('theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark') },
    { title: 'Toggle Vertical Tabs', icon: 'split', run: () => state.set('tabLayout', state.settings.tabLayout === 'vertical' ? 'horizontal' : 'vertical') },
    { title: 'Reader View', icon: 'eye', run: () => openReader() },
    { title: 'Split View', icon: 'split', kbd: 'Ctrl+Shift+S', run: toggleSplitView },
    { title: 'Picture-in-Picture', icon: 'pip', run: pagePictureInPicture },
    { title: 'Translate Page', icon: 'languages', run: translatePage },
    { title: 'Save Page Screenshot', icon: 'camera', run: savePageScreenshot },
    { title: 'Force Dark Pages', icon: 'moon', run: toggleDarkPages },
    { title: 'Bookmark This Page', icon: 'star', kbd: 'Ctrl+D', run: bookmarkActive },
    { title: 'Clear Browsing History', icon: 'trash', run: async () => { if (await confirmAction({ title: 'Clear browsing history?', message: 'This removes history on this device and from your connected sync store.', confirmText: 'Clear history', danger: true })) { state.clearHistory(); toast('History cleared', 'ok'); } } },
  ];
}
async function showExtensionsMenu(anchor) {
  const pop = openPopover(anchor, '<div class="menu-label">Extensions</div><div class="popover-copy">Loading extensions…</div>', { className: 'menu browser-menu extensions-menu', label: 'Installed extensions', toggleKey: 'extensions-menu' });
  if (!pop) return;
  const trigger = $('btn-extensions');
  trigger?.setAttribute('aria-expanded', 'true');
  const close = pop.close.bind(pop);
  pop.close = () => { trigger?.setAttribute('aria-expanded', 'false'); close(); };
  let items = [];
  if (extensionRuntimeAvailable() && !state.private) {
    try { items = await window.vespera.extensions.list() || []; }
    catch (err) { diagnostic('Could not list extensions: ' + err.message); }
  }
  if (!pop.el.isConnected) return; // closed while loading: do not resurrect
  updateExtensionActions(items);
  const extIcon = (ext) => typeof ext.icon === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(ext.icon)
    ? '<img src="' + ext.icon + '" alt="" referrerpolicy="no-referrer">' : icon('puzzle');
  const host = hostOf(tabs.active?.url || '');
  const rows = items.length ? items.map((ext) => {
    const id = escapeHtml(ext.id || '');
    const name = escapeHtml(ext.name || 'Unnamed extension');
    const pinned = extensionCache.has(ext.id) && extensionCache.get(ext.id).pinned;
    const access = host ? extensionSiteAccess(ext, host) : null;
    return `<div class="extension-menu-row${ext.enabled ? '' : ' is-disabled'}"><span class="extension-menu-mark">${extIcon(ext)}</span><span class="extension-menu-name">${name}<small>v${escapeHtml(ext.version || '?')} · ${access ? escapeHtml(access.access) : ext.enabled ? 'Enabled' : 'Disabled'}</small></span>
      <label class="switch" title="${ext.enabled ? 'Turn off' : 'Turn on'}"><input type="checkbox" data-ext-enable="${id}" aria-label="Enable ${name}" ${ext.enabled ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label>
      <button class="icon-btn ${pinned ? 'is-pinned' : ''}" data-ext-pin="${id}" title="${pinned ? 'Unpin from toolbar' : 'Pin to toolbar'}" aria-label="${pinned ? 'Unpin ' : 'Pin '}${name}">${icon('star')}</button>
      <button class="icon-btn" data-ext-details="${id}" title="Permissions and site access" aria-label="Details for ${name}">${icon('info')}</button></div>`;
  }).join('') : '<div class="popover-copy">No third-party extensions are installed yet. Built-in tools are available in the Extensions page.</div>';
  const devMode = Boolean(state.settings.extensions.developerMode);
  const hasExtensionRuntime = extensionRuntimeAvailable();
  const extensionMenuNote = hasExtensionRuntime
    ? 'Only load code from sources you trust. Unpacked folders require a permission review. Vespera supports a subset of Chrome extension APIs: page scripts, popup/options and background contexts run; webRequest/declarativeNetRequest blocking, native messaging and debugger APIs are not supported and are flagged on the card.'
    : platform.isDesktop
      ? 'This desktop build does not expose third-party extension management. Vespera’s built-in tools are available in Manage extensions.'
      : 'Third-party extensions need the desktop app. Manage Vespera’s built-in tools from the Extensions page.';
  const extensionMenuAction = !hasExtensionRuntime ? 'Extensions unavailable' : devMode ? 'Load unpacked' : 'Developer mode';
  pop.el.innerHTML = '<div class="menu-label">Extensions <span class="chip">' + items.length + '</span></div>' + rows + '<div class="extension-menu-actions"><button class="btn btn-primary" data-ext-manage>Manage extensions</button><button class="btn" data-ext-load ' + (!hasExtensionRuntime || state.private || !devMode ? 'disabled' : '') + '>' + extensionMenuAction + '</button></div><p class="small faint">' + extensionMenuNote + '</p>';
  const syncRows = async () => {
    items = await window.vespera.extensions.list().catch(() => items);
    updateExtensionActions(items);
    if (pop.el.isConnected) { pop.close(); showExtensionsMenu(anchor); }
  };
  pop.el.querySelector('[data-ext-manage]')?.addEventListener('click', () => { pop.close(); tabs.add('vespera://extensions'); });
  pop.el.querySelector('[data-ext-load]')?.addEventListener('click', async () => {
    if (!extensionRuntimeAvailable() || state.private || !devMode) return;
    const result = await window.vespera.extensions.loadUnpacked();
    if (result.ok) { toast(`${result.name || 'Extension'} loaded after review.`, 'ok'); pop.close(); showExtensionsMenu(anchor); }
    else if (!result.canceled) toast(result.message || 'Could not load this extension.', 'error', 6000);
  });
  pop.el.querySelectorAll('[data-ext-enable]').forEach((input) => input.onchange = async () => {
    const id = input.dataset.extEnable, requested = input.checked;
    input.disabled = true;
    try {
      const result = requested ? await window.vespera.extensions.enable(id) : await window.vespera.extensions.disable(id);
      if (!result?.ok) { toast(result?.message || 'Could not update this extension.', 'error'); await syncRows(); }
      else { toast(`${requested ? 'Enabled' : 'Disabled'} ${input.getAttribute('aria-label').replace(/^(Enable) /, '')}`, 'ok'); await syncRows(); }
    } catch (err) { toast(err.message || 'Could not update this extension.', 'error'); input.checked = !requested; input.disabled = false; }
  });
  pop.el.querySelectorAll('[data-ext-pin]').forEach((button) => button.onclick = () => {
    const id = button.dataset.extPin;
    const pinned = new Set(Array.isArray(state.settings.extensions.pinnedIds) ? state.settings.extensions.pinnedIds : []);
    if (pinned.has(id)) pinned.delete(id); else pinned.add(id);
    if (!state.set('extensions.pinnedIds', [...pinned])) return;
    toast(pinned.has(id) ? 'Extension pinned to the toolbar' : 'Extension unpinned', 'ok');
    updateExtensionActions(items);
    pop.close(); showExtensionsMenu(anchor);
  });
  pop.el.querySelectorAll('[data-ext-details]').forEach((button) => button.onclick = () => {
    const ext = items.find((item) => item.id === button.dataset.extDetails);
    if (ext) extensionPermissionsPopover(button, ext);
  });
}

const extensionBadges = new Map();
function extensionPageUrl(ext, rel) {
  const safe = String(rel || '').split('/').filter((part) => part && part !== '..').map(encodeURIComponent).join('/');
  return `${window.__VESPERA_API_ORIGIN__ || ''}/ext-page/${encodeURIComponent(ext.id)}/${safe}`;
}
function showExtensionAction(anchor, ext) {
  if (!extensionRuntimeAvailable()) return toast('Third-party extensions are unavailable in this runtime.', 'info');
  if (!ext?.enabled) return toast('Enable this extension before opening it.', 'info');
  if (!/^[a-z0-9_-]{1,64}$/i.test(String(ext.id || ''))) return toast('This extension has an invalid identifier.', 'error');
  const rel = ext.popup || ext.options;
  if (!rel) { extensionPermissionsPopover(anchor, ext); return; }
  const isOptions = !ext.popup;
  const label = `${ext.name || 'Extension'}${isOptions ? ' · Options' : ''}`;
  // Extension pages run in a sandboxed frame: Vespera supports a subset
  // of Chrome extension APIs, not the full Chrome runtime.
  const frameHtml = `<iframe class="extension-action-frame${isOptions ? ' is-options' : ''}" src="${escapeHtml(extensionPageUrl(ext, rel))}" sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads" title="${escapeHtml(label)}"></iframe>`;
  const pop = openPopover(anchor, `<div class="extension-action-popup-head"><span>${icon('puzzle')}</span><b>${escapeHtml(label)}</b><span class="grow"></span><button class="icon-btn" data-dismiss aria-label="Close extension ${isOptions ? 'options' : 'popup'}" title="Close">${icon('x')}</button></div>${frameHtml}`, { className: 'popover extension-action-popover', label, toggleKey: 'extension-action:' + ext.id });
  if (!pop) return;
  const frame = pop.el.querySelector('iframe');
  frame?.addEventListener('error', () => {
    frame.replaceWith(Object.assign(document.createElement('div'), {
      className: 'tab-hovercard-placeholder',
      textContent: 'This extension page could not be opened. Vespera may not support one of its APIs.',
    }));
  });
}

/* Hidden background contexts: MV2 background pages/scripts and MV3
   service-worker scripts run in sandboxed iframes for enabled extensions. */
function syncExtensionBackgrounds(items) {
  let host = document.getElementById('extension-backgrounds');
  if (!host) {
    host = document.createElement('div');
    host.id = 'extension-backgrounds';
    host.hidden = true;
    host.setAttribute('aria-hidden', 'true');
    document.body.appendChild(host);
  }
  const wanted = new Map((Array.isArray(items) ? items : [])
    .filter((ext) => ext?.enabled && ext.hasBackground && !state.private)
    .map((ext) => [ext.id, ext]));
  for (const frame of [...host.querySelectorAll('iframe')]) {
    if (!wanted.has(frame.dataset.extId)) frame.remove();
  }
  for (const ext of wanted.values()) {
    if (!host.querySelector(`iframe[data-ext-id="${CSS.escape(ext.id)}"]`)) {
      const frame = document.createElement('iframe');
      frame.dataset.extId = ext.id;
      frame.src = extensionPageUrl(ext, '__background.html');
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals');
      frame.title = `${ext.name || 'Extension'} background`;
      host.appendChild(frame);
    }
  }
}

/* chrome.* bridge requests from extension contexts (popup/background/content). */
const runtimeRelays = new Map();
window.addEventListener('message', async (event) => {
  const data = event.data;
  if (data?.__vxRuntimeResp && data.cid && runtimeRelays.has(data.cid)) {
    runtimeRelays.get(data.cid)(data.value);
    runtimeRelays.delete(data.cid);
    return;
  }
  if (!data?.__vxBridge || !data.cid) return;
  const reply = (value) => { try { event.source?.postMessage({ __vxBridgeResp: true, cid: data.cid, value }, '*'); } catch {} };
  const ext = extensionCache.get(String(data.extId || ''))?.ext;
  if (!ext?.enabled || state.private) return reply(undefined);
  const tabInfo = (tab, index) => ({ id: index + 1, index, windowId: 1, active: tab.id === tabs.activeId, pinned: Boolean(tab.pinned), highlighted: tab.id === tabs.activeId, url: tab.url, title: tab.title, favIconUrl: tab.favicon || '', status: 'complete', incognito: Boolean(state.private) });
  try {
    switch (data.action) {
      case 'tabsQuery': {
        let list = tabs.tabs.map(tabInfo);
        if (data.data?.active) list = list.filter((t) => t.active);
        if (data.data?.currentWindow) list = list;
        return reply(list);
      }
      case 'tabsGet': return reply(tabs.tabs.map(tabInfo).find((t) => t.id === data.data?.id));
      case 'tabsCurrent': return reply(tabs.active ? tabInfo(tabs.active, tabs.tabs.indexOf(tabs.active)) : undefined);
      case 'tabsCreate': {
        const tab = tabs.add(data.data?.url || 'vespera://newtab', { activate: data.data?.active !== false, pinned: Boolean(data.data?.pinned) });
        return reply(tab ? tabInfo(tab, tabs.tabs.indexOf(tab)) : undefined);
      }
      case 'tabsUpdate': {
        const tab = data.data?.id ? tabs.tabs[data.data.id - 1] : tabs.active;
        if (!tab) return reply(undefined);
        if (data.data.props?.url) { if (tab.id === tabs.activeId) navigate(data.data.props.url); else tabs.add(data.data.props.url, { activate: false }); }
        if (data.data.props?.active) tabs.activate(tab.id);
        return reply(tabInfo(tab, tabs.tabs.indexOf(tab)));
      }
      case 'tabsRemove': {
        for (const id of data.data?.ids || []) { const tab = tabs.tabs[id - 1]; if (tab) tabs.close(tab.id); }
        return reply(undefined);
      }
      case 'tabsReload': {
        const tab = data.data?.id ? tabs.tabs[data.data.id - 1] : tabs.active;
        if (tab && !tab._internal) platform.reload?.(tab.view);
        return reply(undefined);
      }
      case 'storageGet': case 'storageSet': case 'storageRemove': case 'storageClear': {
        const key = `vespera.extStorage.${ext.id}.${data.data?.area || 'local'}`;
        let store = {};
        try { store = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { store = {}; }
        if (data.action === 'storageGet') {
          const keys = data.data?.keys;
          if (keys == null) return reply(store);
          const out = {};
          if (typeof keys === 'string') { if (keys in store) out[keys] = store[keys]; }
          else if (Array.isArray(keys)) keys.forEach((k) => { if (k in store) out[k] = store[k]; });
          else Object.keys(keys).forEach((k) => { out[k] = k in store ? store[k] : keys[k]; });
          return reply(out);
        }
        if (data.action === 'storageSet') Object.assign(store, data.data?.items || {});
        else if (data.action === 'storageRemove') (data.data?.keys || []).forEach((k) => delete store[k]);
        else store = {};
        try { localStorage.setItem(key, JSON.stringify(store)); } catch { /* full: extension sees empty next read */ }
        return reply(undefined);
      }
      case 'runtimeMessage': {
        // Relay to the extension's background context; its onMessage
        // listeners answer via __vxRuntimeResp (handled below).
        const frame = document.querySelector(`#extension-backgrounds iframe[data-ext-id="${CSS.escape(ext.id)}"]`);
        if (!frame?.contentWindow) return reply(undefined);
        const cid = `rt-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const answer = await new Promise((resolve) => {
          runtimeRelays.set(cid, resolve);
          frame.contentWindow.postMessage({ __vxRuntimeMsg: true, cid, msg: data.data?.msg }, '*');
          setTimeout(() => { if (runtimeRelays.delete(cid)) resolve(undefined); }, 5000);
        });
        return reply(answer);
      }
      case 'badge': {
        extensionBadges.set(ext.id, String(data.data?.text || '').slice(0, 4));
        updateExtensionActions();
        return reply(undefined);
      }
      case 'badgeColor': return reply(undefined);
      case 'notify': toast([data.data?.title, data.data?.message].filter(Boolean).join(' — ') || ext.name, 'info', 6000); return reply(undefined);
      case 'openOptions': case 'openPopup': {
        const anchor = $('btn-extensions') || document.body;
        showExtensionAction(anchor, data.action === 'openOptions' && ext.options ? { ...ext, popup: null } : ext);
        return reply(undefined);
      }
      case 'contextMenu': return reply(data.data?.id);
      case 'scriptingCSS': case 'scriptingExec': {
        const activeTab = tabs.active;
        let code = '';
        if (data.action === 'scriptingCSS') {
          let css = String(data.data?.css || '');
          for (const file of data.data?.files || []) css += await fetch(extensionPageUrl(ext, file)).then((r) => r.text()).catch(() => '');
          code = `(()=>{const s=document.createElement('style');s.dataset.vesperaExt=${JSON.stringify(ext.id)};s.textContent=${JSON.stringify(css)};document.documentElement.appendChild(s)})()`;
        } else {
          for (const file of data.data?.files || []) code += await fetch(extensionPageUrl(ext, file)).then((r) => r.text()).catch(() => '') + '\n;\n';
          if (data.data?.func) code += `(${data.data.func}).apply(null, ${JSON.stringify(data.data.args || [])})`;
        }
        if (activeTab && !activeTab._internal) await platform.evalInPage(activeTab.view, code).catch(() => {});
        return reply([{ frameId: 0, result: null }]);
      }
      default: return reply(undefined);
    }
  } catch { return reply(undefined); }
});

async function updateExtensionActions(items = null) {
  const host = $('extension-actions');
  if (!host) return;
  const request = ++extensionActionRequest;
  if (!extensionRuntimeAvailable() || state.private) { host.replaceChildren(); return; }
  try {
    const available = Array.isArray(items) ? items : await window.vespera.extensions.list();
    if (request !== extensionActionRequest || !host.isConnected) return;
    const pinned = new Set(Array.isArray(state.settings.extensions.pinnedIds) ? state.settings.extensions.pinnedIds : []);
    for (const ext of available) if (ext?.id) extensionCache.set(ext.id, { ext, pinned: pinned.has(ext.id) });
    for (const id of [...extensionCache.keys()]) if (!available.some((ext) => ext?.id === id)) extensionCache.delete(id);
    const actions = (Array.isArray(available) ? available : []).filter((ext) => ext?.enabled && pinned.has(ext.id));
    syncExtensionBackgrounds(available);
    host.innerHTML = actions.map((ext) => {
      const visual = typeof ext.icon === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(ext.icon)
        ? `<img src="${ext.icon}" alt="" referrerpolicy="no-referrer">` : icon('puzzle');
      const badge = extensionBadges.get(ext.id);
      return `<button class="extension-toolbar-action" type="button" data-extension-action="${escapeHtml(ext.id)}" title="${escapeHtml(ext.actionTitle || ext.name || 'Extension')}" aria-label="Open ${escapeHtml(ext.name || 'extension')}">${visual}${badge ? `<span class="extension-badge">${escapeHtml(badge)}</span>` : ''}</button>`;
    }).join('');
    host.querySelectorAll('[data-extension-action]').forEach((button) => button.addEventListener('click', () => {
      const extension = actions.find((ext) => ext.id === button.dataset.extensionAction);
      if (extension) showExtensionAction(button, extension);
    }));
  } catch (err) { diagnostic('Could not update pinned extensions: ' + (err.message || err)); }
}

/** Cursor-anchored menu, same technique as the page context menu. */
function openMenuAtCursor(x, y, html, label, className = 'menu context-menu') {
  const anchor = document.createElement('span');
  anchor.className = 'context-anchor'; anchor.tabIndex = -1;
  anchor.style.left = Math.max(0, x) + 'px'; anchor.style.top = Math.max(0, y) + 'px';
  document.body.appendChild(anchor);
  const pop = openPopover(anchor, html, { className, label, align: 'context', onClose: () => anchor.remove() });
  if (!pop) anchor.remove();
  return pop;
}

/* ---- Saved tab groups (Chrome-style): saved explicitly, restored after restart ---- */
const SAVED_GROUPS_KEY = 'vespera.savedGroups';
function savedGroups() {
  if (state.private) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED_GROUPS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((g) => g?.group && Array.isArray(g.tabs) && g.tabs.length) : [];
  } catch { return []; }
}
function writeSavedGroups(list) {
  if (state.private) return;
  try { localStorage.setItem(SAVED_GROUPS_KEY, JSON.stringify(list.slice(0, 30))); } catch { /* storage full */ }
}
function isGroupSaved(groupId) {
  const group = tabs.getGroup(groupId);
  return Boolean(group) && savedGroups().some((g) => g.group.title === group.title && g.group.color === group.color);
}
function toggleSavedGroup(groupId) {
  const group = tabs.getGroup(groupId);
  if (!group) return;
  const list = savedGroups();
  const at = list.findIndex((g) => g.group.title === group.title && g.group.color === group.color);
  if (at >= 0) { list.splice(at, 1); writeSavedGroups(list); toast(`Removed “${group.title}” from saved groups.`, 'info'); return; }
  list.unshift({ group: { title: group.title, color: group.color }, tabs: tabs.groupTabs(groupId).map((t) => ({ url: t.url, title: t.title, muted: t.muted })) });
  writeSavedGroups(list);
  toast(`Saved group “${group.title}” — reopen it from Search tabs or right-click the tab strip.`, 'ok');
}
function syncSavedGroups() {
  if (state.private) return;
  const list = savedGroups(); if (!list.length) return;
  let changed = false;
  for (const saved of list) {
    const live = tabs.groups?.find?.((g) => g.title === saved.group.title && g.color === saved.group.color);
    if (!live) continue;
    const current = tabs.groupTabs(live.id).map((t) => ({ url: t.url, title: t.title, muted: t.muted }));
    if (current.length && JSON.stringify(current) !== JSON.stringify(saved.tabs)) { saved.tabs = current; changed = true; }
  }
  if (changed) writeSavedGroups(list);
}
function reopenSavedGroup(index) {
  const saved = savedGroups()[index];
  if (!saved?.tabs?.length) return;
  const first = saved.tabs[0];
  const seed = tabs.add(first.url, { title: first.title, muted: first.muted, activate: true, besideId: null });
  if (!seed) return;
  const group = tabs.createGroup(saved.group.title, seed.id, saved.group.color);
  saved.tabs.slice(1).forEach((t) => tabs.add(t.url, { title: t.title, muted: t.muted, activate: false, besideId: null, ...(group ? { groupId: group.id } : {}) }));
  tabs.activate(seed.id);
}
function openTabSearch(anchor) {
  const saved = savedGroups();
  const rows = tabs.tabs.map((t) => {
    const group = t.groupId ? tabs.getGroup(t.groupId) : null;
    return `<div class="tab-search-row ${t.id === tabs.activeId ? 'active' : ''}">
      <button class="tab-search-open" data-tab-open="${escapeHtml(t.id)}">${t.favicon ? `<img src="${escapeHtml(t.favicon)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : icon(t._internal ? 'sparkle' : 'globe')}<span class="grow ellipsis">${escapeHtml(t.title)}</span>${group ? `<span class="group-dot" data-group-color="${group.color}" title="${escapeHtml(group.title)}"></span>` : ''}${t.sleeping ? icon('moon') : ''}</button>
      <button class="icon-btn" data-tab-close="${escapeHtml(t.id)}" title="Close tab" aria-label="Close ${escapeHtml(t.title)}">${icon('x')}</button>
    </div>`;
  }).join('');
  const closed = [...tabs.closedStack].reverse().slice(0, 10);
  const closedHtml = closed.length ? `<div class="menu-sep"></div><div class="menu-label">Recently closed</div>` + closed.map((entry, i) => {
    const title = entry.kind === 'group' ? `${entry.group?.title || 'Group'} (${entry.tabs?.length || 0} tabs)` : (entry.title || entry.url);
    const stackIndex = tabs.closedStack.length - 1 - i;
    return `<div class="tab-search-row"><button class="tab-search-open" data-closed-open="${stackIndex}">${icon('history')}<span class="grow ellipsis">${escapeHtml(title)}</span></button></div>`;
  }).join('') : '';
  const savedHtml = saved.length ? `<div class="menu-sep"></div><div class="menu-label">Saved groups</div>` + saved.map((g, i) => `<div class="tab-search-row"><button class="tab-search-open" data-saved-open="${i}"><span class="group-dot" data-group-color="${g.group.color}"></span><span class="grow ellipsis">${escapeHtml(g.group.title)}</span><span class="small muted">${g.tabs.length} tabs</span></button><button class="icon-btn" data-saved-delete="${i}" title="Delete saved group" aria-label="Delete saved group ${escapeHtml(g.group.title)}">${icon('trash')}</button></div>`).join('') : '';
  const pop = openPopover(anchor, `<div class="menu-label">Search tabs</div><input class="input tab-search-input" placeholder="Filter tabs…" aria-label="Filter tabs"><div class="tab-search-list">${rows}</div>${closedHtml}${savedHtml}`, { className: 'menu tab-search-menu', label: 'Search tabs' });
  if (!pop) return;
  const input = pop.el.querySelector('.tab-search-input');
  input?.addEventListener('input', () => {
    const q = input.value.toLowerCase();
    pop.el.querySelectorAll('[data-tab-open]').forEach((btn) => {
      btn.closest('.tab-search-row').classList.toggle('hidden', q && !btn.textContent.toLowerCase().includes(q));
    });
  });
  pop.el.addEventListener('click', (e) => {
    const open = e.target.closest('[data-tab-open]');
    const close = e.target.closest('[data-tab-close]');
    const savedOpen = e.target.closest('[data-saved-open]');
    const savedDelete = e.target.closest('[data-saved-delete]');
    const closedOpen = e.target.closest('[data-closed-open]');
    if (open) { pop.close(); tabs.activate(open.dataset.tabOpen); focusPageSoon(); }
    else if (close) { tabs.close(close.dataset.tabClose); close.closest('.tab-search-row')?.remove(); }
    else if (savedOpen) { pop.close(); reopenSavedGroup(Number(savedOpen.dataset.savedOpen)); }
    else if (savedDelete) { const list = savedGroups(); list.splice(Number(savedDelete.dataset.savedDelete), 1); writeSavedGroups(list); savedDelete.closest('.tab-search-row')?.remove(); }
    else if (closedOpen) { pop.close(); tabs.reopenClosedAt(Number(closedOpen.dataset.closedOpen)); }
  });
}
function openBookmarkMenu(url, id, x, y) {
  const item = (act, ic, label) => `<button class="menu-item" data-bm-act="${act}">${icon(ic)} ${label}</button>`;
  const pop = openMenuAtCursor(x, y, item('open', 'globe', 'Open') + item('newtab', 'plus', 'Open in new tab') + item('private', 'eyeOff', 'Open in private window') + item('copy', 'copy', 'Copy link address') + '<div class="menu-sep"></div>' + item('edit', 'edit', 'Edit bookmark') + item('delete', 'trash', 'Delete bookmark'), 'Bookmark menu');
  pop?.el.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-bm-act]')?.dataset.bmAct; if (!act) return;
    pop.close();
    if (act === 'open') navigate(url);
    else if (act === 'newtab') tabs.add(url);
    else if (act === 'private') {
      if (window.vespera?.window?.openUrl) window.vespera.window.openUrl(url, true);
      else createPrivateSession();
    }
    else if (act === 'copy') copyText(url);
    else if (act === 'delete') { const b = state.bookmarks.find((item) => item.id === id || item.url === url); if (b) { state.removeBookmark(b.id); toast('Bookmark removed', { kind: 'ok', key: 'bookmark', actionLabel: 'Undo', onAction: () => state.addBookmark({ title: b.title, url: b.url, favicon: b.favicon }) }); } }
    else if (act === 'edit') {
      const b = state.bookmarks.find((item) => item.id === id || item.url === url);
      if (!b) return;
      navigate('vespera://bookmarks');
    }
  });
}

function openGroupEditor(groupId, anchor) {
  const group = tabs.getGroup(groupId);
  if (!group || !anchor) return;
  const colors = TAB_GROUP_COLORS.map((color) => `<button class="group-color-choice" type="button" data-group-color-choice="${color}" data-color="${color}" aria-label="${color}" aria-pressed="${group.color === color}" title="${color}"><i></i></button>`).join('');
  const html = `<div class="group-editor">
    <input class="input group-editor-name" data-group-name maxlength="40" value="${escapeHtml(group.title)}" placeholder="Group name" aria-label="Group name" spellcheck="false">
    <div class="group-colors" role="group" aria-label="Group color">${colors}</div>
    <div class="menu-sep"></div>
    <button class="menu-item" data-group-action="newtab">${icon('plus')} New tab in group</button>
    <button class="menu-item" data-group-action="save">${icon('bookmark')} ${isGroupSaved(groupId) ? 'Remove from saved groups' : 'Save group'}</button>
    <button class="menu-item" data-group-action="collapse">${icon('split')} ${group.collapsed ? 'Expand group' : 'Collapse group'}</button>
    <div class="menu-sep"></div>
    <button class="menu-item danger" data-group-action="close">${icon('x')} Close group</button>
    <button class="menu-item" data-group-action="ungroup">${icon('panel')} Ungroup tabs</button>
  </div>`;
  let nameField = null;
  let cancelled = false;
  const commitName = () => {
    if (cancelled) return;
    const input = nameField;
    if (!input) return;
    const title = input.value.trim();
    const current = tabs.getGroup(groupId);
    if (!current) return;
    if (title && title !== current.title) { tabs.updateGroup(groupId, { title }); persistSession(); }
    else if (!title) input.value = current.title;
  };
  const pop = openPopover(anchor, html, { className: 'menu group-editor-menu', label: 'Tab group options', onClose: commitName });
  if (!pop) return;
  const nameInput = pop.el.querySelector('[data-group-name]');
  nameField = nameInput;
  requestAnimationFrame(() => nameInput.select());
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitName(); pop.close(); }
    if (e.key === 'Escape') { e.preventDefault(); cancelled = true; pop.close(); }
  });
  pop.el.addEventListener('click', (e) => {
    const color = e.target.closest('[data-group-color-choice]');
    if (color) {
      pop.el.querySelectorAll('[data-group-color-choice]').forEach((button) => button.setAttribute('aria-pressed', String(button === color)));
      tabs.updateGroup(groupId, { color: color.dataset.groupColorChoice });
      persistSession();
      return;
    }
    const action = e.target.closest('[data-group-action]')?.dataset.groupAction;
    if (!action) return;
    commitName();
    const name = tabs.getGroup(groupId)?.title || group.title;
    pop.close();
    if (action === 'newtab') { if (group.collapsed) tabs.updateGroup(groupId, { collapsed: false }); tabs.add('vespera://newtab', { groupId, besideId: tabs.activeId }); }
    if (action === 'save') toggleSavedGroup(groupId);
    if (action === 'collapse') tabs.toggleGroup(groupId);
    if (action === 'ungroup') tabs.ungroup(groupId);
    if (action === 'close') {
      const closed = tabs.closeGroup(groupId);
      if (closed) toast(`Closed “${name}” with ${closed} tab${closed === 1 ? '' : 's'} — Ctrl+Shift+T brings the whole group back.`, 'info', 6000);
    }
  });
}
function openTabContextMenu(id, x, y) {
  const tab = id ? tabs.tabs.find((t) => t.id === id) : null;
  const item = (act, ic, label, { kbd = '', disabled = false, attrs = '' } = {}) => `<button class="menu-item" data-tab-act="${act}" ${attrs} ${disabled ? 'disabled' : ''}>${icon(ic)} ${label}${kbd ? `<span class="kbd">${kbd}</span>` : ''}</button>`;
  const sep = '<div class="menu-sep"></div>';
  const canReopen = tabs.closedStack.length > 0;
  if (!tab) {
    const vertical = state.settings.tabLayout === 'vertical';
    const saved = savedGroups();
    const pop = openMenuAtCursor(x, y,
      (platform.isDesktop ? item('win-restore', 'window', 'Restore') + item('win-min', 'minus', 'Minimize') + item('win-max', 'expand', 'Maximize') + sep : '')
      + item('newtab', 'plus', 'New tab', { kbd: 'Ctrl+T' }) + item('reopen', 'history', 'Reopen closed tab', { kbd: 'Ctrl+Shift+T', disabled: !canReopen })
      + (saved.length ? sep + '<div class="menu-label">Saved groups</div>' + saved.map((g, i) => `<button class="menu-item" data-tab-act="saved-group" data-saved-index="${i}"><span class="group-dot" data-group-color="${g.group.color}"></span> ${escapeHtml(g.group.title)} <span class="kbd">${g.tabs.length}</span></button>`).join('') : '')
      + sep + item('bookmark-all', 'bookmark', 'Bookmark all tabs…', { kbd: 'Ctrl+Shift+D' }) + item('name-window', 'edit', 'Name window…') + sep + item('layout', 'split', vertical ? 'Browser layout: tabs on top' : 'Browser layout: tabs on the side') + item('bookbar', 'bookmark', state.settings.showBookmarksBar ? 'Hide bookmarks bar' : 'Show bookmarks bar', { kbd: 'Ctrl+Shift+B' }) + item('customize', 'palette', 'Customize Vespera') + sep + item('task-manager', 'gauge', 'Task manager', { kbd: 'Shift+Esc' }) + (platform.isDesktop ? sep + item('win-close', 'x', 'Close', { kbd: 'Alt+F4' }) : ''), 'Window menu');
    pop?.el.addEventListener('click', (e) => {
      const act = e.target.closest('[data-tab-act]')?.dataset.tabAct; if (!act) return; pop.close();
      if (act === 'newtab') tabs.add('vespera://newtab', { besideId: null });
      else if (act === 'saved-group') reopenSavedGroup(Number(e.target.closest('[data-saved-index]')?.dataset.savedIndex));
      else if (act === 'bookmark-all') { let added = 0; for (const t of tabs.tabs) if (!t._internal && state.addBookmark({ title: t.title, url: t.url, favicon: t.favicon })) added++; toast(added ? `Bookmarked ${added} tabs.` : 'Those tabs are already bookmarked.', 'ok'); }
      else if (act === 'reopen') tabs.reopenClosed();
      else if (act === 'layout') state.set('tabLayout', vertical ? 'horizontal' : 'vertical');
      else if (act === 'bookbar') tabShortcut('bookmarks-bar');
      else if (act === 'win-min') platform.minimize();
      else if (act === 'win-max' || act === 'win-restore') platform.maximize();
      else if (act === 'win-close') platform.close();
      else if (act === 'customize') navigate('vespera://settings#appearance');
      else if (act === 'task-manager') navigate('vespera://settings#system');
      else if (act === 'name-window') { const name = prompt('Window name', document.title.replace(/ — Vespera.*$/, '')); if (name) document.title = name + ' — Vespera'; }
    });
    return;
  }
  const index = tabs.tabs.findIndex((t) => t.id === id);
  const hasRight = tabs.tabs.slice(index + 1).some((t) => !t.pinned);
  const hasOthers = tabs.tabs.some((t) => t.id !== id && !t.pinned);
  const groupsEnabled = state.settings.tabBehavior.tabGroupsEnabled !== false;
  const group = tab.groupId ? tabs.getGroup(tab.groupId) : null;
  const otherGroups = groupsEnabled ? tabs.groups.filter((g) => g.id !== tab.groupId) : [];
  const groupItems = groupsEnabled && !tab.pinned
    ? (group ? item('ungroup', 'split', 'Remove from group') : item('group', 'split', 'Add tab to new group', { attrs: 'data-action="new-group"' }))
      + otherGroups.map((g) => `<button class="menu-item" data-tab-act="join" data-group="${escapeHtml(g.id)}" data-group-move="${escapeHtml(g.id)}"><span class="group-dot" data-group-color="${g.color}"></span> Add to “${escapeHtml(g.title)}”</button>`).join('')
    : '';
  const rename = group ? `<div class="menu-label">Group name</div><input class="input tab-group-name-input" data-group-name value="${escapeHtml(group.title)}" maxlength="40" aria-label="Tab group name"><button class="menu-item" data-tab-act="rename">${icon('check')} Save group name</button>` : '';
  const pop = openMenuAtCursor(x, y,
    item('newright', 'plus', 'New tab to the right') + item('reload', 'refresh', 'Reload', { kbd: 'Ctrl+R' }) + item('duplicate', 'copy', 'Duplicate')
    + (tab._internal ? '' : item('mute', tab.muted ? 'volume' : 'volumeOff', tab.muted ? 'Unmute tab' : 'Mute tab', { attrs: 'data-action="mute"' }))
    + item('pin', 'star', tab.pinned ? 'Unpin tab' : 'Pin tab') + (tab._internal ? '' : item('copy-address', 'link', 'Copy page address') + item('inspect', 'inspect', 'Inspect', { disabled: !platform.isDesktop }))
    + sep + groupItems + (rename ? sep + rename : '')
    + sep + item('bookmark-all', 'bookmark', 'Bookmark all tabs') + (platform.isDesktop && tabs.tabs.length > 1 ? item('new-window', 'external', 'Move tab to new window') : '')
    + item('reopen', 'history', 'Reopen closed tab', { kbd: 'Ctrl+Shift+T', disabled: !canReopen })
    + item('close', 'x', 'Close tab', { kbd: 'Ctrl+W' }) + item('others', 'x', 'Close other tabs', { disabled: !hasOthers }) + item('right', 'x', 'Close tabs to the right', { disabled: !hasRight }),
    'Tab actions', 'menu context-menu tab-actions-menu');
  if (!pop) return;
  const input = pop.el.querySelector('[data-group-name]');
  input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tabs.renameGroup(tab.groupId, input.value); pop.close(); } e.stopPropagation(); });
  pop.el.addEventListener('click', (e) => {
    const target = e.target.closest('[data-tab-act]'); if (!target || target.disabled) return;
    const act = target.dataset.tabAct;
    if (act === 'rename') { tabs.renameGroup(tab.groupId, input?.value); pop.close(); return; }
    pop.close();
    switch (act) {
      case 'newright': tabs.add('vespera://newtab', { afterId: id }); break;
      case 'reload': reload(tab); break;
      case 'duplicate': tabs.duplicate(id); break;
      case 'mute': toggleTabMute(id); break;
      case 'pin': tabs.togglePin(id); break;
      case 'copy-address': navigator.clipboard?.writeText(tab.url).then(() => toast('Address copied', 'ok'), () => toast('Could not copy the address', 'error')); break;
      case 'group': {
        const created = tabs.createGroup('New group', id);
        if (created) requestAnimationFrame(() => openGroupEditor(created.id, document.querySelector(`[data-group-header="${CSS.escape(created.id)}"]`)));
        break;
      }
      case 'ungroup': tabs.ungroupTab(id); break;
      case 'join': tabs.moveToGroup(id, target.dataset.group); break;
      case 'inspect': inspectTab(tab); break;
      case 'bookmark-all': { let added = 0; for (const t of tabs.tabs) if (!t._internal && state.addBookmark({ title: t.title, url: t.url, favicon: t.favicon })) added++; toast(added ? `Bookmarked ${added} tab${added === 1 ? '' : 's'}.` : 'Those tabs are already bookmarked.', 'ok'); break; }
      case 'new-window': window.vespera?.window?.openUrl?.(tab.url); tabs.close(id); break;
      case 'reopen': tabs.reopenClosed(); break;
      case 'close': tabs.close(id); break;
      case 'others': tabs.closeOthers(id); break;
      case 'right': tabs.closeToRight(id); break;
    }
  });
}
/** Tab-related shortcuts shared by the browser UI and keys forwarded from a focused page. */
function tabShortcut(action) {
  if (/^tab-[1-9]$/.test(action)) { tabs.selectIndex(action === 'tab-9' ? -1 : Number(action.slice(4)) - 1); focusPageSoon(); return true; }
  if (action === 'tab-move-left') { tabs.moveActive(-1); return true; }
  if (action === 'tab-move-right') { tabs.moveActive(1); return true; }
  if (action === 'bookmarks-bar') { state.set('showBookmarksBar', !state.settings.showBookmarksBar); return true; }
  return false;
}
/** After toolbar/omnibox navigation, hand keyboard focus to the page like other browsers do. */
function focusPageSoon() {
  requestAnimationFrame(() => { const tab = tabs?.active; if (tab && !tab._internal && tab.view && !paletteOpen()) platform.focus(tab.view); });
}
function wireKeyboard() {
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    const field = /^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable;
    if (e.key === 'Escape' && e.shiftKey) {
      e.preventDefault(); tabs.add('vespera://task-manager'); return;
    }
    if (e.key === 'Escape') {
      const settingsPopup = document.querySelector('dialog.settings-popup');
      if (settingsPopup) { e.preventDefault(); settingsPopup.querySelector('[data-settings-close]')?.click(); return; }
      closePopover(); downloadsPop = null;
      if (paletteOpen()) closePalette();
      closeFind();
      if (tabs?.active?.loading) { platform.stop(tabs.active.view); tabs.update(tabs.active, { loading: false }); }
      return;
    }
    else if (mod && !e.shiftKey && !e.altKey && (key === ',' || e.code === 'Comma')) { e.preventDefault(); openSettingsPopup(); }
    else if (mod && e.shiftKey && key === 'v') { e.preventDefault(); pasteAndGo(); }
    else if (mod && e.shiftKey && key === 't') { e.preventDefault(); tabs.reopenClosed() || toast('No recently closed tabs.', 'info'); }
    else if (mod && e.shiftKey && key === 'n') { e.preventDefault(); createPrivateSession(); }
    else if (mod && e.shiftKey && key === 's') { e.preventDefault(); toggleSplitView(); }
    else if (mod && !e.shiftKey && !e.altKey && /^[1-9]$/.test(key)) { e.preventDefault(); tabShortcut('tab-' + key); }
    else if (mod && e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) { e.preventDefault(); tabShortcut(e.key === 'PageUp' ? 'tab-move-left' : 'tab-move-right'); }
    else if (mod && !e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) { e.preventDefault(); e.key === 'PageUp' ? tabs.prev() : tabs.next(); }
    else if (mod && !e.shiftKey && !field && key === 'h') { e.preventDefault(); navigate('vespera://history'); }
    else if (mod && e.shiftKey && key === 'b') { e.preventDefault(); tabShortcut('bookmarks-bar'); }
    else if (e.key === 'F6' || (e.altKey && key === 'd')) { e.preventDefault(); omnibox?.focus(); }
    else if (mod && key === 'k') { e.preventDefault(); openPalette({ actions: paletteActions() }); }
    else if (mod && key === 'l') { e.preventDefault(); omnibox?.focus(); }
    else if (mod && !e.shiftKey && key === 'j') { e.preventDefault(); navigate('vespera://downloads'); }
    else if (mod && !e.shiftKey && key === 's') { e.preventDefault(); if (tabs.active && !tabs.active._internal) downloadUrl(tabs.active.url, (tabs.active.title || 'page') + '.html'); }
    else if (mod && !e.shiftKey && key === 'u') { e.preventDefault(); if (tabs.active && !tabs.active._internal) tabs.add('view-source:' + tabs.active.url); }
    else if (mod && !e.shiftKey && key === 'n') { e.preventDefault(); if (platform.isDesktop) window.vespera.window.openUrl('vespera://newtab', false); else window.open(location.href, '_blank'); }
    else if (mod && e.shiftKey && key === 'd') { e.preventDefault(); let added = 0; for (const t of tabs.tabs) if (!t._internal && state.addBookmark({ title: t.title, url: t.url, favicon: t.favicon })) added++; toast(added ? `Bookmarked ${added} tab${added === 1 ? '' : 's'}.` : 'Those tabs are already bookmarked.', 'ok'); }
    else if (mod && e.shiftKey && (key === 'delete' || e.key === 'Delete')) { e.preventDefault(); navigate('vespera://settings#privacy'); }
    else if (e.key === 'F12' || (mod && e.shiftKey && (key === 'i' || key === 'j'))) { e.preventDefault(); if (tabs.active) inspectTab(tabs.active); }
    else if (mod && key === 't') { e.preventDefault(); tabs.add('vespera://newtab', { besideId: null }); }
    else if (mod && key === 'w' && !field) { e.preventDefault(); tabs.close(tabs.activeId); }
    else if (mod && key === 'd') { e.preventDefault(); bookmarkActive(); }
    else if (mod && key === 'r') { e.preventDefault(); reload(); }
    else if (mod && key === 'f') { if (tabs.active && !tabs.active._internal) { e.preventDefault(); openFind(); } }
    else if (mod && key === 'p') { if (tabs.active && !tabs.active._internal) { e.preventDefault(); platform.print(tabs.active.view); } }
    else if (mod && (key === '=' || key === '+')) { e.preventDefault(); setZoom(.1); }
    else if (mod && key === '-') { e.preventDefault(); setZoom(-.1); }
    else if (mod && key === '0') { e.preventDefault(); setZoom(0, true); }
    else if (mod && e.key === 'Tab') { e.preventDefault(); e.shiftKey ? tabs.prev() : tabs.next(); }
    else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); }
    else if (e.altKey && key === 'home') { e.preventDefault(); navigate(state.settings.homepage); }
    else if (e.key === 'F5') { e.preventDefault(); reload(); }
    else if (e.key === 'F11') { e.preventDefault(); toggleFullscreen(); }
    else if (!field && e.key === '/') { e.preventDefault(); omnibox?.focus(); }
  });
}
function persistSession() {
  if (state.private || !tabs) return;
  try { localStorage.setItem('vespera.session', JSON.stringify({
    tabs: tabs.tabs.map((t) => ({ url: t.url, title: t.title, pinned: t.pinned, muted: t.muted, groupId: t.groupId || null })),
    groups: tabs.groups.map((group) => ({ ...group })),
    closed: tabs.closedStack.slice(-20),
    activeIndex: tabs.tabs.findIndex((t) => t.id === tabs.activeId),
  })); } catch { /* Storage errors are reported by state saves. */ }
}
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(persistSession, 150); }

/**
 * Check for a newer release shortly after startup — once per 12 hours, and
 * only in the desktop app — so updates happen on their own when a release is
 * published, without the user having to open anything.
 */
function scheduleUpdateCheck() {
  if (!platform.isDesktop || state.private || state.settings.updateCheck === false) return;
  const KEY = 'vespera.lastUpdateCheck';
  let checkedAt = 0;
  try { checkedAt = Number(localStorage.getItem(KEY)) || 0; } catch { /* storage errors are reported elsewhere */ }
  if (Date.now() - checkedAt < 12 * 60 * 60 * 1000) return;
  window.vespera.app.checkUpdate()
    .then((result) => {
      if (!result?.ok) return;
      try { localStorage.setItem(KEY, String(Date.now())); } catch { /* ignore */ }
      if (result.hasUpdate || result.updateAvailable) {
        toast(`Vespera ${result.latest} is available — open What's new to install it.`, 'info', 8000);
        updateAvailable = true;
        $('menu-update-flag')?.classList.remove('hidden');
      }
    })
    .catch(() => { /* The next check (manual or on the next launch) retries. */ });
}

function boot() {
  window.__vesperaBooted = true; // disarms the tauri-bridge boot watchdog
  Object.assign(bridge, {
    version: () => serviceVersion,
    navigate: (value, opts) => navigate(value, opts),
    openTab: (value) => tabs.add(value),
    refreshChrome: (rebuild) => { applyAppearance(); omnibox?.refreshEngine(); if (rebuild) { positionTabUI(); tabs.render(); } },
    reader: () => openReader(),
    download: downloadUrl,
    openExtensionAction: async (id, anchorEl, optionsOnly = false) => {
      let entry = extensionCache.get(String(id));
      if (!entry && extensionRuntimeAvailable() && !state.private) {
        const list = await window.vespera.extensions.list().catch(() => []);
        updateExtensionActions(list);
        entry = extensionCache.get(String(id));
      }
      if (!entry?.ext) return;
      const anchor = document.createElement('span');
      anchor.className = 'context-anchor'; anchor.tabIndex = -1;
      const rect = anchorEl?.getBoundingClientRect?.() || { left: innerWidth / 2, bottom: innerHeight / 2 };
      anchor.style.left = Math.max(0, rect.left) + 'px';
      anchor.style.top = Math.max(0, rect.bottom + 6) + 'px';
      document.body.appendChild(anchor);
      showExtensionAction(anchor, optionsOnly && entry.ext.options ? { ...entry.ext, popup: null } : entry.ext);
      setTimeout(() => anchor.remove(), 60000);
    },
  });
  state.saveSettings(); applyAppearance();
  previousDark = state.settings.extensions.darkPages;
  previousShieldPrefs = JSON.stringify({ shields: state.settings.shields, allowlist: state.settings.allowlist });
  wireWindowControls();
  if (platform.isPreview && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  initPasswords({ fill: (tab, username, password) => platform.fillLogin(tab.view, username, password) });
  tabs = new TabManager({
    onMount: (tab) => openInTab(tab, tab.url, { push: false }),
    onActiveChange: updateChromeFor, onChange: scheduleSave,
    onContextMenu: (id, x, y) => openTabContextMenu(id, x, y),
    onGroupContextMenu: (groupId, anchor) => openGroupEditor(groupId, anchor),
    onNewTab: () => tabs.add('vespera://newtab'),
    onFocusPage: (tab) => { if (tab && !tab._internal) platform.focus(tab.view); },
    onToggleMute: toggleTabMute,
    onClose: (tab) => platform.closeGuest(tab.id),
    onLastTabClose: () => { if (platform.isDesktop) { platform.close(); return true; } return false; },
    getSettings: () => state.settings,
    allowFileUrls: platform.isDesktop,
  });
  tabHover = initTabHover(tabs, () => state.settings);
  initTooltips();
  buildRail(); positionTabUI(); renderBookmarksBar();
  omnibox = initOmnibox({ onNavigate: (target) => { if (target.newTab) tabs.add(target.kind === 'search' ? buildSearchUrl(target.value, state.settings.searchEngine, state.settings.customSearchEngines) : target.value); else navigate(target.value, { kind: target.kind }); focusPageSoon(); }, });
  window.__vesperaPaletteSearch = (value) => {
    const query = String(value || '').trim();
    if (!query) return;
    const url = buildSearchUrl(query, state.settings.searchEngine, state.settings.customSearchEngines);
    tabs.add(url);
  };
  $('zoom-pill') && ($('zoom-pill').onclick = () => setZoom(0, true));
  $('btn-back').onclick = () => { goBack(); focusPageSoon(); }; $('btn-forward').onclick = () => { goForward(); focusPageSoon(); };
  $('btn-reload').onclick = () => { if (tabs.active?.loading) { platform.stop(tabs.active.view); tabs.update(tabs.active, { loading: false }); } else { reload(); focusPageSoon(); } };
  $('btn-home').onclick = () => navigate(state.settings.homepage || 'vespera://newtab');
  const newTabAtEnd = () => tabs.add('vespera://newtab', { besideId: null });
  $('btn-newtab').onclick = $('btn-newtab-vt').onclick = newTabAtEnd;
  $('titlebar')?.addEventListener('contextmenu', (e) => { // titlebar-context
    if (e.target.closest('.tab, button, input')) return;
    e.preventDefault(); openTabContextMenu(null, e.clientX, e.clientY);
  });
  $('btn-tab-search').onclick = (e) => openTabSearch(e.currentTarget);
  // Tab sidebar toggle: rail button when tabs are on top, header button when on the side.
  const toggleTabLayout = () => state.set('tabLayout', state.settings.tabLayout === 'vertical' ? 'horizontal' : 'vertical');
  $('rail').querySelector('[data-vtabs]')?.addEventListener('click', toggleTabLayout);
  $('btn-hide-vt').onclick = toggleTabLayout;
  $('btn-show-rail').onclick = () => { state.set('railHidden', false); $('rail').querySelector('[data-rail-collapse]')?.focus(); };
  $('btn-extensions').onclick = (e) => showExtensionsMenu(e.currentTarget);
  $('btn-bookmark').onclick = bookmarkActive;
  $('btn-palette').onclick = () => openPalette({ actions: paletteActions() });
  $('btn-menu').onclick = (e) => openMenu(e.currentTarget);
  $('btn-settings').onclick = () => openSettingsPopup();
  $('btn-shields').onclick = (e) => toggleShields(e.currentTarget, tabs.active, { onNavigate: navigate, onReload: () => reload() });
  $('site-info').onclick = (e) => showSiteInfoMenu(e.currentTarget, tabs.active);
  $('btn-downloads').onclick = (e) => showRecentDownloadsMenu(e.currentTarget);
  initProfileMenu({ navigate: (target) => navigate(target), refreshChrome: () => updateChromeFor(tabs.active), openPrivate: createPrivateSession });
  applyEffectsMode(); bus.on('settings', applyEffectsMode);
  setInterval(sleepIdleTabs, 60000);
  Promise.resolve(window.vespera?.app?.version?.()).then((v) => { const version = typeof v === 'string' ? v : v?.version; maybeShowWhatsNew(version && compareVersions(version, APP_VERSION) > 0 ? version : APP_VERSION); }).catch(() => maybeShowWhatsNew(APP_VERSION));
  $('content').addEventListener('wheel', (e) => {
    if (!e.ctrlKey || !tabs.active || e.deltaY === 0) return;
    e.preventDefault(); setZoom(e.deltaY < 0 ? .1 : -.1);
  }, { passive: false });
  $('store-install').onclick = () => installFromStorePage();
  $('store-dismiss').onclick = () => { storeDismissed = storeExtId(tabs.active?.url); $('store-banner').classList.add('hidden'); };
  $('find-input').addEventListener('input', (e) => { $('find-count').textContent = ''; platform.find(tabs.active?.view, e.target.value); });
  $('find-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') platform.find(tabs.active?.view, e.target.value, { forward: !e.shiftKey, findNext: true }); });
  $('find-next').onclick = () => platform.find(tabs.active?.view, $('find-input').value, { forward: true, findNext: true });
  $('find-prev').onclick = () => platform.find(tabs.active?.view, $('find-input').value, { forward: false, findNext: true });
  $('find-close').onclick = closeFind;
  wireKeyboard(); wireContextMenus(); wireMiddleClickLinks(); wireInAppLinks(); wireLinkDrop();
  bus.on('storage-error', (message) => toast(message, 'error', 6000));
  bus.on('sync-error', (message) => toast(message, 'error', 5000));
  bus.on('settings', () => {
    const shieldPrefs = JSON.stringify({ shields: state.settings.shields, allowlist: state.settings.allowlist });
    if (previousShieldPrefs && shieldPrefs !== previousShieldPrefs) {
      previousShieldPrefs = shieldPrefs;
      // Reload open website tabs so new Shields settings take effect.
      for (const tab of tabs.tabs) if (!tab._internal && !tab.sleeping && tab.view) reload(tab);
    }
    applyAppearance(); omnibox?.refreshEngine(); positionTabUI(); tabs.render(); renderBookmarksBar(); updateExtensionActions();
    tabHover?.close();
    tabs.focusActiveStrip();
    for (const tab of tabs.tabs) if (!tab._internal && tab.view) {
      platform.evalInPage(tab.view, `document.querySelectorAll('input,textarea,[contenteditable]').forEach((el) => { el.spellcheck = ${state.settings.spellcheck !== false}; })`).catch(() => {});
    }
    if (previousDark !== state.settings.extensions.darkPages) {
      previousDark = state.settings.extensions.darkPages;
      for (const tab of tabs.tabs) if (!tab._internal) platform.isGuestView(tab.view) ? applyPageExtensions(tab) : reload(tab);
    }
    if (tabs.active) { updateChromeFor(tabs.active); platform.setZoom(tabs.active.view, tabs.active.zoom); }
  });
  bus.on('bookmarks', () => { renderBookmarksBar(); if (tabs.active) updateChromeFor(tabs.active); });
  bus.on('extensions', (items) => updateExtensionActions(items));
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (state.settings.theme === 'system') applyAppearance(); });
  let restored = false;
  if (!state.private && state.settings.startup?.mode === 'restore') {
    try {
      const session = JSON.parse(localStorage.getItem('vespera.session') || 'null');
      if (Array.isArray(session?.tabs) && session.tabs.length) {
        const legacyColor = { '#9aa6b2': 'grey', '#6ca9ff': 'blue', '#ff7f87': 'red', '#efbf54': 'yellow', '#57cf9a': 'green', '#ec78c0': 'pink', '#ad8aff': 'purple', '#55cbd4': 'cyan', '#8b7cf6': 'purple', '#42b6a8': 'cyan', '#e6a23c': 'yellow', '#e879a8': 'pink', '#60a5fa': 'blue', '#8cbd64': 'green' };
        const persistedGroups = Array.isArray(session.groups) ? session.groups : [...new Map(session.tabs.filter((tab) => tab.groupId).map((tab) => [tab.groupId, {
          id: tab.groupId, title: tab.groupName || 'Group', color: legacyColor[String(tab.groupColor || '').toLowerCase()] || 'blue', collapsed: false,
        }])).values()];
        tabs.groups = persistedGroups.filter((group) => group && typeof group.id === 'string').map((group) => ({
          id: group.id, title: String(group.title || group.name || 'Group'),
          color: TAB_GROUP_COLORS.includes(group.color) ? group.color : (legacyColor[String(group.color || '').toLowerCase()] || 'blue'),
          collapsed: Boolean(group.collapsed),
        }));
        const activeIndex = Math.max(0, Math.min(session.activeIndex || 0, session.tabs.length - 1));
        for (const [index, t] of session.tabs.slice(0, 60).entries()) if (safeTabUrl(t.url, { allowFile: platform.isDesktop })) tabs.add(t.url, { title: t.title, pinned: t.pinned, muted: t.muted, groupId: t.groupId, index, activate: false, sleeping: index !== activeIndex && !String(t.url).startsWith('vespera://') });
        tabs.pruneGroups();
        if (Array.isArray(session.closed)) tabs.closedStack = session.closed.filter((entry) => entry && (entry.kind === 'group' ? Array.isArray(entry.tabs) : typeof entry.url === 'string')).slice(-20);
        if (tabs.tabs.length) {
          const keep = tabs.tabs[Math.max(0, Math.min(session.activeIndex || 0, tabs.tabs.length - 1))];
          // Only the tab you left open loads at startup; the rest wake when you click them.
          for (const t of tabs.tabs) if (t !== keep && !t._internal) { t.sleeping = true; t.lastActiveAt = Date.now(); }
          tabs.activate(keep.id); restored = true;
        }
      }
    } catch { diagnostic('Could not restore the previous session.'); }
  }
  if (!restored) {
    const startupPages = !state.private && state.settings.startup?.mode === 'pages'
      ? (state.settings.startup.pages || []).filter((url) => safeTabUrl(url)) : [];
    if (startupPages.length) startupPages.forEach((url, i) => tabs.add(url, { activate: i === 0, besideId: null }));
    else tabs.add(state.private ? 'vespera://private' : 'vespera://newtab');
  }
  // Startup watchdog: never leave a blank window with no visible tab/content
  // (restored sleeping tab, mount/render throw). Force a visible home tab.
  try {
    if (!tabs.tabs.length) tabs.add('vespera://newtab');
    else if (!tabs.active) tabs.activate(tabs.tabs[0].id);
    else if (!tabs.active.view || tabs.active.view.classList.contains('hidden')) { wakeTab(tabs.active); tabs.activate(tabs.active.id); }
    tabs.render();
  } catch (err) { diagnostic('Startup tab recovery: ' + err.message); try { tabs.add('vespera://newtab'); } catch { /* give up quietly */ } }
  bus.on('downloads', () => {
    updateDownloadBadge();
    if (downloadsPop?.el?.isConnected) downloadsPop.el.innerHTML = downloadsPopoverHtml();
    else downloadsPop = null;
  });
  initDownloads({
    onStarted: () => { if (document.hasFocus()) showRecentDownloadsMenu($('btn-downloads')); },
    onDone: (entry) => { if (entry.status === 'completed' && !downloadsPop?.el?.isConnected) { unseenDownloads++; updateDownloadBadge(); } },
  }).catch((err) => diagnostic(err.message));
  updateDownloadBadge();
  if (platform.isDesktop) {
    window.vespera.on('browser:extensions-changed', (items) => bus.emit('extensions', Array.isArray(items) ? items : []));
    window.vespera.on('extension:store-install', handleStoreInstallRequest);
    window.vespera.on('browser:download', (request) => { if (request?.url) downloadUrl(request.url, request.name || ''); });
    // Opened from another app while Vespera is the default browser (cold start).
    if (typeof window.__VESPERA_LAUNCH_URL__ === 'string' && safeTabUrl(window.__VESPERA_LAUNCH_URL__)) tabs.add(window.__VESPERA_LAUNCH_URL__, { activate: true });
    window.vespera.app.takeLaunchUrl?.().then((url) => {
      if (typeof url === 'string' && safeTabUrl(url)) tabs.add(url, { activate: true });
    }).catch(() => {});
    window.vespera.on('browser:new-tab', (request) => {
      const url = typeof request === 'string' ? request : request?.url;
      if (!safeTabUrl(url, { allowFile: true })) return;
      // A background browser view can open a link too. Keep the new tab beside the
      // page that actually opened it instead of whichever tab is active now.
      const sourceId = request?.sourceTabId ?? request?.tabId ?? request?.id ?? request?.sourceWebContentsId;
      const source = sourceId !== undefined && sourceId !== null
        ? tabs.tabs.find((item) => String(item.id) === String(sourceId))
        : null;
      const opener = source || tabs.active;
      if (request?.gesture === 'middle' && state.settings.tabBehavior.middleClickOpensTab === false) {
        if (url.startsWith('file:')) openInTab(opener, url);
        else navigate(url, { tab: opener, kind: 'url' });
        return;
      }
      tabs.add(url, { activate: typeof request === 'string' ? true : request.foreground !== false, besideId: opener?.id, groupId: opener?.groupId || null });
    });
    window.vespera.on('browser:new-tab-background', (url) => {
      if (!safeTabUrl(url, { allowFile: true })) return;
      const active = tabs.active;
      if (state.settings.tabBehavior.middleClickOpensTab === false) { navigate(url, { tab: active, kind: 'url' }); return; }
      tabs.add(url, { activate: false, besideId: active?.id, groupId: active?.groupId || null });
    });
    // Batch shield events: a busy page can block hundreds of requests, and
    // re-rendering the tab strip per request is what made sites feel slow.
    const shieldQueue = [];
    let shieldFlushTimer = null;
    const flushShieldQueue = () => {
      shieldFlushTimer = null;
      const touched = new Set();
      for (const event of shieldQueue.splice(0)) {
        const tab = tabs.tabs.find((t) => String(t.id) === String(event.tabId ?? event.id ?? event.webContentsId));
        if (!tab) continue;
        const count = Math.max(1, Number(event.count) || 1);
        if (event.kind === 'reset') tab.shields = { blocked: 0, ads: 0, trackers: 0, cosmetic: 0, cleaned: 0, domains: {} };
        else if (['tracker', 'ad'].includes(event.kind)) {
          tab.shields[event.kind === 'tracker' ? 'trackers' : 'ads'] += count; tab.shields.blocked += count;
          tab.shields.domains = tab.shields.domains || {};
          if (event.domain) tab.shields.domains[event.domain] = (tab.shields.domains[event.domain] || 0) + count;
          state.recordBlock(event.kind, event.host, count);
        } else if (event.kind === 'cosmetic') { tab.shields.cosmetic = (tab.shields.cosmetic || 0) + count; }
        else if (event.kind === 'link') { tab.shields.cleaned += count; state.recordBlock('link', event.host, count); }
        touched.add(tab);
      }
      for (const tab of touched) { updateShieldBadge(tab); if (tab.id === tabs.activeId) tabs.render(); }
    };
    window.vespera.on('shield:stat', (event) => {
      shieldQueue.push(event);
      if (!shieldFlushTimer) shieldFlushTimer = setTimeout(flushShieldQueue, 200);
    });
    window.vespera.on('browser:shortcut', (action) => {
      const actions = { newtab: () => tabs.add('vespera://newtab', { besideId: null }), reopen: () => tabs.reopenClosed(), closetab: () => tabs.close(tabs.activeId), private: () => window.vespera.window.incognito(), reload: () => reload(), find: openFind, 'focus-address': () => omnibox?.focus(), bookmark: bookmarkActive, 'zoom-in': () => setZoom(.1), 'zoom-out': () => setZoom(-.1), 'zoom-reset': () => setZoom(0, true), back: () => goBack(), forward: () => goForward(), 'tab-next': () => tabs.next(), 'tab-prev': () => tabs.prev(), downloads: () => navigate('vespera://downloads'), history: () => navigate('vespera://history'), 'save-page': () => { if (tabs.active && !tabs.active._internal) downloadUrl(tabs.active.url, (tabs.active.title || 'page') + '.html'); }, 'view-source': () => { if (tabs.active && !tabs.active._internal) tabs.add('view-source:' + tabs.active.url); }, 'delete-data': () => navigate('vespera://settings#privacy'), inspect: () => { if (tabs.active) inspectTab(tabs.active); }, print: () => { if (tabs.active && !tabs.active._internal) platform.print(tabs.active.view); }, palette: () => openPalette({ actions: paletteActions() }), settings: () => openSettingsPopup(), fullscreen: () => window.vespera.window.toggleFullscreen() };
      if (actions[action]) actions[action]();
      else if (!tabShortcut(action) && INTERNAL_PAGES['vespera://' + action]) navigate('vespera://' + action);
    });
    window.vespera.on('browser:fullscreen', (active) => document.body.classList.toggle('browser-fullscreen', Boolean(active)));
    window.vespera.on('browser:search-selection', (query) => { if (String(query || '').trim()) tabs.add(buildSearchUrl(String(query).trim(), state.settings.searchEngine, state.settings.customSearchEngines)); });
    window.vespera.on('browser:zoom-changed', (detail) => {
      if (!detail || !Number.isFinite(detail.factor)) return;
      const tab = tabs.tabs.find((item) => String(item.id) === String(detail.tabId ?? detail.id ?? detail.webContentsId));
      if (!tab) return;
      tab.zoom = Math.max(.5, Math.min(2, detail.factor));
      if (tab.id === tabs.activeId) updateChromeFor(tab);
      tabs.onChange();
    });
    window.vespera.on('menu:action', (action) => {
      const actions = { newtab: () => tabs.add('vespera://newtab', { besideId: null }), reopen: () => tabs.reopenClosed(), closetab: () => tabs.close(tabs.activeId), private: () => window.vespera.window.incognito(), reload: () => reload(), find: openFind, 'zoom-in': () => setZoom(.1), 'zoom-out': () => setZoom(-.1), 'zoom-reset': () => setZoom(0, true), back: () => goBack(), forward: () => goForward(), home: () => navigate(state.settings.homepage), palette: () => openPalette({ actions: paletteActions() }) };
      if (actions[action]) actions[action]();
      else if (INTERNAL_PAGES['vespera://' + action]) navigate('vespera://' + action);
    });
  }
  updateExtensionActions();
  setTourPrivate(state.private);
  if (!state.private) maybeShowTour();
  scheduleUpdateCheck();
  api.apiOrigin().then((o) => fetch(o + '/api/health')).then((r) => r.json()).then((health) => { serviceVersion = health.version || serviceVersion; }).catch(() => {});
  window.addEventListener('beforeunload', persistSession);
  document.addEventListener('visibilitychange', () => { if (document.hidden) persistSession(); });
  if (api.getToken() && !state.private) api.auth.me().then((r) => {
    if (r.ok) state.setUser(r.user);
    else if (r.status === 401) state.clearSession();
  });
}
boot();
