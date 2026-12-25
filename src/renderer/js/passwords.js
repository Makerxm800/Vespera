/**
 * Password manager UI.
 *
 * Storage and encryption live behind `window.vespera.passwords` (Rust).
 * The renderer never logs a password, never puts one in app state or
 * localStorage, and only holds one in a short-lived closure while the
 * Save/Update prompt is open or while filling a form the user approved.
 * Nothing here runs in a private window.
 */
import { state } from './state.js';
import { icon } from './icons.js';
import { escapeHtml, toast } from './toasts.js';
import { confirmAction } from './dialog.js';

let fillCredentials = null; // (tab, username, password) => boolean|Promise<boolean>
const promptQueue = [];
let promptOpen = false;
const dismissedOffers = new Set();

export function initPasswords({ fill } = {}) {
  fillCredentials = typeof fill === 'function' ? fill : null;
}

export function passwordsAvailable() {
  return Boolean(window.vespera?.passwords?.list && window.vespera?.passwords?.save);
}

function originOf(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url.origin : '';
  } catch { return ''; }
}

/** list() may return an array, or { entries, never } — accept both. */
export function normalizePasswordList(result) {
  const entries = Array.isArray(result) ? result
    : Array.isArray(result?.entries) ? result.entries
    : Array.isArray(result?.passwords) ? result.passwords : [];
  const never = Array.isArray(result?.never) ? result.never
    : Array.isArray(result?.neverSaved) ? result.neverSaved : [];
  return {
    entries: entries.filter((e) => e && (e.id || e.origin)).map((e) => ({
      id: String(e.id ?? `${e.origin}|${e.username || ''}`),
      origin: String(e.origin || ''),
      username: String(e.username || ''),
      updatedAt: e.updatedAt || e.updated_at || null,
    })),
    never: never.map((n) => (typeof n === 'string' ? { origin: n } : { origin: String(n?.origin || ''), id: n?.id })).filter((n) => n.origin),
  };
}

async function listFor(origin) {
  if (!passwordsAvailable()) return { entries: [], never: [] };
  try { return normalizePasswordList(await window.vespera.passwords.list(origin)); }
  catch { return { entries: [], never: [] }; }
}

/* ------------------------------------------------------------------ */
/* Scripts injected into pages (child webview via guest.eval; the     */
/* iframe fallback uses the same logic inside guest-bridge.js).       */
/* ------------------------------------------------------------------ */

/**
 * Watch for a login form submit and report it to the UI. Channels, in
 * order: a Tauri event/invoke if the shell exposes one to the guest, a
 * postMessage to a parent frame, and a one-shot pending slot the UI can
 * read back with guest.eval (SPA logins that never navigate). The
 * password is never written to page storage.
 */
export function loginDetectionScript() {
  return `(() => {
    if (window.__vesperaLoginWatch) return 'already';
    window.__vesperaLoginWatch = true;
    const send = (type, payload) => {
      try { window.__TAURI__?.event?.emit?.(type, payload); } catch {}
      try { window.__TAURI_INTERNALS__?.invoke?.(type.replace(':', '_'), payload); } catch {}
      try { if (window.parent && window.parent !== window) window.parent.postMessage({ type, ...payload }, '*'); } catch {}
    };
    const usernameFor = (form, passwordField) => {
      const fields = [...form.querySelectorAll('input')];
      const named = fields.find((f) => /username|email|login/i.test(f.autocomplete || '') || f.type === 'email');
      if (named?.value) return named.value;
      const before = fields.slice(0, fields.indexOf(passwordField)).reverse()
        .find((f) => ['text', 'email', 'tel', ''].includes(f.type) && f.value);
      return before?.value || '';
    };
    const hasLoginForm = () => Boolean(document.querySelector('input[type="password"]'));
    const reportForm = () => { if (hasLoginForm()) send('guest:login-form', { type: 'vespera:login-form', origin: location.origin, url: location.href, hasPassword: true }); };
    document.addEventListener('submit', (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      const passwordField = form.querySelector('input[type="password"]');
      if (!passwordField?.value) return;
      const payload = { type: 'vespera:login', origin: location.origin, url: location.href, username: usernameFor(form, passwordField), password: passwordField.value };
      window.__vesperaPendingLogin = payload;
      send('guest:login', payload);
    }, true);
    new MutationObserver(() => reportForm()).observe(document.documentElement, { childList: true, subtree: true });
    reportForm();
    return hasLoginForm() ? 'login-form' : 'watching';
  })()`;
}

