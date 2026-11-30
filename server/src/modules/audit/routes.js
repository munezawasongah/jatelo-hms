/**
 * /api/audit — the audit trail and the access log.
 *
 *  GET  /api/audit             search the audit trail            (admin.audit_view)
 *  GET  /api/audit/verify      check every hash chain            (admin.audit_view)
 *  GET  /api/audit/access      search the access log             (admin.audit_view)
 *  POST /api/audit/access      record a view / print / export    (any signed-in user)
 *  GET  /api/audit/:id         one entry with its integrity check (admin.audit_view)
 *
 * Users only see facilities where they hold admin.audit_view. Looking at the audit trail is
 * itself recorded in the access log, so reviewing who looked at what is always possible.
 */
import { Router } from 'express';
import { AccessLogCreate } from '@jatelo-hms/shared/schemas/audit';
import { requireAuth, requirePermission, handle } from '../../http/middleware.js';
import { validate } from '../../core/errors.js';
import { permissionScope } from '../rbac/service.js';
import * as audit from './service.js';

const VIEW = 'admin.audit_view';

/** Query-string filters without paging, for the access-log record of a search. */
const filtersOf = (query) => {
  const { limit: _l, offset: _o, ...rest } = query ?? {};
  return rest;
};

export function auditRoutes({ auth }) {
  const r = Router();
  r.use(requireAuth(auth));
  const scopeOf = (req) => permissionScope(req.ctx, req.auth.userId, req.auth.orgId, VIEW);

  r.get(
    '/',
    requirePermission(VIEW),
    handle(async (req, res) => {
      const result = await audit.listAudit(req.ctx, req.auth.orgId, await scopeOf(req), req.query);
      await audit.recordAccess(req.ctx, {
        action: 'search',
        entityType: 'audit_log',
        recordCount: result.entries.length,
        metadata: { filters: filtersOf(req.query) },
      });
      res.json(result);
    }),
  );

  r.get(
    '/verify',
    requirePermission(VIEW),
    handle(async (req, res) => {
      const result = await audit.verifyChains(req.ctx, req.auth.orgId);
      await audit.recordAudit(req.ctx, {
        action: 'audit.verified',
        entityType: 'audit_log',
        outcome: result.intact ? 'success' : 'failure',
        metadata: {
          intact: result.intact,
          chains: result.chains.length,
          entries: result.entries,
          broken: result.chains.filter((c) => !c.intact).map((c) => c.chainId),
        },
      });
      res.json(result);
    }),
  );

  r.get(
    '/access',
    requirePermission(VIEW),
    handle(async (req, res) => {
      const result = await audit.listAccess(req.ctx, req.auth.orgId, await scopeOf(req), req.query);
      await audit.recordAccess(req.ctx, {
        action: 'search',
        entityType: 'access_log',
        recordCount: result.entries.length,
        metadata: { filters: filtersOf(req.query) },
      });
      res.json(result);
    }),
  );

  r.post(
    '/access',
    handle(async (req, res) => {
      const data = validate(AccessLogCreate, req.body);
      res.status(201).json(await audit.recordAccess(req.ctx, data));
    }),
  );

  r.get(
    '/:id',
    requirePermission(VIEW),
    handle(async (req, res) => {
      const entry = await audit.getAuditEntry(
        req.ctx,
        req.auth.orgId,
        await scopeOf(req),
        req.params.id,
      );
      await audit.recordAccess(req.ctx, {
        action: 'view',
        entityType: 'audit_log',
        entityId: entry.id,
        patientId: entry.patientId ?? undefined,
        breakGlassId: null,
      });
      res.json(entry);
    }),
  );

  return r;
}
