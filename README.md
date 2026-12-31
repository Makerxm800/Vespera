# Vespera Browser 🚀

![Vespera home](docs/screenshots/home.png)

![Shields down: ads and cookie banner on the page](docs/screenshots/shields-before.png)

![Shields up: ads blocked, article clean](docs/screenshots/shields-after.png)

More: [hero](docs/screenshots/hero.png) · [a real site](docs/screenshots/site.png) · [ad-heavy site](docs/screenshots/ad-site.png) · [ad-heavy site Shields](docs/screenshots/ad-site-shields.png) · [settings](docs/screenshots/settings.png) · [extensions](docs/screenshots/extensions.png) · [Shields](docs/screenshots/shields.png) · [privacy hub](docs/screenshots/privacy.png) · [tabs](docs/screenshots/tabs.png) · [showcase video](docs/images/vespera-showcase.mp4)

> **A community-first privacy browser built for speed and a calm interface.**
> Tauri v2 (native webview — no Electron) · Twilight UI · zero telemetry · local-first accounts + sync · community-voted roadmap.

Im very sorry, i don't like using AI on my serious projects — i built Vespera by hand to see where the whole vibe-code experiment is actually going. It turned into a browser i use every day, so here it is. :P
IM SO OFF AI DID OK FOR ME BUT I DONT LIKE THIS THAT A TIME IT BROKE ALREADY SO I WAIT TO USE ISUAL STUDIO AI I HATE THIS ARENA ETC AI BROKES MY UPDATE FREAK

**v1.4.0** — Vespera is on **Tauri**: smaller download, faster startup, less memory, and the real native icon, instead of bundling a whole Chromium like the 1.0.0 Electron build. Sign-ins stay saved, there's a built-in password manager, and extensions run as an honest subset (not full Chrome — see below). Visit the [GitHub Releases page](https://github.com/Makerxm800/Vespera/releases) for desktop installers.

---

Update history lives in [CHANGELOG.md](CHANGELOG.md) and in-app at **`vespera://updates`**.

---

## ✨ Why Vespera

* **🔒 Privacy by default** — no telemetry, no data harvesting, no usage profiles. Your browsing belongs to you.
* **⚡ Fast and light** — no background tracking pipelines; your CPU goes to the page you are reading.
* **🎨 Built the way you want** — dark/light/system themes, four accent colors (or your own), wallpapers with zoom/position/blur tuning, horizontal or vertical tabs, collapsible sidebar.
* **🌐 Open source** — inspect it, verify it, contribute to it.

### How it compares