/** Read-and-clear the pending login an SPA submit left behind. */
export const pendingLoginScript = `(() => {
  const pending = window.__vesperaPendingLogin || null;
  window.__vesperaPendingLogin = null;
  return pending;
})()`;

/** True when the page currently shows a password field. */
export const loginFormPresentScript = `Boolean(document.querySelector('input[type="password"]'))`;

/** Fill the login form. Only ever run after the user clicks Autofill. */
export function autofillScript(username, password) {
  const data = JSON.stringify({ username: String(username || ''), password: String(password || '') });
  return `(() => {
    const creds = ${data};
    const passwordField = document.querySelector('input[type="password"]');
    if (!passwordField) return false;
    const form = passwordField.closest('form') || document;
    const fields = [...form.querySelectorAll('input')];
    const usernameField = fields.find((f) => /username|email|login/i.test(f.autocomplete || '') || f.type === 'email')
      || fields.slice(0, fields.indexOf(passwordField)).reverse().find((f) => ['text', 'email', 'tel', ''].includes(f.type));
    const setValue = (field, value) => {
      if (!field) return;
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
      if (setter) setter.call(field, value); else field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setValue(usernameField, creds.username);
    setValue(passwordField, creds.password);
    passwordField.focus();
    return true;
  })()`;
}

/* ------------------------------------------------------------------ */
/* Save / Update / Never prompt                                       */
/* ------------------------------------------------------------------ */

/**
 * A login form was submitted on `tab`. Offer to save it — unless this is
 * a private window, the origin is on the never list, or the exact
 * credential is already saved unchanged.
 */
export async function handleLoginSubmit(tab, data) {
  let password = typeof data?.password === 'string' ? data.password : '';
  const origin = originOf(data?.origin || data?.url || tab?.url);
  const username = String(data?.username || '').slice(0, 320);
  if (!password || !origin || state.private || !passwordsAvailable() || state.settings.passwords?.offerToSave === false) { password = ''; return; }
  try {
    const never = await window.vespera.passwords.isNever(origin).catch(() => false);
    if (never === true || never?.never === true || never?.isNever === true) { password = ''; return; }
  } catch { /* fall through to the prompt */ }
  const { entries: all } = await listFor(origin);
  const entries = all.filter((e) => originOf(e.origin) === origin);
  const existing = entries.find((e) => e.username === username) || (entries.length === 1 && !username ? entries[0] : null);
  if (existing) {
    // Already saved: only prompt when the password actually changed.
    try {
      const current = await window.vespera.passwords.reveal(existing.id).catch(() => null);
      const currentPassword = typeof current === 'string' ? current : current?.password;
      if (currentPassword && currentPassword === password) { password = ''; return; }
    } catch { /* prompt as an update */ }
  }
  promptQueue.push({ tab, origin, username, password, update: Boolean(existing) });
  password = '';
  showNextPrompt();
}

