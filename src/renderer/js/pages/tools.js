import { icon } from '../icons.js';
import { state } from '../state.js';
import { escapeHtml } from '../toasts.js';
import { downloadText } from '../downloads.js';
import { buildSearchUrl, encodeSearchQuery } from '../../../shared/privacy-utils.mjs';

const MAX_PREVIEW_SEARCH_LENGTH = 256;

function safePreviewQuery(value) {
  const text = String(value ?? '').trim();
  let result = '';
  for (const character of text) {
    if (result.length + character.length > MAX_PREVIEW_SEARCH_LENGTH) break;
    const point = character.codePointAt(0);
    result += point >= 0xd800 && point <= 0xdfff ? '\uFFFD' : character;
  }
  return result;
}

export function renderReader(container, ctx) {
  const article = ctx.getActiveTab().reader;
  if (!article) { container.innerHTML = '<div class="page"><h1>Reader View</h1><p>Open an article, then choose Reader View from the Extensions page or command palette.</p></div>'; return; }
  const size = state.settings.readerFontSize || 18;
  container.innerHTML = `<div class="reader-page"><div class="reader-toolbar"><button class="btn btn-ghost" id="reader-back">← Back to page</button><span class="chip">Reader View</span><span class="grow"></span><button class="icon-btn" id="reader-smaller" title="Smaller text">A−</button><output id="reader-size">${size}</output><button class="icon-btn" id="reader-larger" title="Larger text">A+</button><button class="btn btn-ghost" id="reader-font">Serif</button><button class="icon-btn" id="reader-save" title="Save article as text">${icon('download')}</button></div><article class="reader-article"><span class="eyebrow">${escapeHtml(new URL(article.url).hostname)}</span><h1>${escapeHtml(article.title)}</h1><div class="reader-meta">About ${Math.max(1, Math.ceil(article.text.split(/\s+/).length / 220))} min read · Extracted locally${window.vespera ? '' : ' by the preview service'}</div><div id="reader-text"></div></article></div>`;
  const text = container.querySelector('#reader-text'); text.textContent = article.text;
  const apply = () => { text.style.fontSize = (state.settings.readerFontSize || 18) + 'px'; text.style.fontFamily = state.settings.readerSerif ? 'Georgia, serif' : 'var(--font)'; container.querySelector('#reader-size').textContent = state.settings.readerFontSize || 18; container.querySelector('#reader-font').textContent = state.settings.readerSerif ? 'Sans serif' : 'Serif'; };
  apply();
  container.querySelector('#reader-back').onclick = () => ctx.back();
  container.querySelector('#reader-smaller').onclick = () => { state.set('readerFontSize', Math.max(14, (state.settings.readerFontSize || 18) - 2)); apply(); };
  container.querySelector('#reader-larger').onclick = () => { state.set('readerFontSize', Math.min(30, (state.settings.readerFontSize || 18) + 2)); apply(); };
  container.querySelector('#reader-font').onclick = () => { state.set('readerSerif', !state.settings.readerSerif); apply(); };
  container.querySelector('#reader-save').onclick = () => downloadText(article.title + '\n\n' + article.url + '\n\n' + article.text, 'vespera-article.txt');
}

