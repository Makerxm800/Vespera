/** About Vespera (vespera://about, about:version): version, update check
 * entry point, and the internal pages that actually exist — no dead links. */
import { icon } from '../icons.js';
import { escapeHtml } from '../toasts.js';

const PAGES = [
  ['vespera://newtab', 'sparkle', 'Home', 'New tab page'],
  ['vespera://settings', 'gear', 'Settings', 'Appearance, privacy, passwords and more'],
  ['vespera://privacy', 'shield', 'Privacy Hub', 'Shields and what was blocked'],
  ['vespera://history', 'history', 'History', 'Pages you visited'],
  ['vespera://downloads', 'download', 'Downloads', 'Files you saved'],
  ['vespera://bookmarks', 'bookmark', 'Bookmarks', 'Saved pages'],
  ['vespera://reading-list', 'reader', 'Reading list', 'Read later'],
  ['vespera://extensions', 'puzzle', 'Extensions', 'Installed extensions'],
  ['vespera://account', 'user', 'Account', 'Sign-in and sync'],
  ['vespera://updates', 'update', "What's new", 'Release notes and updates'],
  ['vespera://welcome', 'info', 'Welcome & help', 'Getting started'],
];

export function renderAbout(container, ctx) {
  const version = ctx.version?.() || '';
  container.innerHTML = `
    <div class="page page-narrow">
      <header class="account-header"><span class="account-mark">${icon('sparkle')}</span>
        <div><span class="eyebrow">ABOUT</span><h1 class="page-title">Vespera</h1></div></header>
      <p class="page-sub">Version ${escapeHtml(version)} · ${window.vespera ? 'Desktop app' : 'Web preview'} · MIT licensed.
        A private browser with built-in ad and tracker blocking and no usage telemetry.</p>
      <div class="row" style="gap:8px;flex-wrap:wrap;margin:18px 0">
        <button class="btn btn-primary" id="about-updates">${icon('update')} Check for updates</button>
        <button class="btn" id="about-settings">${icon('gear')} Settings</button>
      </div>
      <section class="section"><h2>Vespera pages</h2>
        <div class="about-pages">${PAGES.map(([url, ic, title, sub]) => `
          <button class="about-page-row" data-about-page="${url}">
            <span class="recent-download-icon">${icon(ic)}</span>
            <span class="recent-download-copy"><b>${title}</b><small>${sub} · ${url}</small></span>
          </button>`).join('')}
        </div>
      </section>
      <p class="small faint" style="margin-top:18px">Something broken? <button class="text-btn" id="about-logs">View logs</button> — kept on this device, never uploaded.</p>
    </div>`;
  container.querySelector('#about-updates').onclick = () => ctx.navigate('vespera://updates');
  container.querySelector('#about-settings').onclick = () => ctx.navigate('vespera://settings');
  container.querySelector('#about-logs').onclick = () => ctx.navigate('vespera://logs');
  container.querySelectorAll('[data-about-page]').forEach((btn) => {
    btn.onclick = () => ctx.navigate(btn.dataset.aboutPage);
  });
}
