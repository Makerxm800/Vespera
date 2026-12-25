/** Brave-like Shields panel: per-site switch, live counters, blocked
 * domains, and the controls that matter for this site. Global defaults
 * live in Settings → Privacy & Shields. */
import { state } from './state.js';
import { icon } from './icons.js';
import { escapeHtml, toast } from './toasts.js';
import { openPopover } from './popover.js';
import { platform } from './platform.js';

export function hostOf(url) { try { return /^https?:/i.test(url) ? new URL(url).hostname : null; } catch { return null; } }
export function closeShields() { document.querySelector('.shields-popover')?.remove(); }

export function toggleShields(anchor, tab, { onNavigate, onReload } = {}) {
  const host = hostOf(tab?.url);
  const settings = state.settings.shields;
  const enabled = settings.enabled && !(host && state.settings.allowlist[host]);
  const s = tab?.shields || { blocked: 0, ads: 0, trackers: 0, cleaned: 0, domains: {} };
  const domains = Object.entries(s.domains || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const row = (label, value) => `<div class="pop-row"><span class="muted">${label}</span><b>${value}</b></div>`;
  const toggle = (key, label) => `<div class="pop-row"><span>${label}</span><label class="switch"><input type="checkbox" data-shield-toggle="${key}" aria-label="${label}" ${settings[key] ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label></div>`;

  const pop = openPopover(anchor, `<div class="pop-head"><div class="row" style="justify-content:space-between"><div><div style="font-weight:700">${icon('shield')} Vespera Shields</div><div class="small muted">${host ? escapeHtml(host) : 'Global protection'}</div></div><span class="chip ${enabled ? 'chip-ok' : ''}">${enabled ? 'Up' : 'Down'}</span></div></div>
    <div class="pop-body">
    <div class="pop-row"><span>${host ? 'Shields for this site' : 'Shields on all sites'}</span><label class="switch"><input id="pop-site-toggle" type="checkbox" aria-label="Enable shields" ${enabled ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label></div>
    <div class="pop-stat"><span class="big">${s.blocked}</span><span class="small muted">requests blocked<br>on this page</span></div>
    ${row('Trackers blocked', s.trackers)}
    ${row('Ads blocked', s.ads)}
    ${row('Tracking parameters removed', s.cleaned)}
    ${domains.length ? `<div class="menu-label">Blocked domains</div><div class="extension-perms-list">${domains.map(([domain, count]) => `<code>${escapeHtml(domain)} · ${count}</code>`).join('')}</div>` : ''}
    <div class="menu-label">Protection</div>
    <div class="pop-row"><span>Trackers & ads</span><select class="select" id="pop-shield-mode" aria-label="Trackers and ads mode"><option value="standard" ${settings.mode !== 'aggressive' ? 'selected' : ''}>Standard</option><option value="aggressive" ${settings.mode === 'aggressive' ? 'selected' : ''}>Aggressive</option></select></div>
    <div class="pop-row"><span>Cookies</span><select class="select" id="pop-shield-cookies" aria-label="Cookie blocking"><option value="third-party" ${settings.cookies === 'third-party' ? 'selected' : ''}>Block third-party</option><option value="all" ${settings.cookies === 'all' ? 'selected' : ''}>Block all</option><option value="off" ${settings.cookies === 'off' ? 'selected' : ''}>Allow all</option></select></div>
    ${toggle('fingerprinting', 'Fingerprinting protection')}
    ${toggle('blockScripts', 'Block scripts')}
    ${toggle('blockSocial', 'Block social embeds')}
    ${row('HTTPS upgrades', settings.httpsOnly ? 'On' : 'Off')}
    ${row('Global Privacy Control', settings.gpc ? 'On' : 'Off')}
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <button class="btn btn-sm" id="pop-pick">${icon('eye')} Hide element</button>
      <button class="btn btn-sm" id="pop-clear-site">${icon('trash')} Clear site data</button>
    </div>
    <button class="btn btn-sm" id="pop-open-privacy">${icon('shield')} Privacy Hub</button><button class="btn btn-ghost btn-sm" id="pop-global">${icon('gear')} Global shield settings</button></div>`,
  { className: 'popover shields-popover', label: 'Vespera Shields' });
  if (!pop) return;

  const applyAndReload = (message) => { state.saveSettings(); onReload?.(); toast(message, 'ok'); };
  pop.el.querySelector('#pop-site-toggle').onchange = (e) => {
    if (host && e.target.checked) {
      delete state.settings.allowlist[host];
      state.settings.shields.enabled = true; // site toggle turns Shields back on globally too
    } else if (host) state.settings.allowlist[host] = true;
    else state.settings.shields.enabled = e.target.checked;
    applyAndReload(e.target.checked ? 'Shields up. Reloading page…' : 'Shields down for this site. Reloading page…');
  };
  pop.el.querySelector('#pop-shield-mode').onchange = (e) => {
    state.settings.shields.mode = e.target.value;
    applyAndReload(`Trackers & ads: ${e.target.value}. Reloading page…`);
  };
  pop.el.querySelector('#pop-shield-cookies').onchange = (e) => {
    state.settings.shields.cookies = e.target.value;
    applyAndReload('Cookie setting saved. Reloading page…');
  };
  pop.el.querySelectorAll('[data-shield-toggle]').forEach((input) => {
    input.onchange = () => {
      state.settings.shields[input.dataset.shieldToggle] = input.checked;
      applyAndReload('Shields setting saved. Reloading page…');
    };
  });
  pop.el.querySelector('#pop-pick').onclick = async () => {
    pop.close();
    if (!tab || tab._internal || !window.vespera?.shields) return toast('Element picker needs the desktop app on a website.', 'info');
    const result = await window.vespera.shields.pickElement(tab.id).catch((err) => ({ ok: false, message: err.message }));
    if (result?.ok) {
      state.settings.shields.customFilters = [state.settings.shields.customFilters, result.rule].filter(Boolean).join('\n');
      state.saveSettings();
      toast(`Hiding ${result.rule.split('##')[1]} on this site`, 'ok');
    } else if (!result?.canceled) toast(result?.reason || result?.message || 'Element picker is not available in this build.', 'info');
  };
  pop.el.querySelector('#pop-clear-site').onclick = async () => {
    if (!host || !window.vespera?.shields) return toast('Clear site data needs the desktop app.', 'info');
    const result = await window.vespera.shields.clearSiteData(host).catch(() => null);
    toast(result?.ok ? `Site data cleared for ${host}. Reloading…` : `Could not clear site data: ${result?.reason || result?.message || 'not supported in this build.'}`, result?.ok ? 'ok' : 'error', 6000);
    if (result?.ok) onReload?.();
  };
  pop.el.querySelector('#pop-open-privacy').onclick = () => { pop.close(); onNavigate('vespera://privacy'); };
  pop.el.querySelector('#pop-global').onclick = () => { pop.close(); onNavigate('vespera://settings#privacy'); };
}
export function updateShieldBadge(tab) {
  const badge = document.getElementById('shield-count');
  const n = tab?.shields?.blocked || 0;
  badge.textContent = n > 999 ? '999+' : String(n); badge.dataset.zero = n === 0 ? 'true' : 'false';
  const host = hostOf(tab?.url);
  document.getElementById('btn-shields').classList.toggle('shields-off', !state.settings.shields.enabled || Boolean(host && state.settings.allowlist[host]));
}
