# Changelog

## 1.4.2 — 2026-12-31

- Overlay inset, deterministic: the native guest now shrinks away from small overlays by position only — right-anchored panels (Shields, downloads, menu, extensions) always inset right, lock/site-info left, toasts/autofill bottom, suggestions/tab-hover top with a hard cap (never more than half the page height, 380px max). The old cheapest-area side flipped as a panel grew, so the page jumped under it. Audited every overlay: popovers, downloads, Shields, lock, menus, context menus, tab search, group editor, suggestions, hover card, rail-reveal (inset); palette, settings popup and dialogs (guest hides, restores on close); toasts (capped bottom inset, restores on remove); find/store/bookmarks bars (in-flow). Overlay open/close syncs the guest immediately, and a hung native bounds/show/hide call times out and retries instead of wedging every later sync.
- Settings popup first open: opens and hides the guest before the heavy settings render, with explicit 50%/50% centering and vh/dvh sizing — no longer clipped at the top with only the header visible over the page.
- Tab hover preview: real page thumbnail for native guests, captured inside the page (`guest_capture`, form values redacted, images as sized blocks, size-capped) on load and when a tab comes to the front; cache is URL-keyed. Fallback is a clean favicon + title + host card — never a giant letter tile or broken image. Shields/login behaviour untouched.
- Toggles unified: one `--sw-*` geometry system, derived travel, no overshoot easing, press state can no longer jump the thumb; Shields refresh timer is guarded (never stacks, never repaints a dead panel, never rewrites a toggle under the pointer).
- Window buttons: full titlebar-height 46px hit area flush to the corner, capture-phase instant pointerdown, solid red close hover in dark and light, no scale animation, failures are reported instead of swallowed.
- Private window: opened from an async command (window creation in a synchronous command opens blank white/deadlocks on Windows), unique label per private window, build errors surfaced, dark background while loading, settings seeded read-only from normal prefs, and guests attach to the calling window instead of a guessed label.
- Settings audit: every control now applies + persists + visibly works — new interface font family (system/rounded/serif/mono), text size actually scales UI text, focus highlight/high contrast/density strengthened, spellcheck applies live to fields and open tabs, translate preserves zh-CN, force-dark reapplies on guest load, and Shields fingerprinting/scripts/autoplay/social/GPC/DNT/cookie settings finally reach the native guest (page-level, honest limits in code).
- Search: Startpage and every engine navigate in the native guest (never proxy); a failed guest navigate recreates the guest and a failed create retries once instead of "page couldn't be opened"; the load-error fallback no longer fires while the guest is still making progress.
- Tooltips: custom chrome tooltips (450ms, warm 90ms) below toolbar/titlebar controls, right of the rail, above bottom bars, clamped in-window; native title suppressed in chrome; tabs keep the hover preview.
- Bookmarking hardened: it can never take the browser down (guarded, title/favicon capped, failures toasted); search-tabs popover re-places after layout and clamps to the window.
- Extension popup/menu toggle works every time (stale-overlay and recreated-anchor safe, one overlay at a time, details popover anchored before the menu closes).
- Task Manager: Shift+Esc or Menu → Task Manager (`vespera://task-manager`) — tabs/extensions, honest whole-process memory, End task closes the tab / disables the extension. Letter favicon tiles removed everywhere: real site icon or a clean globe.
- Rapid Back/Forward coalesces (300ms guard, serialized guest history commands) instead of concurrent evals/guest churn that could crash.
- YouTube fullscreen: chrome hides and the guest fills the window via a fullscreen-state poll fallback when the page report is swallowed; helper processes (reg/cmd/explorer/updater/downloads) spawn with CREATE_NO_WINDOW — no more Command Prompt flashes.
- Honest limits: thumbnails are a serialised page snapshot (layout/text/colours), not a pixel screenshot — page images render as sized blocks; Windows/macOS paths compile/source-verified here, the owner's PC test is decisive.

## 1.4.1 — 2026-12-31

