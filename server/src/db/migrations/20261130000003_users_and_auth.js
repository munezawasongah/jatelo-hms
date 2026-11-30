/**
 * User accounts and authentication: users, password history, 2FA recovery codes,
 * login sessions, refresh tokens and login attempts.
 */
import { createSyncedTable } from '../schema-helpers.js';
import { SYNC_KINDS } from '@jatelo-hms/shared/sync/kinds';

const ts = (t, name) => t.timestamp(name, { useTz: true, precision: 3 });

export async function up(knex) {
  // Synced so that staff can log in at the local server even when the cloud is unreachable.
  await createSyncedTable(knex, 'users', { kind: SYNC_KINDS.LWW, facilityScoped: false }, (t) => {
    t.uuid('organization_id').notNullable().references('id').inTable('organizations');
    t.string('username', 40).notNullable();
    t.string('full_name', 150).notNullable();
    t.string('email', 254).notNullable().defaultTo('');
    t.string('phone', 16).notNullable().defaultTo('');
    t.string('locale', 5).notNullable().defaultTo('en');
    t.string('status', 12).notNullable().defaultTo('active');
    t.string('password_hash', 255).notNullable();
    ts(t, 'password_changed_at').notNullable();
    t.boolean('must_change_password').notNullable().defaultTo(true);
    t.integer('failed_attempts').notNullable().defaultTo(0);
    ts(t, 'locked_until').nullable();
    ts(t, 'last_login_at').nullable();
    t.boolean('mfa_enabled').notNullable().defaultTo(false);
    t.text('mfa_secret_enc').nullable();
    t.text('mfa_pending_secret_enc').nullable();
    ts(t, 'mfa_enabled_at').nullable();
    // Last accepted TOTP time-step: a code can never be used twice.
    t.bigInteger('mfa_last_step').notNullable().defaultTo(0);
    t.string('pin_hash', 255).nullable();
    ts(t, 'pin_set_at').nullable();
    t.integer('pin_failed_attempts').notNullable().defaultTo(0);
    t.uuid('staff_id').nullable();
    t.unique(['organization_id', 'username'], { indexName: 'users_org_username_unique' });
    t.index(['organization_id', 'status'], 'users_org_status_idx');
  });

  await createSyncedTable(
    knex,
    'password_history',
    { kind: SYNC_KINDS.APPEND, facilityScoped: false },
    (t) => {
      t.uuid('user_id').notNullable().references('id').inTable('users');
      t.string('password_hash', 255).notNullable();
      t.index(['user_id', 'created_at'], 'password_history_user_idx');
    },
  );

  await createSyncedTable(
    knex,
    'user_recovery_codes',
    { kind: SYNC_KINDS.LWW, facilityScoped: false },
    (t) => {
      t.uuid('user_id').notNullable().references('id').inTable('users');
      t.string('code_hash', 64).notNullable();
      ts(t, 'used_at').nullable();
      t.index(['user_id'], 'user_recovery_codes_user_idx');
    },
  );

  // Node-local: a login session (= one refresh-token family) on this server.
  await createSyncedTable(knex, 'auth_sessions', { kind: SYNC_KINDS.LOCAL }, (t) => {
    t.uuid('user_id').notNullable().references('id').inTable('users');
    t.uuid('device_id').nullable();
    t.string('auth_method', 12).notNullable(); // password | mfa | pin
    t.string('ip', 64).notNullable().defaultTo('');
    t.string('user_agent', 300).notNullable().defaultTo('');
    ts(t, 'last_used_at').notNullable();
    ts(t, 'expires_at').notNullable();
    ts(t, 'revoked_at').nullable();
    t.string('revoke_reason', 40).notNullable().defaultTo('');
    t.index(['user_id', 'revoked_at'], 'auth_sessions_user_idx');
    t.index(['device_id', 'user_id'], 'auth_sessions_device_idx');
  });

  await createSyncedTable(knex, 'refresh_tokens', { kind: SYNC_KINDS.LOCAL }, (t) => {
    t.uuid('session_id').notNullable().references('id').inTable('auth_sessions');
    t.string('token_hash', 64).notNullable().unique('refresh_tokens_hash_unique');
    ts(t, 'expires_at').notNullable();
    ts(t, 'used_at').nullable();
    t.index(['session_id'], 'refresh_tokens_session_idx');
  });

  await createSyncedTable(knex, 'login_attempts', { kind: SYNC_KINDS.LOCAL }, (t) => {
    t.string('username', 40).notNullable();
    t.uuid('user_id').nullable();
    t.string('method', 12).notNullable();
    t.boolean('success').notNullable();
    t.string('reason', 40).notNullable().defaultTo('');
    t.string('ip', 64).notNullable().defaultTo('');
    t.string('user_agent', 300).notNullable().defaultTo('');
    t.index(['username', 'created_at'], 'login_attempts_username_idx');
    t.index(['ip', 'created_at'], 'login_attempts_ip_idx');
  });
}

export async function down(knex) {
  for (const t of [
    'login_attempts',
    'refresh_tokens',
    'auth_sessions',
    'user_recovery_codes',
    'password_history',
    'users',
  ]) {
    await knex.schema.dropTableIfExists(t);
  }
}
