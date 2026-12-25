import { bus, state } from './state.js';
import { saveBlob } from './dialog.js';
import { toast } from './toasts.js';
const KEY = 'vespera.downloads';
function load() { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
export const downloads = { items: state.private ? [] : load() };
function persist() {
  if (!state.private) {
    try { localStorage.setItem(KEY, JSON.stringify(downloads.items.slice(0, 100))); } catch { /* Metadata only; the file is independent. */ }
  }
  bus.emit('downloads', downloads.items);
}
export function upsertDownload(entry) {
  if (!entry?.id) return;
  const i = downloads.items.findIndex((d) => d.id === entry.id);
  if (i < 0) downloads.items.unshift(entry);
  else downloads.items[i] = { ...downloads.items[i], ...entry };
  persist();
}
export async function initDownloads() {
  if (!window.vespera) return;
  const items = await window.vespera.app.downloads(state.private);
  if (Array.isArray(items)) { downloads.items = items; persist(); }
  for (const event of ['started', 'updated', 'done']) {
    window.vespera.on('download:' + event, (entry) => {
      upsertDownload(entry);
      if (event === 'started') toast(`Downloading ${entry.name}`, 'info');
      if (event === 'done' && entry.status === 'completed') toast(`${entry.name} is ready`, 'ok');
    });
  }
}
export async function downloadUrl(url, name = '') {
  if (!/^https?:\/\//i.test(url)) return toast('Only web files can be downloaded.', 'error');
  if (window.vespera) {
    const result = await window.vespera.app.download(url, {
      name,
      askLocation: state.settings.askDownloadLocation !== false,
      folder: typeof state.settings.downloadPath === 'string' ? state.settings.downloadPath : '',
    });
    if (result?.canceled) return;
    if (!result?.ok) toast(result?.message || 'Download could not start.', 'error');
    return;
  }
  toast('Downloads run in the Vespera desktop app.', 'info');
}
export function downloadText(text, name, type = 'text/plain;charset=utf-8') {
  saveBlob(new Blob([text], { type }), name);
  upsertDownload({ id: 'local-' + Date.now(), name, url: '', status: 'completed', received: new Blob([text]).size, at: Date.now() });
  toast('File sent to downloads.', 'ok');
}
export async function downloadAction(action, id) {
  if (!window.vespera) return;
  const result = await window.vespera.app.downloadAction(action, id);
  if (!result?.ok) toast(result?.message || 'This file is no longer available.', 'error');
}
export function clearDownloads() { window.vespera?.app.clearDownloads(); downloads.items = downloads.items.filter((d) => ['progressing', 'paused'].includes(d.status)); persist(); }
const DOWNLOAD_STATUS_WORDS = { completed: 'downloaded complete', progressing: 'downloading in progress', paused: 'paused', cancelled: 'cancelled canceled', interrupted: 'failed interrupted', browser: 'sent to browser downloads' };
export function filterDownloads(items, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items;
  return items.filter((d) => [d.name, d.url, d.status, DOWNLOAD_STATUS_WORDS[d.status] || ''].join(' ').toLowerCase().includes(q));
}
export function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return 'Size unknown';
  const units = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 || n >= 10 ? 0 : 1)} ${units[i]}`;
}
