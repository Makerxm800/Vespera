# Vespera feature inventory — do not lose these

Baseline: **v1.4.0** (2026-12-31), the first fully working Tauri release and
the start of the current release line. Owner rule (2026-12-31): releases
start from scratch — **keep only v1.4.0 and newer** on the Releases page;
older releases are removed when publishing, never kept as clutter.

Every update must keep everything below working. If a platform/engine limit
makes something impossible, say so in the UI and in the release notes —
never fake it, never silently drop it. Check this list before each release.

## System / engine

- Tauri v2 shell, system browser view per tab (no bundled Chromium/CEF).
  User-facing wording: "browser view", not "webview".
- Persistent profile: site sign-ins/cookies/local storage survive restarts.
  Private windows are ephemeral, extensions off, nothing saved.
- Clean user agent (no Electron/Vespera token) so Google/Microsoft/Apple/
  GitHub sign-in works; auth hosts are never Shields-broken.
- Single instance, default-browser registration, launch-URL handling.
- Windows x64 **and** x86 setup + portable; macOS arm64 + x64 dmg;
  Linux AppImage + deb. Classic NSIS wizard, embedded WebView2 bootstrapper.
- Silent updates: check GitHub latest → download correct asset with
  progress → size-verify → Windows silent install + relaunch, Linux
  AppImage self-replace, macOS opens the dmg honestly, deb via installer.
- Local server on 127.0.0.1 only: `/api/*` (accounts/sync/reader/filters)
  and extension pages. The UI is embedded once as Tauri frontend assets.
- Web preview (`npm run preview`): same UI, sandboxed proxy iframe tabs,
  honest limits (no sign-in cookies/complex sites), Open original link.
- Logs on disk + `vespera://logs`; startup failures show the log path.
- Zero telemetry. MIT. No @mentions in release notes.

## Tabs & windows

- Horizontal and vertical tabs, collapsible sidebar/rail, tab search,
  tab groups (colors, rename, collapse, saved groups), pinned tabs,
  muted tabs, sleeping tabs (memory saver), session restore, startup pages.
- Reopen closed tab/group (Ctrl+Shift+T), recently closed list, Ctrl+1–9,
  Ctrl+Tab / Ctrl+PageUp/Down, move tab, duplicate, close others/right,
  bookmark all tabs, name window, split view, picture-in-picture.
- Tab hover preview card, favicons (real site icon, letter fallback),
  loading spinner, title updates, per-tab zoom + zoom pill.
- New window / new private window, fullscreen (F11 + HTML5 video
  fullscreen fills the screen and restores), instant window controls,
  clean X (red hover, fade only), titlebar drag, double-click maximize.
- Ctrl/middle-click links open background tabs; context menus everywhere
  (page, link, image, selection, tab, titlebar, address bar suggestions).
- Drag a link/text onto the window/tab strip; Paste and go (Ctrl+Shift+V).

## Address bar & search

- Omnibox: URL vs search detection, suggestions (history/bookmarks/
  internal pages), search-engine pill on home only, engine choice +
  custom engines, tracking-parameter cleaning, HTTPS-only upgrade.
- Internal pages: `vespera://newtab|settings|privacy|history|downloads|
  bookmarks|reading-list|extensions|account|community|welcome|updates|
  about|private|logs|reader`. Chrome-style spellings (`chrome://settings`,
  `about:version`, `vespera://version`, …) land on the matching page.
- Site-info/lock panel (internal pages say "Vespera page — secure, local"),
  Shields button with live blocked count, bookmark star, downloads button
  with progress badge, extensions button, profile, settings gear, menu.

## Shields / privacy

- Ad/tracker/annoyance blocking (cosmetic + page-level request guard),
  standard/aggressive modes, per-site on/off + allowlist (reloads only
  that tab), live counters + blocked domains, custom filters.
