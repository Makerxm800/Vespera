/** Vespera toasts — lightweight notifications.
 *
 * Dedupe: a toast with the same key (or same kind+message when no key is
 * given) replaces the existing one in place and restarts its timer, so
 * toggling a bookmark four times shows ONE toast with the latest state
 * instead of a stack of saved/removed duplicates. The stack is capped so
 * toasts can never cover (or, via the guest inset, blank) half the page.
 */
import { icon } from './icons.js';

export const MAX_TOASTS = 3;
const live = new Map(); // key -> { el, timer, outTimer }

function dismiss(key, entry) {
  clearTimeout(entry.timer);
  entry.el.classList.add('out');
  entry.outTimer = setTimeout(() => {
    entry.el.remove();
    if (live.get(key) === entry) live.delete(key);
    if (typeof window !== 'undefined') window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
  }, 260);
}

/**
 * toast(message, kind?, ms?) — legacy form.
 * toast(message, { kind, key, ms, actionLabel, onAction }) — dedupe key
 * plus an optional action button (e.g. Undo on bookmark toggle).
 */
export function toast(message, kind = 'info', ms = 3200) {
  let opts = {};
  if (kind && typeof kind === 'object') { opts = kind; kind = opts.kind || 'info'; ms = opts.ms ?? ms; }
  const host = document.getElementById('toasts');
  if (!host) return null;
  const key = opts.key || `${kind}:${message}`;

  let entry = live.get(key);
  if (entry && entry.el.isConnected) {
    // Replace in place: latest message/action wins, timer restarts.
    clearTimeout(entry.timer);
    clearTimeout(entry.outTimer);
    entry.el.classList.remove('out');
  } else {
    entry = { el: document.createElement('div'), timer: null, outTimer: null };
    live.set(key, entry);
    host.appendChild(entry.el);
    // Cap the stack: drop the oldest toasts beyond the limit.
    while (host.children.length > MAX_TOASTS) {
      const oldest = host.firstElementChild;
      if (!oldest || oldest === entry.el) break;
      for (const [k, e] of live) if (e.el === oldest) { clearTimeout(e.timer); clearTimeout(e.outTimer); live.delete(k); }
      oldest.remove();
    }
  }

  const el = entry.el;
  el.className = 'toast' + (kind === 'error' ? ' toast-error' : kind === 'ok' ? ' toast-ok' : '');
  el.dataset.toastKey = key;
  el.style?.setProperty('--toast-ms', `${ms}ms`);
  el.innerHTML = `<span class="toast-icon">${icon(kind === 'error' ? 'warning' : kind === 'ok' ? 'check' : 'info')}</span>` +
    `<span class="toast-msg">${escapeHtml(message)}</span>` +
    (opts.actionLabel ? `<button type="button" class="toast-action">${escapeHtml(opts.actionLabel)}</button>` : '') +
    '<span class="toast-progress" aria-hidden="true"></span>';
  // Restart progress bar on in-place replace.
  const bar = el.querySelector('.toast-progress');
  if (bar) { bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; }
  const actionBtn = el.querySelector('.toast-action');
  if (actionBtn) {
    actionBtn.onclick = () => {
      try { opts.onAction?.(); } finally { dismiss(key, entry); }
    };
  }
  entry.timer = setTimeout(() => dismiss(key, entry), ms);
  if (typeof window !== 'undefined') window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
  return el;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
