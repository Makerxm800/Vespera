/** Vespera API client — /api on the bundled local server. Desktop UI is
 * bundled (tauri:// origin), so resolve the server origin via Tauri. */

import { isPrivateSession } from './private-window.js';

const TOKEN_KEY = 'vespera.token';
const USER_KEY = 'vespera.user';

export function getToken() { return isPrivateSession() ? '' : localStorage.getItem(TOKEN_KEY) || ''; }
export function getCachedUser() {
  if (isPrivateSession()) return null;
  try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; }
}
export function setSession(token, user) {
  if (isPrivateSession()) return;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
  else localStorage.removeItem(USER_KEY);
}

let apiOriginPromise = null;
export function apiOrigin() {
  if (!apiOriginPromise) {
    apiOriginPromise = window.vespera?.app?.serverOrigin
      ? Promise.resolve(window.vespera.app.serverOrigin()).catch(() => '')
      : Promise.resolve('');
  }
  return apiOriginPromise;
}
export async function api(path, { method = 'GET', body, auth = true } = {}) {
  path = (await apiOrigin()) + path;
  const headers = { 'content-type': 'application/json' };
  const token = getToken();
  if (auth && token) headers.authorization = 'Bearer ' + token;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, error: 'network', message: 'Cannot reach the Vespera service.' };
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  return { ok: res.ok, status: res.status, ...data };
}

export const auth = {
  register: (email, password, displayName) =>
    api('/api/auth/register', { method: 'POST', body: { email, password, displayName }, auth: false }),
  login: (email, password) =>
    api('/api/auth/login', { method: 'POST', body: { email, password }, auth: false }),
  me: () => api('/api/auth/me'),
  logout: (all = false) => api('/api/auth/logout', { method: 'POST', body: { all } }),
  updateProfile: (patch) => api('/api/auth/profile', { method: 'PATCH', body: patch }),
};

export const sync = {
  get: () => api('/api/sync'),
  getPart: (part) => api('/api/sync/' + part),
  putPart: (part, value) => api('/api/sync/' + part, { method: 'PUT', body: { value } }),
};

export const community = {
  list: (sort = 'votes') => api('/api/community/requests?sort=' + sort, { auth: true }),
  create: (title, body, category) =>
    api('/api/community/requests', { method: 'POST', body: { title, body, category } }),
  vote: (id, value) => api(`/api/community/requests/${id}/vote`, { method: 'POST', body: { value } }),
  comments: (id) => api(`/api/community/requests/${id}/comments`, { auth: true }),
  comment: (id, body) => api(`/api/community/requests/${id}/comments`, { method: 'POST', body: { body } }),
  setStatus: (id, status) => api(`/api/community/requests/${id}/status`, { method: 'PATCH', body: { status } }),
};