- Downloads, Chrome-style: top-right popover opens when a download starts — progress bar, %, size, speed, time left, Open, Show in folder (reveals the file, selected), pause/resume, cancel, retry, remove from list, Clear list, Show all downloads. Toolbar badge shows the active count, then a check until you look.
- Fixed downloads that lied: pause/cancel now actually stop the transfer (pause keeps the partial file, resume continues it with a Range request, cancel deletes the partial); Clear list no longer deletes the running entries and keeps the finished ones; large files are no longer killed by a 120-second total timeout; duplicate filenames become `name (1).ext` instead of overwriting; server filenames (Content-Disposition) are respected; private-window downloads are no longer written to the on-disk records; page download links and native download requests now go through the manager instead of the engine's invisible handling.
- Smaller/faster: the UI was embedded twice in the desktop binary (Tauri frontend assets + local server copy, ~1.2 MB) — now once, and the local server only serves `/api/*` and extension pages. Preview-only modules (filter engine, blocklists, guest bridge, permissions, zip) moved out of the shipped UI bundle; the preview's html2canvas is restored so tab previews/screenshots work there again without bloating the desktop app. Icons losslessly recompressed.
- Normal details: new `vespera://about` (version, update check, every internal page listed); `chrome://…`, `edge://…`, `about:version` and `vespera://version` land on the matching page; menu labels make sense (Menu, Find in page, Copy link to share, New tab group); Logs is out of the everyday menu/palette/suggestions (still at `vespera://logs`); Reader/not-found pages offer a way home; Extensions icon is a puzzle piece again.
- Restored shortcuts: Ctrl+J downloads, Ctrl+S save page, Ctrl+U view source, Ctrl+N new window, Ctrl+Shift+D bookmark all tabs, Ctrl+Shift+Delete clear data, F12 / Ctrl+Shift+I inspect, Esc stops loading. View page source added to the page context menu.
- Docs: `docs/feature-inventory.md` — the v1.4.0 baseline feature/system inventory every update must keep, plus the release rule: keep only v1.4.0 and newer on the Releases page.
- Honest limits: manager downloads do not carry site cookies (a file behind a sign-in may fail); native download requests are re-fetched by the manager, so POST downloads cannot be captured this way. Windows/macOS paths compile-verified here; the owner's PC test is decisive.

## 1.4.0 — 2026-12-31

- New: extensions actually run in the Tauri build. Content scripts/styles inject into native browser views (match-pattern checked on every navigation, pushed into open tabs on install/enable; private windows get none). Popup, options and background contexts open as sandboxed extension pages with a working `chrome.*` bridge — tabs, storage (persistent, per extension), action badge, notifications, scripting, context menus, runtime messaging to the background. Enable/disable/remove/pin/site-access all work from the manager.
- New: Chrome Web Store says **Add to Vespera** (store page button rewritten, Vespera banner, confirm dialog) and installs directly/hidden — no download entry, no "download to Vespera" step. Unsupported APIs (`webRequest`/`declarativeNetRequest` blocking, nativeMessaging, debugger, proxy, management, privacy) are flagged on the extension card instead of silently failing; Tauri's system browser view cannot provide them.
- New: silent updates. Check GitHub latest → download the correct setup for this platform/architecture with live progress → verify downloaded size against the release asset (incomplete downloads are discarded) → Windows installs silently (`/S`) and relaunches Vespera; Linux AppImage self-replaces and restarts; macOS opens the disk image and says so (no silent path faked); `.deb` opens for the system installer. Honest errors throughout.
- New: restore a local backup in Settings → You & sync (validated merge of bookmarks/history/reading list/saved groups + settings; secrets never included or restored). Backups now also include reading list and saved groups.
- Removed: "Download for desktop" placeholder and download-style extension install buttons. Normal file downloads manager unchanged.
- UI: Twilight refresh — coherent modern dark + light, theme-following borders, clear X buttons (red hover, simple fade), pill omnibox, glass popovers/toasts, readable password inputs in both themes. Every feature kept: tabs/groups/saved groups, sidebar, bookmarks, history/downloads, reader/find/print, passwords, Shields (per-site, counts, custom filters, element picker), privacy hub, accounts/sync/community/logs, settings search, tour, private windows, split/PiP/translate/force-dark/screenshot, context menus, command palette, session restore, default browser, web preview.
- Honest limits: extension background service workers run as plain scripts (no SW lifecycle); disabling an extension stops it on next page load (code already in a page cannot be un-run); native-view page screenshot remains internal/preview only; Windows/macOS silent-install paths are compile/source-verified here, real-machine proof still owed.

## 1.3.5 — 2026-12-26

- Fixed: lock panel on Vespera pages (new tab, Settings, etc.) now says "Vespera page — Secure · local to this device" with no fingerprint/cookies rows, instead of "Connection is not secure".

