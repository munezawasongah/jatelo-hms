/**
 * /api/permissions and /api/roles — the role editor. Every change is audited.
 */
import { Router } from 'express';
import { PERMISSION_GROUPS } from '@jatelo-hms/shared/permissions/catalogue';
import {
  requireAuth,
  requirePermission,
  accessFor,
  audited,
  handle,
} from '../../http/middleware.js';
import { diff } from '../audit/service.js';
import * as rbac from './service.js';

const version = (req) => Number(req.body?.version);
const ROLE = 'role';

/** Permissions added and removed between two versions of a role. */
const permissionChanges = (before, after) => ({
  added: after.permissions.filter((k) => !before.permissions.includes(k)),
  removed: before.permissions.filter((k) => !after.permissions.includes(k)),
});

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
    handle(async (req, res) => {
      const actor = await accessFor(req);
      res.status(201).json(
        await audited(
          req,
          (ctx) => rbac.createRole(ctx, req.auth.orgId, actor, req.body),
          (role) => ({ action: 'role.created', entityType: ROLE, entityId: role.id, after: role }),
        ),
      );
    }),
  );
  r.patch(
    '/roles/:id',
    authed,
    requirePermission('roles.manage'),
    handle(async (req, res) => {
      const actor = await accessFor(req);
      const before = await rbac.getRole(req.ctx, req.auth.orgId, req.params.id);
      res.json(
        await audited(
          req,
          (ctx) =>
            rbac.updateRole(ctx, req.auth.orgId, actor, req.params.id, version(req), req.body),
          (role) => ({
            action: 'role.updated',
            entityType: ROLE,
            entityId: role.id,
            ...diff(before, role),
          }),
        ),
      );
    }),
  );
  r.put(
    '/roles/:id/permissions',
    authed,
    requirePermission('roles.manage'),
    handle(async (req, res) => {
      const actor = await accessFor(req);
      const before = await rbac.getRole(req.ctx, req.auth.orgId, req.params.id);
      res.json(
        await audited(
          req,
          (ctx) =>
            rbac.setRolePermissions(
              ctx,
              req.auth.orgId,
              actor,
              req.params.id,
              version(req),
              req.body,
            ),
          (role) => ({
            action: 'role.permissions_changed',
            entityType: ROLE,
            entityId: role.id,
            before: { permissions: before.permissions },
            after: { permissions: role.permissions },
            metadata: { code: role.code, ...permissionChanges(before, role) },
          }),
        ),
      );
    }),
  );
  r.post(
    '/roles/:id/active',
    authed,
    requirePermission('roles.manage'),
    handle(async (req, res) => {
      const actor = await accessFor(req);
      const before = await rbac.getRole(req.ctx, req.auth.orgId, req.params.id);
      res.json(
        await audited(
          req,
          (ctx) =>
            rbac.setRoleActive(
              ctx,
              req.auth.orgId,
              actor,
              req.params.id,
              version(req),
              req.body?.active !== false,
            ),
          (role) => ({
            action: role.isActive ? 'role.activated' : 'role.deactivated',
            entityType: ROLE,
            entityId: role.id,
            ...diff(before, role),
          }),
        ),
      );
    }),
  );
  return r;
}
