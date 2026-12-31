/** Brave-like Shields panel: per-site switch, live counters, blocked
 * domains, and the controls that matter for this site. Global defaults
 * live in Settings → Privacy & Shields.
 *
 * Reload policy: changing a Shields setting NEVER reloads the page under
 * the open panel (the native guest is hidden behind it, so the reload was
 * invisible and the counts went stale) and never touches other tabs.
 * The change is saved immediately, the panel reflects it, and exactly
 * the one tab the panel was opened for reloads once when the panel
 * closes. Other tabs keep running until the user reloads them manually. */
import { state } from './state.js';
import { icon } from './icons.js';
import { escapeHtml, toast } from './toasts.js';
import { openPopover, closePopoverMatching } from './popover.js';
import { platform } from './platform.js';

export function hostOf(url) { try { return /^https?:/i.test(url) ? new URL(url).hostname : null; } catch { return null; } }

/** Proper popover close: runs popover bookkeeping + onClose (deferred
 *  per-tab reload). Removing the element directly left `current`,
 *  aria-expanded and listeners behind. */
export function closeShields() { closePopoverMatching('shields-popover'); }

/* The one open Shields session, if any. Counts are refreshed from the
 * live tab object while the panel is open — the old panel rendered a
 * one-time snapshot, so blocked counts never moved. */
let session = null;

function shieldsEnabledFor(tab) {
  const host = hostOf(tab?.url);
  return state.settings.shields.enabled && !(host && state.settings.allowlist[host]);
}

