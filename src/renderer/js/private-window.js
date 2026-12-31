/** Private-mode helpers for native Vespera windows. */
export function isPrivateSession() {
  return Boolean(typeof window !== 'undefined' && window.vespera?.window?.isPrivate);
}

/** Open a native private window. Returns false outside the desktop app. */
export function openPrivateWindow() {
  const native = typeof window !== 'undefined' ? window.vespera?.window?.incognito : null;
  if (typeof native === 'function') {
    // Surface a failed open instead of silently doing nothing.
    Promise.resolve(native()).catch((err) => {
      window.dispatchEvent(new window.CustomEvent('vespera:private-window-failed', {
        detail: String(err?.message || err || 'Could not open a private window.'),
      }));
    });
    return true;
  }
  return false;
}
