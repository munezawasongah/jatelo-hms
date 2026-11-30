/**
 * /api/users — user administration and role assignment.
 * Every route is limited to users of the caller's own organisation. Every change is written
 * to the audit trail in the same transaction as the change itself.
 */
import { Router } from 'express';
import {
  requireAuth,
  requirePermission,
  accessFor,
  audited,
  handle,
} from '../../http/middleware.js';
import { NotFoundError } from '../../core/errors.js';
import { diff } from '../audit/service.js';
import * as users from './service.js';
import * as rbac from '../rbac/service.js';

const USER = 'user';

const version = (req) => Number(req.body?.version);

async function userInOrg(req) {
  const row = await req.ctx
    .db('users')
    .where({ id: req.params.id, organization_id: req.auth.orgId, is_deleted: false })
    .first();
  if (!row) throw new NotFoundError('User');
  return row;
}

export function userRoutes({ auth }) {
  const r = Router();
  r.use(requireAuth(auth));

  r.get(
    '/',
    requirePermission('users.view'),
    handle(async (req, res) => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const q = req.ctx.db('users').where({ organization_id: req.auth.orgId, is_deleted: false });
      if (req.query.status) q.andWhere({ status: String(req.query.status) });
      if (req.query.q) {
        const term = `%${String(req.query.q)
          .toLowerCase()
          .replace(/[%_\\]/g, '')}%`;
        q.andWhere((w) =>
          w
            .whereRaw('lower(username) like ?', [term])
            .orWhereRaw('lower(full_name) like ?', [term]),
        );
      }
      const [{ n }] = await q.clone().count('* as n');
      const rows = await q.orderBy('full_name').limit(limit).offset(offset);
      res.json({ total: Number(n), limit, offset, users: rows.map(users.publicUser) });
    }),
  );

  r.post(
    '/',
    requirePermission('users.manage'),
    handle(async (req, res) => {
      const created = await audited(
        req,
        (ctx) => users.createUser(ctx, { ...req.body, organizationId: req.auth.orgId }),
        (u) => ({ action: 'user.created', entityType: USER, entityId: u.id, after: u }),
      );
      res.status(201).json(created);
    }),
  );

  r.get(
    '/:id',
    requirePermission('users.view'),
    handle(async (req, res) => res.json(users.publicUser(await userInOrg(req)))),
  );

  r.patch(
    '/:id',
    requirePermission('users.manage'),
    handle(async (req, res) => {
      const before = users.publicUser(await userInOrg(req));
      res.json(
        await audited(
          req,
          (ctx) => users.updateUser(ctx, req.params.id, version(req), req.body),
          (u) => ({ action: 'user.updated', entityType: USER, entityId: u.id, ...diff(before, u) }),
        ),
      );
    }),
  );

  r.post(
    '/:id/status',
    requirePermission('users.manage'),
    handle(async (req, res) => {
      const before = users.publicUser(await userInOrg(req));
      if (req.body?.status !== 'active')
        await rbac.assertNotLastSuperAdmin(req.ctx, req.auth.orgId, req.params.id);
      res.json(
        await audited(
          req,
          (ctx) => users.setUserStatus(ctx, req.params.id, version(req), req.body?.status),
          (u) => ({
            action: 'user.status_changed',
            entityType: USER,
            entityId: u.id,
            ...diff(before, u),
          }),
        ),
      );
    }),
  );

  r.post(
    '/:id/reset-password',
    requirePermission('users.reset_password'),
    handle(async (req, res) => {
      await userInOrg(req);
      res.json(
        await audited(
          req,
          (ctx) => users.adminResetPassword(ctx, req.params.id, version(req)),
          (r) => ({
            action: 'user.password_reset',
            entityType: USER,
            entityId: r.user.id,
            metadata: { mustChangePassword: true, sessionsEnded: true },
          }),
        ),
      );
    }),
  );

  r.post(
    '/:id/unlock',
    requirePermission('users.reset_password'),
    handle(async (req, res) => {
      const before = await userInOrg(req);
      res.json(
        await audited(
          req,
          (ctx) => users.unlockUser(ctx, req.params.id),
          (u) => ({
            action: 'user.unlocked',
            entityType: USER,
            entityId: u.id,
            metadata: {
              wasLockedUntil: before.locked_until
                ? new Date(before.locked_until).toISOString()
                : null,
            },
          }),
        ),
      );
    }),
  );

  r.get(
    '/:id/roles',
    requirePermission('users.view'),
    handle(async (req, res) => {
      await userInOrg(req);
      res.json({ assignments: await rbac.listUserRoles(req.ctx, req.auth.orgId, req.params.id) });
    }),
  );

  r.post(
    '/:id/roles',
    requirePermission('users.manage'),
    handle(async (req, res) => {
      await userInOrg(req);
      const actor = await accessFor(req);
      res.status(201).json(
        await audited(
          req,
          (ctx) => rbac.assignRole(ctx, req.auth.orgId, actor, req.params.id, req.body),
          (a) => ({
            action: 'user.role_assigned',
            entityType: USER,
            entityId: req.params.id,
            after: a,
          }),
        ),
      );
    }),
  );

  r.delete(
    '/:id/roles/:assignmentId',
    requirePermission('users.manage'),
    handle(async (req, res) => {
      await userInOrg(req);
      const actor = await accessFor(req);
      const before = (await rbac.listUserRoles(req.ctx, req.auth.orgId, req.params.id)).find(
        (a) => a.id === req.params.assignmentId,
      );
      await audited(
        req,
        (ctx) =>
          rbac.revokeRole(ctx, req.auth.orgId, actor, req.params.id, req.params.assignmentId),
        () => ({
          action: 'user.role_revoked',
          entityType: USER,
          entityId: req.params.id,
          before: before ?? { assignmentId: req.params.assignmentId },
        }),
      );
      res.status(204).end();
    }),
  );

  return r;
}
