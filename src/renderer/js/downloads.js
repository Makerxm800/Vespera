import { bus, state } from './state.js';
import { saveBlob } from './dialog.js';
import { toast } from './toasts.js';
const KEY = 'vespera.downloads';
function load() { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
export const downloads = { items: state.private ? [] : load() };
function persist() {
  if (!state.private) {
    // Speed bookkeeping (_prev*) is session-only; never write it to disk.
    const clean = downloads.items.slice(0, 100).map(({ _prevReceived, _prevAt, speed, ...rest }) => rest);
    try { localStorage.setItem(KEY, JSON.stringify(clean)); } catch { /* Metadata only; the file is independent. */ }
  }
  bus.emit('downloads', downloads.items);
}
export function upsertDownload(entry) {
  if (!entry?.id) return;
  const i = downloads.items.findIndex((d) => d.id === entry.id);
  const now = Date.now();
  if (i < 0) downloads.items.unshift({ ...entry, _prevReceived: entry.received || 0, _prevAt: now, speed: 0 });
  else {
    const prev = downloads.items[i];
    const dt = (now - (prev._prevAt || now)) / 1000;
    const delta = (entry.received ?? prev.received ?? 0) - (prev._prevReceived ?? prev.received ?? 0);
    const instant = entry.status === 'progressing' && dt > 0.05 && delta >= 0 ? delta / dt : null;
    // Smooth the rate so the popover does not flicker between ticks.
    const speed = instant === null ? (entry.status === 'progressing' ? prev.speed || 0 : 0)
      : (prev.speed ? prev.speed * 0.6 + instant * 0.4 : instant);
    downloads.items[i] = { ...prev, ...entry, speed, _prevReceived: entry.received ?? prev.received ?? 0, _prevAt: now };
  }
  persist();
}
export function downloadProgress(d) {
  const received = d?.received || 0, size = d?.size || 0;
  return { received, size, percent: size > 0 ? Math.min(100, Math.round(received / size * 100)) : null, speed: d?.speed || 0 };
}
export function formatSpeed(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  return `${formatBytes(bytesPerSecond)}/s`;
}
export function activeDownloads() { return downloads.items.filter((d) => d.status === 'progressing'); }
export function formatEta(d) {
  const { received, size, speed } = downloadProgress(d);
  if (!size || !speed || received >= size) return '';
  const seconds = Math.round((size - received) / speed);
  if (seconds < 60) return `${seconds}s left`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min left`;
  return `${(seconds / 3600).toFixed(1)} hr left`;
}
export async function initDownloads(hooks = {}) {
  if (!window.vespera) return;
  const items = await window.vespera.app.downloads(state.private);
  if (Array.isArray(items)) { downloads.items = items; persist(); }
  for (const event of ['started', 'updated', 'done']) {
    window.vespera.on('download:' + event, (entry) => {
      upsertDownload(entry);
      if (event === 'started') hooks.onStarted?.(entry);
      if (event === 'done') hooks.onDone?.(entry);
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
    if (result?.canceled) return result;
    if (!result?.ok) toast(result?.message || 'Download could not start.', 'error');
    return result;
  }
  toast('Downloads run in the Vespera desktop app.', 'info');
}
export function downloadText(text, name, type = 'text/plain;charset=utf-8', opts = {}) {
  const blob = new Blob([text], { type });
  const id = opts.id || 'local-' + Date.now();
  // One entry for the whole save (progressing -> completed, same id), so a
  // backup never appears as a confusing extra/duplicate download.
  upsertDownload({ id, name, url: '', status: 'progressing', received: 0, size: blob.size, detail: opts.detail || '', at: Date.now() });
  opts.onProgress?.({ percent: 90, label: `Saving ${name} (${formatBytes(blob.size)})…` });
  saveBlob(blob, name);
  upsertDownload({ id, name, status: 'completed', received: blob.size, size: blob.size, detail: opts.detail || '', at: Date.now() });
  opts.onProgress?.({ percent: 100, label: `Saved ${name} (${formatBytes(blob.size)}) to your Downloads folder.` });
  if (!opts.quiet) toast(`Saved ${name}`, 'ok');
  return id;
}
export async function downloadAction(action, id) {
  const entry = downloads.items.find((d) => d.id === id);
  if (action === 'remove') {
    // Remove from the list only; the file on disk is never deleted here.
    if (window.vespera && entry && !String(id).startsWith('local-')) await window.vespera.app.downloadAction('remove', id).catch(() => {});
    downloads.items = downloads.items.filter((d) => d.id !== id);
    persist();
    return { ok: true };
  }
  if (!window.vespera) return { ok: false };
  const result = await window.vespera.app.downloadAction(action, id);
  if (!result?.ok) toast(result?.message || 'This file is no longer available.', 'error');
  return result;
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