- Tab hover preview card clamped within window (repositions after preview loads), modern wider card.
- Toasts remade: compact theme-aware pill, icon chip, timeout progress bar, smooth slide/fade, pill action button.
- Context menu/popovers/suggestions no longer blank the page: guest shrinks around small overlays, restores on close; only large modals hide it.
- Tab hover preview no longer blanks the page or says not available: guest shrinks below card, native tabs show favicon+title site card.
- Updated windows-sys 0.59 to 0.61.
- Titlebar drag-to-move fixed: drag spacer was zero-height; empty titlebar/tab-strip now drags window, double-click maximizes, tabs/buttons unaffected.

## 1.3.4 — 2026-12-26

- Fixed: Settings popup no longer clipped at the top — fixed centered bounds with viewport max-height, guest hides/restores correctly around it.
- Fixed: site-info/lock panel (and every popover — Shields, menus, palette, toasts) no longer leaves the page blank: guest hide/restore re-checks overlay state fresh and popovers announce open/close.
- Fixed: HTML5 fullscreen (YouTube and other sites) now fills the whole screen — tab/toolbar bars hide, the site view expands to the full window and the window enters native fullscreen; Esc or exiting the video restores everything (a window already fullscreen via F11 stays fullscreen).

- Fixed: bookmark toasts no longer stack duplicates — toggling shows one toast with the latest state and an Undo button; toast stack capped at 3 and can no longer blank most of the page (guest inset capped, full bounds restore when toasts clear).
- Faster: window min/max/close act on pointerdown with instant pressed feedback and optimistic maximize glyph; guest bounds sync is rAF-coalesced with per-frame overlay caching and a settle sync after resize/maximize (no full rerender).

## 1.3.3 — 2026-12-26

- Fixed: Shields actually blocks now — cosmetic ad hiding (incl. YouTube sponsored/promoted slots, auto-skip), page-level ad/tracker request guard, tracking-parameter cleaning, honest live counts (blocked requests + ad elements hidden). Per-site toggle affects only that site and reloads only that tab; global toggle stays in Settings.
- Fixed: Shields panel no longer blanks the site permanently (guest hide/restore retries, proper popover close, live counts).
- Fixed: window minimize/maximize/close buttons (drag region no longer swallows clicks; controls act on their own window).
- Fixed: site favicons load (real icon replaces letter placeholder).
- Fixed: themes, accent and wallpaper (incl. custom upload) apply live and persist; Settings UI glitching/overlap; command palette no longer pops while searching the address bar.
- New: Chrome Web Store shows "Add to Vespera" — click confirms in Vespera, installs hidden (no downloads clutter), appears in Installed; extension site-access toggle + info details panel in Extensions page.
- Fixed: search-engine pill (STARTPAGE) only shows on new tab/startup, not normal sites.

## 1.3.2 — 2026-12-26

- New: grab links like Helium — Paste and go (Ctrl+Shift+V or address-bar right-click), drag a link/text from another app or an address-bar suggestion onto the window/address bar/tab strip to open a new tab, right-click a suggestion to copy its link, Ctrl/middle-click page links opens a background tab.

- Fixed: backup export shows live progress (settings/bookmarks/history counts, %, saved file + size) as one download entry instead of a confusing duplicate; downloads list shows %, speed and size while downloading.
- Fixed: desktop bridge never installed — Tauri v2 internals have no `listen`, so requiring it killed `window.vespera`. Websites showed the "open in the Vespera app" placeholder and window controls/features were dead. Events now use `plugin:event|listen` + `transformCallback`.
- Fixed: "New window" — `window_open_url` command was never registered in Rust; now implemented (normal/private, moved-tab URL).
- Fixed: tab drag reorder — native drag-and-drop interception disabled on app windows so HTML5 tab dragging works on Windows.
- Fixed: right-click shows Vespera menu everywhere (guest views intercept native Edge menu, renderer inputs/chrome too).
- Fixed: theme changes apply immediately on save, not only via the settings bus handler.

## 1.3.1 — 2026-12-26

- Fixed (root cause): blank window with no tab rows on desktop. The renderer imported `api.jsx`; the bundled Tauri asset protocol serves `.jsx` with a non-JavaScript MIME type, so the browser engine blocked the whole module graph and only the static HTML shell showed (empty sidebar, stale tab count, blank content). Renamed to `api.js` — every module import now resolves to a JavaScript-MIME extension, guarded by a regression test. A boot watchdog now shows a reload prompt instead of a blank window if the interface ever fails to load.

## 1.3.0 — 2026-12-26