| | Vespera | Chrome / mainstream |
|---|---|---|
| Telemetry | **Zero, permanently (no switch to turn on)** | Constant usage & crash reporting |
| Trackers & ads | **Blocked out of the box** | Allowed (it's the business model) |
| Tracking links (`utm_*`, `fbclid`, `gclid`) | **Stripped automatically** | Kept and profiled |
| Vertical tabs, tab groups, command palette | **Built in** | Extensions or nothing |
| Feature roadmap | **Voted in-app by the community** | Decided in a boardroom |
| Sync accounts | **Your own server, scrypt-hashed passwords** | Corporate identity lock-in |
| Global Privacy Control + DNT | **Sent on every request** | Off by default |
| Per-site Shields | **One click, live counters** | Buried settings |

---

## 📥 Download & install — no commands needed

Grab the installer for your machine from the
**[Releases page](https://github.com/Makerxm800/Vespera/releases)** and
double-click it — exactly like any other browser:

| Platform | File to download | How to install |
|---|---|---|
| 🪟 Windows 10/11 (64-bit) | `Vespera_<v>_x64-setup.exe` | Double-click → install → open from Start Menu |
| 🪟 Windows portable (64-bit) | `Vespera_<v>_x64-portable.exe` | No install — just run it (needs the WebView2 runtime, already on most Windows 10/11 PCs; if it won't start, use the setup EXE) |
| 🪟 Windows (32-bit) | `Vespera_<v>_x86-setup.exe` | For older 32-bit Windows — double-click → install |
| 🪟 Windows portable (32-bit) | `Vespera_<v>_x86-portable.exe` | No install — just run it (needs the WebView2 runtime) |
| 🍎 macOS (Apple Silicon) | `Vespera_<v>_aarch64.dmg` | Open → drag Vespera to Applications |
| 🍎 macOS (Intel) | `Vespera_<v>_x64.dmg` | Open → drag Vespera to Applications |
| 🐧 Linux | `Vespera_<v>_amd64.AppImage` | Double-click (allow "execute" on first run) |
| 🐧 Debian/Ubuntu | `Vespera_<v>_amd64.deb` | Double-click the package |

<details>
<summary><b>First-run notes</b> (unsigned builds)</summary>

- **Windows SmartScreen** can show "Windows protected your PC" for an
  unsigned or unfamiliar publisher. This is not caused by the app's
  packaging; removing files will not remove the warning. A trusted
  Authenticode signature and publisher reputation are needed to reduce it.
  Only install builds downloaded from the official Releases page. If Windows
  reports a specific malware/threat name instead, do not run the installer.
- **macOS Gatekeeper** may say the app is from an unidentified developer →
  **right-click the app → Open → Open**. (Signing + notarization is planned —
  see [RELEASING.md](RELEASING.md).)
</details>

The Windows installer is a **classic step-by-step wizard**: Welcome →
choose folder → Install → **Finish with a "Run Vespera" checkbox** — tick it
and the browser launches right away.

### Everyday shortcuts

| Action | Shortcut |
|---|---|
| Settings page | `Ctrl+,` |
| Command palette | `Ctrl+K` |
| New tab / close tab / reopen closed | `Ctrl+T` / `Ctrl+W` / `Ctrl+Shift+T` |
| Switch to tab 1–9 | `Ctrl+1` … `Ctrl+9` |
| Move the current tab | `Ctrl+Shift+PageUp` / `PageDown`, or `Shift+←/→` |
| Find in page | `Ctrl+F` |
| Bookmarks bar / History | `Ctrl+Shift+B` / `Ctrl+H` |
| Hide the sidebar | browser menu → **Hide sidebar** |
| Toggle the Shields panel | click the shield in the toolbar |

### 🩺 If something goes wrong — read the logs

Vespera keeps a full log of everything it does (startup steps, service
status, errors with stack traces):

- **Inside the app:** menu (⋮) → **View logs**, or type `vespera://logs`
  in the address bar.
- **On disk:** `%APPDATA%\vespera-browser\logs\vespera.log` on Windows,
  `~/Library/Application Support/vespera-browser/logs/vespera.log` on macOS,
  `~/.config/vespera-browser/logs/vespera.log` on Linux.
- If the app can't start at all, it shows a dialog that includes the exact
  log path — attach that file when reporting a problem.

### 🗑️ Uninstalling — leaves nothing behind

- **Windows:** Settings → Apps → Installed apps → **Vespera → Uninstall**
  (or Start Menu → Vespera → Uninstall). The uninstaller removes the program,
  its Start Menu/Desktop shortcuts, **all registry entries**, and — since
  v0.1.1 — all local Vespera data too (accounts, history, settings).
- **macOS:** drag Vespera from Applications to the Trash.
- **Linux:** delete the `.AppImage` file, or `sudo apt remove vespera` for the `.deb`.

---

## 🛠️ Build from source (for developers)

```bash
# 1. Install (Node dependencies for the UI and the Tauri CLI)
npm install

# 2. Run the desktop browser (needs the Rust toolchain)
npm start            # = tauri dev

# …or run the web preview of the same UI (browser-in-browser demo)
npm run preview     # then open http://localhost:4600

# Run the unit/service test suite
npm test

# Run real Chromium UI checks (after npx playwright install chromium)
npm run test:ui

# Build installers for your current platform (Tauri bundles in src-tauri/target)
npm run dist
```

**Requirements:** Node.js 20.19+ (GitHub checks use Node 22), npm, and the Rust toolchain (`rustup`).
On Linux you also need the webview development packages (see the release
workflow: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`,
`librsvg2-dev`, `libjavascriptcoregtk-4.1-dev`). **Current release source: v1.4.0**
— see [RELEASING.md](RELEASING.md) for the tagged and manual publishing paths.

### Live web preview / installable app

`npm run preview` serves the Vespera UI at `http://localhost:4600`. The hosted web view includes the browser chrome and core app features: tabs, back/forward, bookmarks, history, downloads, Reader View, in-page Find, printing, built-in privacy tools, settings and customization. Its website pages run in a sandboxed compatibility proxy, **not** a full Chromium tab. Pages that require sign-in, cookies, persistent site storage, complex JavaScript, streaming media, POST forms or third-party extensions may not work; unsupported destinations show an **Open original** link to visit them in your regular browser. When the host sets `VESPERA_PROXY_ALLOWED_HOSTS`, web search switches to public GitHub repositories and browsing is limited to those allowed hosts.

The preview includes a manifest and app-shell cache, so supported browsers can offer **Install Vespera as an app** from the Vespera menu. A temporary private preview session does not restore Vespera tabs, load or save its profile data, or sync; it is not a substitute for your browser's own private mode. Open **What's new** (`vespera://updates`) for build notes and the published Releases link. On Node releases that support `--use-system-ca`, the preview launcher opts into the system certificate store automatically.

---

## 🗺️ Roadmap — shipped in this build

- [x] **Core privacy engine** — EasyList-subset filter engine with precompiled regexes and domain-bucketed matching (50k matches in milliseconds), tracking-parameter stripping, HTTPS upgrades, strict referrer policy, GPC/DNT headers.
- [x] **Twilight design system** — dark/light themes, four accent colors, glass panels, animated starfield, horizontal **or** vertical tabs, collapsible sidebar, unified omnibox with smart suggestions, command palette (`Ctrl+K`), full keyboard control.
- [x] **Built-in tracker and ad blocking** — bundled tracker/ad/annoyance blocklists enforced at the network layer, live per-site shield counters, one-click site allowlist, Privacy Hub with real statistics.
- [x] **Community feature voting** — in-app board: post ideas, upvote/downvote, comment, track statuses (open → planned → in-progress → shipped).
- [x] **Tab groups with colors** — drag-to-group, group rename, tinted tabs, context-menu join/leave.
- [x] **Extensions and built-in tools** — Chrome Web Store pages say **Add to Vespera** and install directly (hidden, no download entry). Page scripts/styles run in real tabs; popup, options and background pages run with a `chrome.*` bridge (tabs, storage, badge, notifications, scripting). Permission review, enable/disable/remove, pinning and site access are in the manager. Request-blocking (`webRequest`/`declarativeNetRequest`), native messaging and debugger APIs are not supported by Tauri's browser view and are flagged on the card. The hosted preview focuses on built-in tools (no extension runtime).
- [x] **Silent updates** — download with progress, size-verified, silent install + relaunch on Windows, AppImage self-replace on Linux; macOS opens the disk image honestly.

### What's next (vote on these in `vespera://community`!)

- [ ] End-to-end encrypted sync (passphrase-derived keys)
- [ ] Split view (two pages, one tab)
- [ ] Per-group tab suspension to save memory

---

## 🏗️ Architecture (for the curious)

```
Vespera/
├── src-tauri/          The Tauri v2 shell (Rust)
│   ├── src/
│   │   ├── main.rs / lib.rs       App setup, IPC commands, window creation
│   │   ├── server.rs               Local UI + /proxy + /api server (127.0.0.1)
│   │   ├── proxy.rs                Preview proxy: fetch, rewrite, block, guest bridge
│   │   ├── filters.rs              EasyList-subset filter engine (ported from JS)
│   │   ├── update.rs               GitHub Releases updater
│   │   ├── downloads.rs            Background download manager
│   │   ├── extensions.rs           Local extension registry
│   │   ├── permissions.rs          Site permission policy
│   │   ├── prefs.rs / logs.rs / window.rs / default_browser.rs
│   ├── assets/         Generated blocklists + extension catalog
│   └── icons/          Generated app icons
├── src/
│   ├── shared/         Privacy + tab logic shared by every layer
│   │   ├── filter-engine.js    EasyList-subset matcher (optimized core)
│   │   ├── blocklists.js       Bundled tracker/ad/annoyance lists
│   │   ├── guest-bridge.js     Bridge script injected into proxied pages
│   │   ├── permissions.js      Site permission policy (pure functions)
│   │   ├── extensions.mjs      Built-in extensions + store catalog
│   │   ├── tab-order.mjs       Pure drag-and-drop ordering (unit tested)
│   │   └── privacy-utils.mjs   Link cleaning, search engines, omnibox logic
│   └── renderer/       The Vespera chrome UI (vanilla ESM, zero frameworks)
│       ├── styles/     Twilight design system (tokens, chrome, pages)
│       └── js/         Tabs, omnibox, shields, palette, state, tauri-bridge, Settings + all pages
├── server/             Local service for the web preview (zero dependencies)
│   ├── routes/         Accounts, sync, community voting API
│   └── lib/            Preview proxy (fetch/rewrite/Shields block)
├── scripts/            Icon generator, UI checks, friendly postinstall
├── .github/workflows/release.yml   Automated multi-OS Tauri build & release
└── test/               Unit/service tests: engine semantics, auth, store, tab ordering
```

* **Accounts** — scrypt-hashed passwords, HMAC-signed stateless tokens, rate limiting. Nothing leaves your machine.
* **Sync** — per-user collections (settings, bookmarks, history) with last-write-wins merging; works against any Vespera service URL.
* **A small native core.** The browser UI is plain ESM with zero frameworks; the only runtime dependency is the Tauri webview on each platform.

---

## 🤝 Get Involved

Vespera is shaped by its users. Whether you want to write code, submit bug reports, or pitch new features, your voice matters here — literally: launch the browser, open **`vespera://community`**, and vote.

Drop a star ⭐ to support the project, open an issue, and let's build a better internet together!

---

*MIT licensed. Zero telemetry — that's not a setting, it's a pledge.* ✨
