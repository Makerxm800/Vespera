/** Release notes for the running build, plus a working check-for-updates button. */
import { icon } from '../icons.js';
import { escapeHtml } from '../toasts.js';
import { showWhatsNew, compareVersions } from '../whats-new.js';

const RELEASES = 'https://github.com/Makerxm800/Vespera/releases';
const NOTES = [
  ['Overlays, previews, private windows', 'Panels inset the page deterministically (right/left/bottom, capped top) and restore it exactly on close; the settings popup opens centred over pages on first open; tab hover shows a real captured thumbnail with a clean favicon + title fallback; toggles no longer glitch; window buttons are full-height with a solid red close hover; private windows open reliably instead of blank white.'],
  ['Downloads popover', 'Downloads open top-right like Chrome: progress, %, speed, time left, Open, Show in folder, pause/resume, cancel, retry and clear — with a toolbar badge. Pause really pauses, resume continues the partial file, and big files are no longer cut off by a timeout.'],
  ['Lighter, tidier', 'The UI was embedded twice in the app; now it ships once, and preview-only code no longer rides along in the desktop build. New About page (vespera://about), chrome:// and about: addresses map to real Vespera pages, and menu labels say what they do.'],
  ['Missing shortcuts restored', 'Ctrl+J downloads, Ctrl+S save page, Ctrl+U view source, Ctrl+N new window, Ctrl+Shift+D bookmark all tabs, Ctrl+Shift+Delete clear data, F12 inspect, Esc stops loading.'],
  ['Downloads popover', 'Downloads open top-right like Chrome: progress, %, speed, time left, Open, Show in folder, pause/resume, cancel, retry and clear — with a toolbar badge. Pause really pauses, resume continues the partial file, and big files are no longer cut off by a timeout.'],
  ['Lighter, tidier', 'The UI was embedded twice in the app; now it ships once, and preview-only code no longer rides along in the desktop build. New About page (vespera://about), chrome:// and about: addresses map to real Vespera pages, and menu labels say what they do.'],
  ['Missing shortcuts restored', 'Ctrl+J downloads, Ctrl+S save page, Ctrl+U view source, Ctrl+N new window, Ctrl+Shift+D bookmark all tabs, Ctrl+Shift+Delete clear data, F12 inspect, Esc stops loading.'],
  ['Extensions actually run', 'Content scripts inject into real tabs, popup/options/background pages open with a working chrome.* bridge (tabs, storage, badge, notifications, scripting), and “Add to Vespera” installs from the Chrome Web Store. Request-blocking APIs Tauri cannot provide are flagged on the card, not faked.'],
  ['Silent updates', 'Check → download with progress → size-verified against the release → silent install and relaunch on Windows (AppImage self-replace on Linux; macOS opens the disk image, honestly).'],
  ['Backup restore + Twilight refresh', 'Restore a local backup (settings, bookmarks, history, reading list, saved groups) with validation, in a modernized dark/light Twilight UI.'],
  ['Tauri + native browser views', 'Vespera 1.1.0 drops Electron/Chromium for a Tauri shell and native browser views — real tabs, sign-ins and media, lighter install, same Twilight identity.'],
  ['Password manager', 'Encrypted saved sign-ins with save/update/never prompts, one-click autofill, search, edit, reveal/copy and CSV import in Settings → Passwords.'],
  ['Extensions, subset-honest', 'Install from the Web Store, .zip/.crx or an unpacked folder. Vespera supports a subset of Chrome extension APIs — not full Chrome compatibility — and says so where an API is missing.'],
  ['Shields and clear data', 'Per-site panel with counters and blocked domains, standard/aggressive modes, cookie/fingerprinting controls, custom filters, and clear-browsing-data time ranges.'],
  ['Everyday browser tools', 'Reading list, recently closed tabs, bookmark import/export, per-site zoom, custom search engines, startup pages and a settings gear in the toolbar.'],
];

function formatDate(value) {
  try { return new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return ''; }
}

