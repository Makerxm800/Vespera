/** History, bookmarks, and a live download manager. */
import { icon } from '../icons.js';
import { state, bus } from '../state.js';
import { escapeHtml, toast } from '../toasts.js';
import { downloads, formatBytes, downloadAction, clearDownloads, downloadUrl, filterDownloads, downloadProgress, formatSpeed, formatEta } from '../downloads.js';
import { confirmAction, saveBlob } from '../dialog.js';

export function renderHistory(container, ctx) {
  container.innerHTML = `<div class="page"><div class="library-heading"><div><span class="eyebrow">YOUR TRAIL THROUGH THE WEB</span><h1 class="page-title">History</h1><p class="page-sub">Find that page again. Private browsing is never saved.</p></div><button class="btn btn-danger" id="h-clear">${icon('trash')} Clear history</button></div><div class="section"><div class="row library-tools"><input class="input grow" id="h-search" placeholder="Search by title or website…" aria-label="Search history" style="max-width:480px"><select class="select" id="h-range" aria-label="Delete history range"><option value="3600000">Last hour</option><option value="86400000">Last 24 hours</option><option value="604800000">Last 7 days</option><option value="2419200000">Last 4 weeks</option><option value="0">All time</option></select><button class="btn" id="h-clear-range">${icon('trash')} Delete range</button></div></div><div id="h-list" style="margin-top:18px"></div></div>`;
  const renderList = () => {
    const filter = container.querySelector('#h-search').value.toLowerCase();
    const items = state.history.filter((h) => (h.title + ' ' + h.url).toLowerCase().includes(filter));
    const list = container.querySelector('#h-list');
    if (!items.length) { list.innerHTML = `<div class="empty">${icon('history')}<div>${filter ? 'No pages match your search.' : 'A fresh start. Pages you visit will appear here.'}</div></div>`; return; }
    const groups = new Map();
    for (const h of items) {
      const date = new Date(Number(h.visitedAt) || 0);
      const day = Number.isFinite(date.getTime())
        ? date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
        : 'Earlier';
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(h);
    }
    list.innerHTML = [...groups].map(([day, rows]) => `<div class="hist-day"><h3>${escapeHtml(day)}</h3>${rows.map((h) => {
      const date = new Date(Number(h.visitedAt) || 0);
      const validDate = Number.isFinite(date.getTime());
      let site = h.url;
      try { site = new URL(h.url).hostname || h.url; } catch {}
      const title = h.title || h.url;
      return `<div class="hist-row" data-url="${escapeHtml(h.url)}">
        <time class="h-time" ${validDate ? `datetime="${date.toISOString()}" title="${date.toLocaleString()}"` : ''}>${validDate ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}</time>
        <span class="h-site-icon" aria-hidden="true">${icon('globe')}</span>
        <div class="h-details"><button class="text-btn h-title ellipsis" data-visit title="Open">${escapeHtml(title)}</button><span class="h-site">${escapeHtml(site)}</span><span class="h-url ellipsis" title="${escapeHtml(h.url)}">${escapeHtml(h.url)}</span></div>
        <button class="icon-btn" data-del="${escapeHtml(h.url)}" title="Remove from history" aria-label="Remove ${escapeHtml(title)}">${icon('x')}</button>
      </div>`;
    }).join('')}</div>`).join('');
    list.querySelectorAll('[data-visit]').forEach((btn) => {
      btn.onclick = () => { ctx.openTab(btn.closest('[data-url]').dataset.url); };
      btn.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); ctx.openTab(btn.closest('[data-url]').dataset.url); } };
    });
    list.querySelectorAll('[data-del]').forEach((btn) => btn.onclick = () => { state.removeHistory(btn.dataset.del); });
  };
  renderList(); const off = bus.on('history', renderList);
  container.querySelector('#h-search').oninput = renderList;
  container.querySelector('#h-clear').onclick = async () => { if (await confirmAction({ title: 'Clear browsing history?', message: 'Saved visits will be removed from this device and your connected sync store.', confirmText: 'Clear history', danger: true })) { state.clearHistory(); toast('History cleared', 'ok'); } };
  container.querySelector('#h-clear-range').onclick = async () => {
    const range = Number(container.querySelector('#h-range').value);
    const label = container.querySelector('#h-range').selectedOptions[0]?.textContent || 'selected range';
    if (!await confirmAction({ title: `Delete history: ${label}?`, message: 'Visits in that range will be removed from this device and your connected sync store.', confirmText: 'Delete', danger: true })) return;
    const removed = range === 0 ? (state.clearHistory(), -1) : state.clearHistoryRange(Date.now() - range);
    toast(removed === 0 ? 'No history in that range' : 'History deleted', 'ok');
  };
  return off;
}

