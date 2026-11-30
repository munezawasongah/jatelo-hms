/**
 * /api/permissions and /api/roles — the role editor.
 */
import { Router } from 'express';
import { PERMISSION_GROUPS } from '@jatelo-hms/shared/permissions/catalogue';
import { requireAuth, requirePermission, accessFor, handle } from '../../http/middleware.js';
import * as rbac from './service.js';

const version = (req) => Number(req.body?.version);

export function rbacRoutes({ auth }) {
  const r = Router();
  // Auth is applied per route: this router is mounted at /api and must not swallow
  // other /api paths (unknown routes still return 404).
  const authed = requireAuth(auth);

  r.get('/permissions', authed, requirePermission('roles.view'), (_req, res) =>
    res.json({ groups: PERMISSION_GROUPS }),
  );

  r.get(
    '/roles',
    authed,
    requirePermission('roles.view'),
    handle(async (req, res) =>
      res.json({
        roles: await rbac.listRoles(req.ctx, req.auth.orgId, {
          includeInactive: req.query.all === '1',
        }),
      }),
    ),
  );
  r.get(
    '/roles/:id',
    authed,
    requirePermission('roles.view'),
    handle(async (req, res) =>
      res.json(await rbac.getRole(req.ctx, req.auth.orgId, req.params.id)),
    ),
  );

  r.post(
    '/roles',
    authed,
    requirePermission('roles.manage'),
    handle(async (req, res) =>
      res
        .status(201)
        .json(await rbac.createRole(req.ctx, req.auth.orgId, await accessFor(req), req.body)),
    ),
  );
  r.patch(
    '/roles/:id',
    authed,
    requirePermission('roles.manage'),
    handle(async (req, res) =>
      res.json(
        await rbac.updateRole(
          req.ctx,
          req.auth.orgId,
          await accessFor(req),
          req.params.id,
          version(req),
          req.body,
        ),
      ),
    ),
  );
  r.put(
    '/roles/:id/permissions',
    authed,
    requirePermission('roles.manage'),
    handle(async (req, res) =>
      res.json(
        await rbac.setRolePermissions(
          req.ctx,
          req.auth.orgId,
          await accessFor(req),
          req.params.id,
          version(req),
          req.body,
        ),
      ),
    ),
  );
  r.post(
    '/roles/:id/active',
    authed,
    requirePermission('roles.manage'),
    handle(async (req, res) =>
      res.json(
        await rbac.setRoleActive(
          req.ctx,
          req.auth.orgId,
          await accessFor(req),
          req.params.id,
          version(req),
          req.body?.active !== false,
        ),
      ),
    ),
  );
  return r;
}