function showNextPrompt() {
  if (promptOpen) return;
  const item = promptQueue.shift();
  if (!item) return;
  promptOpen = true;
  const host = (() => { try { return new URL(item.origin).hostname; } catch { return item.origin; } })();
  const dialog = document.createElement('dialog');
  dialog.className = 'confirm-dialog password-prompt';
  dialog.setAttribute('aria-labelledby', 'password-prompt-title');
  dialog.innerHTML = `
    <div class="dialog-icon">${icon('lock')}</div>
    <h2 id="password-prompt-title">${item.update ? 'Update' : 'Save'} password for ${escapeHtml(host)}?</h2>
    <p>${item.username ? `Account <b>${escapeHtml(item.username)}</b>. ` : ''}Vespera stores it encrypted on this device and can fill it in next time. It is never synced in plain text.</p>
    <div class="dialog-actions password-prompt-actions">
      <button class="btn btn-ghost" data-pw="never">Never for this site</button>
      <button class="btn" data-pw="later">Not now</button>
      <button class="btn btn-primary" data-pw="save">${item.update ? 'Update' : 'Save'}</button>
    </div>`;
  document.body.appendChild(dialog);
  const finish = () => {
    item.password = '';
    promptOpen = false;
    dialog.remove();
    showNextPrompt();
  };
  dialog.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-pw]')?.dataset.pw;
    if (!action) return;
    dialog.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      if (action === 'save') {
        const result = await window.vespera.passwords.save({ origin: item.origin, username: item.username, password: item.password });
        if (result?.ok === false) throw new Error(result.reason || result.message || 'Could not save the password.');
        toast(`Password ${item.update ? 'updated' : 'saved'} for ${host}`, 'ok');
      } else if (action === 'never') {
        await window.vespera.passwords.never(item.origin);
        toast(`Vespera will not offer to save passwords for ${host}`, 'info');
      }
    } catch (err) {
      toast(err.message || 'Could not save the password.', 'error', 6000);
    } finally {
      if (dialog.open) dialog.close();
      finish();
    }
  });
  dialog.addEventListener('cancel', () => { finish(); });
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  dialog.querySelector('[data-pw="save"]')?.focus({ preventScroll: true });
}

/* ------------------------------------------------------------------ */
/* Autofill offer                                                     */
/* ------------------------------------------------------------------ */

/**
 * A page with a login form loaded. If a credential matches its origin,
 * offer to fill it — filling happens only after the user clicks.
 */
export async function maybeOfferAutofill(tab, pageUrl) {
  if (!tab || state.private || !passwordsAvailable() || !fillCredentials || state.settings.passwords?.autofill === false) return;
  const origin = originOf(pageUrl || tab.url);
  if (!origin) return;
  const { entries } = await listFor(origin);
  const entry = entries.find((e) => originOf(e.origin) === origin);
  if (!entry) return;
  const key = `${tab.id}|${origin}|${entry.username}`;
  if (dismissedOffers.has(key) || document.querySelector('.password-offer')) return;
  const host = (() => { try { return new URL(origin).hostname; } catch { return origin; } })();
  const card = document.createElement('div');
  card.className = 'password-offer';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', `Autofill password for ${host}`);
  card.innerHTML = `
    <span class="password-offer-icon">${icon('lock')}</span>
    <span class="password-offer-copy"><b>Fill saved password?</b><small>${escapeHtml(entry.username || host)} · ${escapeHtml(host)}</small></span>
    <button class="btn btn-primary btn-sm" data-pw-fill>Autofill</button>
    <button class="icon-btn" data-pw-dismiss aria-label="Dismiss autofill offer">${icon('x')}</button>`;
  document.body.appendChild(card);
  const dismiss = (remember = true) => {
    if (remember) dismissedOffers.add(key);
    card.remove();
  };
  card.querySelector('[data-pw-dismiss]').onclick = () => dismiss(true);
  card.querySelector('[data-pw-fill]').onclick = async () => {
    const button = card.querySelector('[data-pw-fill]');
    button.disabled = true;
    try {
      const result = await window.vespera.passwords.get(entry.id).catch(() => null)
        || await window.vespera.passwords.reveal(entry.id).catch(() => null);
      let password = typeof result === 'string' ? result : result?.password;
      const username = (typeof result === 'object' && result?.username) || entry.username;
      if (!password) throw new Error('That saved password could not be read.');
      const filled = await fillCredentials(tab, username, password);
      password = '';
      if (filled === false) throw new Error('No login form was found on this page.');
      dismiss(false);
      toast(`Filled your ${host} sign-in`, 'ok');
    } catch (err) {
      button.disabled = false;
      toast(err.message || 'Autofill failed.', 'error', 6000);
    }
  };
  setTimeout(() => { if (card.isConnected) dismiss(false); }, 30000);
}

/* ------------------------------------------------------------------ */
/* Settings → Passwords                                               */
/* ------------------------------------------------------------------ */

function hostLabel(origin) {
  try { return new URL(origin).hostname; } catch { return origin; }
}

async function revealPassword(id) {
  const result = await window.vespera.passwords.reveal(id);
  const password = typeof result === 'string' ? result : result?.password;
  if (!password) throw new Error(result?.reason || result?.message || 'That password could not be revealed.');
  return password;
}

