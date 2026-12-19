/** Private start page — explains what Vespera does and does not retain. */
import { icon } from '../icons.js';
import { platform } from '../platform.js';

export function renderPrivate(container, ctx) {
  container.innerHTML = `
    <div class="private-page">
      <div class="private-hero">
        <div class="private-mark">${icon('eyeOff')}</div>
        <span class="eyebrow">${platform.isElectron ? 'VESPERA PRIVATE WINDOW' : 'TEMPORARY PREVIEW SESSION'}</span>
        <h1>${platform.isElectron ? "You're browsing privately" : "You're in a temporary session"}</h1>
        <p>${platform.isElectron ? "Vespera won't save your browsing history or synced activity. Private cookies and site data are cleared after the last private window closes." : "Vespera won't restore these tabs, save browsing history or settings, or sync activity. This is not your browser's own private window; your browser may still record this preview tab."}</p>
        <button class="btn btn-primary" id="private-new-tab">${icon('plus')} Open a private tab</button>
      </div>
      <div class="private-info-grid">
        <section class="card">
          <h2>Vespera won't save</h2>
          <ul>
            <li>Browsing history in this private window</li>
            <li>Cookies and site data after the last private window closes</li>
            <li>Form entries or account sync activity</li>
            <li>Account sign-in (paused here) or settings changes made in this window</li>
            <li>Site permission choices after the last private window closes</li>
          </ul>
          <p class="small muted">Files you download are still saved on your device. Extensions are disabled in private windows.</p>
        </section>
        <section class="card">
          <h2>Your activity may still be visible to</h2>
          <ul>
            <li>Websites you visit</li>
            <li>Your school, employer, or network administrator</li>
            <li>Your internet service provider</li>
          </ul>
          <p class="small muted">Private browsing doesn't make you anonymous or hide traffic from websites and networks.</p>
        </section>
      </div>
    </div>`;
  container.querySelector('#private-new-tab').addEventListener('click', () => ctx.openTab('vespera://newtab'));
}