- Faster, smaller downloads everywhere: the Windows setup is now a few MB with an embedded bootstrapper that visibly downloads WebView2 during install only if it is missing (internet needed for that first install; the 288 MB offline bundle and its slow extract are gone — portable unchanged). All builds shrink: size-optimized Rust profile, symbol stripping on macOS/Linux, no bundled media framework in the AppImage.
- New: split view (Ctrl+Shift+S) — two tabs side by side; picture-in-picture for page video; Translate page; Force dark pages toggle in menu, palette and Settings; save page screenshot (internal/preview pages).
- Fixed: blank window on startup (no tab row, empty content) — tab rendering is isolated per strip, a restored sleeping active tab wakes on activate, and a startup watchdog forces a visible home tab.
- Fixed: menu items New window, Tab groups, Delete browsing data, Fullscreen, Save and share and More tools now actually run.

## 1.2.0 — 2026-12-25

- Fixed (root cause): the desktop window now loads the bundled frontend instead of the local HTTP server. A remote 127.0.0.1 origin received no Tauri IPC, which silently removed the maximize button, native browser views, and bridge-backed toggles in 1.1.0.
- Restored: web preview — `npm run preview` serves the UI with website tabs in sandboxed iframes through the compatibility proxy (Shields blocking, guest bridge, Open original fallback), plus PWA manifest/service worker. Desktop keeps native browser views.
- Fixed: Windows taskbar pin duplicate — process and installer shortcuts share AppUserModelID `app.vespera.browser`.
- Fixed: window controls stay present in web preview (maximize toggles fullscreen).

## 1.1.0 — 2026-12-25

- Changed: Vespera is back on Tauri v2 — the 1.0.0 Electron/Chromium build is retired. The native shell (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux) means a much smaller download, faster startup, less memory, and the real native app icon everywhere, instead of bundling a whole Chromium.
- Kept: everything from 1.0.0 that matters day to day — Twilight identity, tabs and groups, Shields, Reader View, downloads, history, bookmarks, accounts/sync, community voting, themes and wallpapers, default-browser flow, and the first-run tour / What's new.
- Sign-ins stay signed in: site sessions and cookies persist in the native webview profile across restarts, and Shields has exceptions for sign-in/auth domains so Google/Microsoft-style login pages are not broken by blocking.
- New: a built-in password manager — save logins per site (matched to the exact origin), autofill them on return, and manage them in Settings. Saved passwords stay on this device and are never included in local backups or sync.
- Honest limit — extensions are a subset, not full Chrome: compatible extensions' page scripts and styles run with a basic `chrome.*` surface (storage, runtime, i18n), with permission review, pinning and per-site access. Background pages/service workers, toolbar popups, and `webRequest` blocking are not supported, and Vespera says so on the extension card instead of silently failing. Built-in tools cover the common cases.
- Downloads: Windows is now setup + portable EXEs for 64-bit (x64) and 32-bit (x86) (the portable build needs the WebView2 runtime already installed; the setup bundles it). macOS DMGs (Apple silicon + Intel) and Linux AppImage + .deb continue. No MSI.
- Release hygiene: notes come from this changelog only (no auto-generated sections, no @-mentions), the release tag must match the app version, and CI now checks/tests the Rust core on Ubuntu, Windows and macOS 15 plus the Node and UI suites.

## 1.0.0

- Changed: Vespera is remade on Electron/Chromium for Windows, macOS and Linux — real browser tabs and sessions instead of a system-webview proxy. Identity and every feature kept.
- New: Chrome-like extensions — Web Store/.zip/.crx/unpacked installs, manager cards with permissions, site access and compatibility warnings, enable/disable/remove/reload, toolbar pinning, real popup/options pages, background contexts, content scripts, storage, messaging, tabs/scripting/action APIs via Chromium. Unsupported: webRequest blocking, native messaging, debugger, proxy APIs (flagged on the card).
- Fixed: default browser end-to-end — HTTP/HTTPS/HTML registration in installers and Settings, accurate OS detection, opens the correct Windows/macOS/Linux flow, re-checks on return, external links open in Vespera. Never fakes the OS confirmation.
- Improved: Shields at the network layer (tracker/ad blocking, counters, allowlist, tracking-parameter stripping, HTTPS upgrade, GPC/DNT); private windows use a separate in-memory session; permission prompts for camera/mic/location/notifications.
- Improved: icons match actions, calmer motion, restored background tabs sleep until clicked, honest search labelling, version notes agree everywhere.
- Note: superseded by 1.1.0, which returns to Tauri (see above).

## 0.2.13

- Improved: update checks and downloads run asynchronously without a 120-second timeout cap and validate HTTP status before installing.
- Fixed: installer spawn/exit handling is safer across platforms, Linux `.AppImage` files receive `+x` permissions, and Windows falls back by architecture or to `.msi` installers.
- Fixed: downloaded installer temp files are cleaned up, and update-check timestamps only advance on successful checks so failed checks retry reliably.