function editPasswordDialog(entry) {
  return new Promise(async (resolve) => {
    let current = '';
    try { current = await revealPassword(entry.id); }
    catch (err) { toast(err.message, 'error', 6000); resolve(false); return; }
    const dialog = document.createElement('dialog');
    dialog.className = 'confirm-dialog password-edit';
    dialog.innerHTML = `
      <div class="dialog-icon">${icon('lock')}</div>
      <h2>Edit saved password</h2>
      <label class="s-label" for="pw-edit-origin">Site</label>
      <input class="input" id="pw-edit-origin" value="${escapeHtml(entry.origin)}" spellcheck="false" autocomplete="off">
      <label class="s-label" for="pw-edit-username">Username</label>
      <input class="input" id="pw-edit-username" value="${escapeHtml(entry.username)}" spellcheck="false" autocomplete="off">
      <label class="s-label" for="pw-edit-password">Password</label>
      <input class="input" id="pw-edit-password" type="password" autocomplete="new-password">
      <div class="dialog-actions">
        <button class="btn" data-pw-edit="cancel">Cancel</button>
        <button class="btn btn-primary" data-pw-edit="save">Save changes</button>
      </div>`;
    document.body.appendChild(dialog);
    const passwordInput = dialog.querySelector('#pw-edit-password');
    passwordInput.value = current;
    current = '';
    const finish = (value) => { passwordInput.value = ''; dialog.remove(); resolve(value); };
    dialog.addEventListener('click', async (event) => {
      const action = event.target.closest('[data-pw-edit]')?.dataset.pwEdit;
      if (!action) return;
      if (action === 'cancel') { dialog.close(); finish(false); return; }
      const origin = originOf(dialog.querySelector('#pw-edit-origin').value.trim());
      const username = dialog.querySelector('#pw-edit-username').value.trim();
      let password = passwordInput.value;
      if (!origin || !password) { toast('Enter a valid site and a password.', 'error'); password = ''; return; }
      dialog.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        const result = await window.vespera.passwords.save({ origin, username, password });
        password = '';
        if (result?.ok === false) throw new Error(result.reason || result.message || 'Could not save those changes.');
        if (origin !== entry.origin || username !== entry.username) {
          await window.vespera.passwords.delete(entry.id).catch(() => {});
        }
        toast('Saved password updated', 'ok');
        dialog.close();
        finish(true);
      } catch (err) {
        password = '';
        toast(err.message || 'Could not save those changes.', 'error', 6000);
        dialog.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      }
    });
    dialog.addEventListener('cancel', () => finish(false));
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.querySelector('#pw-edit-username')?.focus({ preventScroll: true });
  });
}

/** Parse a Chrome/Brave/Edge passwords CSV (name,url,username,password). */
function parsePasswordsCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  if (!rows.length) return [];
  const header = rows[0].map((c) => c.trim().toLowerCase());
  const urlAt = header.indexOf('url'), userAt = header.indexOf('username'), passAt = header.indexOf('password');
  if (urlAt < 0 || passAt < 0) return [];
  return rows.slice(1).map((cells) => ({
    origin: originOf(cells[urlAt] || ''),
    username: userAt >= 0 ? cells[userAt] || '' : '',
    password: cells[passAt] || '',
  })).filter((e) => e.origin && e.password).slice(0, 2000);
}

