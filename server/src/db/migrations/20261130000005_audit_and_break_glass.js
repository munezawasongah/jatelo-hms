/**
 * Immutable audit trail, access log and break-the-glass emergency access.
 *
 *  audit_log          every change and security event. Hash-chained per (organisation, node):
 *                     each entry stores the SHA-256 of its own content plus the previous
 *                     entry's hash, so any edit, deletion or reordering breaks the chain.
 *  audit_chain_heads  this node's latest sequence number and hash for each chain (local).
 *  access_log         every view, print, export and download of a record.
 *  break_glass_grants emergency access to a patient record: mandatory reason, time-limited,
 *                     always reviewed afterwards.
 *
 * audit_log and access_log are append-only: database triggers reject UPDATE and DELETE
 * (and TRUNCATE on PostgreSQL) on both supported databases.
 */
import { createSyncedTable } from '../schema-helpers.js';
import { SYNC_KINDS } from '@jatelo-hms/shared/sync/kinds';

const ts = (t, name) => t.timestamp(name, { useTz: true, precision: 3 });
const APPEND_ONLY = ['audit_log', 'access_log'];
const MESSAGE = 'audit records are append-only and cannot be changed or deleted';

export async function up(knex) {
  await createSyncedTable(
    knex,
    'audit_log',
    { kind: SYNC_KINDS.APPEND, facilityScoped: false },
    (t) => {
      t.uuid('organization_id').nullable();
      t.uuid('facility_id').nullable();
      t.string('chain_id', 80).notNullable();
      t.bigInteger('seq').notNullable();
      t.string('prev_hash', 64).notNullable();
      t.string('hash', 64).notNullable();
      ts(t, 'occurred_at').notNullable();
      t.uuid('actor_user_id').nullable();
      t.string('actor_username', 40).notNullable().defaultTo('');
      t.uuid('session_id').nullable();
      t.string('action', 60).notNullable();
      t.string('entity_type', 40).notNullable().defaultTo('');
      t.string('entity_id', 64).notNullable().defaultTo('');
      t.uuid('patient_id').nullable();
      t.string('outcome', 12).notNullable().defaultTo('success');
      t.string('reason', 1000).notNullable().defaultTo('');
      t.string('ip', 64).notNullable().defaultTo('');
      t.string('user_agent', 300).notNullable().defaultTo('');
      t.text('before_json').nullable();
      t.text('after_json').nullable();
      t.text('metadata_json').nullable();
      t.uuid('break_glass_id').nullable();
      t.unique(['chain_id', 'seq'], { indexName: 'audit_log_chain_seq_unique' });
      t.index(['organization_id', 'occurred_at'], 'audit_log_org_time_idx');
      t.index(['facility_id', 'occurred_at'], 'audit_log_facility_time_idx');
      t.index(['actor_user_id', 'occurred_at'], 'audit_log_actor_idx');
      t.index(['entity_type', 'entity_id'], 'audit_log_entity_idx');
      t.index(['patient_id', 'occurred_at'], 'audit_log_patient_idx');
      t.index(['action', 'occurred_at'], 'audit_log_action_idx');
      t.index(['break_glass_id'], 'audit_log_break_glass_idx');
    },
  );

  await createSyncedTable(
    knex,
    'audit_chain_heads',
    { kind: SYNC_KINDS.LOCAL, facilityScoped: false },
    (t) => {
      t.string('chain_id', 80).notNullable().unique('audit_chain_heads_chain_unique');
      t.bigInteger('last_seq').notNullable().defaultTo(0);
      t.string('last_hash', 64).notNullable();
    },
  );

  await createSyncedTable(knex, 'access_log', { kind: SYNC_KINDS.APPEND }, (t) => {
    t.uuid('organization_id').notNullable();
    ts(t, 'occurred_at').notNullable();
    t.uuid('user_id').notNullable();
    t.uuid('session_id').nullable();
    t.string('action', 12).notNullable();
    t.string('entity_type', 40).notNullable();
    t.string('entity_id', 64).notNullable().defaultTo('');
    t.uuid('patient_id').nullable();
    t.string('document_number', 40).notNullable().defaultTo('');
    t.integer('record_count').nullable();
    t.string('format', 12).notNullable().defaultTo('');
    t.string('purpose', 300).notNullable().defaultTo('');
    t.uuid('break_glass_id').nullable();
    t.string('ip', 64).notNullable().defaultTo('');
    t.string('user_agent', 300).notNullable().defaultTo('');
    t.text('metadata_json').nullable();
    t.index(['organization_id', 'occurred_at'], 'access_log_org_time_idx');
    t.index(['user_id', 'occurred_at'], 'access_log_user_idx');
    t.index(['patient_id', 'occurred_at'], 'access_log_patient_idx');
    t.index(['entity_type', 'entity_id'], 'access_log_entity_idx');
    t.index(['break_glass_id'], 'access_log_break_glass_idx');
  });

  await createSyncedTable(knex, 'break_glass_grants', { kind: SYNC_KINDS.LWW }, (t) => {
    t.foreign('facility_id').references('id').inTable('facilities');
    t.uuid('organization_id').notNullable().references('id').inTable('organizations');
    t.uuid('user_id').notNullable().references('id').inTable('users');
    t.uuid('patient_id').notNullable();
    t.string('reason_code', 30).notNullable();
    t.string('reason', 1000).notNullable();
    ts(t, 'started_at').notNullable();
    ts(t, 'expires_at').notNullable();
    ts(t, 'ended_at').nullable();
    t.string('end_reason', 30).notNullable().defaultTo('');
    t.uuid('session_id').nullable();
    t.string('review_status', 12).notNullable().defaultTo('pending');
    t.uuid('reviewed_by').nullable().references('id').inTable('users');
    ts(t, 'reviewed_at').nullable();
    t.string('review_notes', 2000).notNullable().defaultTo('');
    t.index(['user_id', 'patient_id', 'expires_at'], 'break_glass_user_patient_idx');
    t.index(['organization_id', 'review_status', 'started_at'], 'break_glass_review_idx');
    t.index(['patient_id', 'started_at'], 'break_glass_patient_idx');
  });

  await protectAppendOnly(knex);
}