/** Re-paint counts, domains, chip and every toggle from live state. */
export function refreshShieldsPanel(tab) {
  if (!session || (tab && session.tab && tab.id !== session.tab.id)) return;
  const el = session.pop?.el;
  if (!el?.isConnected) return;
  const liveTab = session.tab;
  const host = hostOf(liveTab?.url);
  const settings = state.settings.shields;
  const enabled = shieldsEnabledFor(liveTab);
  const s = liveTab?.shields || { blocked: 0, ads: 0, trackers: 0, cleaned: 0, domains: {} };

  const chip = el.querySelector('[data-shield-chip]');
  if (chip) { chip.textContent = enabled ? 'Up' : 'Down'; chip.classList.toggle('chip-ok', enabled); }
  const hostEl = el.querySelector('[data-shield-host]');
  if (hostEl) hostEl.textContent = host || 'Global protection';
  const siteLabel = el.querySelector('[data-shield-site-label]');
  if (siteLabel) siteLabel.textContent = 'Shields for this site';
  const siteToggle = el.querySelector('#pop-site-toggle');
  if (siteToggle) {
    if (siteToggle.checked !== enabled && document.activeElement !== siteToggle) siteToggle.checked = enabled;
    // Per-site only: with no website, or global Shields off in Settings,
    // this toggle cannot change anything — say so instead of silently
    // flipping the global setting from the panel.
    siteToggle.disabled = !host || !settings.enabled;
  }
  const globalNote = el.querySelector('[data-shield-global-note]');
  if (globalNote) {
    globalNote.textContent = !host
      ? 'Open a website to change Shields for that site. Global Shields lives in Settings.'
      : !settings.enabled
        ? 'Global Shields is off in Settings, so it is down on every site.'
        : '';
    globalNote.hidden = !globalNote.textContent;
  }
  document.getElementById('btn-shields')?.classList.toggle('shields-off', !enabled);

  for (const key of ['blocked', 'trackers', 'ads', 'cosmetic', 'cleaned']) {
    const node = el.querySelector(`[data-shield-count="${key}"]`);
    if (node) node.textContent = String(s[key] || 0);
  }
  const domainsBox = el.querySelector('[data-shield-domains]');
  if (domainsBox) {
    const domains = Object.entries(s.domains || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
    domainsBox.innerHTML = domains.length
      ? `<div class="menu-label">Blocked domains</div><div class="extension-perms-list">${domains.map(([domain, count]) => `<code>${escapeHtml(domain)} · ${count}</code>`).join('')}</div>`
      : '';
  }
  const mode = el.querySelector('#pop-shield-mode');
  if (mode && document.activeElement !== mode) mode.value = settings.mode === 'aggressive' ? 'aggressive' : 'standard';
  const cookies = el.querySelector('#pop-shield-cookies');
  if (cookies && document.activeElement !== cookies) cookies.value = settings.cookies || 'third-party';
  el.querySelectorAll('[data-shield-toggle]').forEach((input) => {
    // Only write on a real change, and never under the user's pointer/
    // keyboard: rewriting checked every 500ms tick restarted the thumb
    // transition mid-slide (the Shields toggle glitch).
    const next = Boolean(settings[input.dataset.shieldToggle]);
    if (input.checked !== next && document.activeElement !== input) input.checked = next;
  });
  for (const [key, value] of [['httpsOnly', settings.httpsOnly], ['gpc', settings.gpc]]) {
    const node = el.querySelector(`[data-shield-state="${key}"]`);
    if (node) node.textContent = value ? 'On' : 'Off';
  }
}

export function toggleShields(anchor, tab, { onNavigate, onReload } = {}) {
  const host = hostOf(tab?.url);
  const settings = state.settings.shields;
  const enabled = shieldsEnabledFor(tab);
  const s = tab?.shields || { blocked: 0, ads: 0, trackers: 0, cleaned: 0, domains: {} };
  const row = (label, value, attr = '') => `<div class="pop-row"><span class="muted">${label}</span><b ${attr}>${value}</b></div>`;
  const toggle = (key, label) => `<div class="pop-row"><span>${label}</span><label class="switch"><input type="checkbox" data-shield-toggle="${key}" aria-label="${label}" ${settings[key] ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label></div>`;

  // Session is created before openPopover so onClose can reference it
  // even when opening this panel closes a previous popover.
  const thisSession = {
    tab, pop: null, refreshTimer: null,
    reloadOnClose: false, // a setting changed: reload ONLY this tab on close
  };
  const pop = openPopover(anchor, `<div class="pop-head"><div class="row" style="justify-content:space-between"><div><div style="font-weight:700">${icon('shield')} Vespera Shields</div><div class="small muted" data-shield-host>${host ? escapeHtml(host) : 'Global protection'}</div></div><span class="chip ${enabled ? 'chip-ok' : ''}" data-shield-chip>${enabled ? 'Up' : 'Down'}</span></div></div>
    <div class="pop-body">
    <div class="pop-row"><span data-shield-site-label>Shields for this site</span><label class="switch"><input id="pop-site-toggle" type="checkbox" aria-label="Enable Shields for this site" ${enabled ? 'checked' : ''} ${!host || !settings.enabled ? 'disabled' : ''}><span class="track"></span><span class="thumb"></span></label></div>
    <div class="small muted" data-shield-global-note hidden></div>
    <div class="pop-stat"><span class="big" data-shield-count="blocked">${s.blocked}</span><span class="small muted">requests blocked<br>on this page</span></div>
    ${row('Trackers blocked', s.trackers, 'data-shield-count="trackers"')}
    ${row('Ads blocked', s.ads, 'data-shield-count="ads"')}
    ${row('Ad elements hidden', s.cosmetic || 0, 'data-shield-count="cosmetic"')}
    ${row('Tracking parameters removed', s.cleaned, 'data-shield-count="cleaned"')}
    <div data-shield-domains></div>
    <div class="menu-label">Protection</div>
    <div class="pop-row"><span>Trackers & ads</span><select class="select" id="pop-shield-mode" aria-label="Trackers and ads mode"><option value="standard" ${settings.mode !== 'aggressive' ? 'selected' : ''}>Standard</option><option value="aggressive" ${settings.mode === 'aggressive' ? 'selected' : ''}>Aggressive</option></select></div>
    <div class="pop-row"><span>Cookies</span><select class="select" id="pop-shield-cookies" aria-label="Cookie blocking"><option value="third-party" ${settings.cookies === 'third-party' ? 'selected' : ''}>Block third-party</option><option value="all" ${settings.cookies === 'all' ? 'selected' : ''}>Block all</option><option value="off" ${settings.cookies === 'off' ? 'selected' : ''}>Allow all</option></select></div>
    ${toggle('fingerprinting', 'Fingerprinting protection')}
    ${toggle('blockScripts', 'Block scripts')}
    ${toggle('blockSocial', 'Block social embeds')}
    ${row('HTTPS upgrades', settings.httpsOnly ? 'On' : 'Off', 'data-shield-state="httpsOnly"')}
    ${row('Global Privacy Control', settings.gpc ? 'On' : 'Off', 'data-shield-state="gpc"')}
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <button class="btn btn-sm" id="pop-pick">${icon('eye')} Hide element</button>
      <button class="btn btn-sm" id="pop-clear-site">${icon('trash')} Clear site data</button>
    </div>
    <button class="btn btn-sm" id="pop-open-privacy">${icon('shield')} Privacy Hub</button><button class="btn btn-ghost btn-sm" id="pop-global">${icon('gear')} Global shield settings</button></div>`,
  {
    className: 'popover shields-popover', label: 'Vespera Shields',
    onClose: () => {
      clearInterval(thisSession.refreshTimer);
      thisSession.refreshTimer = null;
      if (session === thisSession) session = null;
      // Exactly one reload, of exactly the tab this panel was for.
      // Other tabs are never reloaded by a Shields change.
      if (thisSession.reloadOnClose) {
        thisSession.reloadOnClose = false;
        onReload?.(thisSession.tab);
      }
      platform.syncGuests();
    },
  });
  if (!pop) return; // toggled closed; previous session's onClose already ran
  thisSession.pop = pop;
  // Timer guard: a previous session whose onClose somehow did not run
  // must not leave a second interval repainting (and re-setting every
  // toggle) under the new panel.
  if (session && session !== thisSession) {
    clearInterval(session.refreshTimer);
    session.refreshTimer = null;
  }
  session = thisSession;
  refreshShieldsPanel(tab);
  // Live counts while open (shield events also refresh via the badge).
  // Guarded: the tick is a no-op once this session is replaced or its
  // panel leaves the DOM, and it clears itself instead of spinning.
  thisSession.refreshTimer = setInterval(() => {
    if (session !== thisSession || !thisSession.pop?.el?.isConnected) {
      clearInterval(thisSession.refreshTimer);
      thisSession.refreshTimer = null;
      return;
    }
    refreshShieldsPanel();
  }, 500);
  platform.syncGuests(); // hide the guest behind the panel right away

  /** Save now, reflect in the panel now, reload only this tab on close. */
  const applyDeferred = (message) => {
    state.saveSettings();
    thisSession.reloadOnClose = true;
    refreshShieldsPanel(tab);
    toast(`${message} This tab reloads when Shields closes.`, 'ok');
  };
  pop.el.querySelector('#pop-site-toggle').onchange = (e) => {
    // Per-site only: this adds/removes the current host in the allowlist
    // and reloads only this tab on close. The global Shields switch
    // (Settings) is never touched from the panel, and no other tab
    // reloads because of a per-site change.
    const liveHost = hostOf(tab?.url);
    if (!liveHost) { refreshShieldsPanel(tab); return; }
    if (e.target.checked) delete state.settings.allowlist[liveHost];
    else state.settings.allowlist[liveHost] = true;
    applyDeferred(e.target.checked ? 'Shields up for this site.' : 'Shields down for this site.');
  };
  pop.el.querySelector('#pop-shield-mode').onchange = (e) => {
    state.settings.shields.mode = e.target.value;
    applyDeferred(`Trackers & ads: ${e.target.value}.`);
  };
  pop.el.querySelector('#pop-shield-cookies').onchange = (e) => {
    state.settings.shields.cookies = e.target.value;
    applyDeferred('Cookie setting saved.');
  };
  pop.el.querySelectorAll('[data-shield-toggle]').forEach((input) => {
    input.onchange = () => {
      state.settings.shields[input.dataset.shieldToggle] = input.checked;
      applyDeferred('Shields setting saved.');
    };
  });
  /** Leaving the panel for another surface: don't reload under it. */
  const leaveWithoutReload = () => {
    if (thisSession.reloadOnClose) {
      thisSession.reloadOnClose = false;
      toast('Shields setting saved. It applies when this tab next reloads.', 'ok');
    }
    pop.close();
  };
  pop.el.querySelector('#pop-pick').onclick = async () => {
    leaveWithoutReload();
    if (!tab || tab._internal || !window.vespera?.shields) return toast('Element picker needs the desktop app on a website.', 'info');
    const result = await window.vespera.shields.pickElement(tab.id).catch((err) => ({ ok: false, message: err.message }));
    if (result?.ok) {
      state.settings.shields.customFilters = [state.settings.shields.customFilters, result.rule].filter(Boolean).join('\n');
      state.saveSettings();
      toast(`Hiding ${result.rule.split('##')[1]} on this site`, 'ok');
    } else if (!result?.canceled) toast(result?.reason || result?.message || 'Element picker is not available in this build.', 'info');
  };
  pop.el.querySelector('#pop-clear-site').onclick = async () => {
    const liveHost = hostOf(tab?.url);
    if (!liveHost || !window.vespera?.shields) return toast('Clear site data needs the desktop app.', 'info');
    const result = await window.vespera.shields.clearSiteData(liveHost).catch(() => null);
    if (result?.ok) {
      thisSession.reloadOnClose = true; // same one-tab deferred reload
      toast(`Site data cleared for ${liveHost}. This tab reloads when Shields closes.`, 'ok', 6000);
    } else {
      toast(`Could not clear site data: ${result?.reason || result?.message || 'not supported in this build.'}`, 'error', 6000);
    }
  };
  pop.el.querySelector('#pop-open-privacy').onclick = () => { leaveWithoutReload(); onNavigate('vespera://privacy'); };
  pop.el.querySelector('#pop-global').onclick = () => { leaveWithoutReload(); onNavigate('vespera://settings#privacy'); };
}
export function updateShieldBadge(tab) {
  const badge = document.getElementById('shield-count');
  const n = tab?.shields?.blocked || 0;
  if (badge) {
    badge.textContent = n > 999 ? '999+' : String(n); badge.dataset.zero = n === 0 ? 'true' : 'false';
  }
  const host = hostOf(tab?.url);
  document.getElementById('btn-shields')?.classList.toggle('shields-off', !state.settings.shields.enabled || Boolean(host && state.settings.allowlist[host]));
  refreshShieldsPanel(tab); // shield events keep the open panel live
}
