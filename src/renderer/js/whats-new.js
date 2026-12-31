/** "What's new" slideshow: shown once after an update, and any time from the Updates page. */
import { icon } from './icons.js';
import { escapeHtml } from './toasts.js';
import { isPrivateSession } from './private-window.js';

const SEEN_KEY = 'vespera.whatsNewSeen';

export const APP_VERSION = '1.4.2';
export const SLIDES = [
  { icon: 'eye', title: 'Real tab previews', body: 'Hovering a tab now shows a real thumbnail of the page — captured inside the tab itself — with a clean favicon and title card when a page cannot be captured.' },
  { icon: 'shield', title: 'Panels that behave', body: 'Shields, downloads, menus, the settings popup and private windows open reliably over pages, the page restores exactly when they close, and window buttons respond instantly.' },
  { icon: 'activity', title: 'Task Manager', body: 'Shift+Esc (or Menu → Task Manager) lists your tabs and extensions with honest memory use — End task closes a tab or disables an extension.' },
  { icon: 'download', title: 'Downloads, like Chrome', body: 'Downloads open in a top-right popover with progress, speed and time left — pause, resume, open or show in folder, with a badge on the toolbar button.' },
  { icon: 'sparkle', title: 'Lighter and tidier', body: 'Vespera 1.4.2 keeps the 1.4.1 trim: it trims duplicated weight from the app, adds an About page, and makes chrome:// and about: addresses land on the right Vespera page.' },
  { icon: 'update', title: 'Silent updates', body: 'Updates download with progress, verify their size, install silently on Windows and reopen Vespera on the new version.' },
  { icon: 'lock', title: 'Passwords, encrypted', body: 'Save sign-ins encrypted on this device, fill them with one click, and manage them in Settings → Passwords. Never in private windows.' },
  { icon: 'puzzle', title: 'Add to Vespera', body: 'Chrome Web Store pages say “Add to Vespera” — one click installs hidden, and page scripts, popup, options and background actually run. Unsupported APIs are flagged on the card.' },
  { icon: 'shield', title: 'Shields up', body: 'Per-site counters and blocked domains, aggressive mode, cookie and fingerprinting controls, custom filters and clear-data ranges.' },
];

/** Numeric dotted-version compare: >0 when a is newer than b. */
export function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}
/** Only a version increase triggers the slideshow — never same/downgrade. */
export function shouldShowWhatsNew(seenVersion, version) {
  return Boolean(seenVersion && version && compareVersions(version, seenVersion) > 0);
}

export function showWhatsNew({ version = '', slides = SLIDES, suppressTourOnDismiss = false } = {}) {
  if (document.querySelector('dialog.whats-new')) return;
  let index = 0;
  const dialog = document.createElement('dialog');
  dialog.className = 'whats-new';
  dialog.setAttribute('aria-labelledby', 'wn-title');
  document.body.appendChild(dialog);

  function paint() {
    const slide = slides[index], last = index === slides.length - 1;
    dialog.innerHTML = `
      <header class="wn-head"><span class="wn-mark">${icon('sparkle')}</span><h2 id="wn-title">What’s new in Vespera${version ? ' ' + escapeHtml(version) : ''}</h2><button class="icon-btn" data-wn="close" aria-label="Close">${icon('x')}</button></header>
      <div class="wn-art" aria-hidden="true"><span class="wn-art-icon">${icon(slide.icon)}</span></div>
      <h3 class="wn-title">${escapeHtml(slide.title)}</h3>
      <p class="wn-body">${escapeHtml(slide.body)}</p>
      <div class="wn-foot">
        <div class="wn-dots" role="tablist" aria-label="Slides">${slides.map((_, i) => `<button class="wn-dot ${i === index ? 'on' : ''}" data-wn-dot="${i}" role="tab" aria-selected="${i === index}" aria-label="Slide ${i + 1} of ${slides.length}"></button>`).join('')}</div>
        <div class="wn-actions">${index > 0 ? '<button class="btn" data-wn="back">Back</button>' : ''}<button class="btn btn-primary" data-wn="next">${last ? 'Done' : 'Next'}</button></div>
      </div>`;
    dialog.querySelector('[data-wn="next"]').focus({ preventScroll: true });
  }
  let dismissed = false;
  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    // Seen is recorded on dismiss, not before, and never from a private
    // window (that would consume the normal profile's update notice).
    if (version && !isPrivateSession()) {
      try {
        const seen = localStorage.getItem(SEEN_KEY);
        if (!seen || compareVersions(version, seen) >= 0) localStorage.setItem(SEEN_KEY, version);
        if (suppressTourOnDismiss) localStorage.setItem('vespera.tourSeen', '1');
      } catch { /* storage unavailable */ }
    }
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else { dialog.removeAttribute('open'); dialog.remove(); }
  }
  dialog.addEventListener('click', (event) => {
    const dot = event.target.closest('[data-wn-dot]');
    if (dot) { index = Number(dot.dataset.wnDot); paint(); return; }
    const act = event.target.closest('[data-wn]')?.dataset.wn;
    if (act === 'close') dismiss();
    else if (act === 'back') { index = Math.max(0, index - 1); paint(); }
    else if (act === 'next') { if (index >= slides.length - 1) dismiss(); else { index++; paint(); } }
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight' && index < slides.length - 1) { index++; paint(); }
    else if (event.key === 'ArrowLeft' && index > 0) { index--; paint(); }
  });
  dialog.addEventListener('close', () => { dismiss(); dialog.remove(); });
  paint();
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

/**
 * Show the slideshow once per version increase. A first install only records
 * the baseline version (the welcome page covers it). Seen/tour-suppression
 * are recorded when the user dismisses, not before, and private windows
 * never trigger or consume the notice.
 */
export function maybeShowWhatsNew(version, { delay = 900 } = {}) {
  if (!version || isPrivateSession()) return;
  let seen = null;
  try { seen = localStorage.getItem(SEEN_KEY); } catch { return; }
  if (!seen) {
    try { localStorage.setItem(SEEN_KEY, version); } catch { /* storage unavailable */ }
    return;
  }
  if (!shouldShowWhatsNew(seen, version)) return; // same version or downgrade
  setTimeout(() => {
    if (isPrivateSession() || document.querySelector('dialog.whats-new')) return;
    // An update slideshow replaces the first-run tour; never show both.
    showWhatsNew({ version, suppressTourOnDismiss: true });
  }, delay);
}
