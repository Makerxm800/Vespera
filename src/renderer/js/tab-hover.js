/** Delayed tab hover details; snapshots and process memory are best-effort desktop features.
 *  Every tab gets a cached page snapshot (captured while it is the visible tab), so
 *  previews work for any tab — not just the one you hover and stay on. Moving the
 *  mouse across tabs crossfades the card and slides it to the new tab. */
import { escapeHtml } from './toasts.js';
import { icon } from './icons.js';
import { platform } from './platform.js';
import { INTERNAL_PAGES, internalPageKey } from '../../shared/privacy-utils.mjs';

function siteLabel(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'vespera:' ? `Vespera · ${parsed.hostname || 'browser page'}` : parsed.hostname;
  } catch { return url; }
}

function formatMemory(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function applyCardClass(card, mode) {
  card.className = `tab-hovercard${mode === 'tooltip' ? ' is-tooltip' : ''}${mode === 'preview' ? ' has-preview' : ''}`;
}

/** Snapshot a tab while it is the visible tab; every tab can then show a preview. */
export function initTabHover(tabs, getSettings) {
  let timer = null;
  let leaveTimer = null;
  let current = null;
  let generation = 0;
  const previewCache = new Map(); // tabId -> dataURL
  const lists = [tabs.strip, tabs.vlist].filter(Boolean);
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches
    || document.documentElement.dataset.effects === 'lite';

  function reposition() {
    if (!current) return;
    const { row, card } = current;
    if (!row.isConnected) return close();
    const anchor = row.getBoundingClientRect();
    const bounds = card.getBoundingClientRect();
    const viewportWidth = window.innerWidth, viewportHeight = window.innerHeight;
    const width = Math.min(bounds.width || 248, Math.max(160, viewportWidth - 20)), height = bounds.height || 100, gap = 9, edge = 10;
    const vertical = row.classList.contains('vtab');
    let left = vertical ? anchor.right + gap : anchor.left;
    let top = vertical ? anchor.top + (anchor.height - height) / 2 : anchor.bottom + gap;
    if (top + height > viewportHeight - edge) top = anchor.top - height - gap;
    if (left + width > viewportWidth - edge) left = vertical ? anchor.left - width - gap : viewportWidth - width - edge;
    // Clamp both axes after flipping. This also handles very small windows and
    // keeps the entire scrollable card inside the viewport.
    left = Math.max(edge, Math.min(left, Math.max(edge, viewportWidth - width - edge)));
    top = Math.max(edge, Math.min(top, Math.max(edge, viewportHeight - height - edge)));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.visibility = 'visible';
  }

  function close() {
    clearTimeout(timer);
    clearTimeout(leaveTimer);
    timer = null;
    leaveTimer = null;
    generation++;
    if (current) {
      current.card.remove();
      current = null;
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    }
  }

  function faviconHtml(tab) {
    let src = tab.favicon;
    if (!src) { try { const u=new URL(tab.url); if (u.protocol==='https:'||u.protocol==='http:') src=`${u.origin}/favicon.ico`; } catch {} }
    const letter = (()=>{ try { return (new URL(tab.url).hostname.replace(/^www\./,'')[0]||'V').toUpperCase(); } catch { return 'V'; } })();
    // Same overlay stack as the tab strip: icon over letter, load
    // removes the letter, error removes the icon and shows the letter.
    if (src && /^(https?:|data:image\/)/.test(src)) return `<span class="favicon-stack"><span class="favicon-fallback favicon-letter" aria-hidden="true">${letter}</span><img src="${escapeHtml(src)}" alt="" referrerpolicy="no-referrer" onload="this.previousElementSibling?.remove()" onerror="this.remove()"></span>`;
    return tab._internal
      ? icon(INTERNAL_PAGES[internalPageKey(tab.url)]?.icon || 'sparkle')
      : `<span class="favicon-letter" aria-hidden="true">${letter}</span>`;
  }

  function sitePreviewPlaceholder(tab, message) {
    return `<div class="tab-hovercard-site-placeholder">
      <div class="tab-hovercard-site-identity"><div class="tab-hovercard-site-icon">${faviconHtml(tab)}</div><div><strong>${escapeHtml(tab.title)}</strong><span>${escapeHtml(siteLabel(tab.url))}</span></div></div>
      <p>${escapeHtml(message)}</p>
    </div>`;
  }

  function fillCard(card, tab, mode, showMemory) {
    const cached = mode === 'preview' ? previewCache.get(tab.id) : null;
    const previewMessage = !tab._internal && platform.isDesktop && !tab.view?.querySelector?.('.preview-frame')
      ? 'Live snapshots are not available for native website tabs.'
      : 'Preparing a page preview…';
    const preview = mode === 'preview'
      ? `<div class="tab-hovercard-preview" data-hover-preview>${cached
        ? `<img src="${escapeHtml(cached)}" alt="Preview of ${escapeHtml(tab.title)}" referrerpolicy="no-referrer">`
        : sitePreviewPlaceholder(tab, previewMessage)}</div>`
      : '';
    const stateLabel = tab.muted ? 'Muted' : tab.audible ? 'Playing audio' : tab.sleeping ? 'Sleeping' : '';
    card.innerHTML = `<div class="tab-hovercard-head"><div class="tab-hovercard-favicon">${faviconHtml(tab)}</div><div class="tab-hovercard-copy"><strong>${escapeHtml(tab.title)}</strong><span>${escapeHtml(siteLabel(tab.url))}</span></div></div>
      ${preview}
      ${stateLabel ? `<div class="tab-hovercard-meta"><span class="tab-hovercard-state">${escapeHtml(stateLabel)}</span></div>` : ''}
      <div class="tab-hovercard-url">${escapeHtml(tab.url)}</div>`;
  }

  async function ensurePreview(card, tab, mode, token) {
    if (mode !== 'preview') return;
    const target = card.querySelector('[data-hover-preview]');
    if (!target) return;
    const cached = previewCache.get(tab.id);
    if (cached) {
      target.innerHTML = `<img src="${escapeHtml(cached)}" alt="Preview of ${escapeHtml(tab.title)}" referrerpolicy="no-referrer">`;
      return;
    }
    if (!tab._internal && platform.isDesktop && !tab.view?.querySelector?.('.preview-frame')) return; // native view cannot be DOM-captured: favicon+title site card stays
    // Capture on demand when no automatic snapshot exists yet; if the page
    // wasn't ready, retry once shortly after so hover previews still appear.
    try {
      const image = await platform.capturePreview(tab.view);
      if (!current || current.token !== token) return;
      if (image) {
        previewCache.set(tab.id, image);
        target.innerHTML = `<img src="${escapeHtml(image)}" alt="Preview of ${escapeHtml(tab.title)}" referrerpolicy="no-referrer">`; requestAnimationFrame(reposition);
      } else if (!tab._previewRetried) {
        tab._previewRetried = true;
        setTimeout(() => {
          tab._previewRetried = false;
          if (current?.tab?.id === tab.id) ensurePreview(card, tab, mode, token);
        }, 600);
      } else {
        tab._previewRetried = false;
        target.innerHTML = sitePreviewPlaceholder(tab, 'A page snapshot is not available in this browser view.');
      }
    } catch { /* The page may have navigated mid-capture. */ }
  }

  async function fetchMemory(card, tab, token) {
    const info = await platform.memoryInfo(tab.view);
    if (!current || current.token !== token) return;
    const target = card.querySelector('[data-hover-memory]');
    if (target) target.textContent = !info
      ? (platform.isDesktop ? 'App memory unavailable' : 'Memory unavailable in this browser')
      : `~${formatMemory(info.bytes)} ${info.label}`;
    reposition();
  }

  async function show(row, { reuse = false } = {}) {
    const tab = tabs.tabs.find((item) => item.id === row.dataset.id);
    if (!tab) return;
    cancelLeave();
    const behavior = getSettings()?.tabBehavior || {};
    const mode = behavior.tabHoverMode || 'card';
    const showMemory = behavior.memoryUsageOnHover !== false;
    if (mode === 'tooltip' && !showMemory) return;

    const token = ++generation;
    if (reuse && current?.card?.isConnected && current.token !== token) {
      // The pointer moved to another tab: keep the card, crossfade its contents
      // and slide it to the new tab instead of tearing it down.
      const card = current.card;
      card.classList.add('is-leaving');
      await wait(reduce() ? 0 : 100);
      card.classList.remove('is-leaving');
      fillCard(card, tab, mode, showMemory);
      applyCardClass(card, mode);
      card.classList.add('is-switching');
      setTimeout(() => card.classList.remove('is-switching'), 220);
      current = { tab, row, card, token };
      reposition();
      ensurePreview(card, tab, mode, token);
      if (showMemory) fetchMemory(card, tab, token);
      return;
    }
    close();
    const card = document.createElement('div');
    applyCardClass(card, mode);
    card.setAttribute('role', 'tooltip');
    card.setAttribute('aria-label', `${tab.title}, ${siteLabel(tab.url)}`);
    card.style.visibility = 'hidden';
    card.addEventListener('pointerenter', onCardPointerEnter);
    card.addEventListener('pointerleave', onCardPointerLeave);
    fillCard(card, tab, mode, showMemory);
    document.body.appendChild(card);
    current = { tab, row, card, token };
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    ensurePreview(card, tab, mode, token);
    if (showMemory) fetchMemory(card, tab, token);
  }

  function schedule(row) {
    if (!row) return;
    const behavior = getSettings()?.tabBehavior || {};
    if ((behavior.tabHoverMode || 'card') === 'tooltip' && behavior.memoryUsageOnHover === false) return;
    if (current?.row === row) return;
    clearTimeout(leaveTimer);
    const hoverMode = behavior.tabHoverMode || 'card';
    timer = setTimeout(() => { timer = null; show(row, { reuse: Boolean(current?.card?.isConnected) && !reduce() }); }, hoverMode === 'tooltip' ? 120 : 190);
  }

  function inStrip(node) {
    return Boolean(node && node.closest?.('#tabstrip,#vtabs-list'));
  }

  function inHoverSurface(node) {
    return inStrip(node) || Boolean(node && current?.card && (node === current.card || current.card.contains(node)));
  }

  function cancelLeave() {
    clearTimeout(leaveTimer);
    leaveTimer = null;
  }

  function scheduleLeave(delay = 320) {
    cancelLeave();
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      close();
    }, delay);
  }

  function onCardPointerEnter() { cancelLeave(); }
  function onCardPointerLeave(event) {
    if (inHoverSurface(event.relatedTarget)) cancelLeave();
    else scheduleLeave();
  }

  function onPointerOver(event) {
    if (event.pointerType === 'touch') return;
    const row = event.target.closest('[data-id]');
    if (row && !row.contains(event.relatedTarget)) schedule(row);
  }
  let pointerMoving = false;
  function onPointerMove(event) {
    if (!current?.card?.isConnected) return;
    if (event.pointerType === 'touch') return;
    if (current.card.contains(event.target)) return;
    if (pointerMoving) return;
    pointerMoving = true;
    requestAnimationFrame(() => { pointerMoving = false; reposition(); });
  }
  function onPointerOut(event) {
    const row = event.target.closest('[data-id]');
    if (!row || row.contains(event.relatedTarget)) return;
    if (inHoverSurface(event.relatedTarget)) cancelLeave();
    else scheduleLeave();
  }
  // A hover card floats above the tab strip. Menus, popovers and the command
  // palette are siblings with a lower stacking context, so the card must step
  // aside the moment one of them opens — otherwise it silently swallows clicks
  // aimed at menu items underneath it.
  function onDocumentPointerDown(event) {
    if (current && !current.card.contains(event.target)) close();
  }
  function onDocumentContextMenu(event) {
    if (current && !current.card.contains(event.target)) close();
  }
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  document.addEventListener('contextmenu', onDocumentContextMenu, true);

  function onFocusIn(event) {
    const row = event.target.closest('[data-id]');
    if (row) schedule(row);
  }
  function onFocusOut(event) {
    const row = event.target.closest('[data-id]');
    if (row && !row.contains(event.relatedTarget)) {
      if (inHoverSurface(event.relatedTarget)) cancelLeave();
      else close();
    }
  }

  for (const list of lists) {
    list.addEventListener('pointerover', onPointerOver);
    list.addEventListener('pointerout', onPointerOut);
    list.addEventListener('pointermove', onPointerMove);
    list.addEventListener('focusin', onFocusIn);
    list.addEventListener('focusout', onFocusOut);
  }
  return {
    close,
    /** Capture (and cache) a snapshot for a tab — called when it is active. */
    async captureForTab(tab) {
      if (!tab || tab._internal || !platform.isDesktop) return;
      try {
        const image = await platform.capturePreview(tab.view);
        if (!image) {
          // A just-loaded page may need one short retry. Never spin if a page
          // or the browser view cannot be captured.
          if (!tab._previewAutoRetried) {
            tab._previewAutoRetried = true;
            clearTimeout(tab._previewRetryTimer);
            tab._previewRetryTimer = setTimeout(() => {
              delete tab._previewRetryTimer;
              this.captureForTab(tab);
            }, 700);
          } else {
            tab._previewAutoRetried = false;
          }
          return;
        }
        tab._previewAutoRetried = false;
        previewCache.set(tab.id, image);
        if (current?.tab?.id === tab.id) {
          const target = current.card.querySelector('[data-hover-preview]');
          if (target && getSettings()?.tabBehavior?.tabHoverMode === 'preview') {
            target.innerHTML = `<img src="${escapeHtml(image)}" alt="Preview of ${escapeHtml(tab.title)}" referrerpolicy="no-referrer">`; requestAnimationFrame(reposition);
            reposition();
          }
        }
      } catch { /* The tab navigated mid-capture; the next activation retries. */ }
    },
    hasPreview(tabId) { return previewCache.has(tabId); },
    destroy() {
      close();
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
      document.removeEventListener('contextmenu', onDocumentContextMenu, true);
      for (const list of lists) {
        list.removeEventListener('pointerover', onPointerOver);
        list.removeEventListener('pointerout', onPointerOut);
        list.removeEventListener('pointermove', onPointerMove);
        list.removeEventListener('focusin', onFocusIn);
        list.removeEventListener('focusout', onFocusOut);
      }
    },
  };
}
