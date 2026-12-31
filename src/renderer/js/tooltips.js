/**
 * Custom tooltips for toolbar / sidebar / titlebar / find bar.
 *
 * Native `title` tooltips in the desktop webview appear after a long,
 * OS-controlled delay, land wherever the OS puts them (often clipped by
 * the window edge or floating over the page), and cannot be clamped.
 * These replace them in the chrome: the native title is suppressed on
 * hover/focus, and ours shows after a short delay, on the side that
 * makes sense for where the control sits, clamped inside the window.
 * Tab rows keep their hover preview card instead of a tooltip.
 */

export function computeTooltipPosition(anchor, tip, viewport, gap = 8, margin = 8) {
  const vw = viewport.width, vh = viewport.height;
  // Side that makes sense: controls in the top chrome get the tooltip
  // below them, the left rail gets it to the right, bottom bars above.
  let side = 'below';
  if (anchor.left < 72 && anchor.top > 72) side = 'right';
  else if (anchor.bottom > vh - 72) side = 'above';
  const fits = {
    below: anchor.bottom + gap + tip.height <= vh - margin,
    above: anchor.top - gap - tip.height >= margin,
    right: anchor.right + gap + tip.width <= vw - margin,
    left: anchor.left - gap - tip.width >= margin,
  };
  if (!fits[side]) {
    side = ['below', 'above', 'right', 'left'].find((s) => fits[s]) || side;
  }
  let left, top;
  if (side === 'below') { left = anchor.left + anchor.width / 2 - tip.width / 2; top = anchor.bottom + gap; }
  else if (side === 'above') { left = anchor.left + anchor.width / 2 - tip.width / 2; top = anchor.top - gap - tip.height; }
  else if (side === 'right') { left = anchor.right + gap; top = anchor.top + anchor.height / 2 - tip.height / 2; }
  else { left = anchor.left - gap - tip.width; top = anchor.top + anchor.height / 2 - tip.height / 2; }
  left = Math.max(margin, Math.min(left, vw - tip.width - margin));
  top = Math.max(margin, Math.min(top, vh - tip.height - margin));
  return { left, top, side };
}

const SCOPE = '#titlebar, #toolbar, #rail, .vtabs, .find-bar, .bookmarks-bar, .rail-reveal, [data-tooltip]';
const SHOW_DELAY = 450;
const WARM_DELAY = 90;

export function initTooltips() {
  let tip = null, timer = null, anchorEl = null, suppressedTitle = null, lastShownAt = 0;

  const hide = (restore = true) => {
    clearTimeout(timer); timer = null;
    if (tip) { tip.remove(); tip = null; window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed')); }
    if (restore && anchorEl && suppressedTitle != null && !anchorEl.getAttribute('title')) {
      anchorEl.setAttribute('title', suppressedTitle);
    }
    anchorEl = null; suppressedTitle = null;
  };

  const show = (el, text) => {
    hide(false);
    anchorEl = el;
    tip = document.createElement('div');
    tip.className = 'vespera-tooltip';
    tip.setAttribute('role', 'tooltip');
    tip.textContent = text;
    document.body.appendChild(tip);
    const a = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const pos = computeTooltipPosition(
      { left: a.left, top: a.top, right: a.right, bottom: a.bottom, width: a.width, height: a.height },
      { width: t.width, height: t.height },
      { width: innerWidth, height: innerHeight },
    );
    tip.style.left = pos.left + 'px';
    tip.style.top = pos.top + 'px';
    tip.dataset.side = pos.side;
    requestAnimationFrame(() => tip?.classList.add('show'));
    lastShownAt = Date.now();
    // The native guest must inset around the tooltip, not cover it.
    window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
  };

  const arm = (el) => {
    const text = el.dataset.tooltip || el.getAttribute('title');
    if (!text || !text.trim()) return;
    if (el.closest('.tab, .vtab, .tab-hovercard, dialog, .popover, .menu')) return;
    if (!el.closest(SCOPE)) return;
    if (anchorEl === el && tip) return;
    // Suppress the native tooltip before its delay fires.
    if (el.getAttribute('title')) { suppressedTitle = el.getAttribute('title'); el.removeAttribute('title'); }
    anchorEl = el;
    clearTimeout(timer);
    const delay = Date.now() - lastShownAt < 1200 ? WARM_DELAY : SHOW_DELAY;
    timer = setTimeout(() => { if (anchorEl === el && el.isConnected) show(el, text.trim()); }, delay);
  };

  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[title], [data-tooltip]');
    if (el) arm(el);
  }, true);
  document.addEventListener('pointerout', (e) => {
    if (anchorEl && !anchorEl.contains(e.relatedTarget)) hide();
  }, true);
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest?.('[title], [data-tooltip]');
    if (el && el.matches(':focus-visible')) arm(el);
  });
  document.addEventListener('focusout', () => hide());
  document.addEventListener('pointerdown', () => hide(), true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); }, true);
  window.addEventListener('resize', () => hide());
  window.addEventListener('blur', () => hide());
  return { hide };
}
