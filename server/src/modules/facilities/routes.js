/**
 * /api/facilities and /api/devices — facility setup screens.
 * Facility-level permissions are checked against the facility being changed, so an
 * administrator of one facility cannot change another.
 */
import { Router } from 'express';
import { requireAuth, requirePermission, handle } from '../../http/middleware.js';
import { NotFoundError } from '../../core/errors.js';
import * as svc from './service.js';

const version = (req) => Number(req.body?.version);
const VIEW = 'admin.facilities_view';
const MANAGE = 'admin.facilities_manage';
const DEVICES = 'admin.devices_manage';

/** 404 unless the facility belongs to the caller's organisation. */
async function facilityInOrg(req) {
  const f = await req.ctx
    .db('facilities')
    .where({ id: req.params.facilityId, organization_id: req.auth.orgId, is_deleted: false })
    .first('id');
  if (!f) throw new NotFoundError('Facility');
}

/** 404 unless a child record (department, branch…) belongs to the facility in the URL. */
async function childOf(req, table, label) {
  await facilityInOrg(req);
  const row = await req.ctx
    .db(table)
    .where({ id: req.params.id, facility_id: req.params.facilityId, is_deleted: false })
    .first('id');
  if (!row) throw new NotFoundError(label);
}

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
      res
        .status(201)
        .json(await svc.createFacility(req.ctx, { ...req.body, organizationId: req.auth.orgId })),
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
      res.json(await svc.updateFacility(req.ctx, req.params.facilityId, version(req), req.body));
    }),
  );

  r.post(
    '/:facilityId/active',
    can(MANAGE),
    handle(async (req, res) => {
      await facilityInOrg(req);
      res.json(
        await svc.setActive(
          req.ctx,
          'facilities',
          req.params.facilityId,
          version(req),
          req.body?.active !== false,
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
        res.status(201).json(await create(req.ctx, req.params.facilityId, req.body));
      }),
    );
    r.patch(
      `/:facilityId/${path}/:id`,
      can(MANAGE),
      handle(async (req, res) => {
        await childOf(req, table, label);
        res.json(await update(req.ctx, req.params.id, version(req), req.body));
      }),
    );
    r.post(
      `/:facilityId/${path}/:id/active`,
      can(MANAGE),
      handle(async (req, res) => {
        await childOf(req, table, label);
        res.json(
          await svc.setActive(
            req.ctx,
            table,
            req.params.id,
            version(req),
            req.body?.active !== false,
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
      res.status(201).json(await svc.registerDevice(req.ctx, req.params.facilityId, req.body));
    }),
  );
  r.post(
    '/:facilityId/devices/:id/revoke',
    can(DEVICES),
    handle(async (req, res) => {
      await childOf(req, 'devices', 'Device');
      res.json(await svc.revokeDevice(req.ctx, req.params.id, version(req), req.body?.reason));
    }),
  );

  return r;
}
