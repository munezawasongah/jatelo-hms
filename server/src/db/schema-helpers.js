/**
 * Schema helpers used by every migration so that ALL synced tables carry the same
 * base columns and indexes, on both PostgreSQL and SQLite.
 *
 * Base columns on every synced table:
 *   id               UUIDv7, generated on the client (never auto-increment)
 *   facility_id      owning facility (omitted for global tables such as organizations)
 *   created_at       when the record was first created (device time, UTC)
 *   updated_at       when it last changed
 *   updated_by       user who made the last change
 *   version          incremented on every change; used for optimistic concurrency
 *   hlc              Hybrid Logical Clock stamp of the last change (sync ordering)
 *   origin_device_id device where the record was created
 *   is_deleted       soft-delete flag (records are never physically deleted by sync)
 *   deleted_at       when it was soft-deleted
 * Plus, for APPEND tables:
 *   supersedes_id    the row this one corrects (corrections are new rows, never edits)
 */
import { SYNC_KINDS, isSyncKind } from '@jatelo-hms/shared/sync/kinds';

/**
 * Add the standard base columns to a table being created.
 * @param {import('knex').Knex} knex
 * @param {import('knex').Knex.CreateTableBuilder} t
 * @param {{ tableName: string, kind: string, facilityScoped?: boolean }} opts
 */
export function addBaseColumns(knex, t, { tableName, kind, facilityScoped = true }) {
  if (!isSyncKind(kind)) throw new Error(`Unknown sync kind "${kind}" for table ${tableName}`);

  t.uuid('id').primary();
  if (facilityScoped) t.uuid('facility_id').notNullable();

  t.timestamp('created_at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
  t.timestamp('updated_at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
  t.uuid('updated_by').nullable();
  t.integer('version').notNullable().defaultTo(1);
  t.boolean('is_deleted').notNullable().defaultTo(false);
  t.timestamp('deleted_at', { useTz: true, precision: 3 }).nullable();

  if (kind !== SYNC_KINDS.LOCAL) {
    t.string('hlc', 64).notNullable();
    t.uuid('origin_device_id').nullable();
    t.index(['hlc'], `${tableName}_hlc_idx`);
  }

  if (kind === SYNC_KINDS.APPEND) {
    // No foreign key: during sync a correction may legitimately arrive before the
    // original it supersedes. Integrity is enforced by the sync engine.
    t.uuid('supersedes_id').nullable();
    t.index(['supersedes_id'], `${tableName}_supersedes_idx`);
  }

  if (facilityScoped) {
    t.index(['facility_id', 'updated_at'], `${tableName}_facility_updated_idx`);
  }
}

/**
 * Create a table with the standard base columns, then the table's own columns.
 *
 * @example
 *   await createSyncedTable(knex, 'vitals', { kind: SYNC_KINDS.APPEND }, (t) => {
 *     t.uuid('visit_id').notNullable();
 *     t.decimal('temperature_c', 4, 1);
 *   });
 *
 * @param {import('knex').Knex} knex
 * @param {string} tableName
 * @param {{ kind: string, facilityScoped?: boolean }} opts
 * @param {(t: import('knex').Knex.CreateTableBuilder) => void} build
 */
export async function createSyncedTable(knex, tableName, opts, build) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(tableName)) {
    throw new Error(`Invalid table name "${tableName}": use snake_case, max 63 chars`);
  }
  await knex.schema.createTable(tableName, (t) => {
    addBaseColumns(knex, t, { tableName, ...opts });
    build(t);
  });
}