- Cookie/fingerprinting controls, GPC + DNT, strict referrer policy,
  clear browsing data with time ranges, Privacy Hub with real statistics.
- Honest limit: page-level blocking — no network interception and no
  Brave/Chrome parity claim.

## Extensions

- Chrome Web Store pages say exactly **Add to Vespera**; one click installs
  directly/hidden after a confirm dialog (no download entry, no
  "download to Vespera" step). Also install from .zip/.crx/unpacked folder.
- Content scripts/styles actually inject into real tabs (match-pattern
  checked, pushed into open tabs on install/enable; none in private).
- Popup/options/background pages run with a `chrome.*` bridge: tabs,
  storage (persistent per extension), action badge, notifications,
  scripting, context menus, runtime messaging.
- Manager: permission review, enable/disable/remove, pin to toolbar,
  per-site access, details panel. Unsupported APIs (`webRequest`/
  `declarativeNetRequest` blocking, nativeMessaging, debugger, proxy,
  management, privacy) are flagged on the card, not faked.
- Built-in tools: force dark pages, focus mode, translate, screenshot,
  reader, split/PiP — kept even where they overlap extension features.

## Downloads

- Top-right downloads popover (opens when a download starts): progress
  bar, %, size, speed, time left, Open, Show in folder, pause/resume,
  cancel, retry, remove from list, Clear list, Show all downloads.
- Toolbar badge: active count while downloading, ✓ when finished unseen.
- Real pause/resume (Range request, partial file kept), cancel deletes
  the partial, retry resumes, duplicate filenames get `name (1).ext`,
  server filename (Content-Disposition) respected, ask-where-to-save or
  chosen folder, large files are not killed by a total timeout.
- Page download links and native download requests go through the same
  manager. Private downloads are never written to disk records.
- `vespera://downloads` page: search, same actions, open folder.
- Honest limit: manager downloads do not carry site cookies, so a file
  behind a sign-in may need the site's own save flow.

## Everyday browser tools

- History (search, day groups, delete range), bookmarks (bar, import/
  export HTML+JSON, edit, undo delete), reading list, downloads (above).
- Find in page, Reader View, print, save page (Ctrl+S), view source
  (Ctrl+U), copy link, translate page, page screenshot, command palette
  (Ctrl+K), keyboard shortcuts matching Chrome where feasible
  (Ctrl+T/W/J/H/D/F/P/L/K/N, Ctrl+Shift+T/N/B/D/Delete, F5/F6/F11/F12,
  Alt+←/→/Home, Esc stops loading).
- Password manager: encrypted on device, save/update/never prompts,
  autofill, search/edit/reveal/copy, CSV import, never in private.
- Accounts + sync (local-first, scrypt + HMAC), community voting board,
  backup export/restore (validated merge, secrets never included).
- Settings: circular gear popup + full page, search, Dark/Light/System,
  accents + custom color, wallpapers (built-in + upload, zoom/position/
  blur/dim), tab layout, search engines, downloads, privacy, passwords,
  system/task manager, About & updates. Appearance changes apply live.
- Home/new tab: hero, clock, shortcuts, wallpaper, customize.
  Welcome page, product tour, What's new slideshow after updates.
- Toasts (deduped, capped, action buttons), popovers that shrink the
  guest instead of blanking the page, dialogs with clear X buttons.

## Release checklist (every version)

1. Everything above still works; new features added to this file.
2. Full tests + `cargo check` green; UI checks pass; screenshots retaken
   from the real UI (home, downloads, internal pages) and inspected.
3. Version agrees everywhere (package, lockfile, Cargo, tauri.conf,
   in-app, README, docs site, CHANGELOG dated entry).
4. Release matrix checked before publishing (all platforms/arches,
   sizes sane, no warning annotations, clean notes, no @mentions).
5. Releases page keeps only v1.4.0 and newer.
6. Green CI is not "working": the owner's PC test is decisive for
   native guest, extensions, Shields, downloads and silent install.
