/** Welcome page — first-run hero with the Vespera story. */
import { icon, icons } from '../icons.js';
import { state } from '../state.js';

function starfield(n = 26) {
  let html = '<div class="starfield">';
  for (let i = 0; i < n; i++) {
    const x = Math.random() * 100, y = Math.random() * 100;
    const d = (Math.random() * 4 + 2).toFixed(1);
    const delay = (Math.random() * 4).toFixed(1);
    html += `<i style="left:${x}%;top:${y}%;animation-delay:${delay}s;animation-duration:${d}s"></i>`;
  }
  return html + '</div>';
}

export function renderWelcome(container, ctx) {
  const initialVersion = String((typeof ctx?.version === 'function' && ctx.version()) || '1.1.0').replace(/[^0-9A-Za-z.+-]/g, '') || '1.1.0';
  container.innerHTML = `
    <div class="page">
      <div class="welcome-hero">
        ${starfield()}
        <div class="hero-kicker">${icon('sparkle')} A calmer corner of the internet</div>
        <h1>Welcome to <span class="grad">Vespera.</span><br>The web, on your terms.</h1>
        <p class="hero-sub">
          Vespera is a free, open-source desktop browser built on Tauri with your system webview: no usage telemetry,
          built-in tracker and ad blocking, tracking-link cleanup, and a calm interface that stays out of your way.
        </p>
        <div class="hero-actions">
          <button class="btn btn-primary" id="w-start">${icon('sparkle')} Start exploring</button>
          <button class="btn" id="w-customize">${icon('palette')} Make it yours</button>
          <button class="btn btn-ghost" id="w-explore">${icon('shield')} Your privacy</button>
        </div>
      </div>

      <div class="section">
        <h2>${icon('shield')} Private by default — nothing to configure</h2>
        <div class="feature-grid">
          <div class="feature-card">
            <div class="f-icon">${icon('eyeOff')}</div>
            <h3>Zero telemetry, forever</h3>
            <p>No usage analytics or telemetry. If you choose to sign in, settings, bookmarks and history sync with the Vespera service; sync is not end-to-end encrypted in this release.</p>
          </div>
          <div class="feature-card">
            <div class="f-icon">${icon('shield')}</div>
            <h3>Trackers &amp; ads blocked</h3>
            <p>Bundled rules block matching known tracker and ad requests, including some fingerprinting scripts. Vespera does not randomize browser fingerprint signals, and no blocklist catches everything.</p>
          </div>
          <div class="feature-card">
            <div class="f-icon">${icon('link')}</div>
            <h3>Tracking links cleaned</h3>
            <p>utm_*, fbclid, gclid and friends are stripped from every URL you follow. You keep the content, lose the leash.</p>
          </div>
          <div class="feature-card">
            <div class="f-icon">${icon('bolt')}</div>
            <h3>Fast &amp; light</h3>
            <p>Pages load without the ad-bloat weight. Lazy tabs, throttled backgrounds, and a shell that stays snappy.</p>
          </div>
          <div class="feature-card">
            <div class="f-icon">${icon('users')}</div>
            <h3>Community-governed</h3>
            <p>Feature requests are public and voted on. The roadmap is literally decided by the people using it.</p>
          </div>
          <div class="feature-card">
            <div class="f-icon">${icon('code')}</div>
            <h3>Open source &amp; auditable</h3>
            <p>Every line is public. No obfuscation, no backdoors, no "trust us". Verify it yourself.</p>
          </div>
        </div>
      </div>

      <div class="section">
        <h2>${icon('keyboard')} Get around fast</h2>
        <div class="card">
          <div class="setting-row" style="border:none;background:transparent;padding:10px 0">
            <div><div class="s-label">Command palette</div><div class="s-desc">Everything, one keystroke away</div></div>
            <div class="s-control"><span class="chip">Ctrl</span><span class="chip">K</span></div>
          </div>
          <div class="setting-row" style="border:none;background:transparent;padding:10px 0">
            <div><div class="s-label">New tab / close tab</div></div>
            <div class="s-control"><span class="chip">Ctrl</span><span class="chip">T</span><span class="chip">/</span><span class="chip">Ctrl</span><span class="chip">W</span></div>
          </div>
          <div class="setting-row" style="border:none;background:transparent;padding:10px 0">
            <div><div class="s-label">Focus address bar</div></div>
            <div class="s-control"><span class="chip">Ctrl</span><span class="chip">L</span></div>
          </div>
          <div class="setting-row" style="border:none;background:transparent;padding:10px 0">
            <div><div class="s-label">Bookmark page</div></div>
            <div class="s-control"><span class="chip">Ctrl</span><span class="chip">D</span></div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="card welcome-footer">
          <div class="setting-row" style="border:none;background:transparent;padding:10px 0">
            <div><div class="s-label">Vespera <span id="w-version">${initialVersion}</span></div><div class="s-desc" id="w-update-status">You’re on this build. Check any time for a newer one.</div></div>
            <div class="s-control"><button class="btn" id="w-check-update">${icon('update')} Check for updates</button></div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="pledge">
          ${icon('heart')}
          <div>
            <b>The Vespera pledge.</b>
            <p class="muted" style="margin-top:6px;line-height:1.7">
              We will never sell your data, add advertising, or quietly introduce telemetry.
              If we ever change course, it will be announced loudly — and the code will show it first.
            </p>
          </div>
        </div>
      </div>
    </div>`;

  // Fill in the real build version when the desktop bridge answers.
  Promise.resolve(window.vespera?.app?.version?.()).then((v) => {
    const version = typeof v === 'string' ? v : v?.version;
    const el = container.querySelector('#w-version');
    if (version && el) el.textContent = version;
  }).catch(() => {});
  container.querySelector('#w-check-update').onclick = async (event) => {
    const button = event.currentTarget;
    const status = container.querySelector('#w-update-status');
    if (!window.vespera?.app?.checkUpdate) {
      status.textContent = 'The web preview can’t check for desktop updates — opening release notes instead.';
      ctx.navigate('vespera://updates');
      return;
    }
    button.disabled = true;
    status.textContent = 'Checking…';
    try {
      const result = await window.vespera.app.checkUpdate();
      if (!result?.ok) status.textContent = result?.message || 'Could not check for updates. Try again in a moment.';
      else if (result.updateAvailable || result.hasUpdate) {
        status.textContent = `Vespera ${result.latest} is available. Opening release notes…`;
        ctx.navigate('vespera://updates');
      } else status.textContent = `You’re up to date · v${result.latest || result.current || initialVersion}`;
    } catch (err) {
      status.textContent = err.message || 'Could not check for updates.';
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
  container.querySelector('#w-start').onclick = () => ctx.navigate('vespera://newtab');
  container.querySelector('#w-customize').onclick = () => ctx.navigate('vespera://settings#appearance');
  container.querySelector('#w-explore').onclick = () => ctx.navigate('vespera://privacy');
}
