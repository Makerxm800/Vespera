/**
 * Rapid back/forward guard.
 *
 * Hammering Back/Forward used to fire concurrent history.back() evals
 * and, across internal-page boundaries, repeated guest dispose/recreate
 * churn — sometimes crashing the browser. The first press runs at once;
 * presses inside the window coalesce into at most one pending step in
 * the latest direction, applied when the window expires. A stress burst
 * of 100 alternating presses therefore becomes 2 navigations, not 100.
 */
export function createNavGuard(windowMs = 300) {
  const state = new Map(); // tabId -> { lastAt, pending }
  return {
    /** Returns 'run' | 'queue' | 'drop' for a press at time `now`. */
    press(tabId, direction, now = Date.now()) {
      const s = state.get(tabId) || { lastAt: -Infinity, pending: null };
      if (now - s.lastAt >= windowMs) {
        s.lastAt = now; s.pending = null;
        state.set(tabId, s);
        return 'run';
      }
      // Inside the window: remember only the latest direction once.
      if (s.pending) { s.pending = direction; return 'drop'; }
      s.pending = direction;
      state.set(tabId, s);
      return 'queue';
    },
    /** Direction to run when the window expires, or null. */
    takePending(tabId, now = Date.now()) {
      const s = state.get(tabId);
      if (!s?.pending) return null;
      if (now - s.lastAt < windowMs) return null;
      const dir = s.pending;
      s.pending = null; s.lastAt = now;
      return dir;
    },
    clear(tabId) { state.delete(tabId); },
  };
}