## 0.2.12

- New: a short product tour runs the first time Vespera opens and then never returns. It shows the search engine in use, shields, memory saver and the main shortcuts, and Settings has a Product tour button to replay it.
- Changed: the hosted preview's default-browser row now offers the desktop build instead of a disabled button. A website cannot register itself as the default browser, so the preview says so and links to the installers the desktop app can use.
- Fixed: links inside Vespera stay inside Vespera. Release and documentation links open in a new Vespera tab instead of leaving the app, and mail or phone links explain that they need another app instead of failing silently.
- Improved: preview pages load faster. Stylesheets, scripts and images are cached in memory for a few minutes, so revisiting a page or moving between its pages no longer refetches every asset.
- Improved: the desktop maximize button now uses the squared maximize glyph and swaps to a restore icon while the window is maximized, matching the window behaviour people expect.
- Fixed: desktop builds compile without warnings, and macOS Intel builds reuse cached Rust dependencies instead of rebuilding them on every release.

## 0.2.11

- New: Settings has a calmer, clearer layout — a floating section index with an active marker, icon chips on each heading, roomier rows, and larger segmented controls and accent swatches.
- Refreshed: toggle switches are bigger and quieter, with a raised thumb, a soft accent glow when on, a clear hover ring and a press animation instead of the old flat pill.
- Changed: Startpage is the default search engine again. The hosted preview renders results itself, so its JavaScript challenge no longer blocks searching there.
- Improved: the tab group editor saves as you go. Type a name and press Enter, tap a colour, and the menu closes with your changes kept — the separate Save button is gone.
- Fixed: closing a tab group now saves the whole group as one step, so Ctrl+Shift+T restores its name, colour and every tab instead of bringing tabs back one at a time. A toast says how many tabs were closed.
- Fixed: the hosted preview's window control no longer jumped into fullscreen when maximized. A browser tab has no window to maximize, so that button is gone and F11 remains the one fullscreen shortcut, as in any browser.

## 0.2.10

- New: web search has its own results page. Search engines cannot run their scripts inside Vespera's sandboxed preview, which left address-bar searches on a blank page; Vespera now fetches the results itself and renders readable cards with working links and a "search in your browser" escape hatch.
- Fixed: searches started from the command palette took a different path from the address bar and could open a blank page. Both now share one route.
- Fixed: tab hover cards no longer paint above the tab strip or swallow clicks; they dismiss as soon as you click or right-click elsewhere.
- Changed: DuckDuckGo is the default search engine, Bing was added, and Startpage was removed because its challenge page cannot complete inside the preview. The command palette now shows the engine you actually use.
- Fixed: the title bar and tab strip are draggable again on Windows, and proxied requests send a desktop browser user agent so sites stop serving mobile layouts.
- Refreshed: startup copy and the hosted preview's wording are clearer about what the preview can and cannot do.

## 0.2.9

- Fixed: the app no longer crashes a few seconds after launch when the first proxied page loads. The HTML/CSS rewriter used JavaScript-style regex backreferences that the Rust regex engine cannot compile; the resulting panic terminated the browser on every launch.
- Fixed: preview rewriting again handles `integrity`, `srcset`, `style`, `url()` and `@import` attributes case-insensitively, matching the reference implementation.
- Fixed: `srcset` and inline `style` attributes are emitted with normal quoting instead of doubled quotes, so responsive images and inline styles survive the rewrite.
- Fixed: startup log timestamps no longer compute incorrect dates.

## 0.2.8

- Refined: removed the Vespera brand mark beside the horizontal tabs, giving the tab strip more room without changing the website favicons, app icon, or branding elsewhere.
- Smoother: tab switches and app-page navigation ease in with a subtle fade and lift; hover preview cards glide between tabs and captured screenshots fade in.
- Accessibility and performance: view motion uses short opacity/transform animations and is disabled for reduced-motion and lite-effects preferences. Preview capture behavior is unchanged.

## 0.2.7

- Fixed: search queries use safe URL encoding, preview queries are bounded, and malformed GitHub responses or rate limits stay inside the search page instead of escaping as failures.
- Fixed: tab hover previews remain visible while the pointer moves from a tab onto the card; cards can scroll and are clamped to the viewport.
- Fixed: Tauri iframe and internal tabs now use the existing native memory command. Hover details report approximate Vespera process memory, not per-tab memory.
- Refreshed: new Vespera title-bar branding, a more polished browser workspace and AI/research-focused home page with a public AI-projects shortcut. No AI provider or paid service is bundled.

