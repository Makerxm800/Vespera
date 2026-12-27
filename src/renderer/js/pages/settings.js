/** Settings — every control writes a real preference and updates the browser immediately. */
import { icon } from '../icons.js';
import { state, applyAccentOnly, DEFAULT_SETTINGS } from '../state.js';
import { SEARCH_ENGINES, safeTabUrl } from '../../../shared/privacy-utils.mjs';
import { escapeHtml } from '../toasts.js';
import { WALLPAPERS, saveWallpaper, removeCustomWallpaper, listCustomWallpapers, retuneWallpaper, clampAdjust } from '../wallpaper.js';
import { confirmAction } from '../dialog.js';
import { downloadText } from '../downloads.js';
import { platform } from '../platform.js';
import { isPrivateSession } from '../private-window.js';
import { showTour } from '../tour.js';
import { renderPasswordsSection } from '../passwords.js';

const privateSession = isPrivateSession();

/** The built-in presets and personal wallpaper library are kept distinct. */
function wallpaperGridHtml(s) {
  const current = s.wallpaper || { type: 'builtin', id: 'twilight' };
  return WALLPAPERS.map((wallpaper) => {
    const selected = current.type !== 'custom' && current.id === wallpaper.id;
    return `<button type="button" class="wallpaper-choice ${selected ? 'selected' : ''}" data-wallpaper="${wallpaper.id}" aria-pressed="${selected}"><span class="wallpaper-preview ${wallpaper.id}" ${wallpaper.image ? `style="background-image:url('${wallpaper.image}')"` : ''}></span><span>${wallpaper.name}${selected ? ' ✓' : ''}</span></button>`;
  }).join('');
}
function customWallpaperTilesHtml(wallpapers, current, thumbnailUrls) {
  if (!wallpapers.length) return '<div class="wallpaper-empty"><b>No custom wallpapers yet</b><span>Add one image or select several at once. Your collection stays on this device.</span></div>';
  return wallpapers.map((wallpaper) => {
    const selected = current?.type === 'custom' && current.id === wallpaper.id;
    const thumbnail = URL.createObjectURL(wallpaper.blob);
    thumbnailUrls.push(thumbnail);
    const name = escapeHtml(wallpaper.name);
    return `<div class="custom-wallpaper-tile ${selected ? 'selected' : ''}">
      <button class="wallpaper-choice custom-wallpaper-choice ${selected ? 'selected' : ''}" type="button" data-wallpaper-select="${escapeHtml(wallpaper.id)}" aria-pressed="${selected}" aria-label="Use wallpaper ${name}" title="${name}">
        <span class="wallpaper-preview custom-wallpaper-preview" style="background-image:url('${escapeHtml(thumbnail)}')"></span>
        <span class="custom-wallpaper-name"><span>${name}</span></span>
      </button>
      <button class="custom-wallpaper-remove" type="button" data-wallpaper-remove="${escapeHtml(wallpaper.id)}" aria-label="Remove wallpaper ${name}" title="Remove ${name}">${icon('trash')}</button>
    </div>`;
  }).join('');
}
function savedAccentColorsHtml(s) {
  const colors = Array.isArray(s.customAccents) ? s.customAccents : [];
  if (!colors.length) return '<span class="small faint">No saved custom colors yet</span>';
  return colors.map((color) => {
    const selected = s.accent === 'custom' && s.customAccent.toLowerCase() === color;
    return `<span class="saved-accent"><button type="button" class="accent-dot saved-accent-dot ${selected ? 'selected' : ''}" data-saved-accent="${color}" style="--saved-accent:${color}" aria-label="Use saved accent ${color}" aria-pressed="${selected}" title="${color}"></button><button type="button" class="saved-accent-remove" data-remove-accent="${color}" aria-label="Delete saved accent ${color}" title="Delete ${color}">${icon('x')}</button></span>`;
  }).join('');
}
function normalizeHexColor(value) {
  const hex = String(value || '').trim().replace(/^#/, '');
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toLowerCase()}` : null;
}
function hexToHsv(hex) {
  const color = normalizeHexColor(hex) || '#f6b93b';
  const r = parseInt(color.slice(1, 3), 16) / 255;
  const g = parseInt(color.slice(3, 5), 16) / 255;
  const b = parseInt(color.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
  }
  return { h: (h + 360) % 360, s: max ? delta / max : 0, v: max };
}
function hsvToHex({ h, s, v }) {
  const chroma = v * s;
  const x = chroma * (1 - Math.abs((h / 60) % 2 - 1));
  const m = v - chroma;
  const [r, g, b] = h < 60 ? [chroma, x, 0]
    : h < 120 ? [x, chroma, 0]
      : h < 180 ? [0, chroma, x]
        : h < 240 ? [0, x, chroma]
          : h < 300 ? [x, 0, chroma] : [chroma, 0, x];
  return `#${[r, g, b].map((channel) => Math.round((channel + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}
let customWallpaperLibrary = [];
let customWallpaperLibraryLoaded = privateSession;
let customWallpaperLibraryPromise = null;
let customWallpaperLibraryError = '';
function loadCustomWallpaperLibrary(refresh = false) {
  if (privateSession) {
    customWallpaperLibrary = [];
    customWallpaperLibraryLoaded = true;
    return Promise.resolve([]);
  }
  if (refresh) { customWallpaperLibraryLoaded = false; customWallpaperLibraryPromise = null; }
  if (customWallpaperLibraryLoaded) return Promise.resolve(customWallpaperLibrary);
  if (!customWallpaperLibraryPromise) {
    customWallpaperLibraryPromise = listCustomWallpapers().then((wallpapers) => {
      customWallpaperLibrary = wallpapers;
      customWallpaperLibraryError = '';
      return wallpapers;
    }).catch((err) => {
      customWallpaperLibrary = [];
      customWallpaperLibraryError = err.message || 'Could not read custom wallpapers from this device.';
      return [];
    }).finally(() => {
      customWallpaperLibraryLoaded = true;
      customWallpaperLibraryPromise = null;
    });
  }
  return customWallpaperLibraryPromise;
}

/** Cleanup before rerendering so container and window listeners do not accumulate. */
const containerCleanups = new WeakMap();

export function renderSettings(container, ctx) {
  try { containerCleanups.get(container)?.(); } catch { /* stale cleanup */ }
  containerCleanups.delete(container);
  const s = state.settings;
  // Only the installed app can register as the default browser.
  const releasesUrl = 'https://github.com/Makerxm800/Vespera/releases/latest';
  const defaultBrowserRow = window.vespera
    ? `<div class="setting-row default-browser-row"><div><div class="s-label">Set Vespera as default browser</div><div class="s-desc">Register Vespera for HTTP and HTTPS links, then confirm it in your operating system. Windows and some Linux desktops require a separate choice; Vespera will not claim to be the default until the OS confirms it.</div><div class="s-desc default-browser-status" id="default-browser-status" role="status" aria-live="polite">Checking desktop registration…</div></div><div class="s-control default-browser-actions"><button class="btn btn-primary" id="set-default-browser">Set Vespera as default browser</button><button class="btn" id="open-default-browser-settings">Open system settings</button></div></div>`
    : `<div class="setting-row default-browser-row"><div><div class="s-label">Make Vespera your default browser</div><div class="s-desc">Setting a default browser needs the installed desktop app.</div><div class="s-desc default-browser-status" id="default-browser-status">Download the desktop build for Windows, macOS or Linux, then set it as default from Settings.</div></div><div class="s-control default-browser-actions"><a class="btn btn-primary" id="download-desktop" href="${releasesUrl}">${icon('download')} Download for desktop</a></div></div>`;
  const wallpaperThumbnailUrls = [];
  const hasExtensionRuntime = Boolean(window.vespera?.extensions);
  const extensionSummary = hasExtensionRuntime
    ? 'Manage compatible third-party extensions and pin their actions to the toolbar. Vespera supports a subset of Chrome extension APIs — not full Chrome compatibility — so some extensions may not work.'
    : window.__TAURI_INTERNALS__
      ? 'Shields, Dark Pages, Reader View and Focus Mode are built in. This desktop build does not expose extension management.'
      : 'Built-in tools are available here. Third-party extension installation requires the desktop app.';
  const sections = [
    ['account', 'user', 'You & sync'], ['appearance', 'palette', 'Appearance'],
    ['tabs', 'split', 'Tabs & groups'], ['search', 'search', 'Search & home'],
    ['privacy', 'shield', 'Privacy & Shields'], ['passwords', 'lock', 'Passwords'], ['extensions', 'puzzle', 'Extensions'],
    ['downloads', 'download', 'Downloads'], ['browser', 'globe', 'System & performance'],
    ['about', 'info', 'About & updates'],
  ];
  container.innerHTML = `<div class="page settings-page settings-layout">
    <header class="settings-heading"><div><span class="eyebrow">YOUR BROWSER, YOUR WAY</span><h1 class="page-title">Settings</h1><p class="page-sub">${privateSession ? 'Changes apply only to this private window and disappear when it closes.' : 'Make Vespera feel right for you. Changes apply immediately and stay on this device.'}</p></div><span class="chip chip-ok">${privateSession ? icon('eyeOff') + ' Private window' : icon('check') + ' Saved on this device'}</span></header>
    <div class="settings-workspace">
      <nav class="settings-nav" aria-label="Settings sections">
        <div class="settings-nav-label">Settings</div>
        <input class="input settings-search" id="settings-search" type="search" placeholder="Search settings…" aria-label="Search settings">
        ${sections.map(([id, symbol, label], index) => `<a href="#${id}" data-section="${id}" class="${index === 0 ? 'active' : ''}" ${index === 0 ? 'aria-current="location"' : ''}>${icon(symbol)}<span>${label}</span></a>`).join('')}
      </nav>
      <div class="settings-content">
    <section class="section" id="appearance"><h2>${icon('palette')} Appearance</h2>
      <div class="setting-row"><div><div class="s-label">Theme</div><div class="s-desc">Twilight dark, warm light, Aurora, or follow your system.</div></div><div class="s-control">${segment('theme', [['dark', 'Dark'], ['aurora', 'Aurora'], ['light', 'Light'], ['system', 'System']], s.theme)}</div></div>
      <div class="setting-row accent-setting-row"><div><div class="s-label">Accent color</div><div class="s-desc">Choose a preset or save your own colors for later.</div></div><div class="s-control accent-controls"><div class="accent-picker-row"><div class="accent-dots">${['gold', 'violet', 'teal', 'rose'].map((c) => `<button type="button" class="accent-dot ${c} ${s.accent === c ? 'selected' : ''}" data-accent="${c}" aria-label="${c}" aria-pressed="${s.accent === c}" title="${c}"></button>`).join('')}</div><button type="button" class="custom-color-button" id="custom-accent-open" aria-label="Choose a custom accent color" aria-expanded="false" aria-controls="custom-accent-panel"><span class="custom-color-swatch" id="custom-accent-swatch" aria-hidden="true"></span><span>Custom</span></button><button type="button" class="btn btn-sm" id="reset-accent" title="Use Vespera's default accent color">Default</button></div><div class="accent-picker-panel hidden" id="custom-accent-panel"><div class="accent-picker-header"><b>Custom accent</b><span id="custom-accent-value" aria-live="polite">${escapeHtml(s.customAccent || '#f6b93b')}</span></div><div class="accent-sv" id="custom-accent-sv" role="group" aria-label="Saturation and brightness. Use arrow keys to adjust." tabindex="0"><span class="accent-sv-thumb" id="custom-accent-thumb" aria-hidden="true"></span></div><label class="accent-hue-label" for="custom-accent-hue">Hue</label><input class="accent-hue" type="range" id="custom-accent-hue" min="0" max="359" value="45" aria-label="Accent hue"><div class="accent-picker-footer"><label for="custom-accent-hex">Hex</label><input class="input accent-hex" id="custom-accent-hex" type="text" value="${escapeHtml(s.customAccent || '#f6b93b')}" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Hex color"><button type="button" class="btn btn-sm btn-primary" id="save-custom-accent">Save color</button></div></div><div class="saved-accents" id="saved-accent-colors" role="group" aria-label="Saved custom accent colors">${savedAccentColorsHtml(s)}</div></div></div>
      <div class="appearance-card">
        <div class="row wallpaper-home-row"><div><div class="s-label">Your home, your view</div><div class="s-desc">Choose the background for your new tab page. Images stay on this device.</div></div><label class="switch"><input type="checkbox" data-setting="showWallpaper" aria-label="Show wallpaper" ${s.showWallpaper ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label></div>
        <div class="wallpaper-library-label"><b>Vespera wallpapers</b><span>Ready-to-use backgrounds</span></div>
        <div class="wallpaper-grid">${wallpaperGridHtml(s)}</div>
        <div class="row wallpaper-dim"><label for="wallpaper-dim">Wallpaper dimming</label><input type="range" id="wallpaper-dim" min="0" max="85" value="${s.wallpaperDim ?? 40}"><output id="wallpaper-dim-value">${s.wallpaperDim ?? 40}%</output></div>
        ${toggleRow('wallpaperDrift', 'Gentle wallpaper motion', 'The home wallpaper breathes very slowly. Turn off for a perfectly still image.', s.wallpaperDrift !== false)}
      </div>
      <section class="custom-wallpaper-library" aria-labelledby="custom-wallpaper-title">
        <div class="custom-wallpaper-library-head"><div><div class="s-label" id="custom-wallpaper-title">Your wallpapers</div><div class="s-desc">${privateSession ? 'Your saved wallpaper library is hidden in this temporary session.' : 'Build a personal collection. Select several files to add them together.'}</div></div><button class="btn btn-primary" id="upload-wallpaper" type="button" ${privateSession ? 'disabled title="Unavailable in a private window"' : ''}>${icon('plus')}<span data-upload-label>Add wallpapers</span></button><input type="file" id="wallpaper-file" accept="image/jpeg,image/png,image/webp" multiple hidden></div>
        <div class="wallpaper-grid custom-wallpaper-grid" id="custom-wallpaper-grid">${privateSession ? '<div class="wallpaper-empty">Custom wallpapers are not loaded or saved in this temporary session.</div>' : customWallpaperLibraryLoaded ? customWallpaperTilesHtml(customWallpaperLibrary, s.wallpaper, wallpaperThumbnailUrls) : '<div class="wallpaper-empty is-loading">Loading your wallpapers…</div>'}</div>
        ${customWallpaperLibraryError ? `<p class="wallpaper-library-error">${escapeHtml(customWallpaperLibraryError)}</p>` : ''}
      </section>
      <div class="wallpaper-actions"><button class="btn btn-ghost" id="edit-wallpaper" disabled>${icon('palette')} Edit selected wallpaper</button><button class="btn btn-ghost" id="reset-wallpaper">Use Twilight</button><span class="small faint">JPG, PNG or WebP · up to 12 MB each · stored locally</span></div>
      <div id="wp-editor-slot"></div>
      <div class="setting-row"><div><div class="s-label">Density</div><div class="s-desc">Make a little more room for your pages.</div></div><div class="s-control">${segment('density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], s.density)}</div></div>
      ${toggleRow('showBookmarksBar', 'Show bookmarks bar', 'Your saved pages, always one click away.', s.showBookmarksBar)}
      ${selectRow('fontSize', 'Text size', 'Size of Vespera’s own interface text. Page zoom is separate, below.', s.fontSize || 'medium', [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['xlarge', 'Extra large']])}
      ${toggleRow('accessibility.highContrast', 'High contrast', 'Stronger text and borders throughout Vespera.', Boolean(s.accessibility?.highContrast))}
      ${toggleRow('accessibility.focusHighlight', 'Highlight focused controls', 'A clear outline shows where keyboard focus is.', s.accessibility?.focusHighlight !== false)}
      ${toggleRow('extensions.darkPages', 'Force dark pages', 'Darken websites that do not offer a dark theme. Images and video keep their colors.', Boolean(s.extensions?.darkPages))}
      ${selectRow('translateLanguage', 'Translate pages to', 'Used by Translate page in the menu. The page URL is sent to Google Translate.', s.translateLanguage || '', [['', 'Browser language'], ['en', 'English'], ['ar', 'Arabic'], ['fr', 'French'], ['es', 'Spanish'], ['de', 'German'], ['pt', 'Portuguese'], ['tr', 'Turkish'], ['ru', 'Russian'], ['zh-CN', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['hi', 'Hindi']])}
      ${toggleRow('spellcheck', 'Spellcheck', 'Check spelling in Vespera text fields and page forms where the browser view supports it.', s.spellcheck !== false)}
    </section>
    <section class="section" id="tabs"><h2>${icon('split')} Tabs &amp; groups</h2>
      <p class="settings-section-sub">Choose how tabs open, behave and share space. These preferences apply immediately to both the horizontal strip and vertical sidebar.</p>
      <div class="setting-row"><div><div class="s-label">Tab layout</div><div class="s-desc">Classic tabs above, or a vertical sidebar. Drag tabs to reorder.</div></div><div class="s-control">${segment('tabLayout', [['horizontal', 'Horizontal'], ['vertical', 'Vertical']], s.tabLayout)}</div></div>
      ${toggleRow('tabBehavior.openTabsNextToCurrent', 'Open new tabs beside the current tab', 'Keep new tabs near the page that opened them instead of at the end of the strip.', s.tabBehavior.openTabsNextToCurrent)}
      ${toggleRow('tabBehavior.scrollableTabStrip', 'Scrollable tab strip', 'When off, tabs compress into the available space rather than scrolling horizontally.', s.tabBehavior.scrollableTabStrip)}
      ${toggleRow('tabBehavior.hideCloseButtons', 'Hide tab close buttons', 'Close tabs with the middle mouse button or the tab actions menu.', s.tabBehavior.hideCloseButtons)}
      ${toggleRow('tabBehavior.middleClickOpensTab', 'Middle-click links to open a tab', 'Turn off to open middle-clicked links in the current tab.', s.tabBehavior.middleClickOpensTab)}
      ${toggleRow('tabBehavior.middleClickClosesTab', 'Middle-click tabs to close them', 'Turn off if you do not use the mouse wheel button to close tabs.', s.tabBehavior.middleClickClosesTab)}
      ${toggleRow('tabBehavior.tabGroupsEnabled', 'Enable tab groups', 'Show saved group headers and membership. Reorder groups by dragging; right-click a group for actions. Turning this off keeps your groups and restores them when re-enabled.', s.tabBehavior.tabGroupsEnabled)}
      ${selectRow('tabBehavior.tabAudioMode', 'Tab audio controls', 'Show a mute button, a status indicator, or no speaker icon on tabs.', s.tabBehavior.tabAudioMode, [['click-to-mute', 'Click to mute'], ['indicator', 'Indicator only'], ['hidden', 'Hide indicator']])}
      ${selectRow('tabBehavior.tabHoverMode', 'Tab hover details', 'Choose a card, page preview, or simple tooltip.', s.tabBehavior.tabHoverMode, [['card', 'Card'], ['preview', 'Preview'], ['tooltip', 'Tooltip']])}
      <div class="setting-row"><div><div class="s-label">Inactive tab appearance</div><div class="s-desc">Choose how strongly background tabs recede behind the current page.</div></div><div class="s-control">${segment('tabBehavior.inactiveTabAppearance', [['balanced', 'Balanced'], ['dimmed', 'Dimmed'], ['minimal', 'Minimal']], s.tabBehavior.inactiveTabAppearance)}</div></div>
    </section>
    <section class="section" id="search"><h2>${icon('search')} Search & home</h2>
      <div class="setting-row"><div><div class="s-label">Default search engine</div><div class="s-desc">Used by the address bar and home search.</div></div><div class="s-control"><select class="select" id="sel-engine" aria-label="Default search engine">${Object.values(SEARCH_ENGINES).map((e) => `<option value="${e.id}" ${s.searchEngine === e.id ? 'selected' : ''}>${e.name}</option>`).join('')}${(s.customSearchEngines || []).map((e) => `<option value="${escapeHtml(e.id)}" ${s.searchEngine === e.id ? 'selected' : ''}>${escapeHtml(e.name)}</option>`).join('')}</select></div></div>
      <div class="setting-row"><div><div class="s-label">Homepage</div><div class="s-desc">Where the Home button takes you.</div></div><div class="s-control"><select class="select" id="sel-homepage" aria-label="Homepage">${[['vespera://newtab', 'Vespera home'], ['vespera://welcome', 'Welcome to Vespera'], ['vespera://privacy', 'Privacy Hub']].map(([v, label]) => `<option value="${v}" ${s.homepage === v ? 'selected' : ''}>${label}</option>`).join('')}${!['vespera://newtab', 'vespera://welcome', 'vespera://privacy'].includes(s.homepage) ? `<option value="${escapeHtml(s.homepage)}" selected>Custom website</option>` : ''}<option value="custom">Custom website…</option></select></div></div>
      <form class="setting-row hidden" id="custom-home-row"><label class="s-label" for="custom-home">Custom homepage URL</label><div class="s-control grow"><input class="input" id="custom-home" placeholder="https://example.com" value="${escapeHtml(s.homepage)}"><button class="btn btn-primary" type="submit">Save</button></div></form>
      ${toggleRow('clockSeconds', 'Show seconds on the home clock', 'The clock on your home page updates live using your device’s local time.', s.clockSeconds)}
      ${toggleRow('clock24', 'Use 24-hour time on the home clock', 'For example, 18:30 instead of 6:30 PM.', s.clock24)}
      <div class="setting-row"><div><div class="s-label">Search engines</div><div class="s-desc">Built-in engines plus your own. A custom engine address must contain {query} where the search words go.</div></div></div>
      <div id="custom-engines"></div>
      <form class="setting-row" id="custom-engine-form"><div class="grow"><label class="s-label" for="engine-name">Add a search engine</label><div class="row" style="gap:8px;flex-wrap:wrap"><input class="input" id="engine-name" placeholder="Name" aria-label="Search engine name"><input class="input grow" id="engine-url" placeholder="https://example.com/search?q={query}" aria-label="Search engine address with {query}" spellcheck="false"></div></div><button class="btn" type="submit">${icon('plus')} Add</button></form>
      <div class="setting-row"><div><div class="s-label">On startup</div><div class="s-desc">Restore your last session, open a new tab, or open specific pages.</div></div><div class="s-control"><select class="select" id="sel-startup" aria-label="On startup"><option value="restore" ${s.startup?.mode === 'restore' || !s.startup?.mode ? 'selected' : ''}>Restore last session</option><option value="newtab" ${s.startup?.mode === 'newtab' ? 'selected' : ''}>Open new tab</option><option value="pages" ${s.startup?.mode === 'pages' ? 'selected' : ''}>Open specific pages</option></select></div></div>
      <textarea class="input ${s.startup?.mode === 'pages' ? '' : 'hidden'}" id="startup-pages" rows="3" spellcheck="false" placeholder="One address per line, e.g. https://example.com" aria-label="Startup pages">${escapeHtml((s.startup?.pages || []).join('\n'))}</textarea>
      <div class="menu-label">New tab page</div>
      ${toggleRow('newtab.showClock', 'Show clock', 'The big clock on your home page.', s.newtab?.showClock !== false)}
      ${toggleRow('newtab.showShortcuts', 'Show shortcuts', 'Quick links under the home search box.', s.newtab?.showShortcuts !== false)}
      ${toggleRow('newtab.showRecent', 'Show recently visited', 'Pick up where you left off, under the shortcuts.', s.newtab?.showRecent !== false)}
    </section>
    <section class="section" id="browser"><h2>${icon('globe')} System & performance</h2>
      ${defaultBrowserRow}
      ${toggleRow('memorySaver', 'Memory saver', 'Puts tabs you haven’t used for a while to sleep so Vespera stays light. They wake the moment you click them.', s.memorySaver !== false)}
      ${selectRow('memorySaverMinutes', 'Sleep inactive tabs after', 'Used when Memory saver is on.', String(s.memorySaverMinutes || 15), [['5', '5 minutes'], ['15', '15 minutes'], ['30', '30 minutes'], ['60', '1 hour']])}
      ${toggleRow('tabBehavior.memoryUsageOnHover', 'Show app memory in tab hover', 'Shows Vespera’s memory use when you hover a tab. In the desktop app this is Vespera’s resident process memory; in the hosted preview it is your browser’s JavaScript heap. Neither is a per-tab measurement.', s.tabBehavior.memoryUsageOnHover)}
      ${selectRow('reduceEffects', 'Reduce visual effects', 'Turns off blur and background animation. Automatic does this on slower computers.', s.reduceEffects || 'auto', [['auto', 'Automatic'], ['on', 'Always'], ['off', 'Never']])}
      <div class="setting-row"><div><div class="s-label">Default page zoom</div><div class="s-desc">Zoom for websites without their own setting. Ctrl +/− sets zoom per site.</div></div><div class="s-control"><select class="select" id="sel-page-zoom" aria-label="Default page zoom">${[0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2].map((z) => `<option value="${z}" ${Number(s.pageZoomDefault || 1) === z ? 'selected' : ''}>${Math.round(z * 100)}%</option>`).join('')}</select></div></div>
      <div id="site-zoom-list"></div>
      <div class="setting-row"><div><div class="s-label">Reset settings</div><div class="s-desc">Restore appearance, tabs, search, Shields and download preferences to defaults. Bookmarks, history and your account stay.</div></div><button class="btn btn-danger" id="reset-settings">Reset settings…</button></div>
    </section>
    <section class="section" id="privacy"><h2>${icon('shield')} Privacy & Shields</h2>
      ${toggleRow('shields.enabled', 'Shields protection', 'Master switch for the protections below. Turn off to troubleshoot a website; your choices are kept.', s.shields.enabled)}
      <div class="setting-row"><div><div class="s-label">Trackers and ads blocking mode</div><div class="s-desc">Standard blocks third-party trackers and ads. Aggressive also blocks first-party ad/tracker patterns and can break some sites.</div></div><div class="s-control"><select class="select" id="sel-shield-mode" aria-label="Trackers and ads blocking mode"><option value="standard" ${s.shields.mode !== 'aggressive' ? 'selected' : ''}>Standard</option><option value="aggressive" ${s.shields.mode === 'aggressive' ? 'selected' : ''}>Aggressive</option></select></div></div>
      <div class="setting-row"><div><div class="s-label">Cookie blocking</div><div class="s-desc">Block third-party cookies by default, block all cookies, or allow all.</div></div><div class="s-control"><select class="select" id="sel-shield-cookies" aria-label="Cookie blocking"><option value="third-party" ${s.shields.cookies === 'third-party' ? 'selected' : ''}>Block third-party</option><option value="all" ${s.shields.cookies === 'all' ? 'selected' : ''}>Block all</option><option value="off" ${s.shields.cookies === 'off' ? 'selected' : ''}>Allow all</option></select></div></div>
      ${toggleRow('shields.blockTrackers', 'Block trackers', 'Known tracking and telemetry endpoints.', s.shields.blockTrackers)}
      ${toggleRow('shields.blockAds', 'Block ads', 'Advertising networks and ad-serving patterns.', s.shields.blockAds)}
      ${toggleRow('shields.blockAnnoyances', 'Block annoyances', 'Hide bundled cosmetic rules for cookie prompts and popups.', s.shields.blockAnnoyances)}
      ${toggleRow('shields.cleanLinks', 'Clean tracking links', 'Remove utm_*, fbclid, gclid and similar parameters.', s.shields.cleanLinks)}
      ${toggleRow('shields.httpsOnly', 'HTTPS-only upgrades', 'Try secure connections first. Some HTTP-only sites may not load.', s.shields.httpsOnly)}
      ${toggleRow('shields.gpc', 'Global Privacy Control', 'Send the Sec-GPC header. Sites may choose whether to honor it.', s.shields.gpc)}
      ${toggleRow('shields.dnt', 'Do Not Track', 'Send the DNT header asking sites not to track you.', s.shields.dnt !== false)}
      ${toggleRow('shields.blockPopups', 'Block pop-ups', 'Sites cannot open new tabs without your click. Links you click still work.', s.shields.blockPopups !== false)}
      ${toggleRow('shields.fingerprinting', 'Fingerprinting protection', 'Adds noise to canvas reads and reduces hardware/language signals sites can use to identify you.', s.shields.fingerprinting)}
      ${toggleRow('shields.blockScripts', 'Block scripts', 'Stops JavaScript on websites. Many sites will break; use per-site Shields to allow a site.', s.shields.blockScripts)}
      ${toggleRow('shields.blockAutoplay', 'Block autoplay', 'Media needs a click or tap before it plays with sound.', s.shields.blockAutoplay)}
      ${toggleRow('shields.blockSocial', 'Block social embeds', 'Blocks Facebook, X, LinkedIn, Instagram and similar embedded widgets/trackers.', s.shields.blockSocial)}
      <div class="setting-row"><div><div class="s-label">Filter lists</div><div class="s-desc" id="filter-list-status">Bundled Vespera rules are always on. Download EasyList, EasyPrivacy and Fanboy Annoyances for wider coverage.</div></div><button class="btn" id="btn-update-filters" ${!window.vespera?.shields ? 'disabled title="Available in the desktop app"' : ''}>Update filter lists</button></div>
      <div class="setting-row"><div><div class="s-label">Custom filters</div><div class="s-desc">Your own rules, one per line (uBlock/Adblock syntax, e.g. <code>||ads.example.com^</code> or <code>example.com##.banner</code>). The Shields element picker adds rules here.</div></div></div>
      <textarea class="input" id="custom-filters" rows="4" spellcheck="false" placeholder="||tracker.example.com^" aria-label="Custom filter rules">${escapeHtml(s.shields.customFilters || '')}</textarea>
      <div class="setting-row"><div><div class="s-label">Per-site exceptions</div><div class="s-desc">${allowlistSummary()}</div></div><button class="btn" id="btn-clear-allowlist">Clear exceptions</button></div>
      <div class="setting-row"><div><div class="s-label">Site permissions</div><div class="s-desc" id="site-permissions-label">${window.vespera?.permissions ? 'Camera, microphone, location and notification choices you asked Vespera to remember.' : 'Available in the desktop app.'}</div></div><button class="btn" id="btn-reset-permissions" disabled>Reset all choices</button></div>
      <div id="site-permissions-manager"></div>
      <div class="setting-row"><div><div class="s-label">Clear browsing data</div><div class="s-desc">Choose a time range and what to remove. Cookies and site data are cleared by the desktop shell when it supports it; Vespera tells you if it cannot.</div></div></div>
      <div class="clear-data-box">
        <label class="s-label" for="clear-range">Time range</label>
        <select class="select" id="clear-range"><option value="3600000">Last hour</option><option value="86400000">Last 24 hours</option><option value="604800000">Last 7 days</option><option value="2419200000">Last 4 weeks</option><option value="0">All time</option></select>
        <label class="clear-data-check"><input type="checkbox" id="clear-history" checked> Browsing history</label>
        <label class="clear-data-check"><input type="checkbox" id="clear-downloads"> Download list (files stay on disk)</label>
        <label class="clear-data-check"><input type="checkbox" id="clear-cache"> Cached files</label>
        <label class="clear-data-check"><input type="checkbox" id="clear-site-data"> Cookies and site data</label>
        <button class="btn btn-danger" id="btn-clear-data">${icon('trash')} Clear data</button>
      </div>
      <div class="setting-row"><div><div class="s-label">Browsing history</div><div class="s-desc">Private windows never save history. Normal history can be synced to your account.</div></div><button class="btn btn-danger" id="btn-clear-history">${icon('trash')} Clear history</button></div>
    </section>
    <section class="section" id="passwords"><h2>${icon('lock')} Passwords</h2>
      <p class="settings-section-sub">Saved sign-ins stay encrypted on this device. Vespera never saves or fills passwords in private windows, and filling always waits for your click.</p>
      ${toggleRow('passwords.offerToSave', 'Offer to save passwords', 'Ask after you sign in on a website.', s.passwords?.offerToSave !== false)}
      ${toggleRow('passwords.autofill', 'Auto sign-in / autofill', 'Offer to fill a saved sign-in when a login form appears. You always click to fill.', s.passwords?.autofill !== false)}
      <div id="passwords-manager"></div>
    </section>
    <section class="section" id="extensions"><h2>${icon('puzzle')} Extensions</h2><p class="settings-section-sub">${extensionSummary}</p><div class="setting-row"><div><div class="s-label">Your included tools</div><div class="s-desc">No account or store needed for the built-ins.</div></div><button class="btn" id="settings-extensions">Manage extensions ${icon('external')}</button></div>
      <div class="setting-row"><div><div class="s-label">Developer mode</div><div class="s-desc">${hasExtensionRuntime ? 'Controlled on the Extensions page, next to Load unpacked, so every install control lives in one place. It is never synced.' : 'Unavailable here: third-party extension loading requires the desktop app.'}</div></div><button class="btn" data-open-extensions>Open Extensions</button></div>
      ${hasExtensionRuntime ? `<div class="setting-row"><div><div class="s-label">Pinned extensions</div><div class="s-desc" id="pinned-count-label">${(s.extensions.pinnedIds || []).length} pinned to the toolbar.</div></div><button class="btn" id="settings-pinned">Manage pinned</button></div>` : ''}</section>
    <section class="section" id="downloads"><h2>${icon('download')} Downloads</h2>
      ${toggleRow('askDownloadLocation', 'Ask where to save each file', window.vespera ? 'Open a save dialog for each desktop download. When off, use the selected folder or your system Downloads folder.' : 'The live preview uses your browser’s own download settings; change them in your browser.', s.askDownloadLocation !== false, !window.vespera)}
      <div class="setting-row"><div><div class="s-label">Download folder</div><div class="s-desc" id="download-folder-label">${escapeHtml(s.downloadPath || 'System Downloads folder')}</div></div><button class="btn" id="choose-download-folder" ${!window.vespera ? 'disabled title="Available in the desktop app"' : ''}>Choose folder</button></div>
      <div class="setting-row"><div><div class="s-label">Downloaded files</div><div class="s-desc">${window.vespera ? 'See progress, open files, or reveal them in your file manager.' : 'Files are saved by the browser running this preview.'}</div></div><button class="btn" id="settings-downloads">Open downloads</button></div>
    </section>
    <section class="section" id="account"><h2>${icon('user')} You &amp; sync</h2><div class="setting-row"><div><div class="s-label">${state.user ? escapeHtml(state.user.displayName) : 'Not signed in'}</div><div class="s-desc">Sync settings, bookmarks and history with your Vespera service.</div></div><button class="btn btn-primary" id="btn-account">${state.user ? 'Manage account' : 'Sign in'}</button></div>
      ${toggleRow('showProfileButton', 'Show profile button in toolbar', 'Adds a profile menu to the toolbar for your account, sync and private windows.', s.showProfileButton !== false)}
      <div class="setting-row"><div><div class="s-label">Download a local backup</div><div class="s-desc">Export settings, bookmarks and browsing history as a JSON file. Passwords, session tokens and sign-in credentials are never included.</div></div><button class="btn" id="download-local-backup" ${state.private ? 'disabled title="Unavailable in private windows"' : ''}>${icon('download')} Save backup</button></div><div id="backup-progress" class="backup-progress hidden" role="status" aria-live="polite"><div class="small" id="backup-progress-label"></div><progress id="backup-progress-bar" max="100" value="0" aria-label="Backup progress"></progress></div></section>
    <section class="section" id="about"><h2>${icon('info')} About & updates</h2><div class="card"><div class="row"><div class="about-mark">${icon('sparkle')}</div><div class="grow"><b>Vespera Browser</b><div class="small muted">Version <span id="about-version">${escapeHtml(ctx.version() || '1.3.0')}</span> · ${window.vespera ? 'Tauri desktop · system webview' : 'Web preview'} · MIT licensed</div><div class="small muted" id="update-settings-status">Check the latest release on GitHub.</div></div><div class="s-control"><button class="btn btn-primary" id="settings-check-update" ${!window.vespera ? 'disabled title="Updates are installed by the desktop app"' : ''}>${icon('update')} Check for updates</button></div></div><div id="update-settings-detail"></div><div class="row" style="gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn btn-sm" id="settings-updates">Release notes</button><button class="btn btn-sm" id="settings-welcome">Welcome & help</button><button class="btn btn-sm" id="replay-tour-2">Product tour</button></div><p class="small muted" style="margin-top:16px">No analytics. No telemetry. Settings are local-first; wallpaper images are never synced. Vespera 1.3.0 runs on Tauri with your system webview — no bundled Chromium — and supports a subset of Chrome extension APIs.</p></div>
      ${toggleRow('updateCheck', 'Check for updates automatically', 'Look for a newer Vespera release after startup. You choose when to install.', s.updateCheck !== false)}
</section>
      <div class="empty settings-search-empty hidden" id="settings-search-empty" role="status">${icon('search')}<div><b>No settings match your search.</b><p class="small muted">Try a shorter word, like “theme”, “cookies” or “downloads”.</p><button class="btn" id="settings-search-clear" type="button">Clear search</button></div></div>
      </div>
    </div>
  </div>`;
  const nav = container.querySelector('.settings-nav');
  const navLinks = [...container.querySelectorAll('.settings-nav [data-section]')];
  // Browser order: You, Appearance, Tabs, Search, Privacy, Extensions,
  // Downloads, System, About & updates at the bottom.
  const contentEl = container.querySelector('.settings-content');
  for (const [id] of sections) { const el = contentEl.querySelector('#' + id); if (el) contentEl.appendChild(el); }
  const settingsSearch = container.querySelector('#settings-search');
  const settingsSearchEmpty = container.querySelector('#settings-search-empty');
  const applySettingsSearch = () => {
    const q = settingsSearch.value.trim().toLowerCase();
    let visible = 0;
    for (const section of contentEl.querySelectorAll('.section')) {
      const headingHit = Boolean(q) && section.querySelector('h2')?.textContent.toLowerCase().includes(q);
      let any = !q || headingHit;
      section.querySelectorAll('.setting-row, .toggle-row, .select-row').forEach((row) => {
        const hit = !q || headingHit || row.textContent.toLowerCase().includes(q);
        row.classList.toggle('hidden', !hit);
        if (hit) any = true;
      });
      section.classList.toggle('hidden', !any);
      if (any) visible++;
    }
    settingsSearchEmpty?.classList.toggle('hidden', visible > 0);
  };
  // Coalesce search keystrokes into one layout pass per frame instead of
  // toggling every row/section synchronously on each character.
  let searchFrame = 0;
  settingsSearch?.addEventListener('input', () => {
    if (searchFrame) return;
    searchFrame = requestAnimationFrame(() => { searchFrame = 0; applySettingsSearch(); });
  });
  container.querySelector('#settings-search-clear')?.addEventListener('click', () => {
    settingsSearch.value = '';
    applySettingsSearch();
    settingsSearch.focus();
  });
  // Desktop version comes from the Tauri shell via the bridge; the
  // preview keeps the service version / 1.1.0.
  Promise.resolve(window.vespera?.app?.version?.()).then((v) => {
    const version = typeof v === 'string' ? v : v?.version;
    const el = container.querySelector('#about-version');
    if (version && el?.isConnected) el.textContent = version;
  }).catch(() => {});
  container.querySelector('#reset-settings')?.addEventListener('click', async () => {
    if (!await confirmAction({ title: 'Reset settings?', message: 'Appearance, tabs, search, Shields and download preferences return to defaults. Bookmarks, history and account stay.', confirmText: 'Reset settings', danger: true })) return;
    const { DEFAULT_SETTINGS } = await import('../state.js');
    state.settings = structuredClone(DEFAULT_SETTINGS);
    state.saveSettings();
    ctx.rerenderPage?.();
  });
  const sectionsInPage = [...container.querySelectorAll('.settings-content .section[id]')];
  let activeSection = '';
  const setActiveSection = (current) => {
    // No DOM writes at all when the section did not change: the spy runs
    // on scroll frames, and rewriting classes/aria for every link each
    // frame forced style recalculation over the whole settings page.
    if (current === activeSection) return;
    for (const link of navLinks) {
      const active = link.dataset.section === current;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    if (current !== activeSection) {
      activeSection = current;
      const activeLink = navLinks.find((link) => link.dataset.section === current);
      if (activeLink && nav && nav.scrollWidth > nav.clientWidth + 1) {
        const navBounds = nav.getBoundingClientRect(), linkBounds = activeLink.getBoundingClientRect();
        if (linkBounds.left < navBounds.left) nav.scrollLeft -= navBounds.left - linkBounds.left;
        else if (linkBounds.right > navBounds.right) nav.scrollLeft += linkBounds.right - navBounds.right;
      }
    }
  };
  // Active section is set by click / deep-link only. Scroll-spy must never
  // overwrite a clicked section: smooth-scroll settle timing in headless or
  // slow windows kept releasing the old pin and highlighting the previous
  // section (e.g. clicking Search ended with the section above it active).
  // Manual wheel/touch/keyboard scrolling re-enables spy, computed once
  // after the manual scroll settles.
  let pinnedSection = null;
  let manualSpyTimer = null;
  const spySection = () => {
    const visible = sectionsInPage.filter((section) => !section.classList.contains('hidden'));
    if (!visible.length) return;
    let current = visible[0].id;
    if (container.scrollHeight - container.scrollTop - container.clientHeight <= 2) {
      current = visible.at(-1).id;
    } else {
      const edge = container.getBoundingClientRect().top + 112;
      for (const section of visible) if (section.getBoundingClientRect().top <= edge) current = section.id;
    }
    setActiveSection(current);
  };
  const manualScroll = () => {
    if (!pinnedSection && !manualSpyTimer) return;
    pinnedSection = null;
    clearTimeout(manualSpyTimer);
    manualSpyTimer = setTimeout(() => { manualSpyTimer = null; if (!pinnedSection) spySection(); }, 150);
  };
  const pinSection = (sectionId) => {
    pinnedSection = sectionId;
    clearTimeout(manualSpyTimer); manualSpyTimer = null;
    setActiveSection(sectionId);
  };
  container.addEventListener('wheel', manualScroll, { passive: true });
  let spyFrame = 0;
  const onContainerScroll = () => {
    if (pinnedSection || spyFrame) return;
    spyFrame = requestAnimationFrame(() => { spyFrame = 0; if (!pinnedSection) spySection(); });
  };
  container.addEventListener('scroll', onContainerScroll, { passive: true });
  container.addEventListener('touchmove', manualScroll, { passive: true });
  const manualKey = (e) => {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(e.key)) manualScroll();
  };
  container.addEventListener('keydown', manualKey);
  navLinks.forEach((a) => a.onclick = (e) => {
    e.preventDefault();
    pinSection(a.dataset.section);
    container.querySelector('#' + a.dataset.section)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const readSetting = (path) => path.split('.').reduce((value, key) => value?.[key], state.settings);
  container.querySelectorAll('[data-segment]').forEach((group) => group.onclick = (e) => {
    const btn = e.target.closest('[data-v]'); if (!btn) return;
    const path = group.dataset.segment, previous = readSetting(path);
    const selected = (value) => group.querySelectorAll('button').forEach((button) => {
      const active = button.dataset.v === String(value);
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    selected(btn.dataset.v);
    if (!state.set(path, btn.dataset.v)) selected(previous);
  });
  container.querySelectorAll('[data-setting]').forEach((input) => input.onchange = () => {
    const ok = state.set(input.dataset.setting, input.checked);
    if (!ok) input.checked = !input.checked;
    // No row pulse: it forced a synchronous reflow (offsetWidth) plus a
    // background repaint of the row on every toggle.
  });
  container.querySelectorAll('[data-setting-select]').forEach((input) => input.onchange = () => {
    const path = input.dataset.settingSelect, previous = readSetting(path);
    if (!state.set(path, input.value)) input.value = String(previous);
  });
  const accentInput = container.querySelector('#custom-accent-hex');
  const accentPanel = container.querySelector('#custom-accent-panel');
  const accentTrigger = container.querySelector('#custom-accent-open');
  const accentSv = container.querySelector('#custom-accent-sv');
  const accentHue = container.querySelector('#custom-accent-hue');
  const accentThumb = container.querySelector('#custom-accent-thumb');
  const accentSwatch = container.querySelector('#custom-accent-swatch');
  const accentValue = container.querySelector('#custom-accent-value');
  const savedAccentHost = container.querySelector('#saved-accent-colors');
  const persistAccentSettings = () => {
    if (state.saveSettings()) return true;
    ctx.toast('Vespera could not save this accent color to device storage.', 'error');
    return false;
  };
  const updateAccentSelection = () => {
    container.querySelectorAll('[data-accent]').forEach((button) => {
      const selected = state.settings.accent === button.dataset.accent;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    savedAccentHost?.querySelectorAll('[data-saved-accent]').forEach((button) => {
      const selected = state.settings.accent === 'custom'
        && state.settings.customAccent.toLowerCase() === button.dataset.savedAccent;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  };
  let accentFrame = 0;
  let pickerHsv = hexToHsv(state.settings.customAccent);
  const updatePickerDisplay = (color = hsvToHex(pickerHsv), syncHsv = false) => {
    if (syncHsv) pickerHsv = hexToHsv(color);
    accentInput.value = color;
    accentValue.textContent = color;
    accentSwatch.style.backgroundColor = color;
    accentSv.style.setProperty('--picker-hue', `hsl(${pickerHsv.h} 100% 50%)`);
    accentHue.style.setProperty('--hue', String(pickerHsv.h));
    accentThumb.style.left = `${pickerHsv.s * 100}%`;
    accentThumb.style.top = `${(1 - pickerHsv.v) * 100}%`;
    accentHue.value = String(Math.round(pickerHsv.h));
    accentSv.setAttribute('aria-label', `Saturation and brightness, ${color}. Use arrow keys to adjust.`);
  };
  const previewAccent = (color) => {
    state.settings.customAccent = color;
    state.settings.accent = 'custom';
    updateAccentSelection();
    cancelAnimationFrame(accentFrame);
    accentFrame = requestAnimationFrame(() => applyAccentOnly());
  };
  const updateFromPicker = () => {
    const color = hsvToHex(pickerHsv);
    updatePickerDisplay(color);
    previewAccent(color);
  };
  const toggleAccentPicker = (open) => {
    const shouldOpen = typeof open === 'boolean' ? open : accentPanel.classList.contains('hidden');
    accentPanel.classList.toggle('hidden', !shouldOpen);
    accentTrigger.setAttribute('aria-expanded', String(shouldOpen));
    if (shouldOpen) {
      updatePickerDisplay(state.settings.customAccent.toLowerCase(), true);
      accentInput.focus();
    }
  };
  accentTrigger.onclick = () => toggleAccentPicker();
  const closePickerOnOutside = (event) => {
    if (!accentPanel.classList.contains('hidden')
      && !accentPanel.contains(event.target) && !accentTrigger.contains(event.target)) toggleAccentPicker(false);
  };
  const closePickerOnEscape = (event) => {
    if (event.key === 'Escape' && !accentPanel.classList.contains('hidden')) {
      event.preventDefault();
      event.stopPropagation();
      toggleAccentPicker(false);
      accentTrigger.focus();
    }
  };
  document.addEventListener('pointerdown', closePickerOnOutside);
  document.addEventListener('keydown', closePickerOnEscape);
  accentSv.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    accentSv.setPointerCapture?.(event.pointerId);
    const rect = accentSv.getBoundingClientRect();
    pickerHsv.s = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    pickerHsv.v = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    updateFromPicker();
  });
  accentSv.addEventListener('pointermove', (event) => {
    if (!accentSv.hasPointerCapture?.(event.pointerId)) return;
    const rect = accentSv.getBoundingClientRect();
    pickerHsv.s = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    pickerHsv.v = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    updateFromPicker();
  });
  accentSv.addEventListener('pointerup', persistAccentSettings);
  accentSv.addEventListener('pointercancel', persistAccentSettings);
  accentSv.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    if (event.key === 'ArrowLeft') pickerHsv.s = Math.max(0, pickerHsv.s - step);
    else if (event.key === 'ArrowRight') pickerHsv.s = Math.min(1, pickerHsv.s + step);
    else if (event.key === 'ArrowUp') pickerHsv.v = Math.min(1, pickerHsv.v + step);
    else if (event.key === 'ArrowDown') pickerHsv.v = Math.max(0, pickerHsv.v - step);
    else return;
    event.preventDefault();
    updateFromPicker();
    persistAccentSettings();
  });
  accentHue.addEventListener('input', () => {
    pickerHsv.h = Number(accentHue.value);
    updateFromPicker();
  });
  accentHue.addEventListener('change', persistAccentSettings);
  accentInput.addEventListener('input', () => {
    const color = normalizeHexColor(accentInput.value);
    if (!color) return;
    updatePickerDisplay(color, true);
    previewAccent(color);
  });
  accentInput.addEventListener('change', () => {
    const color = normalizeHexColor(accentInput.value);
    if (!color) {
      updatePickerDisplay(state.settings.customAccent.toLowerCase(), true);
      return;
    }
    updatePickerDisplay(color, true);
    previewAccent(color);
    persistAccentSettings();
  });
  const renderSavedAccentColors = () => {
    if (!savedAccentHost) return;
    savedAccentHost.innerHTML = savedAccentColorsHtml(state.settings);
    savedAccentHost.querySelectorAll('[data-saved-accent]').forEach((button) => {
      button.onclick = () => {
        state.settings.customAccent = button.dataset.savedAccent;
        state.settings.accent = 'custom';
        updatePickerDisplay(button.dataset.savedAccent, true);
        persistAccentSettings();
        updateAccentSelection();
      };
    });
    savedAccentHost.querySelectorAll('[data-remove-accent]').forEach((button) => {
      button.onclick = () => {
        state.settings.customAccents = state.settings.customAccents.filter((color) => color !== button.dataset.removeAccent);
        persistAccentSettings();
        renderSavedAccentColors();
      };
    });
  };
  renderSavedAccentColors();
  container.querySelectorAll('[data-accent]').forEach((btn) => btn.onclick = () => {
    if (!state.set('accent', btn.dataset.accent)) ctx.toast('Vespera could not save this accent color to device storage.', 'error');
    updateAccentSelection();
  });
  container.querySelector('#save-custom-accent').onclick = () => {
    const color = normalizeHexColor(accentInput.value);
    if (!color) {
      ctx.toast('Enter a valid six-digit hex color, such as #3ab7c9.', 'error');
      return;
    }
    const colors = state.settings.customAccents;
    if (colors.includes(color)) {
      ctx.toast('That custom accent is already saved.', 'info');
      return;
    }
    if (colors.length >= 12) {
      ctx.toast('You can save up to 12 custom accent colors. Delete one to make room.', 'info');
      return;
    }
    state.settings.customAccent = color;
    state.settings.accent = 'custom';
    state.settings.customAccents = [...colors, color];
    updatePickerDisplay(color, true);
    persistAccentSettings();
    renderSavedAccentColors();
  };
  container.querySelector('#reset-accent').onclick = () => {
    state.settings.accent = DEFAULT_SETTINGS.accent;
    state.settings.customAccent = DEFAULT_SETTINGS.customAccent;
    updatePickerDisplay(DEFAULT_SETTINGS.customAccent, true);
    persistAccentSettings();
    updateAccentSelection();
  };
  const paintRange = (input) => { const min = Number(input.min || 0), max = Number(input.max || 100); input.style.setProperty('--fill', `${((Number(input.value) - min) / (max - min || 1)) * 100}%`); };
  container.querySelectorAll('input[type="range"]').forEach((input) => { paintRange(input); input.addEventListener('input', () => paintRange(input)); });
  const markWallpaper = (id) => container.querySelectorAll('[data-wallpaper]').forEach((button) => {
    const selected = button.dataset.wallpaper === id;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
    const preset = WALLPAPERS.find((wallpaper) => wallpaper.id === button.dataset.wallpaper);
    const label = button.querySelector('span:last-child');
    if (label && preset) label.textContent = preset.name + (selected ? ' ✓' : '');
  });
  const markCustomWallpaper = (id) => container.querySelectorAll('[data-wallpaper-select]').forEach((button) => {
    const selected = button.dataset.wallpaperSelect === id;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
    button.closest('.custom-wallpaper-tile')?.classList.toggle('selected', selected);
  });
  const defaultAdjustments = () => ({ zoom: 1, x: 50, y: 50, blur: 0, brightness: 100, saturation: 100 });
  // One save for a multi-field change: every state.set() emits 'settings',
  // which re-renders tabs/bookmarks/extensions in the shell — doing that
  // two or three times per wallpaper click was visible redraw thrash.
  const applySettings = (patch) => { Object.assign(state.settings, patch); return state.saveSettings(); };
  const updateEditButton = () => {
    const editBtn = container.querySelector('#edit-wallpaper');
    if (!editBtn) return;
    const selected = state.settings.wallpaper;
    const ready = selected?.type === 'custom' && customWallpaperLibrary.some((wallpaper) => wallpaper.id === selected.id);
    editBtn.disabled = !ready;
    editBtn.title = ready ? 'Zoom, position and tune your selected image' : 'Select a custom wallpaper first';
  };
  container.querySelectorAll('[data-wallpaper]').forEach((button) => button.onclick = () => {
    state.set('wallpaper', { type: 'builtin', id: button.dataset.wallpaper });
    markWallpaper(button.dataset.wallpaper);
    markCustomWallpaper('');
    updateEditButton();
  });
  // Refresh only the custom-wallpaper grid. A full settings rerender here
  // (library finished loading, upload, remove) rebuilt the whole page,
  // reset scroll to the top and replayed every control animation.
  const refreshCustomWallpaperGrid = () => {
    const grid = container.querySelector('#custom-wallpaper-grid');
    if (!grid) return;
    for (const url of wallpaperThumbnailUrls.splice(0)) URL.revokeObjectURL(url);
    grid.innerHTML = privateSession
      ? '<div class="wallpaper-empty">Custom wallpapers are not loaded or saved in this temporary session.</div>'
      : customWallpaperTilesHtml(customWallpaperLibrary, state.settings.wallpaper, wallpaperThumbnailUrls);
    wireCustomWallpaperTiles();
    updateEditButton();
  };
  function wireCustomWallpaperTiles() {
    container.querySelectorAll('[data-wallpaper-select]').forEach((button) => button.onclick = () => {
      const id = button.dataset.wallpaperSelect;
      if (!customWallpaperLibrary.some((wallpaper) => wallpaper.id === id)) return;
      state.set('wallpaper', { type: 'custom', id });
      markWallpaper('');
      markCustomWallpaper(id);
      updateEditButton();
    });
    container.querySelectorAll('[data-wallpaper-remove]').forEach((button) => button.onclick = async () => {
      const id = button.dataset.wallpaperRemove;
      const wallpaper = customWallpaperLibrary.find((item) => item.id === id);
      if (!wallpaper) return;
      if (!await confirmAction({ title: 'Remove this wallpaper?', message: `“${wallpaper.name}” will be removed from this device.`, confirmText: 'Remove wallpaper', danger: true })) return;
      try {
        if (state.settings.wallpaper?.type === 'custom' && state.settings.wallpaper.id === id) {
          applySettings({ wallpaper: { type: 'builtin', id: 'twilight' }, wallpaperAdjust: defaultAdjustments() });
          markWallpaper('twilight');
        }
        await removeCustomWallpaper(id);
        await loadCustomWallpaperLibrary(true);
        refreshCustomWallpaperGrid();
        ctx.toast('Custom wallpaper removed', 'ok');
      } catch (err) { ctx.toast(err.message || 'Could not remove this wallpaper.', 'error'); }
    });
  }
  wireCustomWallpaperTiles();
  container.querySelector('#reset-wallpaper').onclick = () => {
    applySettings({ wallpaper: { type: 'builtin', id: 'twilight' }, wallpaperAdjust: defaultAdjustments(), wallpaperDim: 40 });
    markWallpaper('twilight');
    markCustomWallpaper('');
    const dim = container.querySelector('#wallpaper-dim');
    if (dim) { dim.value = '40'; paintRange(dim); container.querySelector('#wallpaper-dim-value').textContent = '40%'; }
    updateEditButton();
    ctx.toast('Back to the Twilight lake', 'ok');
  };
  updateEditButton();
  if (!customWallpaperLibraryLoaded) loadCustomWallpaperLibrary().then(() => { if (container.isConnected) refreshCustomWallpaperGrid(); });

  container.querySelector('#upload-wallpaper').onclick = () => container.querySelector('#wallpaper-file').click();
  container.querySelector('#wallpaper-file').onchange = async (event) => {
    if (privateSession) return ctx.toast('Custom wallpapers are not saved in a private window.', 'info');
    const input = event.target, files = [...(input.files || [])];
    if (!files.length) return;
    const button = container.querySelector('#upload-wallpaper');
    const label = button.querySelector('[data-upload-label]');
    button.disabled = true;
    const savedIds = [], errors = [];
    for (let index = 0; index < files.length; index++) {
      label.textContent = `Adding ${index + 1} of ${files.length}…`;
      try { savedIds.push(await saveWallpaper(files[index])); }
      catch (err) { errors.push(`${files[index].name || 'Image'}: ${err.message || 'could not be saved'}`); }
    }
    input.value = '';
    if (savedIds.length) {
      await loadCustomWallpaperLibrary(true);
      applySettings({ wallpaper: { type: 'custom', id: savedIds.at(-1) }, wallpaperAdjust: defaultAdjustments() });
      markWallpaper('');
      refreshCustomWallpaperGrid();
      if (errors.length) ctx.toast(`Added ${savedIds.length} wallpaper${savedIds.length === 1 ? '' : 's'}; ${errors.length} could not be added. ${errors[0]}`, 'error', 8000);
      else ctx.toast(`Added ${savedIds.length} custom wallpaper${savedIds.length === 1 ? '' : 's'}.`, 'ok', 5000);
    } else {
      ctx.toast(errors[0] || 'Could not save this wallpaper.', 'error', 6500);
    }
    if (button.isConnected) {
      button.disabled = false;
      label.textContent = 'Add wallpapers';
    }
  };
  // Dimming previews live via the CSS variable only; persisting on every
  // slider tick saved + broadcast 'settings' (full shell re-render) dozens
  // of times per drag. Persist once when the drag ends ('change').
  const dimInput = container.querySelector('#wallpaper-dim');
  dimInput.oninput = (e) => {
    container.querySelector('#wallpaper-dim-value').textContent = e.target.value + '%';
    document.documentElement.style.setProperty('--wallpaper-dim', String(Number(e.target.value) / 100));
  };
  dimInput.onchange = (e) => { state.set('wallpaperDim', Number(e.target.value)); };

  /* ---- Wallpaper editor: zoom, position, blur, brightness, saturation ---- */
  const editorSlot = container.querySelector('#wp-editor-slot');
  let editorOpen = false, editorEl = null;
  const adj = () => clampAdjust(state.settings.wallpaperAdjust);
  const editorHtml = () => {
    const a = adj();
    return `<div class="wp-editor" id="wp-editor">
      <div class="wp-editor-head"><b>${icon('palette')} Edit wallpaper</b><button class="icon-btn" id="wp-close" title="Close" aria-label="Close editor">${icon('x')}</button></div>
      <div class="wp-preview-wrap" id="wp-stage" title="Drag to reposition"><div class="wp-preview-live" id="wp-live"></div><span class="wp-hint">${icon('move')} Drag to reposition</span></div>
      <div class="wp-slider"><label>Zoom</label><input type="range" id="wp-zoom" min="100" max="400" value="${Math.round(a.zoom * 100)}"><output>${Math.round(a.zoom * 100)}%</output></div>
      <div class="wp-slider"><label>Brightness</label><input type="range" id="wp-bright" min="25" max="175" value="${a.brightness}"><output>${a.brightness}%</output></div>
      <div class="wp-slider"><label>Saturation</label><input type="range" id="wp-sat" min="0" max="200" value="${a.saturation}"><output>${a.saturation}%</output></div>
      <div class="wp-slider"><label>Blur</label><input type="range" id="wp-blur" min="0" max="40" value="${a.blur}"><output>${a.blur}</output></div>
      <div class="wp-editor-foot"><button class="btn btn-ghost" id="wp-fit">Auto fit</button><button class="btn btn-ghost" id="wp-center">Center</button><button class="btn btn-ghost" id="wp-reset-adj">Reset all</button><span class="grow"></span><button class="btn btn-primary" id="wp-done">Done</button></div>
    </div>`;
  };
  const liveStyle = (a) => `background-image:var(--wallpaper-image);background-size:${Math.round(a.zoom * 100)}% auto;background-position:${a.x}% ${a.y}%;filter:blur(${a.blur / 8}px) brightness(${a.brightness / 100}) saturate(${a.saturation / 100})`;
  // Editor tweaks preview live but persist debounced: saveSettings() on
  // every pointermove/slider tick broadcast 'settings' and re-rendered the
  // shell continuously while dragging.
  let adjSaveTimer = null;
  const flushAdjSave = () => {
    if (!adjSaveTimer) return;
    clearTimeout(adjSaveTimer); adjSaveTimer = null;
    state.saveSettings();
  };
  function saveAdj(next) {
    state.settings.wallpaperAdjust = clampAdjust(next);
    clearTimeout(adjSaveTimer);
    adjSaveTimer = setTimeout(() => { adjSaveTimer = null; state.saveSettings(); }, 300);
    retuneWallpaper(state.settings);
    if (editorEl) {
      editorEl.querySelector('#wp-live').style.cssText = liveStyle(adj());
      editorEl.querySelector('#wp-zoom').value = Math.round(adj().zoom * 100);
      editorEl.querySelector('#wp-zoom').nextElementSibling.textContent = Math.round(adj().zoom * 100) + '%';
      editorEl.querySelector('#wp-bright').value = adj().brightness; editorEl.querySelector('#wp-bright').nextElementSibling.textContent = adj().brightness + '%';
      editorEl.querySelector('#wp-sat').value = adj().saturation; editorEl.querySelector('#wp-sat').nextElementSibling.textContent = adj().saturation + '%';
      editorEl.querySelector('#wp-blur').value = adj().blur; editorEl.querySelector('#wp-blur').nextElementSibling.textContent = adj().blur;
    }
  }
  function openEditor() {
    editorOpen = true;
    editorSlot.innerHTML = editorHtml();
    editorEl = editorSlot.querySelector('#wp-editor');
    editorEl.querySelector('#wp-live').style.cssText = liveStyle(adj());
    requestAnimationFrame(() => editorEl.classList.add('open'));
    const stage = editorEl.querySelector('#wp-stage');
    // Drag to reposition — pointer events, clamped, live-updating.
    let dragging = null;
    stage.addEventListener('pointerdown', (e) => { dragging = { x: e.clientX, y: e.clientY, sx: adj().x, sy: adj().y }; stage.setPointerCapture(e.pointerId); stage.classList.add('grabbing'); });
    stage.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const rect = stage.getBoundingClientRect();
      const dx = ((e.clientX - dragging.x) / rect.width) * 100, dy = ((e.clientY - dragging.y) / rect.height) * 100;
      saveAdj({ ...adj(), x: dragging.sx - dx, y: dragging.sy - dy });
    });
    stage.addEventListener('pointerup', () => { dragging = null; stage.classList.remove('grabbing'); flushAdjSave(); });
    stage.addEventListener('pointercancel', () => { dragging = null; stage.classList.remove('grabbing'); });
    const bind = (id, apply, fmt) => {
      const input = editorEl.querySelector(id);
      input.oninput = () => { apply(Number(input.value)); const out = input.nextElementSibling; if (out) out.textContent = fmt(Number(input.value)); };
    };
    bind('#wp-zoom', (v) => saveAdj({ ...adj(), zoom: v / 100 }), (v) => v + '%');
    bind('#wp-bright', (v) => saveAdj({ ...adj(), brightness: v }), (v) => v + '%');
    bind('#wp-sat', (v) => saveAdj({ ...adj(), saturation: v }), (v) => v + '%');
    bind('#wp-blur', (v) => saveAdj({ ...adj(), blur: v }), (v) => v);
    editorEl.querySelector('#wp-fit').onclick = () => saveAdj({ zoom: 1, x: 50, y: 50, blur: adj().blur, brightness: adj().brightness, saturation: adj().saturation });
    editorEl.querySelector('#wp-center').onclick = () => saveAdj({ ...adj(), x: 50, y: 50 });
    editorEl.querySelector('#wp-reset-adj').onclick = () => saveAdj({ zoom: 1, x: 50, y: 50, blur: 0, brightness: 100, saturation: 100 });
    editorEl.querySelector('#wp-close').onclick = closeEditor;
    editorEl.querySelector('#wp-done').onclick = closeEditor;
  }
  function closeEditor() {
    flushAdjSave();
    editorOpen = false;
    if (!editorEl) return;
    editorEl.classList.remove('open');
    const el = editorEl;
    setTimeout(() => { if (editorEl === el) { editorSlot.innerHTML = ''; editorEl = null; } }, 260);
  }
  container.querySelector('#edit-wallpaper').onclick = () => { editorOpen ? closeEditor() : openEditor(); };
  container.querySelector('#sel-engine').onchange = (e) => state.set('searchEngine', e.target.value);
  container.querySelector('#sel-homepage').onchange = (e) => {
    const custom = e.target.value === 'custom'; container.querySelector('#custom-home-row').classList.toggle('hidden', !custom);
    if (custom) container.querySelector('#custom-home').focus(); else state.set('homepage', e.target.value);
  };
  container.querySelector('#custom-home-row').onsubmit = (e) => {
    e.preventDefault(); const value = container.querySelector('#custom-home').value.trim(); const url = safeTabUrl(value);
    if (!url) return ctx.toast('Enter a full https:// website address or vespera:// page.', 'error');
    state.set('homepage', url); ctx.toast('Homepage saved', 'ok');
  };
  const permsLabel = container.querySelector('#site-permissions-label'), permsReset = container.querySelector('#btn-reset-permissions');
  const showPermissions = async () => {
    if (!window.vespera?.permissions) return;
    const list = await window.vespera.permissions.list().catch(() => []);
    const sites = [...new Set((Array.isArray(list) ? list : []).map((p) => p.origin.replace(/^https?:\/\//, '')))];
    permsLabel.textContent = sites.length ? `Remembered for ${sites.length} site${sites.length === 1 ? '' : 's'}: ${sites.slice(0, 4).join(', ')}${sites.length > 4 ? '…' : ''}` : 'No remembered choices. Vespera asks before a site uses your camera, microphone, location or notifications.';
    permsReset.disabled = !sites.length;
  };
  showPermissions();
  permsReset.onclick = async () => {
    const result = await window.vespera.permissions.reset();
    if (result?.ok === false) return ctx.toast(`Could not reset site permissions: ${result.reason || 'unknown error'}`, 'error', 6000);
    await showPermissions();
    await renderPermissionsManager();
    ctx.toast('Site permission choices reset. Sites will ask again.', 'ok');
  };
  const shieldMode = container.querySelector('#sel-shield-mode');
  if (shieldMode) shieldMode.onchange = () => { state.set('shields.mode', shieldMode.value); ctx.toast('Shields mode saved. Reload open sites to apply.', 'ok'); };
  const shieldCookies = container.querySelector('#sel-shield-cookies');
  if (shieldCookies) shieldCookies.onchange = () => { state.set('shields.cookies', shieldCookies.value); ctx.toast('Cookie setting saved. Reload open sites to apply.', 'ok'); };
  const customFilters = container.querySelector('#custom-filters');
  if (customFilters) customFilters.onchange = () => { state.set('shields.customFilters', customFilters.value); ctx.toast('Custom filters saved. Reload open sites to apply.', 'ok'); };
  const filterStatusEl = container.querySelector('#filter-list-status');
  const showFilterStatus = async () => {
    if (!filterStatusEl || !window.vespera?.shields) return;
    const status = await window.vespera.shields.filterStatus().catch(() => null);
    if (Array.isArray(status)) filterStatusEl.textContent = status.map((list) => `${list.name}: ${list.rules ? `${list.rules.toLocaleString()} rules, updated ${new Date(list.updatedAt).toLocaleDateString()}` : 'not downloaded yet'}`).join(' · ');
    else if (status?.ok === false) filterStatusEl.textContent = `Bundled Vespera rules are on. Downloaded filter lists are unavailable in this build (${status.reason || 'not supported yet'}).`;
  };
  showFilterStatus();
  const updateFiltersBtn = container.querySelector('#btn-update-filters');
  if (updateFiltersBtn) updateFiltersBtn.onclick = async () => {
    updateFiltersBtn.disabled = true;
    const result = await window.vespera.shields.updateFilters().catch((err) => ({ ok: false, message: err.message }));
    updateFiltersBtn.disabled = false;
    ctx.toast(result?.ok ? 'Filter lists updated. Reload open sites to apply.' : `Filter lists could not be updated${result?.reason ? ': ' + result.reason : ''}. Bundled rules still protect you.`, result?.ok ? 'ok' : 'error', 6000);
    showFilterStatus();
  };
  container.querySelector('#btn-clear-allowlist').onclick = () => { state.set('allowlist', {}); ctx.rerenderPage(); ctx.toast('Site exceptions cleared. Reload open sites to apply.', 'ok'); };
  container.querySelector('#btn-clear-history').onclick = async () => { if (await confirmAction({ title: 'Clear browsing history?', message: 'This removes saved history from this device and your connected sync store. Open tabs stay open.', confirmText: 'Clear history', danger: true })) { state.clearHistory(); ctx.toast('Browsing history cleared', 'ok'); } };
  container.querySelector('#btn-account').onclick = () => ctx.navigate('vespera://account');
  container.querySelector('#download-local-backup').onclick = async (e) => {
    if (state.private) return ctx.toast('Local backups are disabled in private windows.', 'info');
    const btn = e.currentTarget, box = container.querySelector('#backup-progress');
    const label = container.querySelector('#backup-progress-label'), bar = container.querySelector('#backup-progress-bar');
    const show = (percent, text) => { box?.classList.remove('hidden'); if (bar) bar.value = percent; if (label) label.textContent = `${text} (${percent}%)`; };
    const tick = () => new Promise((r) => setTimeout(r, 30));
    btn.disabled = true;
    try {
      const backup = { format: 'vespera-local-backup', schemaVersion: 1, exportedAt: new Date().toISOString() };
      const steps = [
        ['settings', 'Collecting settings', () => { backup.settings = state.settings; return 'settings'; }],
        ['bookmarks', 'Collecting bookmarks', () => { backup.bookmarks = state.bookmarks; return `${state.bookmarks?.length || 0} bookmarks`; }],
        ['history', 'Collecting history', () => { backup.history = state.history; return `${state.history?.length || 0} history entries`; }],
      ];
      const done = [];
      for (let i = 0; i < steps.length; i++) {
        show(Math.round(i / (steps.length + 1) * 100), steps[i][1] + '…'); await tick();
        done.push(steps[i][2]());
      }
      show(75, `Packing backup (${done.join(', ')})…`); await tick();
      const date = new Date().toISOString().slice(0, 10);
      downloadText(JSON.stringify(backup, null, 2), `Vespera-Backup-${date}.json`, 'application/json;charset=utf-8', {
        detail: done.join(', '), quiet: true,
        onProgress: ({ percent, label: text }) => show(percent, text),
      });
      ctx.toast('Backup saved to your Downloads folder.', 'ok');
    } finally { btn.disabled = false; }
  };
  container.querySelector('#settings-extensions').onclick = () => ctx.openTab('vespera://extensions');
  container.querySelector('[data-open-extensions]')?.addEventListener('click', () => ctx.openTab('vespera://extensions'));
  const defaultStatus = container.querySelector('#default-browser-status');
  const defaultButton = container.querySelector('#set-default-browser');
  const settingsButton = container.querySelector('#open-default-browser-settings');
  const refreshDefaultBrowserStatus = async () => {
    if (!window.vespera?.app?.defaultBrowserStatus) return;
    try {
      const result = await window.vespera.app.defaultBrowserStatus();
      if (!defaultStatus?.isConnected) return;
      defaultStatus.textContent = result?.registered
        ? '✓ Vespera is your default browser for HTTP and HTTPS links.'
        : (result?.message || 'Vespera is not your default browser yet.');
    } catch (err) { if (defaultStatus?.isConnected) defaultStatus.textContent = err.message || 'Could not check browser registration.'; }
  };
  refreshDefaultBrowserStatus();
  // Re-check when the user returns from the OS settings app, so choosing
  // Vespera there flips this row to confirmed without a restart.
  const recheckOnReturn = () => { if (defaultStatus?.isConnected && !document.hidden) refreshDefaultBrowserStatus(); };
  window.addEventListener('focus', recheckOnReturn);
  document.addEventListener('visibilitychange', recheckOnReturn);
  container.querySelector('#download-desktop')?.addEventListener('click', (e) => { e.preventDefault(); ctx.openTab(releasesUrl); });
  container.querySelector('#replay-tour-2').onclick = () => showTour();
  if (defaultButton) defaultButton.onclick = async () => {
    if (!window.vespera?.app?.setDefaultBrowser) return;
    defaultButton.disabled = true;
    try {
      const result = await window.vespera.app.setDefaultBrowser();
      if (defaultStatus?.isConnected) defaultStatus.textContent = result?.message || 'Check your system settings to finish choosing a default browser.';
      ctx.toast(result?.registered ? 'Vespera is your default browser.' : (result?.message || 'Confirm Vespera in system settings to finish.'), result?.ok ? 'info' : 'error', 7000);
      if (!result?.registered) {
        // Poll briefly while the OS settings app is in front, then rely on
        // the focus re-check when the user comes back.
        for (let i = 0; i < 6 && defaultStatus?.isConnected; i++) {
          await new Promise((r) => setTimeout(r, 2500));
          await refreshDefaultBrowserStatus();
          if (/is your default browser/.test(defaultStatus.textContent)) break;
        }
      }
    } catch (err) {
      if (defaultStatus?.isConnected) defaultStatus.textContent = err.message || 'Could not register Vespera with the operating system.';
      ctx.toast(err.message || 'Could not register Vespera with the operating system.', 'error', 6000);
    } finally { if (defaultButton.isConnected) defaultButton.disabled = false; }
  };
  if (settingsButton) settingsButton.onclick = async () => {
    if (!window.vespera?.app?.openDefaultBrowserSettings) return;
    try {
      const result = await window.vespera.app.openDefaultBrowserSettings();
      if (defaultStatus?.isConnected && result?.message) defaultStatus.textContent = result.message;
      if (result?.message) ctx.toast(result.message, result.ok ? 'info' : 'error', 7000);
    } catch (err) { ctx.toast(err.message || 'Could not open system settings.', 'error', 6000); }
  };
  container.querySelector('#settings-downloads').onclick = () => ctx.navigate('vespera://downloads');
  const pinnedButton = container.querySelector('#settings-pinned');
  if (pinnedButton) pinnedButton.onclick = () => ctx.navigate('vespera://extensions#installed');
  const updateStatus = container.querySelector('#update-settings-status');
  const updateDetail = container.querySelector('#update-settings-detail');
  container.querySelector('#settings-check-update').onclick = async () => {
    const button = container.querySelector('#settings-check-update');
    button.disabled = true;
    updateStatus.textContent = 'Checking for newer builds…';
    updateDetail.innerHTML = '';
    try {
      const result = await window.vespera.app.checkUpdate();
      if (!result?.ok) {
        updateStatus.textContent = 'Check failed';
        updateDetail.innerHTML = `<p class="small muted">${escapeHtml(result?.message || 'Could not reach the update service.')} Try again in a moment.</p>`;
        return;
      }
      if (result.hasUpdate) {
        updateStatus.textContent = `Update available: Vespera ${result.latest}`;
        updateDetail.innerHTML = `<p class="small muted">You’re on ${escapeHtml(result.current)}. ${escapeHtml(result.publishedAt ? 'Released ' + formatDate(result.publishedAt) : '')} Open the Updates page to download and install it.</p>`;
        ctx.navigate('vespera://updates');
      } else {
        updateStatus.textContent = `You’re up to date · v${escapeHtml(result.latest || result.current)}`;
        updateDetail.innerHTML = `<p class="small muted">No newer build is available right now.</p>`;
      }
    } catch (err) {
      updateStatus.textContent = 'Check failed';
      updateDetail.innerHTML = `<p class="small muted">${escapeHtml(err.message || 'Could not check for updates.')}</p>`;
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
  function formatDate(value) {
    try { return new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return ''; }
  }
  container.querySelector('#settings-welcome').onclick = () => ctx.navigate('vespera://welcome');
  container.querySelector('#settings-updates').onclick = () => ctx.navigate('vespera://updates');
  container.querySelector('#choose-download-folder').onclick = async () => {
    const result = await window.vespera.app.chooseDownloadFolder();
    if (result?.ok) { state.set('downloadPath', result.path); container.querySelector('#download-folder-label').textContent = result.path; ctx.toast('Download folder updated', 'ok'); }
    else if (result?.message) ctx.toast(result.message, 'error');
  };

  /* ---- Passwords, search engines, startup, zoom, permissions, clear data ---- */
  renderPasswordsSection(container.querySelector('#passwords-manager'));
  const renderCustomEngines = () => {
    const host = container.querySelector('#custom-engines');
    if (!host) return;
    const engines = state.settings.customSearchEngines || [];
    host.innerHTML = engines.length ? engines.map((e) => `<div class="setting-row"><div><div class="s-label">${escapeHtml(e.name)}${state.settings.searchEngine === e.id ? ' · Default' : ''}</div><div class="s-desc">${escapeHtml(e.search)}</div></div><div class="s-control"><button class="btn btn-sm" data-engine-default="${escapeHtml(e.id)}" ${state.settings.searchEngine === e.id ? 'disabled' : ''}>Make default</button><button class="btn btn-sm btn-danger" data-engine-remove="${escapeHtml(e.id)}">${icon('trash')} Remove</button></div></div>`).join('')
      : '<p class="small muted">No custom search engines yet.</p>';
    host.querySelectorAll('[data-engine-default]').forEach((b) => b.onclick = () => { state.set('searchEngine', b.dataset.engineDefault); ctx.rerenderPage(); });
    host.querySelectorAll('[data-engine-remove]').forEach((b) => b.onclick = () => {
      state.settings.customSearchEngines = (state.settings.customSearchEngines || []).filter((e) => e.id !== b.dataset.engineRemove);
      if (state.settings.searchEngine === b.dataset.engineRemove) state.settings.searchEngine = 'startpage';
      state.saveSettings(); ctx.rerenderPage();
    });
  };
  renderCustomEngines();
  container.querySelector('#custom-engine-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = container.querySelector('#engine-name').value.trim().slice(0, 60);
    const search = container.querySelector('#engine-url').value.trim();
    if (!name || !/^https?:\/\//i.test(search) || !search.includes('{query}')) return ctx.toast('Give the engine a name and an https:// address containing {query}.', 'error', 6000);
    const id = 'custom-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Math.random().toString(36).slice(2, 6);
    state.settings.customSearchEngines = [...(state.settings.customSearchEngines || []), { id, name, search }];
    state.saveSettings();
    ctx.toast(`${name} added — pick it as your default search engine above.`, 'ok');
    ctx.rerenderPage();
  });
  const startupSelect = container.querySelector('#sel-startup');
  const startupPages = container.querySelector('#startup-pages');
  if (startupSelect) startupSelect.onchange = () => {
    state.settings.startup = { ...(state.settings.startup || {}), mode: startupSelect.value };
    state.saveSettings();
    startupPages?.classList.toggle('hidden', startupSelect.value !== 'pages');
    ctx.toast('Startup preference saved', 'ok');
  };
  if (startupPages) startupPages.onchange = () => {
    const pages = startupPages.value.split('\n').map((v) => v.trim()).filter((v) => safeTabUrl(v)).slice(0, 10);
    state.settings.startup = { ...(state.settings.startup || {}), mode: 'pages', pages };
    state.saveSettings();
    ctx.toast(pages.length ? `Startup pages saved (${pages.length})` : 'No valid startup pages — add https:// addresses, one per line.', pages.length ? 'ok' : 'error');
  };
  const pageZoomSelect = container.querySelector('#sel-page-zoom');
  if (pageZoomSelect) pageZoomSelect.onchange = () => { state.set('pageZoomDefault', Number(pageZoomSelect.value)); ctx.toast('Default page zoom saved', 'ok'); };
  const renderSiteZoom = () => {
    const host = container.querySelector('#site-zoom-list');
    if (!host) return;
    const entries = Object.entries(state.settings.siteZoom || {});
    host.innerHTML = entries.length ? `<div class="menu-label">Zoom per site</div>` + entries.map(([site, zoom]) => `<div class="setting-row"><div><div class="s-label">${escapeHtml(site)}</div><div class="s-desc">${Math.round(zoom * 100)}%</div></div><button class="btn btn-sm" data-zoom-reset="${escapeHtml(site)}">Reset</button></div>`).join('') : '';
    host.querySelectorAll('[data-zoom-reset]').forEach((b) => b.onclick = () => {
      const siteZoom = { ...(state.settings.siteZoom || {}) };
      delete siteZoom[b.dataset.zoomReset];
      state.settings.siteZoom = siteZoom;
      state.saveSettings(); renderSiteZoom();
    });
  };
  renderSiteZoom();
  const renderPermissionsManager = async () => {
    const host = container.querySelector('#site-permissions-manager');
    if (!host || !window.vespera?.permissions) return;
    const list = await window.vespera.permissions.list().catch(() => []);
    if (!host.isConnected) return;
    const entries = (Array.isArray(list) ? list : []).map((entry) => {
      const verdict = String(entry.verdict || entry.value || entry.decision || entry.state || 'ask').toLowerCase();
      return {
        origin: String(entry.origin || entry.site || ''),
        permission: String(entry.permission || entry.name || entry.type || 'permission'),
        value: verdict === 'deny' ? 'block' : verdict,
      };
    }).filter((entry) => entry.origin);
    host.innerHTML = entries.length ? entries.map((e) => `<div class="setting-row"><div><div class="s-label">${escapeHtml(e.origin.replace(/^https?:\/\//, ''))}</div><div class="s-desc">${escapeHtml(e.permission)}</div></div><div class="s-control"><select class="select" data-permission-origin="${escapeHtml(e.origin)}" data-permission-name="${escapeHtml(e.permission)}" aria-label="${escapeHtml(e.permission)} for ${escapeHtml(e.origin)}">${['allow', 'block', 'ask'].map((v) => `<option value="${v}" ${e.value === v ? 'selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}</select><button class="btn btn-sm" data-permission-reset="${escapeHtml(e.origin)}">Reset site</button></div></div>`).join('')
      : '<p class="small muted">No remembered site permissions. Vespera asks before a site uses your camera, microphone, location or notifications.</p>';
    host.querySelectorAll('[data-permission-origin]').forEach((select) => select.onchange = async () => {
      const result = await window.vespera.permissions.set(select.dataset.permissionOrigin, select.dataset.permissionName, select.value).catch((err) => ({ ok: false, reason: err.message }));
      if (result?.ok === false) { ctx.toast(`Could not change that permission: ${result.reason || 'not supported in this build.'}`, 'error', 6000); renderPermissionsManager(); }
      else ctx.toast('Site permission updated', 'ok');
    });
    host.querySelectorAll('[data-permission-reset]').forEach((b) => b.onclick = async () => {
      const result = await window.vespera.permissions.resetOrigin(b.dataset.permissionReset).catch((err) => ({ ok: false, reason: err.message }));
      if (result?.ok === false) ctx.toast(`Could not reset that site: ${result.reason || 'not supported in this build.'}`, 'error', 6000);
      else { ctx.toast('Site permissions reset — the site will ask again', 'ok'); renderPermissionsManager(); showPermissions(); }
    });
  };
  renderPermissionsManager();
  container.querySelector('#btn-clear-data')?.addEventListener('click', async () => {
    const range = Number(container.querySelector('#clear-range').value);
    const label = container.querySelector('#clear-range').selectedOptions[0]?.textContent || 'selected range';
    const want = {
      history: container.querySelector('#clear-history').checked,
      downloads: container.querySelector('#clear-downloads').checked,
      cache: container.querySelector('#clear-cache').checked,
      siteData: container.querySelector('#clear-site-data').checked,
    };
    if (!Object.values(want).some(Boolean)) return ctx.toast('Choose at least one kind of data to clear.', 'info');
    if (!await confirmAction({ title: `Clear browsing data: ${label}?`, message: 'This cannot be undone. Downloaded files stay on disk; saved passwords and bookmarks are not touched.', confirmText: 'Clear data', danger: true })) return;
    const done = [];
    if (want.history) { if (range === 0) state.clearHistory(); else state.clearHistoryRange(Date.now() - range); done.push('history'); }
    if (want.downloads) {
      try { localStorage.removeItem('vespera.downloads'); } catch {}
      await window.vespera?.app?.clearDownloads?.().catch(() => {});
      done.push('download list');
    }
    if (want.cache && window.caches) {
      const keys = await caches.keys().catch(() => []);
      await Promise.all(keys.map((key) => caches.delete(key).catch(() => false)));
      done.push('cache');
    }
    if (want.siteData) {
      const result = window.vespera?.shields?.clearSiteData
        ? await window.vespera.shields.clearSiteData('').catch((err) => ({ ok: false, reason: err.message }))
        : { ok: false, reason: 'available in the desktop app' };
      if (result?.ok) done.push('cookies and site data');
      else ctx.toast(`Cookies and site data could not be cleared: ${result?.reason || result?.message || 'not supported in this build.'}`, 'error', 7000);
    }
    ctx.toast(done.length ? `Cleared: ${done.join(', ')}` : 'Nothing was cleared.', done.length ? 'ok' : 'info', 6000);
  });
  const cleanup = () => {
    clearTimeout(manualSpyTimer);
    cancelAnimationFrame(spyFrame);
    cancelAnimationFrame(searchFrame);
    cancelAnimationFrame(accentFrame);
    flushAdjSave();
    container.removeEventListener('wheel', manualScroll);
    container.removeEventListener('scroll', onContainerScroll);
    container.removeEventListener('touchmove', manualScroll);
    container.removeEventListener('keydown', manualKey);
    window.removeEventListener('focus', recheckOnReturn);
    document.removeEventListener('visibilitychange', recheckOnReturn);
    document.removeEventListener('pointerdown', closePickerOnOutside);
    document.removeEventListener('keydown', closePickerOnEscape);
    for (const url of wallpaperThumbnailUrls.splice(0)) URL.revokeObjectURL(url);
  };
  containerCleanups.set(container, cleanup);
  return cleanup;
}
function segment(path, values, current) { return `<div class="segmented" data-segment="${path}">${values.map(([v, label]) => `<button type="button" data-v="${v}" class="${current === v ? 'active' : ''}" aria-pressed="${current === v}">${label}</button>`).join('')}</div>`; }
function selectRow(path, label, desc, current, options) {
  return `<div class="setting-row"><div><div class="s-label">${label}</div><div class="s-desc">${desc}</div></div><div class="s-control"><select class="select" data-setting-select="${path}" aria-label="${label}">${options.map(([value, text]) => `<option value="${escapeHtml(value)}" ${current === value ? 'selected' : ''}>${escapeHtml(text)}</option>`).join('')}</select></div></div>`;
}
function toggleRow(path, label, desc, checked, locked = false) {
  return `<div class="setting-row"><div><div class="s-label">${label}</div><div class="s-desc">${desc}</div></div><div class="s-control"><label class="switch"><input type="checkbox" ${locked ? 'data-locked' : `data-setting="${path}"`} aria-label="${label}" ${checked ? 'checked' : ''} ${locked ? 'disabled' : ''}><span class="track"></span><span class="thumb"></span></label></div></div>`;
}
function allowlistSummary() { const hosts = Object.keys(state.settings.allowlist || {}); return hosts.length ? hosts.map(escapeHtml).join(', ') : 'No site exceptions. Your global settings apply everywhere.'; }
