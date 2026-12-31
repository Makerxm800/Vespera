/** Deterministic guest inset for HTML overlays over a native browser view.
 *
 * A native guest always composites above the UI layer, so a small overlay
 * (Shields, downloads, lock/site-info, menus, suggestions, tab hover card)
 * is revealed by shrinking the guest rectangle away from it. The old code
 * picked the "cheapest" side by area, which flipped sides when an overlay
 * merely grew taller (Shields counts, downloads progress) — the page jumped
 * from a right inset to a top inset under the same panel.
 *
 * The side is now chosen only from the overlay's position: the guest edge
 * nearest the overlay centre (normalised per axis), ties broken in a fixed
 * right → left → bottom → top order. Same anchor, same side, every time,
 * regardless of the overlay's size. Top insets are capped (the page is
 * never pushed down more than half its height, 380px at most); an overlay
 * that cannot be revealed by any feasible inset reports `blocking`, and
 * the caller hides the guest instead of leaving the overlay covered.
 * With no overlays the bounds are the full placeholder rect — closing the
 * overlay restores the page exactly.
 */
export const OVERLAY_GAP = 8;
export const TOP_INSET_CAP_PX = 380;

const SIDE_ORDER = ['right', 'left', 'bottom', 'top'];

export function topInsetCap(height) {
  return Math.max(0, Math.min(TOP_INSET_CAP_PX, Math.floor(height / 2)));
}

/**
 * rect: { left, top, right, bottom } placeholder bounds.
 * overlays: [{ left, top, right, bottom }] in viewport coordinates.
 * insetBottom: extra bottom room for toasts / the autofill offer.
 * Returns { x, y, width, height, blocking, sides } — `sides` lists the
 * inset applied per overlay, in input order ('none' when it does not
 * overlap the guest), for tests and diagnostics.
 */
export function insetGuestBounds(rect, overlays = [], insetBottom = 0) {
  const width = Math.max(0, rect.right - rect.left);
  const height = Math.max(0, rect.bottom - rect.top);
  // Toasts sit at the bottom edge: deterministic bottom inset, capped so
  // a toast stack can never blank more than a third of the page.
  const bottomRoom = Math.max(0, Math.min(Math.ceil(insetBottom) || 0, Math.floor(height / 3)));
  let { left, top, right } = rect;
  let bottom = rect.bottom - bottomRoom;
  const sides = [];
  // The guest must stay usable: never shrink below these floors for a
  // small overlay — hide it (blocking) rather than leave a sliver.
  const minWidth = Math.min(360, Math.floor(width * 0.45));
  const minHeight = Math.min(260, Math.floor(height * 0.4));
  const capTop = topInsetCap(height);

  for (const o of overlays) {
    if (!o || o.right <= rect.left || o.left >= rect.right || o.bottom <= rect.top || o.top >= rect.bottom) {
      sides.push('none');
      continue;
    }
    const cx = (o.left + o.right) / 2;
    const cy = (o.top + o.bottom) / 2;
    const distance = {
      right: width ? (rect.right - cx) / width : 1,
      left: width ? (cx - rect.left) / width : 1,
      bottom: height ? (rect.bottom - cy) / height : 1,
      top: height ? (cy - rect.top) / height : 1,
    };
    const ranked = [...SIDE_ORDER].sort(
      (a, b) => (distance[a] - distance[b]) || (SIDE_ORDER.indexOf(a) - SIDE_ORDER.indexOf(b)),
    );
    let applied = null;
    for (const side of ranked) {
      // Candidate bounds if this side takes the inset. Insets only ever
      // move an edge inward, so several overlays compose in any order.
      const next = { left, top, right, bottom };
      if (side === 'right') next.right = Math.min(right, Math.floor(o.left) - OVERLAY_GAP);
      if (side === 'left') next.left = Math.max(left, Math.ceil(o.right) + OVERLAY_GAP);
      if (side === 'bottom') next.bottom = Math.min(bottom, Math.floor(o.top) - OVERLAY_GAP);
      if (side === 'top') {
        const wanted = Math.ceil(o.bottom) + OVERLAY_GAP;
        // Cap: a top overlay may push the page down at most capTop.
        // Beyond that this side cannot reveal it — try the next side,
        // and ultimately hide the guest instead of half-covering it.
        if (wanted - rect.top > capTop) continue;
        next.top = Math.max(top, wanted);
      }
      if (next.right - next.left < minWidth || next.bottom - next.top < minHeight) continue;
      ({ left, top, right, bottom } = next);
      applied = side;
      break;
    }
    if (!applied) {
      return {
        x: Math.round(rect.left), y: Math.round(rect.top),
        width: Math.round(width), height: Math.round(height),
        blocking: true, sides: [...sides, 'blocking'],
      };
    }
    sides.push(applied);
  }
  return {
    x: Math.round(left), y: Math.round(top),
    width: Math.max(0, Math.round(right - left)),
    height: Math.max(0, Math.round(bottom - top)),
    blocking: false, sides,
  };
}