## 0.2.6

- Added: in-page Find and Print from the hosted preview's sandboxed website frames.
- Improved: common browser keyboard shortcuts from focused website pages now return to Vespera's tabs and address bar instead of escaping to the host page.
- Added: temporary private preview sessions that neither load nor write Vespera profile data, restore tabs, or sync; the UI explains that this does not replace the host browser's private mode.
- Fixed: preview startup enables the system certificate store on Node versions that support it without breaking the documented Node 20 minimum.
- Updated: hosted-preview documentation now describes its proxy, host allowlist and browser-engine limitations accurately.
- Improved: the hosted preview shows working built-in tools instead of unavailable Chrome-extension controls; the desktop extension runtime remains available.
- Fixed: Shields switches refresh open website frames, and Reader View opens using the most recent website tab in hosted runtimes.
- Fixed: native account and sync routes now run in the Rust server, and shared browser assets resolve correctly.


## 0.2.5

- Fixed: pages and the browser itself no longer freeze or stay blank while a slow site loads. The local server handled one request at a time, and it also served the browser's own interface; it now handles requests in parallel.
- Faster: pages and searches load compressed (gzip/brotli) and connect with shorter timeouts.
- New: extensions run in the desktop app. Install a .zip/.crx, an unpacked folder, a Chrome Web Store link or a direct package link. Vespera runs an extension's page scripts and styles with a basic `chrome.*` interface (storage, runtime, i18n). Background pages, toolbar popups and request blocking are not supported yet, and Vespera tells you when an extension only uses those.
- Fixed: turned-off extensions stay in the list so you can turn them back on.
- Fixed: Vespera works as the default browser. Links opened from other apps open in a new tab of the running window, or on startup if Vespera was closed. macOS now lists Vespera as a browser choice, and Windows and Linux registration is cleaner.

## 0.2.4

- Fixed: the live web preview no longer opens to a blank panel; imported `.jsx` modules are served with a browser-valid JavaScript MIME type.
- Improved: GitHub CI and release builds use Ubuntu 24.04, with cached apt package archives to speed repeat Linux dependency installs.
- Updated: GitHub Actions artifact and cache tooling uses current major versions; project tests and builds run with Node 22.

## 0.2.3

- Improved: browser preview snapshots are captured on demand with safer validation and redaction.
- Improved: desktop downloads honor the selected folder and save-dialog preferences, with clearer error handling.
- Improved: native-shell extension messaging, welcome/settings guidance, and migrated settings states.
- Added: installer artwork and custom NSIS install/uninstall behavior.
- Added: a standalone Vespera landing page and app-preview flow.

## 0.2.2

- New: a profile button in the toolbar with a menu for your account, sync, a private window and account settings. Turn it off in Settings.
- New: a "What's new" slideshow after an update, and a "See what's new" button on the Updates page.
- Faster: only the tab you left open loads at startup, and Memory saver puts tabs you haven't used for a while to sleep (they wake when you click them). Settings has the switch and the timing.
- Lighter: blur and background animation turn off automatically on slower computers, with a "Reduce visual effects" setting to control it.
- Fixed: "Check for updates" now recognizes installer files named by the Tauri bundler (for example `Vespera_0.2.2_x64-setup.exe`), so the latest GitHub release downloads and starts correctly.
- Improved: the Extensions page says plainly that Chrome extensions can't run in this version, hides the install buttons that can't work, and keeps the built-in tools front and center.
- Improved: installer metadata (publisher, description, copyright) is filled in.

## 0.2.1

### Windows and release fixes
- Fixed the Windows/MSVC release build by removing the unsupported release-profile strip step and correcting Windows-only Rust code.
- Registered Windows HTTP/HTTPS protocol capabilities through the supported registry APIs; Windows Settings remains responsible for the protected default-browser choice.
- Made cross-platform installer collection tolerant of filename case, and made release publishing safe to retry.
- Added Windows Rust compilation to CI so platform-specific errors are caught before packaging.

## 0.2.0