export async function renderPasswordsSection(container) {
  if (!container) return;
  if (state.private) {
    container.innerHTML = '<p class="small muted">Passwords are unavailable in private windows. Nothing is saved or filled here.</p>';
    return;
  }
  if (!passwordsAvailable()) {
    container.innerHTML = '<p class="small muted">Saved passwords live in the desktop app, encrypted on this device. This web preview cannot store or fill them.</p>';
    return;
  }
  container.innerHTML = '<p class="small muted">Loading saved passwords…</p>';
  let status = null;
  let listed = { entries: [], never: [] };
  try {
    [status, listed] = await Promise.all([
      window.vespera.passwords.status().catch(() => null),
      listFor(null),
    ]);
  } catch { /* rendered below as an honest empty state */ }
  if (!container.isConnected) return;
  const statusText = status?.message
    || (status?.encrypted ? `Encrypted on this device${status.backend ? ` (${status.backend})` : ''}. Passwords are shown only when you reveal one.`
      : status?.ok === false ? `Password storage is unavailable: ${status.reason || 'not set up in this build.'}`
      : 'Stored encrypted on this device by the desktop app. Passwords are shown only when you reveal one.');

  container.innerHTML = `
    <p class="s-desc" role="status">${escapeHtml(statusText)}</p>
    <div class="row library-tools password-tools">
      <input class="input grow" id="password-search" type="search" placeholder="Search saved sites or usernames…" aria-label="Search saved passwords">
      <button class="btn btn-sm" id="password-import">${icon('download')} Import CSV</button>
      <input type="file" id="password-import-file" accept=".csv,text/csv" hidden>
      <button class="btn btn-sm" id="password-export">${icon('external')} Export</button>
    </div>
    <div id="password-list"></div>
    <div class="menu-label">Never save for these sites</div>
    <div id="password-never-list"></div>`;

  const listEl = container.querySelector('#password-list');
  const renderList = () => {
    const query = container.querySelector('#password-search').value.trim().toLowerCase();
    const entries = listed.entries.filter((e) => !query
      || hostLabel(e.origin).toLowerCase().includes(query)
      || e.origin.toLowerCase().includes(query)
      || e.username.toLowerCase().includes(query));
    listEl.innerHTML = entries.length ? entries.map((entry) => `
      <div class="setting-row password-row" data-password-row="${escapeHtml(entry.id)}">
        <div><div class="s-label">${escapeHtml(hostLabel(entry.origin))}</div>
        <div class="s-desc">${escapeHtml(entry.username || 'No username')} · <span data-password-value>••••••••</span></div></div>
        <div class="s-control password-row-actions">
          <button class="btn btn-sm" data-password-reveal="${escapeHtml(entry.id)}">${icon('eye')} Reveal</button>
          <button class="btn btn-sm" data-password-copy="${escapeHtml(entry.id)}">${icon('copy')} Copy</button>
          <button class="btn btn-sm" data-password-edit="${escapeHtml(entry.id)}">${icon('gear')} Edit</button>
          <button class="btn btn-sm btn-danger" data-password-delete="${escapeHtml(entry.id)}">${icon('trash')} Delete</button>
        </div>
      </div>`).join('')
      : `<p class="small muted">${query ? 'No saved passwords match your search.' : 'No saved passwords yet. Sign in on a website and Vespera will offer to save it.'}</p>`;
    wireRows();
  };
  const wireRows = () => {
    listEl.querySelectorAll('[data-password-reveal]').forEach((button) => {
      button.onclick = async () => {
        const value = button.closest('[data-password-row]')?.querySelector('[data-password-value]');
        if (!value) return;
        if (value.dataset.revealed === '1') {
          value.textContent = '••••••••'; delete value.dataset.revealed;
          button.innerHTML = `${icon('eye')} Reveal`;
          return;
        }
        button.disabled = true;
        try {
          value.textContent = await revealPassword(button.dataset.passwordReveal);
          value.dataset.revealed = '1';
          button.innerHTML = `${icon('eyeOff')} Hide`;
          setTimeout(() => {
            if (value.isConnected && value.dataset.revealed === '1') {
              value.textContent = '••••••••'; delete value.dataset.revealed;
              button.innerHTML = `${icon('eye')} Reveal`;
            }
          }, 15000);
        } catch (err) { toast(err.message, 'error', 6000); }
        finally { button.disabled = false; }
      };
    });
    listEl.querySelectorAll('[data-password-copy]').forEach((button) => {
      button.onclick = async () => {
        button.disabled = true;
        let password = '';
        try {
          password = await revealPassword(button.dataset.passwordCopy);
          await navigator.clipboard.writeText(password);
          toast('Password copied — clear your clipboard when you are done', 'ok', 5000);
        } catch (err) { toast(err.message || 'Could not copy that password.', 'error', 6000); }
        finally { password = ''; button.disabled = false; }
      };
    });
    listEl.querySelectorAll('[data-password-edit]').forEach((button) => {
      button.onclick = async () => {
        const entry = listed.entries.find((e) => e.id === button.dataset.passwordEdit);
        if (entry && await editPasswordDialog(entry)) renderPasswordsSection(container);
      };
    });
    listEl.querySelectorAll('[data-password-delete]').forEach((button) => {
      button.onclick = async () => {
        const entry = listed.entries.find((e) => e.id === button.dataset.passwordDelete);
        if (!await confirmAction({ title: 'Delete saved password?', message: `The saved sign-in for ${hostLabel(entry?.origin || 'this site')} will be removed from this device.`, confirmText: 'Delete password', danger: true })) return;
        try {
          const result = await window.vespera.passwords.delete(button.dataset.passwordDelete);
          if (result?.ok === false) throw new Error(result.reason || result.message || 'Could not delete that password.');
          toast('Saved password deleted', 'ok');
          renderPasswordsSection(container);
        } catch (err) { toast(err.message || 'Could not delete that password.', 'error', 6000); }
      };
    });
  };
  renderList();
  container.querySelector('#password-search').oninput = renderList;

  const neverEl = container.querySelector('#password-never-list');
  neverEl.innerHTML = listed.never.length ? listed.never.map((item) => `
      <div class="setting-row password-row">
        <div><div class="s-label">${escapeHtml(hostLabel(item.origin))}</div>
        <div class="s-desc">Vespera will not offer to save passwords here.</div></div>
        ${window.vespera.passwords.removeNever ? `<div class="s-control"><button class="btn btn-sm" data-password-never-remove="${escapeHtml(item.origin)}">Ask again</button></div>` : ''}
      </div>`).join('') : '<p class="small muted">No sites are on the never-save list.</p>';
  neverEl.querySelectorAll('[data-password-never-remove]').forEach((button) => {
    button.onclick = async () => {
      const result = await window.vespera.passwords.removeNever(button.dataset.passwordNeverRemove).catch((err) => ({ ok: false, reason: err.message }));
      if (result?.ok === false) return toast(result.reason || 'Could not update the never-save list.', 'error', 6000);
      toast('Vespera will offer to save passwords there again', 'ok');
      renderPasswordsSection(container);
    };
  });

  const importFile = container.querySelector('#password-import-file');
  container.querySelector('#password-import').onclick = () => importFile.click();
  importFile.onchange = async () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    let entries = [];
    try { entries = parsePasswordsCsv(await file.text()); }
    catch { return toast('That file could not be read.', 'error'); }
    if (!entries.length) return toast('No passwords found. Use a Chrome, Brave or Edge passwords CSV export.', 'error', 6000);
    if (!await confirmAction({ title: 'Import passwords?', message: `${entries.length} sign-in${entries.length === 1 ? '' : 's'} will be saved encrypted on this device. Delete the CSV afterwards — it contains plain-text passwords.`, confirmText: 'Import' })) return;
    let saved = 0;
    for (const entry of entries) {
      try {
        const result = await window.vespera.passwords.save(entry);
        if (result?.ok !== false) saved++;
      } catch { /* counted below */ }
      entry.password = '';
    }
    toast(saved ? `Imported ${saved} password${saved === 1 ? '' : 's'}. Delete the CSV file now.` : 'No passwords could be imported.', saved ? 'ok' : 'error', 7000);
    if (saved) renderPasswordsSection(container);
  };
  container.querySelector('#password-export').onclick = async () => {
    // Plain-text export is only offered if the desktop shell provides it
    // (with its own confirmation); the renderer never dumps every
    // password itself.
    if (typeof window.vespera.passwords.export !== 'function') {
      return toast('Export is not available in this build. Passwords stay encrypted on this device.', 'info', 6000);
    }
    const result = await window.vespera.passwords.export().catch((err) => ({ ok: false, reason: err.message }));
    if (result?.ok === false || !result?.content) {
      return toast(result?.reason || result?.message || 'Export is not available in this build.', 'info', 6000);
    }
    const blob = new Blob([result.content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = result.filename || 'vespera-passwords.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast('Passwords exported — that file contains plain-text passwords. Keep it safe or delete it.', 'info', 8000);
  };
}
