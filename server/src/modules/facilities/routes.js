/**
 * /api/facilities and /api/devices — facility setup screens.
 * Facility-level permissions are checked against the facility being changed, so an
 * administrator of one facility cannot change another. Every change is audited.
 */
import { Router } from 'express';
import { requireAuth, requirePermission, audited, handle } from '../../http/middleware.js';
import { NotFoundError } from '../../core/errors.js';
import { fromRow } from '../../core/records.js';
import { diff } from '../audit/service.js';
import * as svc from './service.js';

const version = (req) => Number(req.body?.version);
const VIEW = 'admin.facilities_view';
const MANAGE = 'admin.facilities_manage';
const DEVICES = 'admin.devices_manage';
const ENTITY = { branches: 'branch', departments: 'department', service_points: 'service_point' };

/** 404 unless the facility belongs to the caller's organisation. */
async function facilityInOrg(req) {
  const f = await req.ctx
    .db('facilities')
    .where({ id: req.params.facilityId, organization_id: req.auth.orgId, is_deleted: false })
    .first('id');
  if (!f) throw new NotFoundError('Facility');
}

/**
 * 404 unless a child record (department, branch…) belongs to the facility in the URL.
 * Returns the record as it is now (the "before" picture for the audit trail).
 */
async function childOf(req, table, label) {
  await facilityInOrg(req);
  const row = await req.ctx
    .db(table)
    .where({ id: req.params.id, facility_id: req.params.facilityId, is_deleted: false })
    .first();
  if (!row) throw new NotFoundError(label);
  return fromRow(row);
}

/** Audit event for a change to a setup record, keeping only the fields that changed. */
const changed = (action, entityType, before, facilityId) => (after) => ({
  action,
  entityType,
  entityId: after.id,
  facilityId,
  ...diff(before, after),
});

export function facilityRoutes({ auth }) {
  const r = Router();
  r.use(requireAuth(auth));
  const can = (key) => requirePermission(key, { facilityParam: 'facilityId' });

  r.get(
    '/current',
    handle(async (req, res) => res.json(await svc.getFacility(req.ctx, req.auth.facilityId))),
  );

  r.get(
    '/',
    requirePermission(VIEW),
    handle(async (req, res) =>
      res.json({
        facilities: await svc.listFacilities(req.ctx, req.auth.orgId, {
          includeInactive: req.query.all === '1',
        }),
      }),
    ),
  );

  r.post(
    '/',
    requirePermission(MANAGE),
    handle(async (req, res) =>
      res.status(201).json(
        await audited(
          req,
          (ctx) => svc.createFacility(ctx, { ...req.body, organizationId: req.auth.orgId }),
          (f) => ({ action: 'facility.created', entityType: 'facility', entityId: f.id, after: f }),
        ),
      ),
    ),
  );

  r.get(
    '/:facilityId',
    can(VIEW),
    handle(async (req, res) => {
      await facilityInOrg(req);
      res.json(await svc.getFacility(req.ctx, req.params.facilityId));
    }),
  );

  r.patch(
    '/:facilityId',
    can(MANAGE),
    handle(async (req, res) => {
      await facilityInOrg(req);
      const before = await svc.getFacility(req.ctx, req.params.facilityId);
      res.json(
        await audited(
          req,
          (ctx) => svc.updateFacility(ctx, req.params.facilityId, version(req), req.body),
          changed('facility.updated', 'facility', before, req.params.facilityId),
        ),
      );
    }),
  );

  r.post(
    '/:facilityId/active',
    can(MANAGE),
    handle(async (req, res) => {
      await facilityInOrg(req);
      const before = await svc.getFacility(req.ctx, req.params.facilityId);
      const active = req.body?.active !== false;
      res.json(
        await audited(
          req,
          (ctx) => svc.setActive(ctx, 'facilities', req.params.facilityId, version(req), active),
          changed(
            active ? 'facility.activated' : 'facility.deactivated',
            'facility',
            before,
            req.params.facilityId,
          ),
        ),
      );
    }),
  );

  // Branches, departments and service points share the same shape of routes.
  const children = [
    ['branches', 'branches', 'Branch', svc.listBranches, svc.createBranch, svc.updateBranch],
    [
      'departments',
      'departments',
      'Department',
      svc.listDepartments,
      svc.createDepartment,
      svc.updateDepartment,
    ],
    [
      'service-points',
      'service_points',
      'Service point',
      svc.listServicePoints,
      svc.createServicePoint,
      svc.updateServicePoint,
    ],
  ];
  for (const [path, table, label, list, create, update] of children) {
    const entity = ENTITY[table];
    r.get(
      `/:facilityId/${path}`,
      can(VIEW),
      handle(async (req, res) => {
        await facilityInOrg(req);
        const opts = {
          includeInactive: req.query.all === '1',
          departmentId: req.query.departmentId,
        };
        res.json({ items: await list(req.ctx, req.params.facilityId, opts) });
      }),
    );
    r.post(
      `/:facilityId/${path}`,
      can(MANAGE),
      handle(async (req, res) => {
        await facilityInOrg(req);
        res.status(201).json(
          await audited(
            req,
            (ctx) => create(ctx, req.params.facilityId, req.body),
            (item) => ({
              action: `${entity}.created`,
              entityType: entity,
              entityId: item.id,
              facilityId: req.params.facilityId,
              after: item,
            }),
          ),
        );
      }),
    );
    r.patch(
      `/:facilityId/${path}/:id`,
      can(MANAGE),
      handle(async (req, res) => {
        const before = await childOf(req, table, label);
        res.json(
          await audited(
            req,
            (ctx) => update(ctx, req.params.id, version(req), req.body),
            changed(`${entity}.updated`, entity, before, req.params.facilityId),
          ),
        );
      }),
    );
    r.post(
      `/:facilityId/${path}/:id/active`,
      can(MANAGE),
      handle(async (req, res) => {
        const before = await childOf(req, table, label);
        const active = req.body?.active !== false;
        res.json(
          await audited(
            req,
            (ctx) => svc.setActive(ctx, table, req.params.id, version(req), active),
            changed(
              `${entity}.${active ? 'activated' : 'deactivated'}`,
              entity,
              before,
              req.params.facilityId,
            ),
          ),
        );
      }),
    );
  }

  r.get(
    '/:facilityId/devices',
    can(DEVICES),
    handle(async (req, res) => {
      await facilityInOrg(req);
      res.json({
        items: await svc.listDevices(req.ctx, req.params.facilityId, {
          includeRevoked: req.query.all === '1',
        }),
      });
    }),
  );
  r.post(
    '/:facilityId/devices',
    can(DEVICES),
    handle(async (req, res) => {
      await facilityInOrg(req);
      res.status(201).json(
        await audited(
          req,
          (ctx) => svc.registerDevice(ctx, req.params.facilityId, req.body),
          (d) => ({
            action: 'device.registered',
            entityType: 'device',
            entityId: d.id,
            facilityId: req.params.facilityId,
            after: d,
          }),
        ),
      );
    }),
  );
  r.post(
    '/:facilityId/devices/:id/revoke',
    can(DEVICES),
    handle(async (req, res) => {
      const before = await childOf(req, 'devices', 'Device');
      res.json(
        await audited(
          req,
          (ctx) => svc.revokeDevice(ctx, req.params.id, version(req), req.body?.reason),
          (d) => ({
            ...changed('device.revoked', 'device', before, req.params.facilityId)(d),
            reason: String(req.body?.reason ?? ''),
          }),
        ),
      );
    }),
  );

  return r;
}