export function renderUpdates(container, ctx) {
  const version = ctx.version?.() || '1.4.2';
  const desktop = Boolean(window.vespera?.app?.checkUpdate);
  container.innerHTML = `
    <div class="page page-narrow updates-page">
      <header class="account-header"><span class="account-mark">${icon('update')}</span><div><span class="eyebrow">RELEASE NOTES</span><h1 class="page-title">What’s new in Vespera</h1></div></header>
      <p class="page-sub">You’re running build ${escapeHtml(version)}. These notes describe this build. Published desktop installers are available on GitHub Releases.</p>
      <section class="card account-card update-card">
        <div class="account-card-head"><h2>Vespera ${escapeHtml(version)}</h2><span class="chip chip-accent" id="update-status">${desktop ? 'Checking…' : 'Desktop app'}</span></div>
        <div class="update-actions">
          <button class="btn btn-primary" id="update-check" ${!desktop ? 'disabled title="Updates are installed by the desktop app"' : ''}>${icon('update')} Check for updates</button>
          <button class="btn hidden" id="update-install">${icon('download')} Download &amp; install</button>
          <button class="btn btn-ghost" id="update-whatsnew">${icon('sparkle')} See what’s new</button>
          <a class="btn btn-ghost" href="${RELEASES}" target="_blank" rel="noopener noreferrer">${icon('external')} Open Releases</a>
        </div>
        <div id="update-detail" class="update-detail"></div>
        <div id="update-progress" class="backup-progress hidden" role="status" aria-live="polite"><div class="small" id="update-progress-label"></div><progress id="update-progress-bar" max="100" value="0" aria-label="Update download progress"></progress></div>
        ${!desktop ? '<p class="small faint">Updates are installed by the desktop app. Open the releases page to download the latest Vespera for your system.</p>' : ''}
      </section>
      <section class="card account-card">
        <div class="account-card-head"><h2>Vespera ${escapeHtml(version)} notes</h2></div>
        <div class="release-notes">${NOTES.map(([title, body]) => `<div class="release-note">${icon('check')}<div><b>${title}</b><p>${body}</p></div></div>`).join('')}</div>
      </section>
      <section class="card account-card">
        <div class="account-card-head"><h2>Earlier releases</h2></div>
        <div class="release-links"><a class="btn btn-ghost" href="${RELEASES}/tag/v1.4.0" target="_blank" rel="noopener noreferrer">v1.4.0 ${icon('external')}</a></div>
      </section>
    </div>`;
  const status = container.querySelector('#update-status');
  const detail = container.querySelector('#update-detail');
  const checkButton = container.querySelector('#update-check');
  const installButton = container.querySelector('#update-install');
  let release = null;
  const setStatus = (text, cls = 'chip') => { status.textContent = text; status.className = `chip ${cls}`; };

  const runCheck = async () => {
    checkButton.disabled = true;
    setStatus('Checking…', 'chip');
    detail.innerHTML = '';
    try {
      const result = await window.vespera.app.checkUpdate();
      if (!result?.ok) {
        setStatus('Check failed', 'chip');
        detail.innerHTML = `<p class="small muted">${escapeHtml(result?.message || 'Could not reach the update service.')} Try again in a moment, or download the latest build from GitHub Releases.</p>`;
        return;
      }
      release = result;
      if (result.hasUpdate) {
        setStatus(`Update available · v${escapeHtml(result.latest)}`, 'chip-accent');
        detail.innerHTML = `<p class="small muted">Vespera ${escapeHtml(result.latest)} is available${result.publishedAt ? ` (released ${escapeHtml(formatDate(result.publishedAt))})` : ''}. You’re on ${escapeHtml(result.current)}. Downloading installs the new build over your current one.</p>${result.notes ? `<details class="update-notes"><summary>Read the release notes</summary><p class="small muted">${escapeHtml(result.notes.slice(0, 1200))}${result.notes.length > 1200 ? '…' : ''}</p></details>` : ''}`;
        installButton.classList.remove('hidden');
      } else {
        if (result.latest && compareVersions(result.current, result.latest) > 0) {
          setStatus(`Ahead of published · v${escapeHtml(result.current)}`, 'chip-ok');
          detail.innerHTML = `<p class="small muted">This build (${escapeHtml(result.current)}) is newer than the latest published release (v${escapeHtml(result.latest)}). Nothing to install.</p>`;
        } else {
          setStatus(`Up to date · v${escapeHtml(result.latest || result.current)}`, 'chip-ok');
          detail.innerHTML = `<p class="small muted">You’re running the latest Vespera build. New releases appear here automatically.</p>`;
        }
        installButton.classList.add('hidden');
      }
    } catch (err) {
      setStatus('Check failed', 'chip');
      detail.innerHTML = `<p class="small muted">${escapeHtml(err.message || 'Could not check for updates.')}</p>`;
    } finally {
      checkButton.disabled = false;
    }
  };

  container.querySelector('#update-whatsnew').onclick = () => showWhatsNew({ version });
  checkButton.onclick = runCheck;
  const progressBox = container.querySelector('#update-progress');
  const progressLabel = container.querySelector('#update-progress-label');
  const progressBar = container.querySelector('#update-progress-bar');
  const offProgress = window.vespera?.on?.('update:progress', (p) => {
    if (!progressBox) return;
    progressBox.classList.remove('hidden');
    const total = Number(p?.total) || 0;
    const done = Number(p?.downloaded) || 0;
    const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
    progressBar.value = pct;
    progressLabel.textContent = p?.phase === 'installing'
      ? 'Download verified — installing…'
      : `Downloading ${p?.asset || 'update'}… ${pct}%${total ? ` (${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)` : ''}`;
    if (p?.phase === 'installing') setStatus('Installing…', 'chip-accent');
  });
  installButton.onclick = async () => {
    if (!release?.hasUpdate) return;
    installButton.disabled = true;
    setStatus('Downloading…', 'chip-accent');
    progressBox?.classList.remove('hidden');
    if (progressLabel) progressLabel.textContent = 'Downloading update…';
    try {
      const result = await window.vespera.app.installUpdate(release);
      if (result?.ok) {
        setStatus('Installing…', 'chip-ok');
        detail.innerHTML = `<p class="small muted">${escapeHtml(result.message)}</p>`;
        ctx.toast(`Vespera ${escapeHtml(result.latest || release.latest)} is installing.`, 'ok', 6000);
      } else {
        setStatus('Update failed', 'chip');
        detail.innerHTML = `<p class="small muted">${escapeHtml(result?.message || 'The update could not be installed.')} You can download the build from GitHub Releases.</p>`;
        ctx.toast(result?.message || 'The update could not be installed.', 'error', 6500);
      }
    } catch (err) {
      setStatus('Update failed', 'chip');
      detail.innerHTML = `<p class="small muted">${escapeHtml(err.message || 'The update could not be installed.')}</p>`;
      ctx.toast(err.message || 'The update could not be installed.', 'error', 6500);
    } finally {
      installButton.disabled = false;
    }
  };

  if (desktop) runCheck();
}
