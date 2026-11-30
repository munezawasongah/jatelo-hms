/**
 * /api/break-glass — emergency access to a patient record.
 *
 *  GET  /api/break-glass/reasons     reason categories and allowed durations (signed-in users)
 *  POST /api/break-glass             start emergency access              (clinical.break_glass)
 *  GET  /api/break-glass/active      my emergency access still running   (signed-in users)
 *  POST /api/break-glass/:id/end     end my emergency access early       (the person who started it)
 *  GET  /api/break-glass             grants to review                    (admin.break_glass_review)
 *  GET  /api/break-glass/:id         one grant + everything opened under it (owner or reviewer)
 *  POST /api/break-glass/:id/review  record the review                   (admin.break_glass_review)
 */
import { Router } from 'express';
import {
  BREAK_GLASS_REASONS,
  BREAK_GLASS_DEFAULT_MINUTES,
  BREAK_GLASS_MIN_MINUTES,
  BREAK_GLASS_MAX_MINUTES,
} from '@jatelo-hms/shared/schemas/audit';
import { requireAuth, requirePermission, handle } from '../../http/middleware.js';
import { permissionScope } from '../rbac/service.js';
import * as bg from './service.js';

const USE = 'clinical.break_glass';
const REVIEW = 'admin.break_glass_review';

export function breakGlassRoutes({ auth }) {
  const r = Router();
  r.use(requireAuth(auth));
  const reviewScope = (req) => permissionScope(req.ctx, req.auth.userId, req.auth.orgId, REVIEW);

  r.get('/reasons', (_req, res) =>
    res.json({
      reasons: BREAK_GLASS_REASONS,
      durationMinutes: {
        default: BREAK_GLASS_DEFAULT_MINUTES,
        min: BREAK_GLASS_MIN_MINUTES,
        max: BREAK_GLASS_MAX_MINUTES,
      },
    }),
  );

  r.post(
    '/',
    requirePermission(USE),
    handle(async (req, res) =>
      res.status(201).json(
        await bg.startBreakGlass(req.ctx, req.auth, req.body, {
          confirmPassword: auth.confirmPassword,
        }),
      ),
    ),
  );

  r.get(
    '/active',
    handle(async (req, res) => res.json({ grants: await bg.myActiveGrants(req.ctx, req.auth) })),
  );

  r.post(
    '/:id/end',
    handle(async (req, res) =>
      res.json(await bg.endBreakGlass(req.ctx, req.auth, req.params.id, Number(req.body?.version))),
    ),
  );

  r.get(
    '/',
    requirePermission(REVIEW),
    handle(async (req, res) =>
      res.json(await bg.listGrants(req.ctx, req.auth.orgId, await reviewScope(req), req.query)),
    ),
  );

  r.get(
    '/:id',
    handle(async (req, res) =>
      res.json(
        await bg.getGrant(
          req.ctx,
          req.auth.orgId,
          { userId: req.auth.userId, reviewScope: await reviewScope(req) },
          req.params.id,
        ),
      ),
    ),
  );

  r.post(
    '/:id/review',
    requirePermission(REVIEW),
    handle(async (req, res) =>
      res.json(
        await bg.reviewGrant(
          req.ctx,
          req.auth.orgId,
          { userId: req.auth.userId, scope: await reviewScope(req) },
          req.params.id,
          req.body,
        ),
      ),
    ),
  );

  return r;
}
