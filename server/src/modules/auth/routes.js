/**
 * /api/auth — sign-in, token refresh, sign-out, password, PIN and two-factor endpoints.
 *
 * The refresh token travels only in an httpOnly, SameSite=Strict cookie scoped to /api/auth,
 * so page scripts can never read it. The access token is returned in the JSON body.
 */
import { Router } from 'express';
import { requireAuth, requestMeta, accessFor } from '../../http/middleware.js';
import { getUser } from '../users/service.js';

export const REFRESH_COOKIE = 'hms_rt';

/**
 * @param {{ auth: ReturnType<typeof import('./service.js').createAuthService>, config: any }} deps
 */
export function authRoutes({ auth, config }) {
  const r = Router();
  const cookieOpts = {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.isProduction || config.publicBaseUrl.startsWith('https://'),
    path: '/api/auth',
  };

  /** Send tokens: refresh token as cookie, everything else as JSON. */
  const sendSession = (res, result) => {
    const { refreshToken, refreshExpiresAt, ...body } = result;
    res.cookie(REFRESH_COOKIE, refreshToken, {
      ...cookieOpts,
      expires: new Date(refreshExpiresAt),
    });
    res.json(body);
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
      try {
        sendSession(res, await auth.refresh(req.ctx, req.cookies?.[REFRESH_COOKIE]));
      } catch (err) {
        res.clearCookie(REFRESH_COOKIE, cookieOpts);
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
      res.clearCookie(REFRESH_COOKIE, cookieOpts);
      res.status(204).end();
    }),
  );

  r.post(
    '/logout-all',
    authed,
    wrap(async (req, res) => {
      await auth.logoutAll(req.ctx, req.auth.userId);
      res.clearCookie(REFRESH_COOKIE, cookieOpts);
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
