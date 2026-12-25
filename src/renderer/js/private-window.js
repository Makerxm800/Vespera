/** Private-mode helpers for native Vespera windows. */
export function isPrivateSession() {
  return Boolean(typeof window !== 'undefined' && window.vespera?.window?.isPrivate);
}

/** Open a native private window. Returns false outside the desktop app. */
export function openPrivateWindow() {
  const native = typeof window !== 'undefined' ? window.vespera?.window?.incognito : null;
  if (typeof native === 'function') {
    native();
    return true;
  }
  return false;
}