export function renderSearch(container, ctx) {
  const rawQuery = new URL(ctx.getActiveTab().url, 'http://vespera.internal').searchParams.get('q') || '';
  const query = safePreviewQuery(rawQuery);
  const fullWeb = buildSearchUrl(query, state.settings.searchEngine, state.settings.customSearchEngines);
  container.innerHTML = `<div class="page search-page"><span class="eyebrow">HOSTED WEB PREVIEW</span><h1 class="page-title">Explore something new.</h1><p class="page-sub">This live preview searches public GitHub repositories. For general web results, use the full-web link below.</p>
    <form class="row" id="preview-search-form"><input class="input grow" id="preview-search-input" maxlength="${MAX_PREVIEW_SEARCH_LENGTH}" value="${escapeHtml(query)}" placeholder="Search projects, tools, and ideas…" aria-label="Search GitHub repositories"><button class="btn btn-primary" type="submit">${icon('search')} Search</button></form>
    <div class="row" style="margin:16px 0;flex-wrap:wrap"><span class="chip chip-accent">GitHub repositories</span><span class="grow"></span><a class="text-btn" href="${escapeHtml(fullWeb)}" target="_blank" rel="noopener noreferrer">Search the full web ↗</a></div><div id="preview-results"><div class="empty">Enter a topic to start exploring.</div></div></div>`;
  container.querySelector('#preview-search-form').onsubmit = (e) => {
    e.preventDefault();
    const nextQuery = safePreviewQuery(container.querySelector('#preview-search-input').value);
    if (nextQuery) ctx.navigate('vespera://search?q=' + encodeSearchQuery(nextQuery));
  };
  const controller = new AbortController();
  if (query) {
    const results = container.querySelector('#preview-results');
    results.innerHTML = '<div class="empty"><div class="spinner"></div>Searching GitHub…</div>';
    const apiUrl = new URL('https://api.github.com/search/repositories');
    apiUrl.searchParams.set('q', query);
    apiUrl.searchParams.set('per_page', '10');
    const requestUrl = '/proxy?vp=0&url=' + encodeURIComponent(apiUrl.href);
    fetch(requestUrl, { signal: controller.signal }).then(async (response) => {
      let data = {};
      try { data = await response.json(); } catch { /* handled as a readable API error below */ }
      if (!response.ok) {
        const message = typeof data.message === 'string' ? data.message : 'Search is temporarily unavailable.';
        throw new Error(response.status === 403
          ? 'GitHub’s preview search limit was reached. Try again shortly or use the full-web link.'
          : message);
      }
      if (!data || typeof data !== 'object' || !Array.isArray(data.items)) {
        throw new Error('GitHub returned an unreadable search response. Please try again.');
      }
      return data;
    }).then((data) => {
      if (!results.isConnected) return;
      const items = data.items.filter((repo) => repo && typeof repo === 'object');
      const count = Number(data.total_count);
      const total = Number.isFinite(count) ? Math.max(0, count) : items.length;
      const cards = items.map((repo = {}) => {
        const updatedAt = Date.parse(repo.updated_at || '');
        const updated = Number.isFinite(updatedAt) ? new Date(updatedAt).toLocaleDateString() : 'Unknown date';
        const stars = Number(repo.stargazers_count);
        const starCount = Number.isFinite(stars) ? Math.max(0, stars) : 0;
        return `<article class="search-result"><div class="small muted">${escapeHtml(repo.full_name)}</div><button class="search-result-title" data-result-url="${escapeHtml(repo.html_url)}">${escapeHtml(repo.name)} ${icon('external')}</button><p>${escapeHtml(repo.description || 'Explore this project on GitHub.')}</p><div class="row"><span class="chip">★ ${starCount.toLocaleString()}</span>${repo.language ? `<span class="chip">${escapeHtml(repo.language)}</span>` : ''}<span class="small faint">Updated ${updated}</span></div></article>`;
      }).join('');
      results.innerHTML = `<p class="small muted" style="margin-bottom:16px">${total.toLocaleString()} repositories found · showing ${items.length}</p>` + (cards || '<div class="empty">No repositories found. Try a broader topic.</div>');
      results.querySelectorAll('[data-result-url]').forEach((button) => button.onclick = () => ctx.navigate(button.dataset.resultUrl));
    }).catch((err) => {
      if (err.name !== 'AbortError' && results.isConnected) results.innerHTML = `<div class="empty">${icon('warning')}<p>${escapeHtml(err.message || 'Search is temporarily unavailable.')}</p><a class="btn" href="${escapeHtml(fullWeb)}" target="_blank" rel="noopener noreferrer">Open full-web search</a></div>`;
    });
  }
  return () => controller.abort();
}
/** Native web results for proxy-rendered browsing.
 *
 *  Pages fetched through the sandbox lose their origin, so a search engine's
 *  JavaScript cannot build a results list and the tab shows an empty shell.
 *  Bing's public RSS feed is plain XML, so Vespera renders the same results
 *  itself: readable cards, real links, and a full-web escape hatch. */
