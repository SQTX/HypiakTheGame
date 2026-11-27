// Cienka warstwa nad fetch dla JSON API gry.
// api(method, path, body?, { signal }?) → Promise<dane | null (204)>; błąd → ApiError { status, code, body }.
// 401 poza stroną logowania przekierowuje na /login.html (z ?next= wskazującym bieżącą stronę).

import { safeNext } from './safe-next.js';

export class ApiError extends Error {
  constructor(status, code, body = null) {
    super(`API ${status}: ${code}`);
    this.name = 'ApiError';
    this.status = status; // 0 = brak połączenia
    this.code = code;
    this.body = body;
    this.handled = false; // true, gdy błąd został już obsłużony globalnie (przekierowanie, przeładowanie fazy)
  }
}

const LOGIN_PAGE = '/login.html';

export const onLoginPage = () => location.pathname === LOGIN_PAGE;

export function redirectToLogin() {
  const next = safeNext(location.pathname + location.search, location.origin);
  const query = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
  location.replace(LOGIN_PAGE + query);
}

export async function api(method, path, body, { signal } = {}) {
  const init = { signal, method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(0, 'network');
  }

  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (res.ok) return data;

  const err = new ApiError(res.status, typeof data?.error === 'string' ? data.error : `http_${res.status}`, data);
  if (res.status === 401 && !onLoginPage()) {
    err.handled = true;
    redirectToLogin();
  }
  throw err;
}
