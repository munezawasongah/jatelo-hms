/**
 * /api/users — user administration and role assignment.
 * Every route is limited to users of the caller's own organisation.
 */
import { Router } from 'express';
import { requireAuth, requirePermission, accessFor, handle } from '../../http/middleware.js';
import { NotFoundError } from '../../core/errors.js';
import * as users from './service.js';
import * as rbac from '../rbac/service.js';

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
      const created = await users.createUser(req.ctx, {
        ...req.body,
        organizationId: req.auth.orgId,
      });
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
      await userInOrg(req);
      res.json(await users.updateUser(req.ctx, req.params.id, version(req), req.body));
    }),
  );

  r.post(
    '/:id/status',
    requirePermission('users.manage'),
    handle(async (req, res) => {
      await userInOrg(req);
      if (req.body?.status !== 'active')
        await rbac.assertNotLastSuperAdmin(req.ctx, req.auth.orgId, req.params.id);
      res.json(await users.setUserStatus(req.ctx, req.params.id, version(req), req.body?.status));
    }),
  );

  r.post(
    '/:id/reset-password',
    requirePermission('users.reset_password'),
    handle(async (req, res) => {
      await userInOrg(req);
      res.json(await users.adminResetPassword(req.ctx, req.params.id, version(req)));
    }),
  );

  r.post(
    '/:id/unlock',
    requirePermission('users.reset_password'),
    handle(async (req, res) => {
      await userInOrg(req);
      res.json(await users.unlockUser(req.ctx, req.params.id));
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
      res
        .status(201)
        .json(
          await rbac.assignRole(
            req.ctx,
            req.auth.orgId,
            await accessFor(req),
            req.params.id,
            req.body,
          ),
        );
    }),
  );

  r.delete(
    '/:id/roles/:assignmentId',
    requirePermission('users.manage'),
    handle(async (req, res) => {
      await userInOrg(req);
      await rbac.revokeRole(
        req.ctx,
        req.auth.orgId,
        await accessFor(req),
        req.params.id,
        req.params.assignmentId,
      );
      res.status(204).end();
    }),
  );

  return r;
}
