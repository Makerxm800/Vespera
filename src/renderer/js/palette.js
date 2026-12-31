/** Vespera command palette — Ctrl+K power-user launcher. */
import { icon } from './icons.js';
import { state } from './state.js';
import { SEARCH_ENGINES } from '../../shared/privacy-utils.mjs';

/** Icon → tint so every command gets a colored badge (colors live in tokens.css
 *  and are deliberately different for the dark and light themes). */
const ICON_TINT = {
  search: 'gold', star: 'gold', sparkle: 'gold', heart: 'gold',
  plus: 'violet', x: 'violet', refresh: 'violet', split: 'violet', move: 'violet', copy: 'violet',
  trash: 'rose', warning: 'rose', shieldOff: 'rose',
  palette: 'teal', eye: 'teal', eyeOff: 'teal', moon: 'teal', sun: 'teal', flask: 'teal', bolt: 'teal',
};
const tintOf = (name) => ICON_TINT[name] || 'blue';

/** The only keystroke that may open the palette: Ctrl/Cmd+K, no Alt, and
 *  not an auto-repeat from holding the keys down. Plain typing, Enter and
 *  arrows in the omnibox (or anywhere else) must never open it. */
export function isPaletteShortcut(e) {
  return Boolean(e && (e.ctrlKey || e.metaKey) && !e.altKey && !e.repeat
    && typeof e.key === 'string' && e.key.toLowerCase() === 'k');
}

let suppressOpenUntil = 0;

export function openPalette({ actions }) {
  // After a Ctrl+K toggle-close, held-key auto-repeat can still reach the
  // global shortcut handler and reopen the palette instantly. Swallow
  // opens for a beat; an explicit button/menu open after that is fine.
  if (Date.now() < suppressOpenUntil) return;
  // Idempotent: the renderer keydown, the native shortcut event and the
  // menu action can all fire for one Ctrl+K. Recreating the overlay each
  // time replayed the open animation and reset the query — the palette
  // visibly "popped" while searching. A second open just refocuses.
  const existing = document.getElementById('palette-overlay');
  if (existing) {
    existing.querySelector('#palette-q')?.focus({ preventScroll: true });
    return;
  }
  const overlay = document.createElement('div');
  overlay.className = 'palette-overlay';
  overlay.id = 'palette-overlay';
  const previouslyFocused = document.activeElement;
  overlay.dataset.returnFocus = previouslyFocused?.id || '';
  overlay.innerHTML = `
    <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="palette-input">
        ${icon('search')}
        <input id="palette-q" placeholder="Type a command, tab, or search…" spellcheck="false" autocomplete="off"
          role="combobox" aria-haspopup="listbox" aria-expanded="true"
          aria-controls="palette-list" aria-autocomplete="list" aria-label="Command palette">
      </div>
      <div class="palette-list" id="palette-list" role="listbox" aria-label="Commands"></div>
    </div>`;
  document.body.appendChild(overlay);
  window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));

  const q = overlay.querySelector('#palette-q');
  const list = overlay.querySelector('#palette-list');
  let results = [];
  let sel = 0;
  let firstRender = true;

  function compute(query) {
    const f = query.trim().toLowerCase();
    const all = [
      ...actions,
      { id: 'search', title: `Search the web for "${query.trim() || '…'}"`, sub: (SEARCH_ENGINES[state.settings.searchEngine] || SEARCH_ENGINES.startpage).name, icon: 'search', kbd: 'Enter', run: (ctx) => ctx.search(query.trim()) , hiddenWhenEmpty: true },
    ];
    return all
      .filter((a) => (!f || (a.title + ' ' + (a.sub || '')).toLowerCase().includes(f)) && !(a.hiddenWhenEmpty && !f))
      .slice(0, 12);
  }

  function render() {
    results = compute(q.value);
    // Clamp both ways: a stale index from a longer result list (or a wrap
    // past either end) must never point outside the current results.
    sel = results.length ? Math.min(Math.max(sel, 0), results.length - 1) : 0;
    list.classList.toggle('animate', firstRender);
    firstRender = false;
    list.innerHTML = results.map((r, i) => `
      <div class="palette-item ${i === sel ? 'selected' : ''}" data-i="${i}" id="palette-option-${i}" role="option" aria-selected="${i === sel}" style="--i:${i}">
        <span class="p-icon t-${tintOf(r.icon)}">${icon(r.icon || 'sparkle')}</span>
        <div>
          <div class="p-title">${escape(r.title)}</div>
          ${r.sub ? `<div class="p-sub">${escape(r.sub)}</div>` : ''}
        </div>
        ${r.kbd ? `<span class="p-kbd">${escape(r.kbd)}</span>` : ''}
      </div>`).join('') || '<div class="empty" style="padding:22px">No matches</div>';
    list.querySelectorAll('.palette-item').forEach((el) => {
      el.addEventListener('click', () => run(Number(el.dataset.i)));
      el.addEventListener('mouseenter', () => { sel = Number(el.dataset.i); highlight(); });
    });
    // Scroll too: after a query change the selection resets to the top,
    // which may be outside the list's current scroll position.
    syncSelection(true);
  }

  // Keep the visual highlight, aria-selected, and the combobox's
  // aria-activedescendant pointing at the same option. Focus stays in the
  // input (combobox pattern), so the active option is only referenced.
  function syncSelection(scroll = true) {
    let active = null;
    list.querySelectorAll('.palette-item').forEach((el, i) => {
      const on = i === sel;
      el.classList.toggle('selected', on);
      el.setAttribute('aria-selected', String(on));
      if (on) active = el;
    });
    // The popup (listbox / "No matches") is visible for as long as the
    // palette is open; with no options there is no active descendant.
    q.setAttribute('aria-expanded', 'true');
    if (active) q.setAttribute('aria-activedescendant', active.id);
    else q.removeAttribute('aria-activedescendant');
    if (scroll) active?.scrollIntoView?.({ block: 'nearest' });
  }

  function highlight() {
    syncSelection(true);
  }

  function move(delta) {
    if (!results.length) return;
    // Wrap at both ends instead of sticking on the first/last item.
    sel = (sel + delta + results.length) % results.length;
    highlight();
  }

  function run(i) {
    const r = results[i];
    if (!r) return;
    closePalette();
    r.run({ search: (query) => window.__vesperaPaletteSearch?.(query) });
  }

  q.addEventListener('input', () => {
    // A new query is a new result list: restart from the best (first)
    // match instead of keeping a stale index into the old list.
    sel = 0;
    render();
  });
  q.addEventListener('keydown', (e) => {
    // Ctrl/Cmd+K toggles the palette closed; stop it here so the global
    // handler cannot immediately reopen (recreate) it.
    if (isPaletteShortcut(e) || ((e.ctrlKey || e.metaKey) && e.key?.toLowerCase() === 'k')) {
      e.preventDefault(); e.stopPropagation();
      suppressOpenUntil = Date.now() + 400;
      closePalette(); return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
    else if (e.key === 'Escape') closePalette();
    // aria-modal dialog with a single focusable control: Tab must not
    // move focus into the page behind the palette.
    else if (e.key === 'Tab') e.preventDefault();
  });
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) closePalette();
  });

  render();
  q.focus();
}

export function closePalette() {
  const overlay = document.getElementById('palette-overlay');
  if (!overlay) return;
  const returnId = overlay.dataset.returnFocus;
  overlay.remove();
  window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
  if (returnId) document.getElementById(returnId)?.focus?.({ preventScroll: true });
}

export function paletteOpen() {
  return !!document.getElementById('palette-overlay');
}

function escape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
