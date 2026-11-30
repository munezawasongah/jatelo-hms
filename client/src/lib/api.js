/**
 * API client.
 *
 *  - Sends the access token (kept in memory only), this device's id and the facility code.
 *  - An expired access token is refreshed once and the request repeated.
 *  - Refresh sends the CSRF token (from the hms_csrf cookie, or the last one received) and is
 *    serialised across browser tabs with the Web Locks API: two tabs never present the same
 *    refresh token, which the server would treat as theft and end the session.
 *  - Network failures raise NetworkError, so callers can fall back to offline mode.
 */

export class ApiError extends Error {
  constructor(status, body) {
    const e = body?.error ?? {};
    super(e.message || `Request failed (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.code = e.code || 'HTTP_' + status;
    this.details = e.details;
    this.requestId = e.requestId;
  }
}

export class NetworkError extends Error {
  constructor(cause) {
    super('The server cannot be reached');
    this.name = 'NetworkError';
    this.cause = cause;
  }
}

export const CSRF_COOKIE = 'hms_csrf';

export function readCookie(name) {
  if (typeof document === 'undefined') return null;
  const hit = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : null;
}

/**
 * @param {{
 *   baseUrl?: string,
 *   fetch?: typeof fetch,
 *   getDeviceId?: () => string | null,
 *   getFacilityCode?: () => string | null,
 *   onTokens?: (result: any) => void,       called after every successful refresh
 *   onSessionEnded?: (err: ApiError) => void called when refresh is refused
 *   timeoutMs?: number,
 * }} opts
 */
export function createApi(opts = {}) {
  const doFetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
  const base = opts.baseUrl ?? '';
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let accessToken = null;
  let csrfToken = null;
  let refreshing = null;

  async function raw(method, path, { body, headers = {}, auth = true } = {}) {
    const h = { Accept: 'application/json', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (auth && accessToken) h.Authorization = `Bearer ${accessToken}`;
    const device = opts.getDeviceId?.();
    if (device) h['X-Device-Id'] = device;
    const facility = opts.getFacilityCode?.();
    if (facility) h['X-Facility-Code'] = facility;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await doFetch(base + path, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'include',
        signal: ctrl.signal,
      });
    } catch (err) {
      throw new NetworkError(err);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 204) return null;
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  async function doRefresh() {
    const run = async () => {
      const token = readCookie(CSRF_COOKIE) || csrfToken;
      const result = await raw('POST', '/api/auth/refresh', {
        auth: false,
        headers: token ? { 'X-CSRF-Token': token } : {},
      });
      accessToken = result.accessToken;
      csrfToken = result.csrfToken ?? csrfToken;
      opts.onTokens?.(result);
      return result;
    };
    try {
      return globalThis.navigator?.locks
        ? await navigator.locks.request('hms-auth-refresh', run)
        : await run();
    } catch (err) {
      if (err instanceof ApiError) {
        accessToken = null;
        opts.onSessionEnded?.(err);
      }
      throw err;
    }
  }

  /** One refresh at a time in this tab; other callers wait for the same one. */
  function refresh() {
    refreshing ??= doRefresh().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function request(method, path, options = {}) {
    try {
      return await raw(method, path, options);
    } catch (err) {
      const expired = err instanceof ApiError && err.status === 401 && err.code === 'TOKEN_EXPIRED';
      if (!expired || options.auth === false || options.retried) throw err;
      await refresh();
      return raw(method, path, { ...options, retried: true });
    }
  }

  return {
    request,
    refresh,
    get: (p, o) => request('GET', p, o),
    post: (p, body, o) => request('POST', p, { ...o, body }),
    put: (p, body, o) => request('PUT', p, { ...o, body }),
    patch: (p, body, o) => request('PATCH', p, { ...o, body }),
    /** Store tokens received from a sign-in. */
    setTokens({ accessToken: a, csrfToken: c } = {}) {
      accessToken = a ?? null;
      if (c) csrfToken = c;
    },
    clearTokens() {
      accessToken = null;
      csrfToken = null;
    },
    hasToken: () => Boolean(accessToken),
  };
}
