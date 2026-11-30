/**
 * Roles, permissions and role assignments, with protection against privilege escalation:
 *  - you can only grant permissions you hold yourself;
 *  - only a super administrator can create, change or assign super-administrator access;
 *  - the organisation's last super administrator can never be removed;
 *  - the super_admin role always has every permission and cannot be edited.
 */
import {
  ALL_PERMISSIONS,
  SYSTEM_ROLES,
  SUPER_ADMIN,
  isPermission,
} from '@jatelo-hms/shared/permissions/catalogue';
import {
  RoleCreate,
  RoleUpdate,
  RolePermissionsSet,
  RoleAssign,
} from '@jatelo-hms/shared/schemas/rbac';
import {
  validate,
  NotFoundError,
  DuplicateError,
  BusinessRuleError,
  AppError,
  isUniqueViolation,
} from '../../core/errors.js';
import { newRow, updateVersioned, fromRow, withTrx } from '../../core/records.js';

const isTrue = (v) => v === true || v === 1 || v === '1';

class ForbiddenError extends AppError {
  constructor(message) {
    super(403, 'FORBIDDEN', message);
    this.name = 'ForbiddenError';
  }
}
export { ForbiddenError };

// ------------------------------------------------------------------ effective permissions

/**
 * Everything a user may do at a facility right now.
 * @returns {Promise<{ permissions: Set<string>, roles: string[], isSuperAdmin: boolean }>}
 */
export async function effectivePermissions(ctx, userId, facilityId) {
  const now = ctx.now().toISOString();
  const rows = await ctx
    .db('user_roles as ur')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where('ur.user_id', userId)
    .andWhere('ur.is_deleted', false)
    .andWhere('r.is_deleted', false)
    .andWhere('r.is_active', true)
    .andWhere((q) => q.whereNull('ur.facility_id').orWhere('ur.facility_id', facilityId))
    .andWhere((q) => q.whereNull('ur.valid_from').orWhere('ur.valid_from', '<=', now))
    .andWhere((q) => q.whereNull('ur.valid_until').orWhere('ur.valid_until', '>', now))
    .select('r.id', 'r.code');

  const codes = [...new Set(rows.map((r) => r.code))];
  if (codes.includes(SUPER_ADMIN)) {
    return { permissions: new Set(ALL_PERMISSIONS), roles: codes, isSuperAdmin: true };
  }
  const roleIds = [...new Set(rows.map((r) => r.id))];
  const keys = roleIds.length
    ? await ctx
        .db('role_permissions')
        .whereIn('role_id', roleIds)
        .andWhere('is_deleted', false)
        .pluck('permission_key')
    : [];
  return { permissions: new Set(keys.filter(isPermission)), roles: codes, isSuperAdmin: false };
}

// ------------------------------------------------------------------ roles

function roleFromRow(row, permissions) {
  const r = fromRow(row, { booleans: ['is_system'] });
  if (r && permissions) r.permissions = [...permissions].sort();
  return r;
}

async function roleRow(ctx, orgId, id) {
  const row = await ctx
    .db('roles')
    .where({ id, organization_id: orgId, is_deleted: false })
    .first();
  if (!row) throw new NotFoundError('Role');
  return row;
}

async function rolePermissionKeys(ctx, roleId) {
  return ctx
    .db('role_permissions')
    .where({ role_id: roleId, is_deleted: false })
    .pluck('permission_key');
}

/** Make the role grant exactly `keys`: soft-delete removed rows, revive or insert new ones. */
async function writeRolePermissions(ctx, roleId, keys) {
  const wanted = new Set(keys);
  const existing = await ctx.db('role_permissions').where({ role_id: roleId });
  const stamp = () => ({
    updated_at: ctx.now().toISOString(),
    updated_by: ctx.userId,
    hlc: ctx.clock.tick(),
  });
  for (const row of existing) {
    const live = !isTrue(row.is_deleted);
    if (live && !wanted.has(row.permission_key)) {
      await ctx
        .db('role_permissions')
        .where({ id: row.id })
        .update({
          is_deleted: true,
          deleted_at: ctx.now().toISOString(),
          version: Number(row.version) + 1,
          ...stamp(),
        });
    } else if (!live && wanted.has(row.permission_key)) {
      await ctx
        .db('role_permissions')
        .where({ id: row.id })
        .update({
          is_deleted: false,
          deleted_at: null,
          version: Number(row.version) + 1,
          ...stamp(),
        });
    }
    wanted.delete(row.permission_key);
  }
  if (wanted.size) {
    await ctx
      .db('role_permissions')
      .insert([...wanted].map((k) => newRow(ctx, null, { role_id: roleId, permission_key: k })));
  }
}

