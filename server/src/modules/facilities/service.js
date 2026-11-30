/**
 * Facility setup: organisations, facilities, branches, departments, service points and
 * device registration. Every write is validated, stamped with sync columns and guarded
 * by optimistic concurrency (callers pass the version they loaded).
 */
import {
  OrganizationCreate,
  OrganizationUpdate,
  FacilityCreate,
  FacilityUpdate,
  BranchCreate,
  BranchUpdate,
  DepartmentCreate,
  DepartmentUpdate,
  ServicePointCreate,
  ServicePointUpdate,
  DeviceRegister,
} from '@jatelo-hms/shared/schemas/tenancy';
import { deviceCodeFor } from '@jatelo-hms/shared/numbering';
import {
  validate,
  NotFoundError,
  DuplicateError,
  BusinessRuleError,
  isUniqueViolation,
} from '../../core/errors.js';
import { newRow, updateVersioned, fromRow, toColumns, withTrx } from '../../core/records.js';
import { ensureSystemRoles } from '../rbac/service.js';

const ts = { timestamps: ['registered_at', 'last_seen_at', 'last_sync_at', 'revoked_at'] };

async function insertUnique(ctx, table, row, duplicateMessage, field) {
  try {
    await ctx.db(table).insert(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw new DuplicateError(duplicateMessage, field);
    throw err;
  }
  return ctx.db(table).where({ id: row.id }).first();
}

async function mustExist(ctx, table, where, label) {
  const row = await ctx
    .db(table)
    .where({ ...where, is_deleted: false })
    .first();
  if (!row) throw new NotFoundError(label);
  return row;
}

// ---------------------------------------------------------------- organizations

export async function createOrganization(ctx, input) {
  const data = validate(OrganizationCreate, input);
  const row = newRow(ctx, null, toColumns(data));
  await ctx.db.transaction(async (trx) => {
    await trx('organizations').insert(row);
    // Every organisation starts with the built-in roles (super admin, doctor, nurse…).
    await ensureSystemRoles(withTrx(ctx, trx), row.id);
  });
  return getOrganization(ctx, row.id);
}

export async function updateOrganization(ctx, id, version, input) {
  const data = validate(OrganizationUpdate, input);
  return fromRow(
    await updateVersioned(ctx, 'organizations', id, version, toColumns(data), 'Organisation'),
  );
}

export async function getOrganization(ctx, id) {
  return fromRow(await mustExist(ctx, 'organizations', { id }, 'Organisation'));
}

// ---------------------------------------------------------------- facilities

const letterheadColumns = (lh) =>
  lh
    ? {
        letterhead_logo_path: lh.logoPath,
        letterhead_header_text: lh.headerText,
        letterhead_footer_text: lh.footerText,
        letterhead_receipt_footer: lh.receiptFooter,
        letterhead_color: lh.color,
      }
    : {};

function facilityFromRow(row) {
  const f = fromRow(row);
  if (!f) return null;
  f.letterhead = {
    logoPath: f.letterheadLogoPath,
    headerText: f.letterheadHeaderText,
    footerText: f.letterheadFooterText,
    receiptFooter: f.letterheadReceiptFooter,
    color: f.letterheadColor,
  };
  for (const k of [
    'letterheadLogoPath',
    'letterheadHeaderText',
    'letterheadFooterText',
    'letterheadReceiptFooter',
    'letterheadColor',
  ]) {
    delete f[k];
  }
  f.kephLevel = Number(f.kephLevel);
  return f;
}

export async function createFacility(ctx, input) {
  const { letterhead, ...data } = validate(FacilityCreate, input);
  await mustExist(ctx, 'organizations', { id: data.organizationId }, 'Organisation');
  const row = newRow(ctx, null, { ...toColumns(data), ...letterheadColumns(letterhead) });
  return facilityFromRow(
    await insertUnique(
      ctx,
      'facilities',
      row,
      `Facility code ${data.code} is already in use`,
      'code',
    ),
  );
}

export async function updateFacility(ctx, id, version, input) {
  const { letterhead, ...data } = validate(FacilityUpdate, input);
  const row = await updateVersioned(
    ctx,
    'facilities',
    id,
    version,
    { ...toColumns(data), ...letterheadColumns(letterhead) },
    'Facility',
  );
  return facilityFromRow(row);
}

export async function getFacility(ctx, id) {
  return facilityFromRow(await mustExist(ctx, 'facilities', { id }, 'Facility'));
}

export async function getFacilityByCode(ctx, code) {
  return facilityFromRow(
    await mustExist(ctx, 'facilities', { code: String(code).toUpperCase() }, 'Facility'),
  );
}

export async function listFacilities(ctx, organizationId, { includeInactive = false } = {}) {
  const q = ctx.db('facilities').where({ organization_id: organizationId, is_deleted: false });
  if (!includeInactive) q.andWhere({ is_active: true });
  return (await q.orderBy('name')).map(facilityFromRow);
}

// ---------------------------------------------------------------- generic activation

const ACTIVATABLE = {
  organizations: 'Organisation',
  facilities: 'Facility',
  branches: 'Branch',
  departments: 'Department',
  service_points: 'Service point',
};

/** Deactivate or reactivate a setup record (records are never deleted). */
export async function setActive(ctx, table, id, version, active) {
  const label = ACTIVATABLE[table];
  if (!label) throw new Error(`setActive not allowed on ${table}`);
  return fromRow(await updateVersioned(ctx, table, id, version, { is_active: active }, label));
}

// ---------------------------------------------------------------- branches

export async function createBranch(ctx, facilityId, input) {
  const data = validate(BranchCreate, input);
  await mustExist(ctx, 'facilities', { id: facilityId }, 'Facility');
  const row = newRow(ctx, facilityId, toColumns(data));
  return fromRow(
    await insertUnique(ctx, 'branches', row, `Branch code ${data.code} already exists`, 'code'),
  );
}

export async function updateBranch(ctx, id, version, input) {
  const data = validate(BranchUpdate, input);
  return fromRow(await updateVersioned(ctx, 'branches', id, version, toColumns(data), 'Branch'));
}

export async function listBranches(ctx, facilityId, { includeInactive = false } = {}) {
  const q = ctx.db('branches').where({ facility_id: facilityId, is_deleted: false });
  if (!includeInactive) q.andWhere({ is_active: true });
  return (await q.orderBy('name')).map((r) => fromRow(r));
}

// ---------------------------------------------------------------- departments

async function checkDepartmentLinks(ctx, facilityId, { branchId, parentId }, selfId = null) {
  if (branchId)
    await mustExist(ctx, 'branches', { id: branchId, facility_id: facilityId }, 'Branch');
  if (parentId) {
    if (parentId === selfId)
      throw new BusinessRuleError('DEPT_CYCLE', 'A department cannot be its own parent');
    await mustExist(
      ctx,
      'departments',
      { id: parentId, facility_id: facilityId },
      'Parent department',
    );
    // Walk up the tree to prevent cycles.
    let cursor = parentId;
    for (let depth = 0; cursor && depth < 50; depth += 1) {
      if (cursor === selfId) {
        throw new BusinessRuleError('DEPT_CYCLE', 'That parent would create a department loop');
      }
      const r = await ctx.db('departments').where({ id: cursor }).first('parent_id');
      cursor = r?.parent_id ?? null;
    }
  }
}

export async function createDepartment(ctx, facilityId, input) {
  const data = validate(DepartmentCreate, input);
  await mustExist(ctx, 'facilities', { id: facilityId }, 'Facility');
  await checkDepartmentLinks(ctx, facilityId, data);
  const row = newRow(ctx, facilityId, toColumns(data));
  return fromRow(
    await insertUnique(
      ctx,
      'departments',
      row,
      `Department code ${data.code} already exists`,
      'code',
    ),
  );
}

export async function updateDepartment(ctx, id, version, input) {
  const data = validate(DepartmentUpdate, input);
  const current = await mustExist(ctx, 'departments', { id }, 'Department');
  await checkDepartmentLinks(
    ctx,
    current.facility_id,
    { branchId: data.branchId, parentId: data.parentId },
    id,
  );
  return fromRow(
    await updateVersioned(ctx, 'departments', id, version, toColumns(data), 'Department'),
  );
}

export async function listDepartments(ctx, facilityId, { includeInactive = false } = {}) {
  const q = ctx.db('departments').where({ facility_id: facilityId, is_deleted: false });
  if (!includeInactive) q.andWhere({ is_active: true });
  return (await q.orderBy('name')).map((r) => fromRow(r));
}

// ---------------------------------------------------------------- service points

export async function createServicePoint(ctx, facilityId, input) {
  const data = validate(ServicePointCreate, input);
  await mustExist(
    ctx,
    'departments',
    { id: data.departmentId, facility_id: facilityId },
    'Department',
  );
  const row = newRow(ctx, facilityId, toColumns(data));
  return fromRow(
    await insertUnique(
      ctx,
      'service_points',
      row,
      `Service point code ${data.code} already exists`,
      'code',
    ),
  );
}

export async function updateServicePoint(ctx, id, version, input) {
  const data = validate(ServicePointUpdate, input);
  return fromRow(
    await updateVersioned(ctx, 'service_points', id, version, toColumns(data), 'Service point'),
  );
}

export async function listServicePoints(
  ctx,
  facilityId,
  { departmentId, includeInactive = false } = {},
) {
  const q = ctx.db('service_points').where({ facility_id: facilityId, is_deleted: false });
  if (departmentId) q.andWhere({ department_id: departmentId });
  if (!includeInactive) q.andWhere({ is_active: true });
  return (await q.orderBy('name')).map((r) => fromRow(r));
}

// ---------------------------------------------------------------- devices

/**
 * Register a device and give it the next free device code (D01, D02, …).
 * Device numbers are never reused, even after revocation, so old receipts stay unique.
 */
export async function registerDevice(ctx, facilityId, input) {
  const data = validate(DeviceRegister, input);
  await mustExist(ctx, 'facilities', { id: facilityId }, 'Facility');
  if (data.servicePointId) {
    await mustExist(
      ctx,
      'service_points',
      { id: data.servicePointId, facility_id: facilityId },
      'Service point',
    );
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await ctx.db.transaction(async (trx) => {
        const t = withTrx(ctx, trx);
        const { max } = await trx('devices')
          .where({ facility_id: facilityId })
          .max('device_number as max')
          .first();
        const number = Number(max ?? 0) + 1;
        if (number > 999)
          throw new BusinessRuleError(
            'DEVICE_LIMIT',
            'A facility can register at most 999 devices',
          );
        const row = newRow(t, facilityId, {
          ...toColumns(data),
          device_number: number,
          device_code: deviceCodeFor(number),
          registered_by: ctx.userId,
          registered_at: ctx.now().toISOString(),
          status: 'active',
        });
        await trx('devices').insert(row);
        return fromRow(await trx('devices').where({ id: row.id }).first(), ts);
      });
    } catch (err) {
      // Two registrations raced for the same number: try again with the next one.
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new BusinessRuleError(
    'DEVICE_REGISTRATION_BUSY',
    'Could not allocate a device code, try again',
  );
}

export async function revokeDevice(ctx, id, version, reason) {
  const text = String(reason ?? '').trim();
  if (text.length < 5)
    throw new BusinessRuleError('REASON_REQUIRED', 'Give a reason for revoking the device');
  const row = await updateVersioned(
    ctx,
    'devices',
    id,
    version,
    { status: 'revoked', revoked_at: ctx.now().toISOString(), revoked_reason: text.slice(0, 300) },
    'Device',
  );
  return fromRow(row, ts);
}

/** Record that a device was seen (heartbeat/login). Not versioned: it is telemetry. */
export async function touchDevice(ctx, id, { synced = false } = {}) {
  const now = ctx.now().toISOString();
  await ctx
    .db('devices')
    .where({ id })
    .update(synced ? { last_seen_at: now, last_sync_at: now } : { last_seen_at: now });
}

export async function getDevice(ctx, id) {
  return fromRow(await mustExist(ctx, 'devices', { id }, 'Device'), ts);
}

export async function listDevices(ctx, facilityId, { includeRevoked = false } = {}) {
  const q = ctx.db('devices').where({ facility_id: facilityId, is_deleted: false });
  if (!includeRevoked) q.andWhere({ status: 'active' });
  return (await q.orderBy('device_number')).map((r) => fromRow(r, ts));
}