export async function down(knex) {
  if (knex.client.dialect === 'postgresql') {
    for (const table of APPEND_ONLY) {
      await knex.raw(`DROP TRIGGER IF EXISTS ${table}_append_only ON ${table}`);
      await knex.raw(`DROP TRIGGER IF EXISTS ${table}_no_truncate ON ${table}`);
    }
  }
  for (const t of ['break_glass_grants', 'access_log', 'audit_chain_heads', 'audit_log']) {
    await knex.schema.dropTableIfExists(t);
  }
  if (knex.client.dialect === 'postgresql') {
    await knex.raw('DROP FUNCTION IF EXISTS hms_reject_audit_change()');
  }
}

async function protectAppendOnly(knex) {
  if (knex.client.dialect === 'postgresql') {
    await knex.raw(`
      CREATE OR REPLACE FUNCTION hms_reject_audit_change() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '${MESSAGE} (table %)', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
      END;
      $$ LANGUAGE plpgsql`);
    for (const table of APPEND_ONLY) {
      await knex.raw(`
        CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION hms_reject_audit_change()`);
      await knex.raw(`
        CREATE TRIGGER ${table}_no_truncate BEFORE TRUNCATE ON ${table}
        FOR EACH STATEMENT EXECUTE FUNCTION hms_reject_audit_change()`);
    }
    return;
  }
  for (const table of APPEND_ONLY) {
    for (const op of ['UPDATE', 'DELETE']) {
      await knex.raw(`
        CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table}
        BEGIN SELECT RAISE(ABORT, '${MESSAGE}'); END`);
    }
  }
}
