import { icon } from '../icons.js';
import { state, bus } from '../state.js';
import { escapeHtml } from '../toasts.js';
import { bridge } from '../app-bridge.js';
import { BUILTIN_EXTENSIONS, EXTENSION_CATALOG, hostFromUrl, extensionSiteAccess, extensionCapabilities } from '../../../shared/extensions.mjs';
import { confirmAction } from '../dialog.js';
import { openPopover } from '../popover.js';

function extIconHtml(ext) {
  const visual = typeof ext.icon === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(ext.icon)
    ? `<img src="${ext.icon}" alt="" referrerpolicy="no-referrer">` : icon('puzzle');
  return `<span class="extension-manager-icon">${visual}</span>`;
}

/**
 * Permissions + site access popover shared by the Extensions page and the
 * toolbar menu — the "what can this extension do" view shown in the manager.
 */
export function extensionPermissionsPopover(anchor, ext, host = '') {
  const access = extensionSiteAccess(ext, host);
  const permissions = Array.isArray(ext.permissions) ? ext.permissions : [];
  const siteAccess = Array.isArray(ext.hostPermissions) ? ext.hostPermissions : [];
  const accessLine = ext.enabled
    ? `On ${host || 'this site'}` : 'Disabled — no access while off';
  const accessLineAll = ext.enabled && access.all ? 'On all sites' : accessLine;
  const pop = openPopover(anchor, `
    <div class="extension-perms-head">${extIconHtml(ext)}<div class="extension-perms-title"><b>${escapeHtml(ext.name || 'Unnamed extension')}</b><span>v${escapeHtml(ext.version || '?')} · ${ext.enabled ? 'Enabled' : 'Disabled'}</span></div></div>
    <div class="extension-perms-section">
      <div class="menu-label">Site access</div>
      <p class="extension-perms-line">${escapeHtml(accessLineAll)}${access.all && host ? ' — this extension runs on every website' : ''}</p>
      ${siteAccess.length ? `<div class="extension-perms-list">${siteAccess.map((entry) => `<code>${escapeHtml(entry)}</code>`).join('')}</div>` : '<p class="small faint">No host access declared.</p>'}
    </div>
    <div class="extension-perms-section">
      <div class="menu-label">Capabilities</div>
      <p class="extension-perms-line">${escapeHtml(extensionCapabilities(ext).join(' · '))}</p>
    </div>
    <div class="extension-perms-section">
      <div class="menu-label">Permissions</div>
      ${permissions.length ? `<div class="extension-perms-list">${permissions.map((entry) => `<code>${escapeHtml(entry)}</code>`).join('')}</div>` : '<p class="small faint">No permissions declared.</p>'}
    </div>
    <p class="small faint">Declared permissions are a summary, not a security guarantee. Extensions may still access pages or data through supported APIs.</p>`, { className: 'popover extension-perms-popover', label: `${ext.name || 'Extension'} permissions` });
  return pop;
}

