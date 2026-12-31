/* Real tab-hover thumbnail of a native guest page.
 *
 * Runs inside the guest via eval_with_callback (guest_capture) and
 * returns an SVG data URL serialising the visible page: layout, text and
 * colours as rendered, with computed styles inlined. External resources
 * cannot load inside an SVG-as-image, so <img>/<video>/<canvas> become
 * neutral blocks at their real size instead of broken-image icons, and
 * form fields are redacted (values never leave the page in a thumbnail).
 * Returns '' when the page is not capturable; the UI then shows the
 * clean favicon + title card. Size-capped so a huge DOM cannot stall
 * the hover card. */
(() => {
  try {
    const root = document.body;
    if (!root) return '';
    const w = Math.round(window.innerWidth), h = Math.round(window.innerHeight);
    if (w < 50 || h < 50) return '';
    const MAX_ELS = 450, MAX_BYTES = 550000;
    const clone = root.cloneNode(true);
    const srcEls = [root, ...root.querySelectorAll('*')];
    const dstEls = [clone, ...clone.querySelectorAll('*')];
    const props = ['display', 'position', 'top', 'left', 'right', 'bottom', 'width', 'height',
      'margin', 'padding', 'background-color', 'color', 'font-size', 'font-weight',
      'font-family', 'line-height', 'text-align', 'border', 'border-radius', 'opacity',
      'flex', 'flex-direction', 'align-items', 'justify-content', 'gap',
      'grid-template-columns', 'overflow', 'box-sizing', 'visibility', 'z-index'];
    let kept = 0;
    for (let i = 0; i < srcEls.length && i < dstEls.length; i++) {
      const el = srcEls[i], dst = dstEls[i];
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'IFRAME' ||
          tag === 'NOSCRIPT' || tag === 'OBJECT' || tag === 'EMBED') { dst.remove(); continue; }
      const rect = el.getBoundingClientRect();
      // Only the visible viewport matters for a thumbnail; dropping
      // off-screen subtrees keeps the payload small on long pages.
      if (rect.bottom < -40 || rect.top > h + 40 || rect.right < -40 || rect.left > w + 40) {
        if (el !== root) { dst.remove(); continue; }
      }
      if (++kept > MAX_ELS) { dst.remove(); continue; }
      try {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') { dst.remove(); continue; }
        let style = props.map((k) => k + ':' + cs.getPropertyValue(k)).join(';');
        if (tag === 'IMG' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'PICTURE' || tag === 'SVG') {
          // No external loads in SVG-as-image: a sized, tinted block is
          // honest; a broken-image glyph is not.
          const bg = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)'
            ? cs.backgroundColor : 'rgba(127,140,170,.35)';
          style += ';background:' + bg + ';object-fit:cover';
          dst.removeAttribute('src'); dst.removeAttribute('srcset'); dst.removeAttribute('poster');
          dst.textContent = '';
        }
        dst.setAttribute('style', style);
        dst.removeAttribute('id'); dst.removeAttribute('class');
        dst.removeAttribute('href'); dst.removeAttribute('src'); dst.removeAttribute('srcset');
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          dst.removeAttribute('value'); dst.textContent = '';
          dst.setAttribute('placeholder', '');
        }
      } catch { /* skip element */ }
    }
    clone.querySelectorAll('input,textarea,select').forEach((el) => {
      el.removeAttribute('value'); el.textContent = '';
    });
    const bg = (() => {
      try {
        const c = getComputedStyle(root).backgroundColor;
        if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c;
        const d = getComputedStyle(document.documentElement).backgroundColor;
        return d && d !== 'rgba(0, 0, 0, 0)' ? d : '#ffffff';
      } catch { return '#ffffff'; }
    })();
    const bodyStyle = 'margin:0;width:' + w + 'px;height:' + h + 'px;overflow:hidden;background:' + bg;
    clone.setAttribute('style', bodyStyle);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">'
      + '<rect width="100%" height="100%" fill="' + bg + '"/>'
      + '<foreignObject width="100%" height="100%">'
      + '<div xmlns="http://www.w3.org/1999/xhtml" style="' + bodyStyle + '">'
      + new XMLSerializer().serializeToString(clone)
      + '</div></foreignObject></svg>';
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    return url.length <= MAX_BYTES ? url : '';
  } catch { return ''; }
})()
