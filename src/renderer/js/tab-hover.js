/** Delayed tab hover details; snapshots and process memory are best-effort desktop features.
 *  Every tab gets a cached page snapshot (captured while it is the visible tab), so
 *  previews work for any tab — not just the one you hover and stay on. Moving the
 *  mouse across tabs crossfades the card and slides it to the new tab. */
import { escapeHtml } from './toasts.js';
import { icon } from './icons.js';
import { platform } from './platform.js';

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
  const previewCache = new Map(); // tabId -> { url, image } (URL-keyed: navigation invalidates)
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
    // The guest insets around the card; announce placement (and the
    // end of the slide transition) so the inset tracks the card and
    // restores exactly when it closes.
    window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
    clearTimeout(reposition.settleTimer);
    reposition.settleTimer = setTimeout(
      () => window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed')), 260);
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
      window.dispatchEvent(new window.CustomEvent('vespera:overlay-changed'));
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
    if (src && /^(https?:|data:image\/)/.test(src)) return `<span class="favicon-stack"><span class="favicon-fallback" aria-hidden="true">${icon('globe')}</span><img src="${escapeHtml(src)}" alt="" referrerpolicy="no-referrer" onload="this.previousElementSibling?.remove()" onerror="this.remove()"></span>`;
    return tab._internal ? icon('sparkle') : icon('globe');
  }

  /** Clean fallback when no thumbnail exists: favicon + title + host.
   *  Never a giant letter tile and never a broken-image glyph. */
  function previewFallback(tab) {
    return `<div class="tab-hovercard-placeholder tab-hovercard-site">
      <span class="tab-hovercard-site-icon">${faviconHtml(tab)}</span>
      <strong>${escapeHtml(tab.title || siteLabel(tab.url))}</strong>
      <span>${escapeHtml(siteLabel(tab.url))}</span>
    </div>`;
  }
  function validPreview(image) {
    return typeof image === 'string'
      && /^data:image\/(svg\+xml|png|jpeg|webp)[;,]/.test(image) && image.length <= 600000;
  }
  function previewImg(tab, image) {
    return `<img src="${escapeHtml(image)}" alt="Preview of ${escapeHtml(tab.title)}" referrerpolicy="no-referrer" data-hover-img>`;
  }
  function wirePreviewImg(card, tab) {
    const img = card.querySelector('[data-hover-img]');
    if (img) img.onerror = () => {
      previewCache.delete(tab.id);
      const target = card.querySelector('[data-hover-preview]');
      if (target) target.innerHTML = previewFallback(tab);
    };
  }
  function cachedPreview(tab) {
    const hit = previewCache.get(tab.id);
    return hit && hit.url === tab.url && validPreview(hit.image) ? hit.image : null;
  }

  function fillCard(card, tab, mode, showMemory) {
    const cached = mode === 'preview' ? cachedPreview(tab) : null;
    const preview = mode === 'preview'
      ? `<div class="tab-hovercard-preview" data-hover-preview>${cached
        ? previewImg(tab, cached)
        : previewFallback(tab)}</div>`
      : '';
    const stateLabel = tab.muted ? 'Muted' : tab.audible ? 'Playing audio' : tab.sleeping ? 'Sleeping' : '';
    card.innerHTML = `<div class="tab-hovercard-head"><div class="tab-hovercard-favicon">${faviconHtml(tab)}</div><div class="tab-hovercard-copy"><strong>${escapeHtml(tab.title)}</strong><span>${escapeHtml(siteLabel(tab.url))}</span></div></div>
      ${preview}
      ${stateLabel ? `<div class="tab-hovercard-meta"><span class="tab-hovercard-state">${escapeHtml(stateLabel)}</span></div>` : ''}
      <div class="tab-hovercard-url">${escapeHtml(tab.url)}</div>`;
    wirePreviewImg(card, tab);
  }

  async function ensurePreview(card, tab, mode, token) {
    if (mode !== 'preview') return;
    const target = card.querySelector('[data-hover-preview]');
    if (!target) return;
    const cached = cachedPreview(tab);
    if (cached) {
      target.innerHTML = previewImg(tab, cached);
      wirePreviewImg(card, tab);
      return;
    }
    // Real capture for every tab kind: native guests capture inside the
    // page (guest_capture), internal/preview pages snapshot the DOM.
    // Failure leaves the clean favicon + title fallback in place.
    try {
      const image = await platform.capturePreview(tab.view);
      if (!current || current.token !== token) return;
      if (validPreview(image)) {
        previewCache.set(tab.id, { url: tab.url, image });
        target.innerHTML = previewImg(tab, image);
        wirePreviewImg(card, tab);
        requestAnimationFrame(reposition);
      } else if (!tab._previewRetried) {
        tab._previewRetried = true;
        setTimeout(() => {
          tab._previewRetried = false;
          if (current?.tab?.id === tab.id) ensurePreview(card, tab, mode, token);
        }, 700);
      }
    } catch { /* The page may have navigated mid-capture; fallback stays. */ }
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
    /** Capture (and cache) a snapshot for a tab — called on load and
     *  when the tab comes to the front. Guarded: one capture in flight
     *  per tab, and a fresh same-URL thumbnail is not recaptured. */
    async captureForTab(tab) {
      if (!tab || tab.sleeping || !tab.view) return;
      if (getSettings()?.tabBehavior?.tabHoverMode === 'tooltip') return;
      if (tab._previewCapturing) return;
      const hit = previewCache.get(tab.id);
      if (hit && hit.url === tab.url && Date.now() - (hit.at || 0) < 15000) return;
      tab._previewCapturing = true;
      const urlAtStart = tab.url;
      try {
        const image = await platform.capturePreview(tab.view);
        if (!validPreview(image) || tab.url !== urlAtStart) return;
        previewCache.set(tab.id, { url: urlAtStart, image, at: Date.now() });
        if (current?.tab?.id === tab.id
          && getSettings()?.tabBehavior?.tabHoverMode === 'preview') {
          const target = current.card.querySelector('[data-hover-preview]');
          if (target) {
            target.innerHTML = previewImg(tab, image);
            wirePreviewImg(current.card, tab);
            requestAnimationFrame(reposition);
          }
        }
      } catch { /* The tab navigated mid-capture; the next load retries. */ }
      finally { tab._previewCapturing = false; }
    },
    invalidate(tabId) { previewCache.delete(tabId); },
    hasPreview(tabId) { const hit = previewCache.get(tabId); return Boolean(hit && validPreview(hit.image)); },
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