/** Create the built-in roles for an organisation (idempotent; never overwrites edits). */
export async function ensureSystemRoles(ctx, orgId) {
  for (const def of SYSTEM_ROLES) {
    const existing = await ctx
      .db('roles')
      .where({ organization_id: orgId, code: def.code })
      .first('id');
    if (existing) continue;
    const row = newRow(ctx, null, {
      organization_id: orgId,
      code: def.code,
      name: def.name,
      description: def.description,
      is_system: true,
    });
    await ctx.db('roles').insert(row);
    if (def.code !== SUPER_ADMIN) await writeRolePermissions(ctx, row.id, def.permissions);
  }
}

/** Actor may only grant what they hold. */
function assertCanGrant(actor, keys) {
  if (actor.isSuperAdmin) return;
  const missing = keys.filter((k) => !actor.permissions.has(k));
  if (missing.length) {
    throw new ForbiddenError(
      `You cannot grant permissions you do not have: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`,
    );
  }
}

export async function listRoles(ctx, orgId, { includeInactive = false } = {}) {
  const q = ctx.db('roles').where({ organization_id: orgId, is_deleted: false });
  if (!includeInactive) q.andWhere({ is_active: true });
  const rows = await q.orderBy([{ column: 'is_system', order: 'desc' }, 'name']);
  const perms = rows.length
    ? await ctx
        .db('role_permissions')
        .whereIn(
          'role_id',
          rows.map((r) => r.id),
        )
        .andWhere('is_deleted', false)
        .select('role_id', 'permission_key')
    : [];
  const byRole = new Map();
  for (const p of perms) {
    if (!byRole.has(p.role_id)) byRole.set(p.role_id, []);
    byRole.get(p.role_id).push(p.permission_key);
  }
  return rows.map((r) =>
    roleFromRow(r, r.code === SUPER_ADMIN ? ALL_PERMISSIONS : (byRole.get(r.id) ?? [])),
  );
}

export async function getRole(ctx, orgId, id) {
  const row = await roleRow(ctx, orgId, id);
  return roleFromRow(
    row,
    row.code === SUPER_ADMIN ? ALL_PERMISSIONS : await rolePermissionKeys(ctx, id),
  );
}

