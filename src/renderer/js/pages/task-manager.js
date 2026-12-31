/** Vespera Task Manager — Shift+Esc or Menu → Task Manager.
 * Lists tabs and extensions with honest memory scope: the desktop shell
 * reports the whole app process, and there is no honest per-tab figure
 * for native browser-view guests, so none is invented. */
import { icon } from '../icons.js';
import { escapeHtml } from '../toasts.js';
import { platform } from '../platform.js';

const fmtBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
};

export function renderTaskManager(page, ctx) {
  page.innerHTML = `<div class="page task-manager">
    <h1>${icon('activity')} Task Manager</h1>
    <p class="page-sub">Tabs and extensions running in Vespera. Memory is the whole
    app process — the desktop shell cannot honestly split it per tab, so no
    per-tab number is invented. End task closes that tab.</p>
    <div class="tm-summary" id="tm-summary">Measuring…</div>
    <h2>Tabs</h2>
    <div class="tm-list" id="tm-tabs"></div>
    <h2>Extensions</h2>
    <div class="tm-list" id="tm-exts"><p class="muted">Loading…</p></div>
    <button class="btn" id="tm-refresh">Refresh</button>
  </div>`;

  let alive = true;
  const renderTabs = () => {
    const host = page.querySelector('#tm-tabs');
    if (!host) return;
    const list = ctx.getAllTabs ? ctx.getAllTabs() : [];
    host.innerHTML = list.length ? list.map((t) => `
      <div class="tm-row" data-tm-tab="${escapeHtml(t.id)}">
        <span class="tm-icon">${t.favicon && /^(https?:|data:image\/)/.test(t.favicon)
          ? `<img src="${escapeHtml(t.favicon)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">`
          : icon(t._internal ? 'sparkle' : 'globe')}</span>
        <span class="tm-main"><b>${escapeHtml(t.title || t.url)}</b>
          <small>${escapeHtml(t.url)}${t.sleeping ? ' · sleeping' : ''}${t.loading ? ' · loading' : ''}${t.audible ? ' · playing audio' : ''}</small></span>
        <button class="btn btn-small" data-tm-open="${escapeHtml(t.id)}">Open</button>
        <button class="btn btn-small btn-danger" data-tm-end="${escapeHtml(t.id)}">End task</button>
      </div>`).join('') : '<p class="muted">No tabs.</p>';
    host.querySelectorAll('[data-tm-open]').forEach((b) => b.onclick = () => ctx.activateTab?.(b.dataset.tmOpen));
    host.querySelectorAll('[data-tm-end]').forEach((b) => b.onclick = () => {
      ctx.closeTabById?.(b.dataset.tmEnd);
      ctx.toast?.('Tab closed.', 'ok');
      renderTabs();
    });
  };

  const renderExts = async () => {
    const host = page.querySelector('#tm-exts');
    if (!host) return;
    let items = [];
    try { items = await window.vespera?.extensions?.list?.() || []; } catch { items = []; }
    if (!alive || !host.isConnected) return;
    host.innerHTML = items.length ? items.map((ext) => `
      <div class="tm-row">
        <span class="tm-icon">${icon('puzzle')}</span>
        <span class="tm-main"><b>${escapeHtml(ext.name || 'Extension')}</b>
          <small>v${escapeHtml(ext.version || '?')} · ${ext.enabled ? 'enabled' : 'disabled'}${ext.hasBackground ? ' · background running' : ''}</small></span>
        ${ext.enabled ? `<button class="btn btn-small btn-danger" data-tm-ext-off="${escapeHtml(ext.id)}">End task</button>` : ''}
      </div>`).join('') : '<p class="muted">No third-party extensions installed.</p>';
    host.querySelectorAll('[data-tm-ext-off]').forEach((b) => b.onclick = async () => {
      try { await window.vespera.extensions.disable(b.dataset.tmExtOff); ctx.toast?.('Extension disabled.', 'ok'); }
      catch (err) { ctx.toast?.(err.message || 'Could not disable extension.', 'error'); }
      renderExts();
    });
  };

  const renderSummary = async () => {
    const host = page.querySelector('#tm-summary');
    if (!host) return;
    const info = await platform.memoryInfo().catch(() => null);
    if (!alive || !host.isConnected) return;
    const list = ctx.getAllTabs ? ctx.getAllTabs() : [];
    host.textContent = info
      ? `Memory (${info.label}): ${fmtBytes(info.bytes)} · ${list.length} tab${list.length === 1 ? '' : 's'}`
      : `${list.length} tab${list.length === 1 ? '' : 's'} · memory figure unavailable in this runtime`;
  };

  const refresh = () => { renderTabs(); renderExts(); renderSummary(); };
  page.querySelector('#tm-refresh').onclick = refresh;
  refresh();
  const timer = setInterval(() => { if (alive && page.isConnected) { renderTabs(); renderSummary(); } }, 3000);
  return () => { alive = false; clearInterval(timer); };
}
