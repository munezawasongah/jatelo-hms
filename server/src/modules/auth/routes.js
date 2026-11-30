/**
 * /api/auth — sign-in, token refresh, sign-out, password, PIN and two-factor endpoints.
 *
 * The refresh token travels only in an httpOnly, SameSite=Strict cookie scoped to /api/auth,
 * so page scripts can never read it. The access token is returned in the JSON body.
 *
 * CSRF: every sign-in and refresh also returns a CSRF token (in the JSON body and in the
 * readable hms_csrf cookie). /api/auth/refresh only works when that token comes back in the
 * X-CSRF-Token header, so another website can never make the browser refresh a session,
 * even in browsers that ignore SameSite.
 */
import { Router } from 'express';
import { requireAuth, requestMeta, accessFor } from '../../http/middleware.js';
import { AppError } from '../../core/errors.js';
import { CSRF_COOKIE, CSRF_HEADER } from '../../http/security.js';
import { recordAudit } from '../audit/service.js';
import { getUser } from '../users/service.js';

export const REFRESH_COOKIE = 'hms_rt';

/**
 * @param {{ auth: ReturnType<typeof import('./service.js').createAuthService>, config: any,
 *           csrf: ReturnType<typeof import('../../http/security.js').createCsrf> }} deps
 */
export function authRoutes({ auth, config, csrf }) {
  const r = Router();
  const cookieOpts = {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.isProduction || config.publicBaseUrl.startsWith('https://'),
    path: '/api/auth',
  };

  // Readable by the app's own pages (not httpOnly) so it survives a page reload.
  const csrfCookieOpts = { ...cookieOpts, httpOnly: false, path: '/' };

  /** Send tokens: refresh token as cookie, CSRF token as cookie + JSON, the rest as JSON. */
  const sendSession = (res, result) => {
    const { refreshToken, refreshExpiresAt, ...body } = result;
    const csrfToken = csrf.tokenFor(refreshToken);
    const expires = new Date(refreshExpiresAt);
    res.cookie(REFRESH_COOKIE, refreshToken, { ...cookieOpts, expires });
    res.cookie(CSRF_COOKIE, csrfToken, { ...csrfCookieOpts, expires });
    res.json({ ...body, csrfToken });
  };
  const clearSession = (res) => {
    res.clearCookie(REFRESH_COOKIE, cookieOpts);
    res.clearCookie(CSRF_COOKIE, csrfCookieOpts);
  };
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

  r.post(
    '/login',
    wrap(async (req, res) => {
      const result = await auth.login(req.ctx, req.body, requestMeta(req));
      if (result.mfaRequired) return res.json(result);
      sendSession(res, result);
    }),
  );

  r.post(
    '/login/mfa',
    wrap(async (req, res) =>
      sendSession(res, await auth.completeMfa(req.ctx, req.body, requestMeta(req))),
    ),
  );

  r.post(
    '/login/pin',
    wrap(async (req, res) =>
      sendSession(res, await auth.pinLogin(req.ctx, req.body, requestMeta(req))),
    ),
  );

  r.post(
    '/refresh',
    wrap(async (req, res) => {
      const token = req.cookies?.[REFRESH_COOKIE];
      if (token && !csrf.verify(token, req.get(CSRF_HEADER))) {
        // The session stays valid: the real app can still refresh with the right token.
        await recordAudit(req.ctx, {
          action: 'security.csrf_rejected',
          entityType: 'route',
          outcome: 'denied',
          reason: req.get(CSRF_HEADER) ? 'csrf_token_mismatch' : 'csrf_token_missing',
          metadata: { path: '/api/auth/refresh', origin: req.get('origin') ?? null },
        });
        throw new AppError(403, 'CSRF_FAILED', 'Security check failed. Please sign in again.');
      }
      try {
        sendSession(res, await auth.refresh(req.ctx, token));
      } catch (err) {
        clearSession(res);
        throw err;
      }
    }),
  );

  const authed = requireAuth(auth, { allowPasswordChange: true });

  r.post(
    '/logout',
    authed,
    wrap(async (req, res) => {
      await auth.logout(req.ctx, req.auth.sessionId);
      clearSession(res);
      res.status(204).end();
    }),
  );

  r.post(
    '/logout-all',
    authed,
    wrap(async (req, res) => {
      await auth.logoutAll(req.ctx, req.auth.userId);
      clearSession(res);
      res.status(204).end();
    }),
  );

  r.get(
    '/me',
    authed,
    wrap(async (req, res) => {
      const access = await accessFor(req);
      res.json({
        user: await getUser(req.ctx, req.auth.userId),
        session: req.auth,
        roles: access.roles,
        permissions: [...access.permissions].sort(),
      });
    }),
  );

  r.post(
    '/password',
    authed,
    wrap(async (req, res) => res.json(await auth.changePassword(req.ctx, req.auth, req.body))),
  );

  const full = requireAuth(auth);
  r.post(
    '/pin',
    full,
    wrap(async (req, res) => res.json(await auth.setPin(req.ctx, req.auth, req.body))),
  );
  r.post(
    '/mfa/setup',
    full,
    wrap(async (req, res) => res.json(await auth.mfaSetup(req.ctx, req.auth))),
  );
  r.post(
    '/mfa/confirm',
    full,
    wrap(async (req, res) => res.json(await auth.mfaConfirm(req.ctx, req.auth, req.body))),
  );
  r.post(
    '/mfa/disable',
    full,
    wrap(async (req, res) => res.json(await auth.mfaDisable(req.ctx, req.auth, req.body))),
  );

  return r;
}