function renderBuiltinsOnlyExtensions(container, ctx, nativeShell) {
  const toggleable = BUILTIN_EXTENSIONS.filter((ext) => ext.setting);
  const runtimeMessage = nativeShell
    ? 'Chrome extensions cannot run in this desktop build. This page lists Vespera’s built-in tools.'
    : 'Chrome extensions need the desktop app. Reader View can depend on the website you open.';

  container.innerHTML = `<div class="page extensions-page extensions-simple">
    <header class="extensions-simple-hero">
      <div class="extensions-simple-copy"><span class="eyebrow">BUILT INTO VESPERA</span><h1 class="page-title">Tools that work, right now.</h1><p class="page-sub">Turn on the browser features you want. Changes apply immediately—no add-ons or setup required.</p></div>
      <div class="extensions-ready-badge" aria-label="${BUILTIN_EXTENSIONS.length} built-in tools ready"><span class="extensions-ready-mark">${icon('check')}</span><strong>${BUILTIN_EXTENSIONS.length}</strong><span>built-in tools<br><b>ready to use</b></span></div>
    </header>
    <div class="extensions-runtime-note" role="note"><span class="extensions-runtime-icon">${icon('sparkle')}</span><p>${escapeHtml(runtimeMessage)}</p></div>
    <section class="section extensions-simple-section" aria-labelledby="extensions-simple-title">
      <div class="extensions-simple-section-head"><div><h2 id="extensions-simple-title">Your tools</h2><p>Flip a switch to enable or pause a feature.</p></div><span class="extensions-toggle-count"><b data-toggle-count>0</b><span>of ${toggleable.length} switches on</span></span></div>
      <div class="extension-grid extensions-simple-grid" id="ext-grid"></div>
    </section>
  </div>`;

  const grid = container.querySelector('#ext-grid');
  function renderTools() {
    const enabledCount = toggleable.filter((ext) => Boolean(valueAt(state.settings, ext.setting))).length;
    container.querySelector('[data-toggle-count]').textContent = String(enabledCount);
    grid.innerHTML = BUILTIN_EXTENSIONS.map((ext) => {
      const enabled = ext.setting ? Boolean(valueAt(state.settings, ext.setting)) : false;
      const status = enabled ? 'On' : 'Off';
      const visualState = !ext.setting ? 'is-ready' : enabled ? 'is-on' : 'is-off';
      const control = ext.setting
        ? `<label class="switch extension-tool-switch" title="${enabled ? 'Turn off' : 'Turn on'} ${escapeHtml(ext.name)}"><input type="checkbox" role="switch" data-ext-toggle="${escapeHtml(ext.id)}" aria-label="Enable ${escapeHtml(ext.name)}" aria-checked="${enabled}" ${enabled ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label>`
        : `<span class="extension-action-ready">${icon('check')} Ready</span>`;
      const footer = ext.setting
        ? `<span class="extension-tool-status ${enabled ? 'is-on' : 'is-off'}" data-ext-status="${escapeHtml(ext.id)}"><i aria-hidden="true"></i>${status}</span><span class="extension-tool-meta">${enabled ? 'Active now' : 'Paused'}</span>`
        : `<span class="extension-tool-meta">Use it on an open website</span><button class="btn btn-sm btn-ghost extension-reader-action" data-ext-action="reader">${icon('reader')} Open Reader View</button>`;
      return `<article class="extension-tool-card ${visualState}" data-builtin-card="${escapeHtml(ext.id)}">
        <div class="extension-tool-head"><span class="extension-tool-icon ${escapeHtml(ext.id)}">${icon(ext.icon)}</span><div class="extension-tool-title"><span class="extension-tool-category">${escapeHtml(ext.category)}</span><h3>${escapeHtml(ext.name)}</h3></div>${control}</div>
        <p class="extension-tool-description">${escapeHtml(ext.description)}</p>
        <div class="extension-tool-footer">${footer}</div>
      </article>`;
    }).join('');

    grid.querySelectorAll('[data-ext-toggle]').forEach((input) => {
      input.onchange = () => {
        const ext = BUILTIN_EXTENSIONS.find((item) => item.id === input.dataset.extToggle);
        if (!ext?.setting) return;
        const next = input.checked;
        if (!state.set(ext.setting, next)) { input.checked = !next; return; }
        renderTools();
        ctx.toast(`${ext.name} ${next ? 'enabled' : 'paused'}`, 'ok');
      };
    });
    grid.querySelector('[data-ext-action="reader"]')?.addEventListener('click', () => ctx.reader?.());
  }

  renderTools();
}

