/** Private-mode helpers for native Vespera windows and the hosted web preview. */
export function isPreviewPrivate(href) {
  try {
    if (typeof window !== 'undefined' && window.vespera?.window?.isPrivate) return false;
    const current = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!current) return false;
    return new URL(current, 'http://vespera.local').searchParams.get('private') === '1';
  } catch {
    return false;
  }
}

export function isPrivateSession() {
  return Boolean(typeof window !== 'undefined' && window.vespera?.window?.isPrivate) || isPreviewPrivate();
}

export function privatePreviewUrl(href = window.location.href) {
  const url = new URL(href);
  url.search = '?private=1';
  url.hash = '';
  return url.href;
}

/** Open a native private window, or a no-persistence Vespera preview session. */
export function openPrivateWindow() {
  const native = window.vespera?.window?.incognito;
  if (typeof native === 'function') {
    native();
    return true;
  }
  if (typeof window.open !== 'function') return false;
  try {
    const child = window.open('about:blank', '_blank');
    if (!child) return false;
    child.opener = null;
    child.location.replace(privatePreviewUrl(window.location.href));
    return true;
  } catch {
    return false;
  }
}
