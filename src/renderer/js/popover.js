/** One dismissible, viewport-clamped popover at a time. */
let current = null;
export function closePopover() { current?.close(); }
/** Close only if the open popover matches — callers must not remove the
 *  element directly, or `current`, aria-expanded, listeners and onClose
 *  bookkeeping are left behind (the old closeShields bug). */
export function closePopoverMatching(className) {
  if (current?.el?.classList.contains(className)) { current.close(); return true; }
  return false;
}
export function popoverOpen(className) {
  return className ? Boolean(current?.el?.classList.contains(className)) : Boolean(current);
}
export function openPopover(anchor, html, { className = 'menu', label = 'Menu', onClose, align = 'end', toggleKey = null } = {}) {
  // One overlay at a time, and toggle must work every time: a stale
  // `current` whose element was already removed must not eat the next
  // open as a "toggle close" (extension popup only opened once).
  if (current && !current.el.isConnected) current = null;
  const sameToggle = current && (current.anchor === anchor
    || (toggleKey && current.toggleKey === toggleKey));
  if (sameToggle) { closePopover(); return null; }
  // Capture the anchor rect BEFORE closing the previous overlay: the
  // anchor may live inside it (extension details inside the extensions
  // menu) and would report a 0,0 rect once detached.
  const anchorRect = anchor.getBoundingClientRect();
  closePopover();
  const el = document.createElement('div');
  el.className = className;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', label);
  el.innerHTML = html;
  document.body.appendChild(el);
  anchor.setAttribute('aria-expanded', 'true');
  const place = () => {
    const live = anchor.isConnected ? anchor.getBoundingClientRect() : anchorRect;
    const r = live.width || live.height ? live : anchorRect;
    const margin = 8, gap = 7;
    const width = el.offsetWidth;
    const wantedLeft = align === 'context' ? r.left : r.right - width;
    let wantedTop = align === 'context' ? r.top : r.bottom + gap;
    if (align !== 'context') {
      const below = Math.max(120, innerHeight - r.bottom - gap - margin);
      const above = Math.max(120, r.top - gap - margin);
      const useAbove = el.offsetHeight > below && above > below;
      el.style.maxHeight = (useAbove ? above : below) + 'px';
      el.style.overflowY = 'auto';
      wantedTop = useAbove ? Math.max(margin, r.top - gap - el.offsetHeight) : r.bottom + gap;
    }
    const height = el.offsetHeight;
    el.style.left = Math.max(margin, Math.min(wantedLeft, innerWidth - width - margin)) + 'px';
    el.style.top = Math.max(margin, Math.min(wantedTop, innerHeight - height - margin)) + 'px';
  };
  el.style.maxWidth = 'calc(100vw - 16px)';
  place();
  // Re-place once layout/fonts settle, then re-announce so the guest
  // inset matches the final rect (search-tabs menu clipped on open).
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { if (el.isConnected) { place(); window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed')); } });
  // Announce only after placement: the guest syncs immediately on this
  // event and must read the popover's final rect, not its unplaced one.
  window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
  const controller = new AbortController();
  const opts = { signal: controller.signal };
  const previouslyFocused = document.activeElement;
  let closed = false;
  const close = (restoreFocus = true) => {
    if (closed) return; // onClose (e.g. Shields' deferred reload) fires once
    closed = true;
    controller.abort(); el.remove(); anchor.setAttribute('aria-expanded', 'false');
    window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
    if (current?.el === el) current = null;
    onClose?.();
    if (restoreFocus && previouslyFocused?.isConnected && el.contains(document.activeElement) === false && document.activeElement === document.body) previouslyFocused.focus?.({ preventScroll: true });
  };
  current = { el, anchor, close, toggleKey };
  document.addEventListener('pointerdown', (e) => {
    if (!e.composedPath().includes(el) && !e.composedPath().includes(anchor)) close();
  }, opts);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); anchor.focus?.({ preventScroll: true }); }
    if (e.key === 'Tab') {
      const buttons = [...el.querySelectorAll('button:not(:disabled),input,select,a[href]')].filter((n) => n.offsetParent !== null);
      if (!buttons.length) return;
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const buttons = [...el.querySelectorAll('button:not(:disabled),input,select')];
      if (!buttons.length) return;
      e.preventDefault();
      const i = buttons.indexOf(document.activeElement);
      buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
    }
  }, opts);
  window.addEventListener('resize', close, opts);
  el.addEventListener('click', (e) => { if (e.target.closest('[data-dismiss]')) close(); });
  el.querySelector('button,input,select')?.focus({ preventScroll: true });
  return { el, close };
}