### Rebuilt on Tauri v2
- **The browser is now a Tauri v2 app.** All Electron code is gone: the native shell, the Chromium binary and the Electron packaging are replaced by a small Rust core (src-tauri) driving the webview. Smaller installers, faster startup, lower memory.
- **macOS works.** The Tauri webview engine (WebKit) runs the browser on every desktop platform without the Electron installer issues.
- **Ad blocking and tabs, reworked for the new engine.** The privacy proxy (tracker/ad/annoyance filtering, cosmetic hiding, private-network guarding) is ported to Rust and runs in-process. Tabs render pages in sandboxed iframes through the guarded `/proxy` endpoint, so every tab keeps its shield protections.
- **The renderer is unchanged.** The whole UI — tabs, hover cards, Extensions, Settings, Updates, downloads — runs on the same code, bridged to the new shell through a Tauri bridge that mirrors the old desktop API.
- **Updates keep working.** The GitHub Releases updater is ported to Rust: check from the Updates page or at startup, then the installer launches and the app steps aside so the new build installs.
- **Extensions UI preserved.** Built-in features and the extension catalog still live in the Extensions page; Chrome extension runtime is not available inside a Tauri webview, so installing external extensions reports that clearly instead of silently failing.
- **Tests:** 70/70 (unit + renderer smoke, now covering the guest bridge and zip tooling).

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.2.0

## 0.1.10

### Post-release fixes
- **Hover previews are responsive again** — the hover reveal is faster with a shorter crossfade, and previews are captured on demand with a retry, so they appear automatically and reliably on every tab.
- **Extensions without a popup no longer do nothing** — the toolbar action falls back from the popup to the extension's options page, then to its details popover, so every extension opens something useful.
- **Capabilities per permissions** — each extension card now shows a line describing what its permissions and site access actually allow it to do, with a full **Capabilities** section in the details view.
- **Tighter UI** — the hover card, page previews and extension cards are compacted so the Extensions tab and previews read better.
- **Updates install automatically** — the browser checks for new releases at startup (menu badge included), and the Windows installer path quits the app after launch so the installer can replace the files.

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.10

## 0.1.9

### Extensions, in full control
- The Extensions page is remade with clearer cards: turn extensions on or off, pin them to the toolbar, open their popup and remove them, all from one place.
- Every installed extension now shows exactly what it can reach — **On all sites**, **On this site** or **No site access** — with a Details view listing its permissions and host access, like the site information Chrome shows.
- New **Access on this site** panel: see which extensions can see and change information on the website in your active tab, split into those with full access and those that don’t need any.
- The toolbar Extensions menu gains per-extension On/Off switches, pin buttons and a details popover.

### Inspect any page
- Right-click any page or any tab and choose **Inspect** to open the page inspector for that site — on every tab, not just the active one.

### Tab previews for every tab
- Hover cards show a page preview for all tabs: each tab’s snapshot is captured while it is the visible tab and reused whenever you hover it.
- Moving the mouse between tabs now crossfades the card and slides it smoothly to the new tab instead of flickering away.

### Updates from the browser
- New **Check for updates** button on the Updates page, in Settings and in the browser menu. It compares your build with the latest GitHub release and downloads and installs the new version for your platform.

### Settings & menu
- Tab behavior toggles moved out of the browser menu into the **Tabs & groups** section, where they belong.
- Settings gains an **Updates** section and a fuller Extensions section (developer mode, pinned count).

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.9

## 0.1.8

### Groups that move and stay put
- Group headers are better aligned and show a clear drag grip, group color and tab count in both horizontal and vertical layouts.
- Drag a whole group before or after another group or tab. Long strips auto-scroll while dragging, and the resulting group order is saved with the session.
- Group actions now open by right-clicking the group (or pressing Shift+F10 when its control is focused); the separate ellipsis button is removed.
- Saving group name and color writes them to the local session immediately. Session restore continues to preserve group membership, order, color and collapsed state; the Tabs & groups setting can hide or restore groups without deleting them.
- Group names appear in the shared group header only; the repeated per-tab group-name tags are gone.

### Settings and browser chrome
- Replaced the floating Settings drawer with the full internal Settings page, with clearer hierarchy and spacing, a compact section navigator, and a horizontally scrollable section bar on narrow windows. The page participates in normal tab history; the browser menu and Ctrl+comma open it.
- Removed only the Settings shortcut from the left navigation. Site privacy settings remain available from site information.
- Kept tab audio behavior focused: the mute toggle appears only on tabs playing audio or already muted, with the existing indicator/hide preferences unchanged.
- Added a separate **Your wallpapers** library for custom backgrounds. Add several images at once, switch between them, remove individual images, or tune the selected image; existing single-image wallpapers remain available.

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.8

## 0.1.7

