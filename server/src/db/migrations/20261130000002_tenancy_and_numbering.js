/**
 * Organisations, facilities, branches, departments, service points, devices and
 * document number sequences.
 */
import { createSyncedTable } from '../schema-helpers.js';
import { SYNC_KINDS } from '@jatelo-hms/shared/sync/kinds';

export async function up(knex) {
  await createSyncedTable(
    knex,
    'organizations',
    { kind: SYNC_KINDS.LWW, facilityScoped: false },
    (t) => {
      t.string('name', 200).notNullable();
      t.string('legal_name', 200).notNullable().defaultTo('');
      t.string('kra_pin', 11).notNullable().defaultTo('');
      t.string('phone', 16).notNullable().defaultTo('');
      t.string('email', 254).notNullable().defaultTo('');
      t.string('website', 300).notNullable().defaultTo('');
      t.string('postal_address', 300).notNullable().defaultTo('');
      t.string('physical_address', 300).notNullable().defaultTo('');
      t.boolean('is_active').notNullable().defaultTo(true);
    },
  );

  await createSyncedTable(
    knex,
    'facilities',
    { kind: SYNC_KINDS.LWW, facilityScoped: false },
    (t) => {
      t.uuid('organization_id').notNullable().references('id').inTable('organizations');
      t.string('code', 6).notNullable().unique('facilities_code_unique');
      t.string('name', 200).notNullable();
      t.smallint('keph_level').notNullable();
      t.string('ownership', 20).notNullable();
      t.string('kmhfl_code', 20).notNullable().defaultTo('');
      t.string('sha_facility_code', 40).notNullable().defaultTo('');
      t.string('kra_pin', 11).notNullable().defaultTo('');
      t.string('county_code', 3).notNullable();
      t.string('sub_county', 100).notNullable().defaultTo('');
      t.string('ward', 100).notNullable().defaultTo('');
      t.string('physical_address', 300).notNullable().defaultTo('');
      t.string('postal_address', 300).notNullable().defaultTo('');
      t.string('phone', 16).notNullable().defaultTo('');
      t.string('alt_phone', 16).notNullable().defaultTo('');
      t.string('email', 254).notNullable().defaultTo('');
      t.string('website', 300).notNullable().defaultTo('');
      t.string('timezone', 64).notNullable().defaultTo('Africa/Nairobi');
      t.string('currency', 3).notNullable().defaultTo('KES');
      t.string('letterhead_logo_path', 500).notNullable().defaultTo('');
      t.string('letterhead_header_text', 500).notNullable().defaultTo('');
      t.string('letterhead_footer_text', 500).notNullable().defaultTo('');
      t.string('letterhead_receipt_footer', 300).notNullable().defaultTo('');
      t.string('letterhead_color', 7).notNullable().defaultTo('#0B3D66');
      t.boolean('is_active').notNullable().defaultTo(true);
      t.index(['organization_id'], 'facilities_org_idx');
    },
  );

  await createSyncedTable(knex, 'branches', { kind: SYNC_KINDS.LWW }, (t) => {
    t.foreign('facility_id').references('id').inTable('facilities');
    t.string('code', 12).notNullable();
    t.string('name', 200).notNullable();
    t.string('physical_address', 300).notNullable().defaultTo('');
    t.string('phone', 16).notNullable().defaultTo('');
    t.boolean('is_active').notNullable().defaultTo(true);
    t.unique(['facility_id', 'code'], { indexName: 'branches_facility_code_unique' });
  });

  await createSyncedTable(knex, 'departments', { kind: SYNC_KINDS.LWW }, (t) => {
    t.foreign('facility_id').references('id').inTable('facilities');
    t.uuid('branch_id').nullable().references('id').inTable('branches');
    t.uuid('parent_id').nullable().references('id').inTable('departments');
    t.string('code', 12).notNullable();
    t.string('name', 120).notNullable();
    t.string('type', 20).notNullable();
    t.string('cost_centre_code', 20).notNullable().defaultTo('');
    t.boolean('is_active').notNullable().defaultTo(true);
    t.unique(['facility_id', 'code'], { indexName: 'departments_facility_code_unique' });
  });

  await createSyncedTable(knex, 'service_points', { kind: SYNC_KINDS.LWW }, (t) => {
    t.foreign('facility_id').references('id').inTable('facilities');
    t.uuid('department_id').notNullable().references('id').inTable('departments');
    t.string('code', 12).notNullable();
    t.string('name', 120).notNullable();
    t.string('type', 20).notNullable();
    t.boolean('is_active').notNullable().defaultTo(true);
    t.unique(['facility_id', 'code'], { indexName: 'service_points_facility_code_unique' });
    t.index(['department_id'], 'service_points_department_idx');
  });

  await createSyncedTable(knex, 'devices', { kind: SYNC_KINDS.LWW }, (t) => {
    t.foreign('facility_id').references('id').inTable('facilities');
    t.string('device_code', 4).notNullable();
    t.integer('device_number').notNullable();
    t.string('name', 120).notNullable();
    t.string('kind', 20).notNullable();
    t.uuid('service_point_id').nullable().references('id').inTable('service_points');
    t.text('public_key').nullable();
    t.uuid('registered_by').nullable();
    t.timestamp('registered_at', { useTz: true, precision: 3 }).notNullable();
    t.timestamp('last_seen_at', { useTz: true, precision: 3 }).nullable();
    t.timestamp('last_sync_at', { useTz: true, precision: 3 }).nullable();
    t.string('status', 10).notNullable().defaultTo('active');
    t.timestamp('revoked_at', { useTz: true, precision: 3 }).nullable();
    t.string('revoked_reason', 300).notNullable().defaultTo('');
    t.unique(['facility_id', 'device_code'], { indexName: 'devices_facility_code_unique' });
    t.unique(['facility_id', 'device_number'], { indexName: 'devices_facility_number_unique' });
  });

  // Each device issues numbers only for itself, so this table is node-local (never synced).
  await createSyncedTable(knex, 'number_sequences', { kind: SYNC_KINDS.LOCAL }, (t) => {
    t.foreign('facility_id').references('id').inTable('facilities');
    t.string('device_code', 4).notNullable();
    t.string('doc_type', 3).notNullable();
    t.string('period_key', 4).notNullable().defaultTo('');
    t.bigInteger('last_value').notNullable().defaultTo(0);
    t.unique(['facility_id', 'device_code', 'doc_type', 'period_key'], {
      indexName: 'number_sequences_unique',
    });
  });
}

export async function down(knex) {
  for (const t of [
    'number_sequences',
    'devices',
    'service_points',
    'departments',
    'branches',
    'facilities',
    'organizations',
  ]) {
    await knex.schema.dropTableIfExists(t);
  }
}
