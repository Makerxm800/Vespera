/** Local backup format: validation + merge, pure and testable.
 *  Passwords, tokens and credentials are never in a backup; restore
 *  refuses anything that is not a Vespera backup and sanitizes every
 *  entry (http/https URLs only, bounded counts and string lengths). */
export const BACKUP_FORMAT = 'vespera-local-backup';
const MAX_ITEMS = 2000;
const cleanUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) && u.length <= 4096 ? u : null);
const cleanTitle = (t, fallback) => String(t || fallback || '').slice(0, 300);
function cleanItems(list, map) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list.slice(0, MAX_ITEMS)) {
    const url = cleanUrl(item?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(map(item, url));
  }
  return out;
}
export function parseBackup(text) {
  let data;
  try { data = JSON.parse(String(text || '')); } catch { return { ok: false, message: 'That file is not valid JSON.' }; }
  if (!data || data.format !== BACKUP_FORMAT) return { ok: false, message: 'That is not a Vespera local backup file.' };
  if (Number(data.schemaVersion) > 1) return { ok: false, message: 'This backup was made by a newer Vespera. Update Vespera first.' };
  const backup = {
    settings: data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings) ? data.settings : null,
    bookmarks: cleanItems(data.bookmarks, (b, url) => ({ title: cleanTitle(b.title, url), url, favicon: typeof b.favicon === 'string' && b.favicon.startsWith('data:image/') ? b.favicon.slice(0, 65536) : '', createdAt: Number(b.createdAt) || Date.now() })),
    history: cleanItems(data.history, (h, url) => ({ title: cleanTitle(h.title, url), url, visitedAt: Number(h.visitedAt) || Date.now() })),
    readingList: cleanItems(data.readingList, (r, url) => ({ title: cleanTitle(r.title, url), url, addedAt: Number(r.addedAt) || Date.now(), read: Boolean(r.read) })),
    savedGroups: Array.isArray(data.savedGroups) ? data.savedGroups.slice(0, 30)
      .filter((g) => g?.group && Array.isArray(g.tabs))
      .map((g) => ({ group: { title: cleanTitle(g.group.title, 'Group'), color: String(g.group.color || 'gold').slice(0, 24) },
        tabs: cleanItems(g.tabs, (t, url) => ({ url, title: cleanTitle(t.title, url), muted: Boolean(t.muted) })) }))
      .filter((g) => g.tabs.length) : [],
  };
  // Never restore secrets even if a hand-edited backup smuggles them in.
  if (backup.settings) {
    delete backup.settings.passwords;
    delete backup.settings.token;
    if (backup.settings.extensions) backup.settings.extensions = { ...backup.settings.extensions, developerMode: false };
  }
  return { ok: true, backup, counts: { bookmarks: backup.bookmarks.length, history: backup.history.length, readingList: backup.readingList.length, savedGroups: backup.savedGroups.length, settings: Boolean(backup.settings) } };
}
/** Merge backup lists into current lists (current wins on duplicate URL). */
export function mergeByUrl(current, incoming, cap = MAX_ITEMS) {
  const seen = new Set((current || []).map((i) => i.url));
  const added = (incoming || []).filter((i) => !seen.has(i.url));
  return { items: [...(current || []), ...added].slice(0, cap), added: added.length };
}
