/**
 * Role-based access control: roles, the permissions each role grants, and which users
 * hold which roles (optionally limited to one facility / department and a date range).
 */
import { createSyncedTable } from '../schema-helpers.js';
import { SYNC_KINDS } from '@jatelo-hms/shared/sync/kinds';

const ts = (t, name) => t.timestamp(name, { useTz: true, precision: 3 });

export async function up(knex) {
  await createSyncedTable(knex, 'roles', { kind: SYNC_KINDS.LWW, facilityScoped: false }, (t) => {
    t.uuid('organization_id').notNullable().references('id').inTable('organizations');
    t.string('code', 40).notNullable();
    t.string('name', 100).notNullable();
    t.string('description', 300).notNullable().defaultTo('');
    t.boolean('is_system').notNullable().defaultTo(false);
    t.boolean('is_active').notNullable().defaultTo(true);
    t.unique(['organization_id', 'code'], { indexName: 'roles_org_code_unique' });
  });

  // One row per (role, permission). Removing a permission soft-deletes its row so the
  // removal syncs; granting it again revives the same row.
  await createSyncedTable(
    knex,
    'role_permissions',
    { kind: SYNC_KINDS.LWW, facilityScoped: false },
    (t) => {
      t.uuid('role_id').notNullable().references('id').inTable('roles');
      t.string('permission_key', 60).notNullable();
      t.unique(['role_id', 'permission_key'], { indexName: 'role_permissions_unique' });
    },
  );

  // facility_id NULL = the role applies at every facility of the organisation.
  await createSyncedTable(
    knex,
    'user_roles',
    { kind: SYNC_KINDS.LWW, facilityScoped: false },
    (t) => {
      t.uuid('user_id').notNullable().references('id').inTable('users');
      t.uuid('role_id').notNullable().references('id').inTable('roles');
      t.uuid('facility_id').nullable().references('id').inTable('facilities');
      t.uuid('department_id').nullable().references('id').inTable('departments');
      ts(t, 'valid_from').nullable();
      ts(t, 'valid_until').nullable();
      t.uuid('granted_by').nullable();
      t.index(['user_id', 'is_deleted'], 'user_roles_user_idx');
      t.index(['role_id'], 'user_roles_role_idx');
    },
  );
}

export async function down(knex) {
  for (const t of ['user_roles', 'role_permissions', 'roles']) {
    await knex.schema.dropTableIfExists(t);
  }
}