### Tabs, organized your way
- Added a dedicated **Tabs & groups** settings section for tab layout, where new tabs open, strip scrolling or compression, close buttons, middle-click behavior, group visibility, audio controls, hover details, memory estimates, and inactive-tab styling.
- New tabs can open beside the current tab or at the end. The strip can compress tabs instead of scrolling, and close buttons can be hidden.
- Groups can be renamed, recolored and collapsed; hiding group headers keeps existing membership. Session restore preserves tab order, active tab, group state, pinned tabs and mute state.
- Added per-tab mute controls and configurable hover cards, with page previews and memory estimates where the desktop runtime supports them.

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.7

## 0.1.6

### Settings is a panel now
- Settings opens as a floating drawer over whatever you are doing instead of navigating away to a page. `Ctrl+,` toggles it, `Escape` closes it, and the section pills (Appearance, Search & home, Privacy, Extensions, Downloads, Account, About) jump between sections as you scroll.
- Every switch, segmented control and accent dot gives feedback when you change it: the row pulses, the dot pops, the segment settles.

### Wallpapers fixed
- Fixed: clicking a wallpaper tile could throw `Cannot read properties of undefined (reading 'name')` and write a corrupt `{type:'builtin', id:'custom'}` value that silently fell back to the Twilight image.
- The **Custom** tile now stays in the grid once you have uploaded an image, so switching back to your own picture is one click and never requires re-uploading.
- "Edit wallpaper" is enabled whenever a custom image exists, not only while it is selected.

### Tabs and groups
- Drag a tab onto the **middle** of another tab to group it (Chrome behaviour); the leading and trailing thirds of a tab reorder instead. Holding `Alt` makes the whole row a group target.
- The drop target is highlighted while dragging, and grouped tabs are tinted with their group colour.
- Pinned tabs are 62px wide and show a **⋮** that opens the full tab menu (pin, unpin, group, rename, close) — a pinned tab has no room for a title or close button.
- Fixed: a plain drag only reorders; grouping no longer needs `Alt` to be detected.

### Layout
- New: hide the icon rail so the home screen and pages get the full width, with a tab on the left edge to bring it back. The browser menu has a matching "Hide sidebar" toggle.
- Home screen tightened up: less empty space, a staggered entrance for the shortcut cards, full-width layout once the sidebar is hidden.
- Extensions page reorganised into **General**, **Built-in**, **Installed** and **Catalog**, with buttons that open the Chrome Web Store, GitHub and each extension's download page in a new tab.

### Fixes
- Google sign-in works again: client hints are rewritten for every request and the webview identity is patched (`--user-agent-metadata` does not work in this Electron build).
- Video fullscreen on YouTube and other sites (the `F` key and the player's fullscreen button) was blocked by the permission handler. Fullscreen and page "Copy" buttons work now, and leaving video fullscreen no longer drops you out of F11 fullscreen.
- Camera, microphone, location and notification permissions are matched per site, ask once per site, and can be remembered ("Remember my choice for this site"), with a Settings row to reset them.
- Right-clicking empty tab-strip space no longer errors; it offers New tab, Reopen closed tab, and the tab layout / bookmarks bar toggles.
- Tab right-click menu at the cursor: New tab to the right, Reload, Duplicate, Pin, Copy address, add to a new or existing group, Reopen closed tab, Close, Close other tabs, Close tabs to the right (pinned tabs are kept).
- Closed tabs reopen in their old position and group; duplicating a tab keeps its group; closing tabs to the right keeps pinned tabs.
- Keyboard focus moves to the page after you pick a tab or navigate. `Ctrl+1–9`, `Ctrl+PageUp/PageDown`, `Ctrl+H`, `Ctrl+Shift+B` and `F6` / `Alt+D` work while a page has focus.

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.6

## 0.1.5

- Browser UX and interaction fixes across the tab strip, toolbar and page chrome.

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.5

## 0.1.4

- Extension manager and toolbar improvements: installed-extension menu, safer unpacked loading, clearer store compatibility notes.

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.4

## 0.1.3

- Smooth keyed tab animations for opening, closing, switching and reordering; softer rounded close controls.
- Rebuilt Privacy Hub with compact controls, live counters, per-site exceptions and accurate privacy copy.
- Compact personal account page with tested email/password registration, sign-in, profile updates, sync and session revocation.
- Added in-app release notes and Chromium UI checks to the multi-platform release workflow.
- Includes the live-preview browser repairs: usable chrome, Home clock, wallpapers/themes, right-click menus, animated search, downloads, built-in extensions and PWA shell.

Release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.3

## 0.1.2

Published desktop release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.2

## 0.1.1

Published desktop release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.1

## 0.1.0

Published desktop release: https://github.com/Makerxm800/Vespera/releases/tag/v0.1.0
