/** First-run product tour: one compact centred card, shown once per device. */
import { icon } from './icons.js';
import { state } from './state.js';
import { SEARCH_ENGINES } from '../../shared/privacy-utils.mjs';
import { escapeHtml } from './toasts.js';
import { isPrivateSession } from './private-window.js';

const SEEN_KEY = 'vespera.tourSeen';
let tourPrivateOverride = false;

/** Private windows are temporary, so they never mark the tour as seen. */
export function setTourPrivate(value) {
  tourPrivateOverride = Boolean(value);
}
function tourIsPrivate() {
  return tourPrivateOverride || isPrivateSession();
}

function tourSteps() {
  const engine = SEARCH_ENGINES[state.settings.searchEngine] || SEARCH_ENGINES.startpage;
  const shields = state.settings.shields || {};
  const blocking = [shields.blockTrackers ? 'trackers' : '', shields.blockAds ? 'ads' : ''].filter(Boolean).join(' + ');
  return [
    {
      icon: 'sparkle',
      title: 'A quick tour of Vespera',
      body: 'Here is where the essentials live. This tour opens once, then stays out of your way.',
      facts: [],
    },
    {
      icon: 'search',
      title: 'Search is ready to go',
      body: 'Type a question in the address bar to search, or type an address to open it. The same box is on the home page.',
      facts: [['Search engine', engine.name], ['Focus address bar', 'Ctrl+L']],
    },
    {
      icon: 'split',
      title: 'Tabs and groups',
      body: 'New tabs open beside the current one. Drag a tab onto another to group them, and right-click a group for its menu.',
      facts: [['New tab', 'Ctrl+T'], ['Reopen closed tab', 'Ctrl+Shift+T']],
    },
    {
      icon: 'shield',
      title: 'Privacy is on by default',
      body: 'Shields block known trackers and ads, and clean tracking parameters from the links you follow. Adjust any of it in Settings.',
      facts: [['Shields', shields.enabled ? 'On' : 'Off'], ['Blocking', blocking || 'Off']],
    },
    {
      icon: 'puzzle',
      title: 'Extensions, when you want them',
      body: 'Install compatible extensions from the Web Store, a package, or an unpacked folder — Vespera supports a subset of Chrome extension APIs. They stay off in private windows, and this intro shows only once.',
      facts: [['Manage extensions', 'vespera://extensions'], ['Private windows', 'Extensions off']],
    },
    {
      icon: 'bolt',
      title: 'Stays light as you work',
      body: 'Memory saver puts idle tabs to sleep and wakes them the moment you click. Everything here is adjustable later.',
      facts: [['Memory saver', state.settings.memorySaver === false ? 'Off' : `After ${state.settings.memorySaverMinutes || 15} min`], ['Open Settings', 'Ctrl+,']],
    },
  ];
}

export function showTour() {
  if (document.querySelector('dialog.vespera-tour')) return;
  const steps = tourSteps();
  let index = 0;
  const dialog = document.createElement('dialog');
  dialog.className = 'vespera-tour';
  dialog.setAttribute('aria-labelledby', 'tour-title');
  document.body.appendChild(dialog);

  function paint() {
    const step = steps[index], last = index === steps.length - 1;
    dialog.innerHTML = `
      <div class="tour-head"><span class="tour-mark">${icon(step.icon)}</span><span class="tour-kicker">Vespera tour</span><button class="icon-btn" data-tour="close" aria-label="Close tour">${icon('x')}</button></div>
      <h2 class="tour-title" id="tour-title">${escapeHtml(step.title)}</h2>
      <p class="tour-body">${escapeHtml(step.body)}</p>
      ${step.facts.length ? `<dl class="tour-facts">${step.facts.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>` : ''}
      <div class="tour-foot">
        <div class="tour-dots" aria-hidden="true">${steps.map((_, i) => `<span class="${i === index ? 'on' : ''}"></span>`).join('')}</div>
        <div class="tour-actions"><button class="btn btn-ghost" data-tour="skip">${last ? 'Close' : 'Skip'}</button>${last ? '<button class="btn btn-primary" data-tour="done">Start browsing</button>' : '<button class="btn btn-primary" data-tour="next">Next</button>'}</div>
      </div>`;
    dialog.querySelector('.tour-actions .btn-primary').focus({ preventScroll: true });
  }

  let dismissed = false;
  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    // Seen is recorded on dismiss, not before: closing Vespera mid-tour
    // (or never reaching the tour) must not silently consume it.
    if (!tourIsPrivate()) {
      try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* storage unavailable */ }
    }
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else { dialog.removeAttribute('open'); dialog.remove(); }
  }
  dialog.addEventListener('click', (event) => {
    const act = event.target.closest('[data-tour]')?.dataset.tour;
    if (!act) return;
    if (act === 'next') { index = Math.min(steps.length - 1, index + 1); paint(); }
    else if (act === 'close' || act === 'skip' || act === 'done') dismiss();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight' && index < steps.length - 1) { index++; paint(); }
    else if (event.key === 'ArrowLeft' && index > 0) { index--; paint(); }
  });
  dialog.addEventListener('close', () => { dismiss(); dialog.remove(); });
  paint();
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

/** Show the tour the first time this device opens Vespera; never again unless replayed. */
export function maybeShowTour({ delay = 1600 } = {}) {
  if (tourIsPrivate()) return;
  let seen = null;
  try { seen = localStorage.getItem(SEEN_KEY); } catch { return; }
  if (seen) return;
  // Do not mark seen here: showTour records it when the user dismisses.
  setTimeout(() => {
    if (tourIsPrivate()) return;
    try { if (localStorage.getItem(SEEN_KEY)) return; } catch { return; }
    if (!document.querySelector('dialog.whats-new') && !document.querySelector('dialog.vespera-tour')) showTour();
  }, delay);
}
