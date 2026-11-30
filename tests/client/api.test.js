/**
 * API client: token refresh with the CSRF header, one refresh for many waiting requests,
 * network errors, and the end of a session.
 */
import { describe, it, expect, vi } from 'vitest';
import { createApi, ApiError, NetworkError } from '../../client/src/lib/api.js';

const json = (status, body) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const expired = () =>
  json(401, { error: { code: 'TOKEN_EXPIRED', message: 'Please sign in again' } });

describe('API client', () => {
  it('refreshes an expired token once, with the CSRF token, and repeats the request', async () => {
    const calls = [];
    const fetch = vi.fn(async (url, init) => {
      calls.push({ url, init });
      if (url === '/api/auth/refresh') return json(200, { accessToken: 'new', csrfToken: 'c2' });
      return init.headers.Authorization === 'Bearer new' ? json(200, { ok: 1 }) : expired();
    });
    const onTokens = vi.fn();
    const api = createApi({
      fetch,
      onTokens,
      getDeviceId: () => 'dev-1',
      getFacilityCode: () => 'KSM01',
    });
    api.setTokens({ accessToken: 'old', csrfToken: 'c1' });

    const results = await Promise.all([api.get('/api/x'), api.get('/api/y'), api.get('/api/z')]);
    expect(results).toEqual([{ ok: 1 }, { ok: 1 }, { ok: 1 }]);
    const refreshes = calls.filter((c) => c.url === '/api/auth/refresh');
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0].init.headers['X-CSRF-Token']).toBe('c1');
    expect(refreshes[0].init.headers.Authorization).toBeUndefined();
    expect(refreshes[0].init.credentials).toBe('include');
    expect(calls[0].init.headers['X-Device-Id']).toBe('dev-1');
    expect(calls[0].init.headers['X-Facility-Code']).toBe('KSM01');
    expect(onTokens).toHaveBeenCalledTimes(1);
  });

  it('does not loop when the repeated request is refused again', async () => {
    const fetch = vi.fn(async (url) =>
      url === '/api/auth/refresh' ? json(200, { accessToken: 'n' }) : expired(),
    );
    const api = createApi({ fetch });
    api.setTokens({ accessToken: 'old' });
    await expect(api.get('/api/x')).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('reports a refused refresh as the end of the session', async () => {
    const fetch = vi.fn(async (url) =>
      url === '/api/auth/refresh'
        ? json(401, { error: { code: 'SESSION_REVOKED', message: 'x' } })
        : expired(),
    );
    const onSessionEnded = vi.fn();
    const api = createApi({ fetch, onSessionEnded });
    api.setTokens({ accessToken: 'old' });
    await expect(api.get('/api/x')).rejects.toBeInstanceOf(ApiError);
    expect(onSessionEnded).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SESSION_REVOKED' }),
    );
    expect(api.hasToken()).toBe(false);
  });

  it('turns connection failures into NetworkError and keeps server errors readable', async () => {
    const down = createApi({
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await expect(down.get('/api/x')).rejects.toBeInstanceOf(NetworkError);

    const api = createApi({
      fetch: async () =>
        json(500, { error: { code: 'INTERNAL_ERROR', message: 'x', requestId: 'req-1' } }),
    });
    await expect(api.post('/api/x', {})).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      requestId: 'req-1',
    });
    const empty = createApi({ fetch: async () => json(204) });
    expect(await empty.post('/api/auth/logout')).toBeNull();
  });
});
