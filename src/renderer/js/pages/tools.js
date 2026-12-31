import { icon } from '../icons.js';
import { state } from '../state.js';
import { escapeHtml } from '../toasts.js';
import { downloadText } from '../downloads.js';

export function renderReader(container, ctx) {
  const article = ctx.getActiveTab().reader;
  if (!article) { container.innerHTML = '<div class="page"><div class="empty">' + icon('reader') + '<h1>Reader View</h1><p>Open an article page first, then right-click it and choose Reader View.</p><button class="btn btn-primary" id="reader-home">Take me home</button></div></div>'; container.querySelector('#reader-home').onclick = () => ctx.navigate('vespera://newtab'); return; }
  const size = state.settings.readerFontSize || 18;
  container.innerHTML = `<div class="reader-page"><div class="reader-toolbar"><button class="btn btn-ghost" id="reader-back">← Back to page</button><span class="chip">Reader View</span><span class="grow"></span><button class="icon-btn" id="reader-smaller" title="Smaller text">A−</button><output id="reader-size">${size}</output><button class="icon-btn" id="reader-larger" title="Larger text">A+</button><button class="btn btn-ghost" id="reader-font">Serif</button><button class="icon-btn" id="reader-save" title="Save article as text">${icon('download')}</button></div><article class="reader-article"><span class="eyebrow">${escapeHtml(new URL(article.url).hostname)}</span><h1>${escapeHtml(article.title)}</h1><div class="reader-meta">About ${Math.max(1, Math.ceil(article.text.split(/\s+/).length / 220))} min read · Extracted locally</div><div id="reader-text"></div></article></div>`;
  const text = container.querySelector('#reader-text'); text.textContent = article.text;
  const apply = () => { text.style.fontSize = (state.settings.readerFontSize || 18) + 'px'; text.style.fontFamily = state.settings.readerSerif ? 'Georgia, serif' : 'var(--font)'; container.querySelector('#reader-size').textContent = state.settings.readerFontSize || 18; container.querySelector('#reader-font').textContent = state.settings.readerSerif ? 'Sans serif' : 'Serif'; };
  apply();
  container.querySelector('#reader-back').onclick = () => ctx.back();
  container.querySelector('#reader-smaller').onclick = () => { state.set('readerFontSize', Math.max(14, (state.settings.readerFontSize || 18) - 2)); apply(); };
  container.querySelector('#reader-larger').onclick = () => { state.set('readerFontSize', Math.min(30, (state.settings.readerFontSize || 18) + 2)); apply(); };
  container.querySelector('#reader-font').onclick = () => { state.set('readerSerif', !state.settings.readerSerif); apply(); };
  container.querySelector('#reader-save').onclick = () => downloadText(article.title + '\n\n' + article.url + '\n\n' + article.text, 'vespera-article.txt');
}

export function renderNotFound(container, ctx) {
  container.innerHTML = `<div class="page"><div class="empty">${icon('globe')}<h1>That Vespera page doesn’t exist.</h1><p>Check the address, or open one of these:</p><div class="row" style="gap:8px;justify-content:center;flex-wrap:wrap"><button class="btn btn-primary" id="notfound-home">Home</button><button class="btn" data-nf="vespera://settings">Settings</button><button class="btn" data-nf="vespera://history">History</button><button class="btn" data-nf="vespera://downloads">Downloads</button><button class="btn" data-nf="vespera://about">About Vespera</button></div></div></div>`;
  container.querySelector('#notfound-home').onclick = () => ctx.navigate('vespera://newtab');
  container.querySelectorAll('[data-nf]').forEach((btn) => { btn.onclick = () => ctx.navigate(btn.dataset.nf); });
}