export function renderExtensions(container, ctx) {
  const nativeShell = Boolean(window.__TAURI_INTERNALS__);
  const desktopReady = Boolean(window.vespera?.extensions);
  if (!desktopReady) return renderBuiltinsOnlyExtensions(container, ctx, nativeShell);

  let query = '', filter = 'all', external = [], openDetailsId = null, accessDetailsOpen = false;
  const status = state.private
    ? ['Extensions are paused in private windows', 'chip']
    : ['Desktop app · extensions ready', 'chip-ok'];
  container.innerHTML = `<div class="page extensions-page"><span class="eyebrow">A LITTLE MORE SUPERPOWER</span><h1 class="page-title">Extensions</h1><p class="page-sub">Small tools that add exactly what you need. Turn on what you use and leave the rest alone.</p>
    <nav class="settings-nav" aria-label="Extensions sections"><a href="#installed" data-section="installed">Installed</a><a href="#built-in" data-section="built-in">Built-in</a><a href="#catalog" data-section="catalog">Discover</a><a href="#access" data-section="access">Site access</a><a href="#general" data-section="general">Install & developer</a></nav>

    <section class="section" id="general"><h2>${icon('download')} Install &amp; developer</h2>
      <div class="extension-banner"><div class="extension-banner-icon">${icon('puzzle')}</div><div class="grow"><b>Your essentials are already here.</b><p>Built-in privacy and productivity tools, plus a manager for compatible extensions (a subset of Chrome APIs).</p></div><span class="chip ${status[1]}">${icon('check')} ${status[0]}</span></div>
      ${nativeShell ? `<div class="extension-notice" role="note">${icon('info')}<div><b>Extensions run on web pages.</b><p>Vespera runs an extension’s page scripts and styles (what most ad blockers, dark modes, and site tweaks use). Popup and options pages, background contexts, storage, messaging and common tabs/action/scripting APIs run. Request blocking (webRequest/declarativeNetRequest) is not supported; extensions that rely on it show a compatibility warning on their card.</p></div></div>` : ''}<div class="card extension-install-card"><div class="row" style="gap:10px;flex-wrap:wrap"><b>Install from a source you trust</b><span class="grow"></span><span class="small faint">Nothing installs without your say-so.</span></div>
        <p class="muted" style="margin-top:10px">Every extension package is reviewed before it runs. Extensions can read or change website content; only load code you trust. Vespera supports a subset of Chrome’s extension APIs, so some extensions may not work as expected.</p>
        <div class="extension-dev-row"><div><label class="s-label" for="ext-developer-mode">Developer mode</label><div class="s-desc">Enables unpacked extension folders on this device. Vespera still shows a permission review; this security setting is not synced.</div></div><label class="switch"><input type="checkbox" id="ext-developer-mode" aria-label="Developer mode" ${state.settings.extensions.developerMode ? 'checked' : ''} ${!desktopReady || state.private ? 'disabled' : ''}><span class="track"></span><span class="thumb"></span></label></div>
        <div class="row extension-install-actions">
          <button class="btn btn-primary" id="ext-open-store">${icon('external')} Open Chrome Web Store</button>
          <button class="btn" data-ext-open="https://github.com/topics/chrome-extension">${icon('code')} Explore GitHub</button>
          <button class="btn" id="ext-load" ${!desktopReady || state.private ? 'disabled' : ''}>${icon('puzzle')} Install package (.zip / .crx)</button>
          <button class="btn" id="ext-load-unpacked" ${state.settings.extensions.developerMode ? '' : 'hidden'}>${icon('code')} Load unpacked</button>
        </div>
        <div class="extension-store-install"><label class="s-label" for="store-url">Install from a Chrome Web Store link</label><div class="s-desc">Paste the store page address; Vespera reviews the package before anything runs.</div><div class="row extension-store-row"><input class="input" id="store-url" placeholder="https://chromewebstore.google.com/detail/…" aria-label="Chrome Web Store URL" spellcheck="false"><button class="btn btn-primary" id="ext-store-install" ${!desktopReady || state.private ? 'disabled' : ''}>${icon('puzzle')} Add to Vespera</button></div></div>
        <p class="small faint extension-dev-note" id="extension-dev-note"></p>
      </div>
    </section>

    <section class="section" id="built-in"><h2>${icon('shield')} Built-in</h2>
      <p class="muted small" style="margin-top:-6px">Ships with Vespera — no download, store, or account required.</p>
      <div class="cm-toolbar"><input class="input" id="ext-search" placeholder="Find an extension…" aria-label="Search extensions" style="max-width:340px"><div class="segmented" id="ext-filter"><button data-filter="all" class="active">All</button><button data-filter="enabled">Enabled</button></div><span class="grow"></span></div>
      <div class="extension-grid" id="ext-grid"></div>
    </section>

    <section class="section" id="installed"><h2>${icon('puzzle')} Installed</h2>
      <p class="muted small" style="margin-top:-6px">Enable or disable third-party extensions, pin toolbar actions, review what each one can access, or remove them. Disabled extensions stay installed but do not run.</p>
      <div class="card"><div id="ext-external"></div></div>
    </section>

    <section class="section" id="access"><h2>${icon('lock')} Site access</h2>
      <p class="muted small" style="margin-top:-6px">See which installed extensions can act on the website in your active tab — exactly what the site can be reached by.</p>
      <div id="ext-access"></div>
    </section>

    <section class="section" id="catalog"><h2>${icon('sparkle')} Discover</h2><p class="muted small" style="margin-top:-6px">A short list of useful projects. Buttons open the developer’s own download page in a new tab — review every package before installing.</p><div class="extension-grid" id="catalog-grid" style="margin-top:14px"></div></section>
  </div>`;

  // Chrome order: your extensions first, then built-ins, discovery, site
  // access, and install/developer controls last.
  const pageEl = container.querySelector('.extensions-page');
  for (const id of ['installed', 'built-in', 'catalog', 'access', 'general']) {
    const el = pageEl.querySelector('#' + id);
    if (el) pageEl.appendChild(el);
  }
  container.querySelectorAll('[data-section]').forEach((a) => a.onclick = (e) => { e.preventDefault(); container.querySelector('#' + a.dataset.section)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  container.querySelectorAll('[data-ext-open]').forEach((btn) => btn.onclick = () => ctx.openTab(btn.dataset.extOpen));

  const developerToggle = container.querySelector('#ext-developer-mode');
  const unpackedButton = container.querySelector('#ext-load-unpacked');
  const developerNote = container.querySelector('#extension-dev-note');
  const syncDeveloperControls = () => {
    const on = Boolean(state.settings.extensions.developerMode);
    unpackedButton.hidden = !on;
    unpackedButton.disabled = !desktopReady || state.private || !on;
    developerNote.textContent = !desktopReady
      ? 'Install extensions in the Vespera desktop app.'
      : state.private ? 'Extensions are unavailable in private windows.'
        : on ? 'Unpacked folders are copied into Vespera’s extension store after you approve the permission review.'
          : 'Turn on Developer mode to load an unpacked folder.';
  };
  developerToggle.onchange = () => {
    const next = developerToggle.checked;
    if (!state.set('extensions.developerMode', next)) developerToggle.checked = !next;
    syncDeveloperControls();
    ctx.toast(`Developer mode ${developerToggle.checked ? 'enabled' : 'disabled'}`, 'info');
  };
  syncDeveloperControls();

  const builtinEnabled = (ext) => ext.action ? true : Boolean(valueAt(state.settings, ext.setting));
  function render() {
    const list = BUILTIN_EXTENSIONS.filter((ext) => (ext.name + ' ' + ext.description).toLowerCase().includes(query.toLowerCase()) && (filter !== 'enabled' || builtinEnabled(ext)));
    container.querySelector('#ext-grid').innerHTML = list.map((ext) => `<article class="extension-card"><div class="row"><span class="extension-icon ${escapeHtml(ext.id)}\">${icon(ext.icon)}</span><span class="chip">${escapeHtml(ext.category)}</span><span class="grow"></span>${ext.setting ? `<label class="switch"><input type="checkbox" data-ext-toggle="${escapeHtml(ext.id)}" aria-label="Enable ${escapeHtml(ext.name)}" ${builtinEnabled(ext) ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label>` : '<span class="chip chip-ok">Ready</span>'}</div><h3>${escapeHtml(ext.name)}</h3><p>${escapeHtml(ext.description)}</p><div class="extension-card-foot"><span class="small faint">Vespera · v${escapeHtml(ext.version)}</span>${ext.action ? '<button class="text-btn" data-ext-action="reader">Open Reader View ↗</button>' : `<span class="small ${builtinEnabled(ext) ? 'extension-on' : 'muted'}">${builtinEnabled(ext) ? 'Enabled' : 'Disabled'}</span>`}</div><details><summary>Details & permissions</summary><p>${escapeHtml(ext.detail)}</p></details></article>`).join('') || '<div class="empty">No extensions match your search.</div>';
    container.querySelectorAll('[data-ext-toggle]').forEach((input) => input.onchange = () => {
      const ext = BUILTIN_EXTENSIONS.find((item) => item.id === input.dataset.extToggle);
      if (!ext) return;
      const ok = state.set(ext.setting, input.checked);
      if (!ok) input.checked = !input.checked;
      render();
      ctx.toast(`${ext.name} ${input.checked ? 'enabled' : 'disabled'}`, 'ok');
    });
    container.querySelector('[data-ext-action="reader"]')?.addEventListener('click', () => ctx.reader());

    // Third-party extensions: details and controls reflect the desktop runtime's supported subset.
    const pinnedIds = new Set(Array.isArray(state.settings.extensions.pinnedIds) ? state.settings.extensions.pinnedIds : []);
    const activeHost = hostFromUrl(ctx.getActiveSite?.()?.url || ctx.getActiveTab?.()?.url || '');
    const externalList = container.querySelector('#ext-external');
    externalList.innerHTML = external.length ? external.map((ext) => {
      const id = escapeHtml(ext.id || '');
      const name = escapeHtml(ext.name || 'Unnamed extension');
      const iconData = typeof ext.icon === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(ext.icon) ? `<img src="${ext.icon}" alt="" referrerpolicy="no-referrer">` : icon('puzzle');
      const permissionList = Array.isArray(ext.permissions) ? ext.permissions : [];
      const siteAccess = Array.isArray(ext.hostPermissions) ? ext.hostPermissions : [];
      const access = extensionSiteAccess(ext, activeHost);
      const pinned = pinnedIds.has(ext.id);
      const statusLabel = ext.enabled ? 'Enabled' : 'Disabled';
      return `<article class="extension-manager-card ${ext.enabled ? '' : 'is-disabled'}"><div class="extension-manager-head"><span class="extension-manager-icon">${iconData}</span><div class="extension-manager-title"><h3>${name}</h3><div class="extension-manager-meta">v${escapeHtml(ext.version || '?')} · Manifest ${escapeHtml(ext.manifestVersion || '—')} · ${statusLabel}</div></div><span class="chip ${ext.enabled ? 'chip-ok' : ''}">${statusLabel}</span></div>
        <p class="extension-manager-description">${escapeHtml(ext.description || 'No description supplied by the extension developer.')}</p>
        <div class="extension-manager-access"><span>${icon('lock')} Site access</span><span class="small muted">${escapeHtml(siteAccess.length ? access.access : 'No host access declared')}</span><span class="grow"></span><label class="switch" title="${siteAccess.length ? 'Turn site access on or off (enables or disables this extension — Vespera has no per-site grant store, access follows its declared host permissions)' : 'This extension declares no site access'}"><input type="checkbox" role="switch" data-site-access-toggle="${id}" aria-label="Site access for ${name}: ${escapeHtml(access.access)}" aria-checked="${ext.enabled && siteAccess.length > 0}" ${ext.enabled && siteAccess.length ? 'checked' : ''} ${siteAccess.length ? '' : 'disabled'}><span class="track"></span><span class="thumb"></span></label><button class="icon-btn" data-info-ext="${id}" title="Details for ${name}" aria-label="Details for ${name}" aria-expanded="${openDetailsId === ext.id}">${icon('info')}</button></div>
        <p class="extension-manager-capability">${icon('bolt')}<span>${escapeHtml(extensionCapabilities(ext).join(' · '))}</span></p>
        ${Array.isArray(ext.warnings) && ext.warnings.length ? `<div class="extension-notice" role="note">${icon('info')}<div><b>Compatibility notes</b>${ext.warnings.map((w) => `<p>${escapeHtml(w)}</p>`).join('')}</div></div>` : ''}
        ${Array.isArray(ext.unsupported) && ext.unsupported.length ? `<div class="extension-notice" role="note">${icon('warning')}<div><b>Some APIs are not supported</b><p>This extension declares ${ext.unsupported.map((u) => escapeHtml(u)).join(', ')} — Vespera's browser view cannot provide those, so parts of it may not work. Page scripts, popup/options and background still run.</p></div></div>` : ''}
        <div class="extension-manager-controls"><div class="extension-manager-control"><span>${icon('puzzle')} Enabled</span><label class="switch"><input type="checkbox" data-enable-ext="${id}" aria-label="Enable ${name}" ${ext.enabled ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label></div><div class="extension-manager-control"><span>${icon('pin')} Pin to toolbar</span><label class="switch"><input type="checkbox" data-pin-toggle="${id}" aria-label="Pin ${name} to toolbar" ${pinned ? 'checked' : ''} ${!ext.enabled ? 'disabled' : ''}><span class="track"></span><span class="thumb"></span></label></div>${ext.popup ? `<button class="btn btn-sm" data-open-ext="${id}">${icon('external')} Open popup</button>` : ''}${ext.options ? `<button class="btn btn-sm" data-options-ext="${id}">${icon('gear')} Options</button>` : ''}<button class="btn btn-sm" data-reload-ext="${id}">${icon('refresh')} Reload</button><button class="btn btn-danger btn-sm" data-remove-ext="${id}">${icon('trash')} Remove</button></div>
        <div class="extension-manager-details extension-details-panel" data-ext-details-panel="${id}" ${openDetailsId === ext.id ? '' : 'hidden'}><div class="extension-details-grid"><div><span>Extension ID</span><code>${id || 'Unavailable'}</code></div><div><span>Status</span><p>${statusLabel} · v${escapeHtml(ext.version || '?')} · Manifest ${escapeHtml(ext.manifestVersion || '—')}</p></div><div><span>Toolbar action</span><p>${ext.popup ? 'Popup available' : 'No popup declared'}${ext.actionTitle ? ' · ' + escapeHtml(ext.actionTitle) : ''}</p></div><div><span>Can do</span><p>${escapeHtml(extensionCapabilities(ext).join(' · '))}</p></div><div><span>Permissions</span>${permissionList.length ? `<div class="extension-perms-list">${permissionList.map((entry) => `<code>${escapeHtml(entry)}</code>`).join('')}</div>` : '<p>None declared</p>'}</div><div><span>Site access — ${escapeHtml(access.access)}</span>${siteAccess.length ? `<div class="extension-perms-list">${siteAccess.map((entry) => `<code>${escapeHtml(entry)}</code>`).join('')}</div>` : '<p>No host access declared</p>'}</div></div><p class="small faint">Declared permissions are a summary, not a security guarantee. Extensions may still access pages or data through supported APIs.</p></div></article>`;
    }).join('') : '<div class="empty">No third-party extensions yet.<p class="small muted">Install a reviewed .zip/.crx package, load an unpacked folder with Developer mode, or paste a Chrome Web Store link — all in Install &amp; developer below.</p></div>';

    // Enabled switch and site-access switch share one path: Vespera has no
    // per-site grant store, so site access follows the declared host
    // permissions while the extension is enabled, and none while disabled.
    const bindEnableToggle = (input) => input.onchange = async () => {
      const id = input.dataset.enableExt || input.dataset.siteAccessToggle, requested = input.checked;
      const ext = external.find((item) => item.id === id);
      input.disabled = true;
      try {
        const result = requested ? await window.vespera.extensions.enable(id) : await window.vespera.extensions.disable(id);
        if (!result?.ok) { ctx.toast(result?.message || 'Could not update this extension.', 'error'); external = await window.vespera.extensions.list(); }
        else { external = result.extensions || await window.vespera.extensions.list(); ctx.toast(`${requested ? 'Enabled' : 'Disabled'} ${ext?.name || 'extension'}${input.dataset.siteAccessToggle ? ' — site access ' + (requested ? 'on' : 'off') : ''}`, 'ok'); }
        bus.emit('extensions', external);
        render();
      } catch (err) { ctx.toast(err.message || 'Could not update this extension.', 'error'); input.disabled = false; input.checked = !requested; }
    };
    externalList.querySelectorAll('[data-enable-ext], [data-site-access-toggle]').forEach(bindEnableToggle);
    // Info (i) toggles the in-page details panel on the extension's card —
    // details stay in the Extensions page, no popover.
    const toggleDetailsPanel = (id, { scroll = false } = {}) => {
      openDetailsId = openDetailsId === id && !scroll ? null : id;
      container.querySelectorAll('[data-ext-details-panel]').forEach((panel) => { panel.hidden = panel.dataset.extDetailsPanel !== openDetailsId; });
      container.querySelectorAll('[data-info-ext]').forEach((button) => button.setAttribute('aria-expanded', String(button.dataset.infoExt === openDetailsId)));
      if (scroll && openDetailsId) container.querySelector(`[data-ext-details-panel="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    const setPinned = (id, checked) => {
      const ids = new Set(Array.isArray(state.settings.extensions.pinnedIds) ? state.settings.extensions.pinnedIds : []);
      if (checked) ids.add(id); else ids.delete(id);
      if (!state.set('extensions.pinnedIds', [...ids])) return false;
      bus.emit('extensions', external);
      return true;
    };
    externalList.querySelectorAll('[data-pin-toggle]').forEach((input) => input.onchange = () => {
      const id = input.dataset.pinToggle;
      if (!setPinned(id, input.checked)) { input.checked = !input.checked; return; }
      ctx.toast(input.checked ? 'Extension pinned to the toolbar' : 'Extension unpinned', 'ok');
      render();
    });
    externalList.querySelectorAll('[data-info-ext]').forEach((button) => button.onclick = () => toggleDetailsPanel(button.dataset.infoExt));
    externalList.querySelectorAll('[data-open-ext]').forEach((button) => button.onclick = () => bridge.openExtensionAction(button.dataset.openExt, button));
    externalList.querySelectorAll('[data-options-ext]').forEach((button) => button.onclick = () => bridge.openExtensionAction(button.dataset.optionsExt, button, true));
    externalList.querySelectorAll('[data-reload-ext]').forEach((button) => button.onclick = async () => {
      external = await window.vespera.extensions.list().catch(() => external);
      bus.emit('extensions', external);
      render();
      ctx.toast('Extension reloaded from disk', 'ok');
    });
    externalList.querySelectorAll('[data-remove-ext]').forEach((btn) => btn.onclick = async () => {
      if (!await confirmAction({ title: 'Remove extension?', message: 'This unloads the extension and deletes Vespera’s installed copy. Its developer source folder is not changed.', confirmText: 'Remove', danger: true })) return;
      try {
        const result = await window.vespera.extensions.remove(btn.dataset.removeExt);
        if (result.ok) {
          external = result.extensions || [];
          const pinned = new Set(state.settings.extensions.pinnedIds || []); pinned.delete(btn.dataset.removeExt); state.set('extensions.pinnedIds', [...pinned]);
          bus.emit('extensions', external);
          render(); ctx.toast('Extension removed', 'ok');
        } else ctx.toast(result.message || 'Extension could not be removed.', 'error');
      } catch (err) { ctx.toast(err.message || 'The extension could not be removed.', 'error'); }
    });

    /* ---- Access on the active site (screenshot-3 style) ---- */
    const accessHost = hostFromUrl(ctx.getActiveSite?.()?.url || ctx.getActiveTab?.()?.url || '');
    const accessHost_el = container.querySelector('#ext-access');
    if (!accessHost) {
      accessHost_el.innerHTML = `<div class="card access-empty"><div class="access-empty-icon">${icon('globe')}</div><div><b>Open a website to see its extension access</b><p class="small muted">This panel lists which installed extensions can read or change the site in your active tab — the access that extension has on this page.</p></div></div>`;
    } else if (!external.length) {
      accessHost_el.innerHTML = `<div class="card access-empty"><div class="access-empty-icon">${icon('puzzle')}</div><div><b>No extensions to report on ${escapeHtml(accessHost)}</b><p class="small muted">Installed extensions appear here, split into those that can act on this site and those that don’t need to.</p></div></div>`;
    } else {
      const full = external.filter((ext) => ext.enabled && extensionSiteAccess(ext, accessHost).onSite);
      const rest = external.filter((ext) => !(ext.enabled && extensionSiteAccess(ext, accessHost).onSite));
      // Settings-style row: site-access switch (enable/disable — no
      // per-site grant store exists) + info (i) opening the in-page
      // details panel on the extension's Installed card.
      const accessRow = (ext, muted) => {
        const declared = Array.isArray(ext.hostPermissions) && ext.hostPermissions.length > 0;
        const name = escapeHtml(ext.name || 'Unnamed extension');
        return `<div class="access-row${muted ? ' is-muted' : ''}"><span class="access-row-icon">${typeof ext.icon === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(ext.icon) ? `<img src="${ext.icon}" alt="" referrerpolicy="no-referrer">` : icon('puzzle')}</span><span class="access-row-name">${name}<small>${escapeHtml(ext.enabled ? extensionSiteAccess(ext, accessHost).access : 'Disabled')}</small></span><label class="switch" title="${declared ? 'Site access on/off for ' + name : name + ' declares no site access'}"><input type="checkbox" role="switch" data-site-access-toggle="${escapeHtml(ext.id || '')}" aria-label="Site access for ${name} on ${escapeHtml(accessHost)}" aria-checked="${Boolean(ext.enabled && declared)}" ${ext.enabled && declared ? 'checked' : ''} ${declared ? '' : 'disabled'}><span class="track"></span><span class="thumb"></span></label><button class="icon-btn" data-info-ext="${escapeHtml(ext.id || '')}" title="Details for ${name}" aria-label="Details for ${name}" aria-expanded="${openDetailsId === ext.id}">${icon('info')}</button></div>`;
      };
      accessHost_el.innerHTML = `<div class="card access-panel"><div class="access-group">
        <div class="access-group-head"><span class="access-group-mark">${icon('shield')}</span><div><b>Full access</b><p class="small muted">These extensions can see and change information on ${escapeHtml(accessHost)}.</p></div><span class="chip chip-accent">${full.length}</span></div>
        ${full.length ? full.map((ext) => accessRow(ext, false)).join('') : '<p class="access-empty-note">No installed extension acts on this site.</p>'}
      </div>
      <div class="access-group">
        <div class="access-group-head"><span class="access-group-mark">${icon('lock')}</span><div><b>No access needed</b><p class="small muted">These extensions don’t need to see and change information on ${escapeHtml(accessHost)}.</p></div><span class="chip">${rest.length}</span></div>
        ${rest.length ? rest.map((ext) => accessRow(ext, true)).join('') : '<p class="access-empty-note">Every installed extension can act on this site.</p>'}
      </div>
      <div class="access-foot"><button class="btn btn-sm" data-access-details aria-expanded="${accessDetailsOpen}">${icon('info')} View access details</button><button class="btn btn-ghost btn-sm" data-access-manage>${icon('puzzle')} Manage extensions</button></div>
      <div class="extension-manager-details" data-access-details-panel ${accessDetailsOpen ? '' : 'hidden'}><div class="menu-label">Access on ${escapeHtml(accessHost)}</div>${external.map((ext) => `<div class="access-pop-row"><span class="access-row-icon">${typeof ext.icon === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(ext.icon) ? `<img src="${ext.icon}" alt="" referrerpolicy="no-referrer">` : icon('puzzle')}</span><span class="access-row-name">${escapeHtml(ext.name || 'Unnamed extension')}<small>${escapeHtml(ext.enabled ? extensionSiteAccess(ext, accessHost).access : 'Disabled')}${Array.isArray(ext.hostPermissions) && ext.hostPermissions.length ? ' · ' + escapeHtml(ext.hostPermissions.join(' · ')) : ''}</small></span></div>`).join('')}<p class="small faint">Access is computed from each extension’s declared host permissions. Turning a switch off disables the extension everywhere; Vespera has no per-site grant store yet.</p></div>
      </div>`;
      accessHost_el.querySelectorAll('[data-site-access-toggle]').forEach(bindEnableToggle);
      accessHost_el.querySelectorAll('[data-info-ext]').forEach((button) => button.onclick = () => toggleDetailsPanel(button.dataset.infoExt, { scroll: true }));
      accessHost_el.querySelector('[data-access-manage]')?.addEventListener('click', () => container.querySelector('#installed')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      accessHost_el.querySelector('[data-access-details]')?.addEventListener('click', (e) => {
        accessDetailsOpen = !accessDetailsOpen;
        e.currentTarget.setAttribute('aria-expanded', String(accessDetailsOpen));
        const panel = accessHost_el.querySelector('[data-access-details-panel]');
        if (panel) panel.hidden = !accessDetailsOpen;
      });
    }

    const grid = container.querySelector('#catalog-grid');
    grid.innerHTML = EXTENSION_CATALOG.map((ext) => `<article class="extension-card"><div class="row"><span class="extension-icon">${icon('code')}</span><span class="chip">${escapeHtml(ext.category)}</span><span class="grow"></span></div><h3>${escapeHtml(ext.name)}</h3><p>${escapeHtml(ext.description)}</p><div class="extension-card-foot"><span class="small faint">${escapeHtml(ext.developer)}</span><button class="text-btn" data-catalog-url="${escapeHtml(ext.url)}">Download page ↗</button></div></article>`).join('');
    grid.querySelectorAll('[data-catalog-url]').forEach((button) => button.onclick = (e) => { e.preventDefault(); ctx.openTab(button.dataset.catalogUrl); });
  }

  const loadExtension = async (method, { timeoutMs = 0 } = {}) => {
    const buttons = [container.querySelector('#ext-load'), unpackedButton, container.querySelector('#ext-store-install')];
    buttons.forEach((button) => { if (button) button.disabled = true; });
    let outcome = null, timer = null;
    try {
      outcome = timeoutMs
        ? await Promise.race([method(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The install timed out. Check your connection and try again.')), timeoutMs); })])
        : await method();
      if (outcome?.ok) { external = outcome.extensions || await window.vespera.extensions.list(); bus.emit('extensions', external); render(); ctx.toast(outcome.note || `${outcome.name || 'Extension'} installed. Review its details below.`, outcome.note ? 'info' : 'ok', outcome.note ? 9000 : 5000); }
      else if (!outcome?.canceled) ctx.toast(outcome?.message || 'This extension could not be loaded.', 'error', 6500);
    } catch (err) { ctx.toast(err.message || 'This extension could not be loaded.', 'error', 6500); }
    finally { if (timer) clearTimeout(timer); buttons.forEach((button) => { if (button?.isConnected) button.disabled = !desktopReady || state.private; }); syncDeveloperControls(); }
    return outcome;
  };
  container.querySelector('#ext-load').onclick = () => loadExtension(() => window.vespera.extensions.install());
  unpackedButton.onclick = () => {
    if (!state.settings.extensions.developerMode) return ctx.toast('Turn on Developer mode first.', 'info');
    loadExtension(() => window.vespera.extensions.loadUnpacked());
  };
  container.querySelector('#ext-open-store').onclick = () => ctx.openTab('https://chromewebstore.google.com/');
  container.querySelector('#ext-search').oninput = (e) => {
    query = e.target.value;
    render();
    const q = query.toLowerCase();
    container.querySelectorAll('.extension-manager-card').forEach((card) => {
      card.classList.toggle('hidden', Boolean(q) && !card.textContent.toLowerCase().includes(q));
    });
  };
  container.querySelector('#ext-filter').onclick = (e) => {
    const button = e.target.closest('[data-filter]'); if (!button) return;
    filter = button.dataset.filter;
    container.querySelectorAll('[data-filter]').forEach((item) => item.classList.toggle('active', item === button));
    render();
  };

  const storeInput = container.querySelector('#store-url');
  const installFromStore = async () => {
    const url = storeInput.value.trim();
    if (!url) { storeInput.focus(); return ctx.toast('Paste the extension’s Chrome Web Store link first.', 'info'); }
    if (!/(?:chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url) && !/\b[a-p]{32}\b/i.test(url)) return ctx.toast('That does not look like a Chrome Web Store link. Copy the address bar from the store page.', 'error', 6000);
    const id = (url.match(/\b([a-p]{32})\b/i) || [])[1]?.toLowerCase();
    const confirmed = await confirmAction({
      title: 'Add this extension to Vespera?',
      message: `${id ? `Extension ID: ${id}. ` : ''}Extensions can read or change website content, and Vespera runs a subset of Chrome extension APIs. Only add extensions you trust. Nothing has been downloaded yet; its permissions appear in the details panel after install.`,
      confirmText: 'Add to Vespera',
    });
    if (!confirmed) return;
    ctx.toast('Installing extension… downloading from the Chrome Web Store.', 'info', 12000);
    return loadExtension(() => window.vespera.extensions.installFromStore(url), { timeoutMs: 100000 }).then(async (outcome) => {
      if (outcome?.ok) storeInput.value = '';
      external = await window.vespera.extensions.list().catch(() => external);
      bus.emit('extensions', external);
      if (container.isConnected) render();
    });
  };
  container.querySelector('#ext-store-install').onclick = installFromStore;
  storeInput.onkeydown = (e) => { if (e.key === 'Enter') installFromStore(); };

  render();
  let alive = true;
  // Installs from a Web Store page (app.js) refresh the Installed list
  // here without a page reload. Guard on identity: this page emits the
  // same array it already rendered for its own actions.
  const offExtensions = bus.on('extensions', (items) => {
    if (!alive || !container.isConnected || !Array.isArray(items) || items === external) return;
    external = items;
    render();
  });
  if (desktopReady && !state.private) window.vespera.extensions.list().then((items) => {
    if (alive && container.isConnected) { external = Array.isArray(items) ? items : []; bus.emit('extensions', external); render(); }
  }).catch(() => {});
  return () => { alive = false; offExtensions(); };
}

function valueAt(object, path) { return path.split('.').reduce((o, key) => o?.[key], object); }
