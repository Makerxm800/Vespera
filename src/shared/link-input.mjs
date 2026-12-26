/** Dragged / pasted link extraction shared by renderer drop handling. */
import { classifyInput, safeTabUrl } from './privacy-utils.mjs';

const INTERNAL_TYPES = ['text/tab-id', 'text/group-id'];

function firstUriList(raw) {
  return String(raw || '').split(/\r?\n/).map((s) => s.trim())
    .find((s) => s && !s.startsWith('#')) || '';
}
function hrefFromHtml(raw) {
  const m = String(raw || '').match(/href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
  return m ? (m[1] || m[2] || m[3] || '') : '';
}
function urlInText(raw) {
  const m = String(raw || '').match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[),.;]+$/, '') : '';
}

/**
 * Turn a DataTransfer (drag from another app/browser, a suggestion row, or
 * selected text) into a navigation target, or null when it is not ours to
 * open: internal tab/group drags keep reordering, files keep default
 * behaviour, and dangerous schemes never open.
 */
export function droppedLink(dt) {
  if (!dt) return null;
  const types = [...(dt.types || [])].map((t) => String(t).toLowerCase());
  if (types.some((t) => INTERNAL_TYPES.includes(t))) return null;
  if (types.includes('files')) return null;
  const get = (t) => { try { return dt.getData(t) || ''; } catch { return ''; } };
  const candidates = [
    firstUriList(get('text/uri-list')),
    firstUriList(get('text/x-moz-url')),
    hrefFromHtml(get('text/html')),
    urlInText(get('text/plain')),
    String(get('text/plain') || '').trim(),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const classified = classifyInput(candidate);
    if (classified.kind === 'url' || classified.kind === 'internal') {
      const safe = safeTabUrl(classified.value, { allowFile: false }) || classified.value;
      if (safe) return { kind: classified.kind, value: safe };
    }
  }
  // Plain dropped text searches, like dropping text on a browser window.
  const text = candidates[candidates.length - 1];
  if (text && text.length <= 500) return { kind: 'search', value: text };
  return null;
}

export function isLinkDrag(dt) {
  if (!dt) return false;
  const types = [...(dt.types || [])].map((t) => String(t).toLowerCase());
  if (types.some((t) => INTERNAL_TYPES.includes(t)) || types.includes('files')) return false;
  return types.some((t) => ['text/uri-list', 'text/x-moz-url', 'text/html', 'text/plain', 'text'].includes(t));
}