export function renderWebSearch(container, ctx) {
  const rawQuery = new URL(ctx.getActiveTab().url, 'http://vespera.internal').searchParams.get('q') || '';
  const query = safePreviewQuery(rawQuery);
  const fullWeb = buildSearchUrl(query, state.settings.searchEngine, state.settings.customSearchEngines);
  container.innerHTML = `<div class="page search-page web-search-page"><span class="eyebrow">WEB RESULTS</span><h1 class="page-title">${query ? `Results for “${escapeHtml(query)}”` : 'Search the web.'}</h1><p class="page-sub">Vespera fetches these results from Bing's public feed and renders them itself, without running the search page's scripts or trackers. Your chosen search engine still decides the full-web link.</p>
    <form class="row" id="web-search-form"><input class="input grow" id="web-search-input" maxlength="${MAX_PREVIEW_SEARCH_LENGTH}" value="${escapeHtml(query)}" placeholder="Search the web…" aria-label="Search the web"><button class="btn btn-primary" type="submit">${icon('search')} Search</button></form>
    <div class="row" style="margin:16px 0;flex-wrap:wrap"><span class="chip chip-accent">Web results · Bing feed</span><span class="grow"></span><a class="text-btn" href="${escapeHtml(fullWeb)}" target="_blank" rel="noopener noreferrer">Open this search in your browser ↗</a></div><div id="web-results"><div class="empty">Enter a topic to start searching.</div></div></div>`;
  container.querySelector('#web-search-form').onsubmit = (e) => {
    e.preventDefault();
    const nextQuery = safePreviewQuery(container.querySelector('#web-search-input').value);
    if (nextQuery) ctx.navigate('vespera://websearch?q=' + encodeSearchQuery(nextQuery));
  };
  const controller = new AbortController();
  if (query) {
    const results = container.querySelector('#web-results');
    results.innerHTML = '<div class="empty"><div class="spinner"></div>Searching the web…</div>';
    const feed = 'https://www.bing.com/search?q=' + encodeSearchQuery(query) + '&format=rss';
    fetch('/proxy?url=' + encodeURIComponent(feed), { signal: controller.signal }).then(async (response) => {
      const body = await response.text();
      if (!response.ok) throw new Error(response.status === 403
        ? 'Web search is unavailable right now. Try again shortly.'
        : 'Web search is temporarily unavailable.');
      const doc = new DOMParser().parseFromString(body, 'text/xml');
      if (doc.querySelector('parsererror')) throw new Error('The search service returned an unreadable response. Please try again.');
      return [...doc.querySelectorAll('item')].map((item) => ({
        title: item.querySelector('title')?.textContent?.trim() || '',
        link: item.querySelector('link')?.textContent?.trim() || '',
        description: item.querySelector('description')?.textContent?.trim() || '',
      })).filter((entry) => entry.title && /^https?:\/\//i.test(entry.link));
    }).then((items) => {
      if (!results.isConnected) return;
      const cards = items.map((entry) => {
        let host = '';
        try { host = new URL(entry.link).hostname.replace(/^www\./, ''); } catch { /* keep the link hostless */ }
        return `<article class="search-result"><div class="small muted">${escapeHtml(host)}</div><button class="search-result-title" data-result-url="${escapeHtml(entry.link)}">${escapeHtml(entry.title)} ${icon('external')}</button><p>${escapeHtml(entry.description || 'Open this result to read more.')}</p></article>`;
      }).join('');
      results.innerHTML = (cards ? `<p class="small muted" style="margin-bottom:16px">${items.length} result${items.length === 1 ? '' : 's'}</p>` : '<div class="empty">No results found. Try different words, or open the search in your browser.</div>');
      if (cards) results.insertAdjacentHTML('beforeend', cards);
      results.querySelectorAll('[data-result-url]').forEach((button) => button.onclick = () => ctx.navigate(button.dataset.resultUrl));
    }).catch((err) => {
      if (err.name !== 'AbortError' && results.isConnected) results.innerHTML = `<div class="empty">${icon('warning')}<p>${escapeHtml(err.message || 'Web search is temporarily unavailable.')}</p><a class="btn" href="${escapeHtml(fullWeb)}" target="_blank" rel="noopener noreferrer">Search in your browser</a></div>`;
    });
  }
  return () => controller.abort();
}

export function renderNotFound(container, ctx) {
  container.innerHTML = `<div class="page"><div class="empty">${icon('globe')}<h1>That Vespera page doesn’t exist.</h1><p>Try Home, Settings, History, Downloads, or Extensions.</p><button class="btn btn-primary" id="notfound-home">Take me home</button></div></div>`;
  container.querySelector('#notfound-home').onclick = () => ctx.navigate('vespera://newtab');
}
