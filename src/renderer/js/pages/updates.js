/** Release notes for the running build, plus a working check-for-updates button. */
import { icon } from '../icons.js';
import { escapeHtml } from '../toasts.js';
import { showWhatsNew, compareVersions } from '../whats-new.js';

const RELEASES = 'https://github.com/Makerxm800/Vespera/releases';
const NOTES = [
  ['Aurora and custom colors', 'Switch to the navy-and-teal Aurora theme or build a custom accent with the hue and saturation/brightness picker. Save, reuse, and remove custom swatches in Settings.'],
  ['Tauri + native browser views', 'Vespera 1.1.0 drops Electron/Chromium for a Tauri shell and native browser views — real tabs, sign-ins and media, lighter install, same Twilight identity.'],
  ['Password manager', 'Encrypted saved sign-ins with save/update/never prompts, one-click autofill, search, edit, reveal/copy and CSV import in Settings → Passwords.'],
  ['Extensions, subset-honest', 'Install from the Web Store, .zip/.crx or an unpacked folder. Vespera supports a subset of Chrome extension APIs — not full Chrome compatibility — and says so where an API is missing.'],
  ['Shields and clear data', 'Per-site panel with counters and blocked domains, standard/aggressive modes, cookie/fingerprinting controls, custom filters, and clear-browsing-data time ranges.'],
  ['Everyday browser tools', 'Reading list, recently closed tabs, bookmark import/export, per-site zoom, custom search engines, startup pages and a settings gear in the toolbar.'],
];

function formatDate(value) {
  try { return new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return ''; }
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = bytes / 1024, unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size.toFixed(1)} ${units[unit]}`;
}

export function renderUpdates(container, ctx) {
  const version = ctx.version?.() || '1.3.0';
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
        <div id="update-progress" class="update-progress hidden" role="status" aria-live="polite">
          <progress max="100" value="0"></progress><span>Preparing download…</span>
        </div>
        ${!desktop ? '<p class="small faint">Updates are installed by the desktop app. Open the releases page to download the latest Vespera for your system.</p>' : ''}
      </section>
      <section class="card account-card">
        <div class="account-card-head"><h2>Vespera ${escapeHtml(version)} notes</h2></div>
        <div class="release-notes">${NOTES.map(([title, body]) => `<div class="release-note">${icon('check')}<div><b>${title}</b><p>${body}</p></div></div>`).join('')}</div>
      </section>
      <section class="card account-card">
        <div class="account-card-head"><h2>Earlier releases</h2></div>
        <div class="release-links"><a href="${RELEASES}/tag/v1.0.0" target="_blank" rel="noopener noreferrer">v1.0.0 ${icon('external')}</a> <a href="${RELEASES}/tag/v0.2.13" target="_blank" rel="noopener noreferrer">v0.2.13 ${icon('external')}</a></div>
      </section>
    </div>`;
  const status = container.querySelector('#update-status');
  const detail = container.querySelector('#update-detail');
  const checkButton = container.querySelector('#update-check');
  const installButton = container.querySelector('#update-install');
  const progress = container.querySelector('#update-progress');
  const progressBar = progress.querySelector('progress');
  const progressLabel = progress.querySelector('span');
  const unlistenProgress = desktop && typeof window.vespera.on === 'function'
    ? window.vespera.on('vespera://update-progress', (event) => {
      const downloaded = Math.max(0, Number(event?.downloaded) || 0);
      const total = Math.max(0, Number(event?.total) || 0);
      if (total) {
        progressBar.value = Math.min(100, Math.floor(downloaded / total * 100));
        progressLabel.textContent = `Downloading ${formatBytes(downloaded)} of ${formatBytes(total)}`;
      } else {
        progressBar.removeAttribute('value');
        progressLabel.textContent = `Downloaded ${formatBytes(downloaded)}`;
      }
    })
    : null;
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
        if (result.assetAvailable === false) {
          setStatus('Installer unavailable', 'chip');
          detail.innerHTML = `<p class="small muted">Vespera ${escapeHtml(result.latest)} is available, but no installer for this system was included in the release.</p>`;
          installButton.classList.add('hidden');
          return;
        }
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
  installButton.onclick = async () => {
    if (!release?.hasUpdate) return;
    installButton.disabled = true;
    setStatus('Downloading…', 'chip-accent');
    progress.classList.remove('hidden');
    progressBar.value = 0;
    progressLabel.textContent = 'Preparing download…';
    try {
      const result = await window.vespera.app.installUpdate(release);
      if (result?.ok) {
        setStatus('Installing…', 'chip-ok');
        progress.classList.add('hidden');
        detail.innerHTML = `<p class="small muted">${escapeHtml(result.message)}</p>`;
        ctx.toast(`Vespera ${escapeHtml(result.latest || release.latest)} is installing.`, 'ok', 6000);
      } else {
        setStatus('Update failed', 'chip');
        progress.classList.add('hidden');
        detail.innerHTML = `<p class="small muted">${escapeHtml(result?.message || 'The update could not be installed.')} You can download the build from GitHub Releases.</p>`;
        ctx.toast(result?.message || 'The update could not be installed.', 'error', 6500);
      }
    } catch (err) {
      setStatus('Update failed', 'chip');
      progress.classList.add('hidden');
      detail.innerHTML = `<p class="small muted">${escapeHtml(err.message || 'The update could not be installed.')}</p>`;
      ctx.toast(err.message || 'The update could not be installed.', 'error', 6500);
    } finally {
      installButton.disabled = false;
    }
  };

  if (desktop) runCheck();
  return () => unlistenProgress?.();
}