export async function createRole(ctx, orgId, actor, input) {
  const data = validate(RoleCreate, input);
  if (data.code === SUPER_ADMIN || SYSTEM_ROLES.some((r) => r.code === data.code)) {
    throw new DuplicateError(`"${data.code}" is a built-in role code`, 'code');
  }
  assertCanGrant(actor, data.permissions);
  const row = newRow(ctx, null, {
    organization_id: orgId,
    code: data.code,
    name: data.name,
    description: data.description,
    is_system: false,
  });
  try {
    await ctx.db.transaction(async (trx) => {
      const t = withTrx(ctx, trx);
      await trx('roles').insert(row);
      await writeRolePermissions(t, row.id, data.permissions);
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw new DuplicateError(`Role code ${data.code} already exists`, 'code');
    throw err;
  }
  return getRole(ctx, orgId, row.id);
}

export async function updateRole(ctx, orgId, actor, id, version, input) {
  const data = validate(RoleUpdate, input);
  const row = await roleRow(ctx, orgId, id);
  if (row.code === SUPER_ADMIN && !actor.isSuperAdmin)
    throw new ForbiddenError('Only a super administrator can change this role');
  await updateVersioned(ctx, 'roles', id, version, data, 'Role');
  return getRole(ctx, orgId, id);
}

export async function setRolePermissions(ctx, orgId, actor, id, version, input) {
  const { permissions } = validate(RolePermissionsSet, input);
  const row = await roleRow(ctx, orgId, id);
  if (row.code === SUPER_ADMIN) {
    throw new BusinessRuleError(
      'ROLE_LOCKED',
      'The super administrator role always has every permission',
    );
  }
  // You must hold both what you add and what you remove.
  const current = await rolePermissionKeys(ctx, id);
  const changed = [
    ...permissions.filter((k) => !current.includes(k)),
    ...current.filter((k) => !permissions.includes(k)),
  ];
  assertCanGrant(actor, changed);
  await ctx.db.transaction(async (trx) => {
    const t = withTrx(ctx, trx);
    await updateVersioned(t, 'roles', id, version, {}, 'Role');
    await writeRolePermissions(t, id, [...new Set(permissions)]);
  });
  return getRole(ctx, orgId, id);
}

export async function setRoleActive(ctx, orgId, actor, id, version, active) {
  const row = await roleRow(ctx, orgId, id);
  if (isTrue(row.is_system) && !active)
    throw new BusinessRuleError('ROLE_LOCKED', 'Built-in roles cannot be deactivated');
  if (!actor.isSuperAdmin) assertCanGrant(actor, await rolePermissionKeys(ctx, id));
  await updateVersioned(ctx, 'roles', id, version, { is_active: active }, 'Role');
  return getRole(ctx, orgId, id);
}

// ------------------------------------------------------------------ assignments

function assignmentFromRow(row) {
  return fromRow(row, { timestamps: ['valid_from', 'valid_until'] });
}

export async function listUserRoles(ctx, orgId, userId) {
  const rows = await ctx
    .db('user_roles as ur')
    .join('roles as r', 'r.id', 'ur.role_id')
    .leftJoin('facilities as f', 'f.id', 'ur.facility_id')
    .leftJoin('departments as d', 'd.id', 'ur.department_id')
    .where({ 'ur.user_id': userId, 'ur.is_deleted': false, 'r.organization_id': orgId })
    .select(
      'ur.*',
      'r.code as role_code',
      'r.name as role_name',
      'f.code as facility_code',
      'd.name as department_name',
    )
    .orderBy('r.name');
  return rows.map(assignmentFromRow);
}

async function superAdminCount(ctx, orgId) {
  const now = ctx.now().toISOString();
  const r = await ctx
    .db('user_roles as ur')
    .join('roles as r', 'r.id', 'ur.role_id')
    .join('users as u', 'u.id', 'ur.user_id')
    .where({
      'r.organization_id': orgId,
      'r.code': SUPER_ADMIN,
      'ur.is_deleted': false,
      'u.status': 'active',
      'u.is_deleted': false,
    })
    .whereNull('ur.facility_id')
    .andWhere((q) => q.whereNull('ur.valid_until').orWhere('ur.valid_until', '>', now))
    .countDistinct('ur.user_id as n')
    .first();
  return Number(r?.n ?? 0);
}

export async function assignRole(ctx, orgId, actor, userId, input) {
  const data = validate(RoleAssign, input);
  const user = await ctx
    .db('users')
    .where({ id: userId, organization_id: orgId, is_deleted: false })
    .first('id');
  if (!user) throw new NotFoundError('User');
  const role = await roleRow(ctx, orgId, data.roleId);
  if (!isTrue(role.is_active))
    throw new BusinessRuleError('ROLE_INACTIVE', 'That role is deactivated');
  if (role.code === SUPER_ADMIN) {
    if (!actor.isSuperAdmin)
      throw new ForbiddenError('Only a super administrator can grant super administrator access');
    if (data.facilityId)
      throw new BusinessRuleError(
        'SUPER_ADMIN_SCOPE',
        'Super administrator access applies to all facilities',
      );
  } else {
    assertCanGrant(actor, await rolePermissionKeys(ctx, role.id));
  }
  if (data.facilityId) {
    const f = await ctx
      .db('facilities')
      .where({ id: data.facilityId, organization_id: orgId, is_deleted: false })
      .first('id');
    if (!f) throw new NotFoundError('Facility');
  }
  if (data.departmentId) {
    const d = await ctx
      .db('departments')
      .where({ id: data.departmentId, facility_id: data.facilityId, is_deleted: false })
      .first('id');
    if (!d) throw new NotFoundError('Department');
  }
  const dup = await ctx
    .db('user_roles')
    .where({ user_id: userId, role_id: role.id, is_deleted: false })
    .andWhere((q) =>
      data.facilityId ? q.where('facility_id', data.facilityId) : q.whereNull('facility_id'),
    )
    .andWhere((q) =>
      data.departmentId
        ? q.where('department_id', data.departmentId)
        : q.whereNull('department_id'),
    )
    .first('id');
  if (dup) throw new DuplicateError('The user already has this role with the same scope', 'roleId');

  const row = newRow(ctx, null, {
    user_id: userId,
    role_id: role.id,
    facility_id: data.facilityId,
    department_id: data.departmentId,
    valid_from: data.validFrom ? new Date(data.validFrom).toISOString() : null,
    valid_until: data.validUntil ? new Date(data.validUntil).toISOString() : null,
    granted_by: ctx.userId,
  });
  await ctx.db('user_roles').insert(row);
  return (await listUserRoles(ctx, orgId, userId)).find((a) => a.id === row.id);
}

export async function revokeRole(ctx, orgId, actor, userId, assignmentId) {
  const a = await ctx
    .db('user_roles as ur')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where({
      'ur.id': assignmentId,
      'ur.user_id': userId,
      'ur.is_deleted': false,
      'r.organization_id': orgId,
    })
    .first('ur.*', 'r.code as role_code', 'r.id as rid');
  if (!a) throw new NotFoundError('Role assignment');
  if (a.role_code === SUPER_ADMIN) {
    if (!actor.isSuperAdmin)
      throw new ForbiddenError('Only a super administrator can remove super administrator access');
    if ((await superAdminCount(ctx, orgId)) <= 1) {
      throw new BusinessRuleError(
        'LAST_SUPER_ADMIN',
        'This is the last super administrator. Add another one first.',
      );
    }
  } else {
    assertCanGrant(actor, await rolePermissionKeys(ctx, a.rid));
  }
  await ctx
    .db('user_roles')
    .where({ id: assignmentId })
    .update({
      is_deleted: true,
      deleted_at: ctx.now().toISOString(),
      version: Number(a.version) + 1,
      updated_at: ctx.now().toISOString(),
      updated_by: ctx.userId,
      hlc: ctx.clock.tick(),
    });
}

/** Guard used when disabling a user: never lock the organisation out. */
export async function assertNotLastSuperAdmin(ctx, orgId, userId) {
  const isSA = await ctx
    .db('user_roles as ur')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where({
      'ur.user_id': userId,
      'r.code': SUPER_ADMIN,
      'ur.is_deleted': false,
      'r.organization_id': orgId,
    })
    .first('ur.id');
  if (isSA && (await superAdminCount(ctx, orgId)) <= 1) {
    throw new BusinessRuleError(
      'LAST_SUPER_ADMIN',
      'This is the last super administrator. Add another one first.',
    );
  }
}

/**
 * Which facilities' records a user may see for a permission (audit trail, break-the-glass
 * reviews…). `all` is true when the permission is held organisation-wide (a role with no
 * facility, or super administrator); otherwise only the listed facilities are visible.
 * @returns {Promise<{ all: boolean, facilityIds: string[] }>}
 */
export async function permissionScope(ctx, userId, orgId, permission) {
  const orgWide = await effectivePermissions(ctx, userId, null);
  if (orgWide.isSuperAdmin || orgWide.permissions.has(permission)) {
    return { all: true, facilityIds: [] };
  }
  const facilityIds = [];
  const facilities = await ctx
    .db('facilities')
    .where({ organization_id: orgId, is_deleted: false })
    .pluck('id');
  for (const id of facilities) {
    if ((await effectivePermissions(ctx, userId, id)).permissions.has(permission)) {
      facilityIds.push(id);
    }
  }
  return { all: false, facilityIds };
}