export function renderBookmarks(container, ctx) {
  container.innerHTML = `<div class="page"><span class="eyebrow">KEEP THE GOOD STUFF</span><h1 class="page-title">Bookmarks</h1><p class="page-sub">Your favorite corners of the web, right where you left them.</p><div class="section"><div class="row library-tools"><input class="input grow" id="b-search" placeholder="Search bookmarks…" aria-label="Search bookmarks"><button class="btn" id="b-add">${icon('plus')} Save current page</button><button class="btn btn-ghost" id="b-bar">Toggle bookmarks bar</button><button class="btn" id="b-import">${icon('download')} Import</button><input type="file" id="b-import-file" accept=".html,.json,text/html,application/json" hidden><button class="btn" id="b-export">${icon('external')} Export</button></div><div class="bm-grid" id="b-grid"></div></div></div>`;
  const renderGrid = () => {
    const filter = container.querySelector('#b-search').value.toLowerCase();
    const items = state.bookmarks.filter((b) => (b.title + ' ' + b.url).toLowerCase().includes(filter));
    const grid = container.querySelector('#b-grid');
    grid.innerHTML = items.length ? items.map((b) => `<article class="bm-card"><button class="bm-open" data-url="${escapeHtml(b.url)}"><span class="bm-site-icon">${icon('globe')}</span><div class="bm-title">${escapeHtml(b.title || b.url)}</div><div class="bm-url">${escapeHtml(b.url)}</div></button><button class="icon-btn bm-edit" data-edit="${escapeHtml(b.id)}" title="Edit bookmark" aria-label="Edit ${escapeHtml(b.title)}">${icon('gear')}</button><button class="icon-btn bm-del" data-del="${escapeHtml(b.id)}" title="Delete bookmark" aria-label="Delete ${escapeHtml(b.title)}">${icon('trash')}</button></article>`).join('') : `<div class="empty" style="grid-column:1/-1">${icon('bookmark')}<div>${filter ? 'No bookmarks match.' : 'No bookmarks yet. Open a website and press Ctrl+D.'}</div></div>`;
    grid.querySelectorAll('.bm-open').forEach((btn) => {
      btn.onclick = (e) => { if (e.ctrlKey || e.metaKey) ctx.openTab(btn.dataset.url); else ctx.navigate(btn.dataset.url); };
      btn.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); ctx.openTab(btn.dataset.url); } };
    });
    grid.querySelectorAll('[data-del]').forEach((btn) => btn.onclick = () => { const b = state.bookmarks.find((x) => x.id === btn.dataset.del); state.removeBookmark(btn.dataset.del); toast('Bookmark removed', { kind: 'ok', key: 'bookmark', actionLabel: 'Undo', onAction: () => { if (b) { state.addBookmark({ title: b.title, url: b.url, favicon: b.favicon }); renderGrid(); } } }); renderGrid(); });
    grid.querySelectorAll('[data-edit]').forEach((btn) => btn.onclick = () => editBookmark(btn.dataset.edit));
  };
  const editBookmark = (id) => {
    const item = state.bookmarks.find((b) => b.id === id);
    if (!item) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'confirm-dialog bookmark-edit';
    dialog.innerHTML = `<div class="dialog-icon">${icon('bookmark')}</div><h2>Edit bookmark</h2>
      <label class="s-label" for="bm-edit-title">Name</label><input class="input" id="bm-edit-title" value="${escapeHtml(item.title || '')}">
      <label class="s-label" for="bm-edit-url">Address</label><input class="input" id="bm-edit-url" value="${escapeHtml(item.url)}" spellcheck="false">
      <div class="dialog-actions"><button class="btn" data-bm-edit="cancel">Cancel</button><button class="btn btn-primary" data-bm-edit="save">Save</button></div>`;
    document.body.appendChild(dialog);
    dialog.addEventListener('click', (e) => {
      const action = e.target.closest('[data-bm-edit]')?.dataset.bmEdit;
      if (!action) return;
      if (action === 'save') {
        const ok = state.updateBookmark(id, { title: dialog.querySelector('#bm-edit-title').value.trim(), url: dialog.querySelector('#bm-edit-url').value.trim() });
        if (!ok) return toast('Enter a valid https:// address that is not already bookmarked.', 'error');
        toast('Bookmark updated', 'ok');
      }
      dialog.close(); dialog.remove();
    });
    dialog.addEventListener('cancel', () => dialog.remove());
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  };
  renderGrid(); const off = bus.on('bookmarks', renderGrid);
  container.querySelector('#b-search').oninput = renderGrid;
  container.querySelector('#b-add').onclick = () => {
    const tab = ctx.getActiveSite?.() || ctx.getActiveTab();
    if (!tab || tab._internal) return toast('Open a website first, then save it here.', 'info');
    const added = state.addBookmark({ title: tab.title, url: tab.url }); toast(added ? 'Page bookmarked' : 'Already in your bookmarks', added ? 'ok' : 'info');
  };
  container.querySelector('#b-bar').onclick = () => state.set('showBookmarksBar', !state.settings.showBookmarksBar);
  const importFile = container.querySelector('#b-import-file');
  container.querySelector('#b-import').onclick = () => importFile.click();
  importFile.onchange = async () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      let items = [];
      if (/\.json$/i.test(file.name) || text.trim().startsWith('{') || text.trim().startsWith('[')) {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : parsed.bookmarks || parsed.items || [];
        items = list.map((b) => ({ title: b.title || b.name, url: b.url || b.href }));
      } else {
        const doc = new DOMParser().parseFromString(text, 'text/html');
        items = [...doc.querySelectorAll('a[href]')].map((a) => ({ title: a.textContent.trim(), url: a.getAttribute('href') }));
      }
      const added = state.importBookmarks(items);
      toast(added ? `Imported ${added} bookmark${added === 1 ? '' : 's'}` : 'No new bookmarks found in that file.', added ? 'ok' : 'info', 6000);
    } catch { toast('That bookmarks file could not be read. Use an HTML or JSON export.', 'error', 6000); }
  };
  container.querySelector('#b-export').onclick = () => {
    const rows = state.bookmarks.map((b) => `        <DT><A HREF="${escapeHtml(b.url)}" ADD_DATE="${Math.floor((b.createdAt || Date.now()) / 1000)}">${escapeHtml(b.title || b.url)}</A>`).join('\n');
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${rows}\n</DL><p>\n`;
    saveBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), 'vespera-bookmarks.html');
    toast('Bookmarks exported as HTML — importable in Chrome, Brave and Edge', 'ok', 6000);
  };
  return off;
}

export function renderDownloads(container, ctx) {
  container.innerHTML = `<div class="page"><div class="library-heading"><div><span class="eyebrow">YOURS TO KEEP</span><h1 class="page-title">Downloads</h1><p class="page-sub">${window.vespera ? 'Live progress, saved files, and everything in between.' : 'Files are handed to your browser. Check its downloads for the final save location.'}</p></div><button class="btn" id="d-folder" ${!window.vespera ? 'disabled' : ''}>${icon('external')} Open folder</button></div><div class="row library-tools" style="margin:22px 0"><input class="input grow" id="d-search" type="search" placeholder="Search downloads by name or website…" aria-label="Search downloads" style="max-width:420px"><button class="btn" id="d-save">${icon('download')} Save current page</button><span class="grow"></span><button class="btn btn-ghost" id="d-clear">Clear list</button></div><div id="d-list"></div><p class="small faint" style="margin-top:20px">Clearing this list does not delete downloaded files. Only download files from sources you trust.</p></div>`;
  function render() {
    const list = container.querySelector('#d-list');
    const query = container.querySelector('#d-search')?.value || '';
    const items = filterDownloads(downloads.items, query);
    if (!downloads.items.length) { list.innerHTML = `<div class="empty download-empty">${icon('download')}<h3>Nothing here just yet.</h3><p>Download a file from a website and it will appear here.</p></div>`; return; }
    if (!items.length) { list.innerHTML = `<div class="empty download-empty">${icon('search')}<h3>No downloads match “${escapeHtml(query.trim())}”.</h3><p>Try part of the file name or the website it came from.</p><button class="btn" id="d-search-clear" type="button">Clear search</button></div>`; list.querySelector('#d-search-clear').onclick = () => { const input = container.querySelector('#d-search'); input.value = ''; render(); input.focus(); }; return; }
    list.innerHTML = items.map((d) => {
      const { percent, speed } = downloadProgress(d);
      const active = ['progressing', 'paused'].includes(d.status);
      const status = { completed: 'Downloaded', progressing: d.status === 'paused' ? 'Paused' : 'Downloading…', paused: 'Paused', cancelled: 'Cancelled', interrupted: 'Download failed', browser: 'Sent to browser downloads' }[d.status] || d.status;
      return `<article class="dl-row"><div class="dl-icon">${icon(d.status === 'completed' ? 'check' : 'download')}</div><div class="grow"><div class="dl-name">${escapeHtml(d.name)}</div><div class="small muted">${escapeHtml(status)}${active && percent !== null ? ` · ${percent}%` : ''} · ${formatBytes(d.received || d.size)}${d.size ? ' / ' + formatBytes(d.size) : ''}${active && speed ? ' · ' + formatSpeed(speed) : ''}${active && formatEta(d) ? ' · ' + formatEta(d) : ''}${d.detail ? ' · ' + escapeHtml(d.detail) : ''}${d.at ? ' · ' + new Date(d.at).toLocaleDateString() : ''}</div>${active ? `<progress max="100"${percent !== null ? ` value="${percent}"` : ''} aria-label="Download progress${percent !== null ? ' ' + percent + '%' : ''}"></progress>` : ''}${d.error ? `<div class="small form-error">${escapeHtml(d.error)}</div>` : ''}</div><div class="dl-actions">${d.status === 'completed' && !d.preview ? `<button class="btn" data-action="open" data-id="${escapeHtml(d.id)}">Open</button><button class="icon-btn" data-action="show" data-id="${escapeHtml(d.id)}" title="Show in folder">${icon('external')}</button>` : ''}${active ? `<button class="icon-btn" data-action="${d.status === 'paused' ? 'resume' : 'pause'}" data-id="${escapeHtml(d.id)}" title="${d.status === 'paused' ? 'Resume' : 'Pause'}">${d.status === 'paused' ? '▶' : 'Ⅱ'}</button><button class="icon-btn" data-action="cancel" data-id="${escapeHtml(d.id)}" title="Cancel">${icon('x')}</button>` : ''}${['interrupted', 'cancelled'].includes(d.status) && d.url ? `<button class="icon-btn" data-retry="${escapeHtml(d.id)}" title="Retry" aria-label="Retry ${escapeHtml(d.name)}">${icon('refresh')}</button>` : ''}${!active ? `<button class="icon-btn" data-action="remove" data-id="${escapeHtml(d.id)}" title="Remove from list" aria-label="Remove ${escapeHtml(d.name)} from list">${icon('x')}</button>` : ''}</div></article>`;
    }).join('');
    list.querySelectorAll('[data-action]').forEach((btn) => btn.onclick = () => downloadAction(btn.dataset.action, btn.dataset.id));
    list.querySelectorAll('[data-retry]').forEach((btn) => btn.onclick = async () => { const d = downloads.items.find((d) => d.id === btn.dataset.retry); if (!d) return; const r = await downloadAction('resume', d.id); if (!r?.ok) downloadUrl(d.url, d.name); });
  }
  render(); const off = bus.on('downloads', render);
  container.querySelector('#d-search').oninput = render;
  container.querySelector('#d-folder').onclick = async () => { const r = await window.vespera.app.openDownloadFolder(); if (!r.ok) toast(r.message, 'error'); };
  container.querySelector('#d-save').onclick = () => { const tab = ctx.getActiveSite?.() || ctx.getActiveTab(); if (tab._internal) return toast('Open a website or file first.', 'info'); ctx.download(tab.url, (tab.title || 'page') + '.html'); };
  container.querySelector('#d-clear').onclick = async () => { if (await confirmAction({ title: 'Clear download list?', message: 'Active downloads will keep running. Files already on disk will not be deleted.', confirmText: 'Clear list' })) { clearDownloads(); toast('Download list cleared', 'ok'); } };
  return off;
}

export function renderReadingList(container, ctx) {
  container.innerHTML = `<div class="page"><div class="library-heading"><div><span class="eyebrow">READ LATER</span><h1 class="page-title">Reading list</h1><p class="page-sub">Pages you saved for a quieter moment. Right-click any page and choose “Add to reading list”.</p></div><button class="btn" id="r-add">${icon('plus')} Save current page</button></div><div class="section"><input class="input" id="r-search" placeholder="Search reading list…" aria-label="Search reading list" style="max-width:480px"></div><div id="r-list" style="margin-top:18px"></div></div>`;
  const renderList = () => {
    const filter = container.querySelector('#r-search').value.toLowerCase();
    const items = state.readingList.filter((r) => (r.title + ' ' + r.url).toLowerCase().includes(filter));
    const list = container.querySelector('#r-list');
    list.innerHTML = items.length ? items.map((r) => {
      let site = r.url;
      try { site = new URL(r.url).hostname; } catch {}
      return `<div class="hist-row ${r.read ? 'is-read' : ''}" data-id="${escapeHtml(r.id)}">
        <span class="h-site-icon" aria-hidden="true">${icon('reader')}</span>
        <div class="h-details"><button class="text-btn h-title ellipsis" data-open title="Open">${escapeHtml(r.title)}</button><span class="h-site">${escapeHtml(site)}${r.read ? ' · Read' : ' · Unread'}</span><span class="h-url ellipsis">${escapeHtml(r.url)}</span></div>
        <button class="btn btn-sm" data-toggle-read>${r.read ? 'Mark unread' : 'Mark read'}</button>
        <button class="icon-btn" data-remove title="Remove from reading list" aria-label="Remove ${escapeHtml(r.title)}">${icon('trash')}</button>
      </div>`;
    }).join('') : `<div class="empty">${icon('reader')}<div>${filter ? 'Nothing matches your search.' : 'Nothing saved yet. Add a page and it will wait for you here.'}</div></div>`;
    list.querySelectorAll('[data-open]').forEach((btn) => btn.onclick = () => {
      const row = btn.closest('[data-id]');
      const item = state.readingList.find((r) => r.id === row.dataset.id);
      if (item) { state.markReadingListRead(item.id, true); ctx.openTab(item.url); }
    });
    list.querySelectorAll('[data-toggle-read]').forEach((btn) => btn.onclick = () => {
      const item = state.readingList.find((r) => r.id === btn.closest('[data-id]').dataset.id);
      if (item) state.markReadingListRead(item.id, !item.read);
    });
    list.querySelectorAll('[data-remove]').forEach((btn) => btn.onclick = () => state.removeFromReadingList(btn.closest('[data-id]').dataset.id));
  };
  renderList();
  const off = bus.on('reading-list', renderList);
  container.querySelector('#r-search').oninput = renderList;
  container.querySelector('#r-add').onclick = () => {
    const tab = ctx.getActiveSite?.() || ctx.getActiveTab();
    if (!tab || tab._internal) return toast('Open a website first, then save it here.', 'info');
    toast(state.addToReadingList({ title: tab.title, url: tab.url }) ? 'Added to reading list' : 'Already in your reading list', 'ok');
  };
  return off;
}
