/**
 * Database connection factory.
 *
 *  - PostgreSQL: connection pool, UTC session time zone, optional TLS (Railway).
 *  - SQLite (small clinics, local mode only): ALWAYS encrypted at rest with SQLCipher
 *    (via better-sqlite3-multiple-ciphers), WAL journal, foreign keys enforced.
 *
 * The rest of the codebase only ever sees a Knex instance, so every module and migration
 * runs unchanged on either database.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import knexFactory from 'knex';

const require = createRequire(import.meta.url);
const ClientBetterSQLite3 = require('knex/lib/dialects/better-sqlite3/index.js');

export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Knex dialect using the SQLCipher-capable build of better-sqlite3. */
class ClientEncryptedSQLite extends ClientBetterSQLite3 {
  _driver() {
    return require('better-sqlite3-multiple-ciphers');
  }
}

export class DatabaseKeyError extends Error {
  constructor(cause) {
    super('Cannot open the encrypted database: wrong SQLCIPHER_KEY or the file is corrupt');
    this.name = 'DatabaseKeyError';
    this.cause = cause;
  }
}

const migrationsConfig = {
  directory: MIGRATIONS_DIR,
  tableName: 'knex_migrations',
  loadExtensions: ['.js'],
};

/**
 * @param {ReturnType<typeof import('../config/index.js').loadConfig>} config
 * @returns {import('knex').Knex}
 */
export function createDb(config) {
  const { db } = config;
  if (db.client === 'pg') return createPostgres(db);
  if (db.client === 'sqlite') return createEncryptedSqlite(db);
  throw new Error(`Unsupported DB client: ${db.client}`);
}

function createPostgres(db) {
  return knexFactory({
    client: 'pg',
    connection: {
      connectionString: db.url,
      ssl: db.ssl ? { rejectUnauthorized: false } : false,
      application_name: 'hms-server',
    },
    pool: {
      min: db.pool.min,
      max: db.pool.max,
      afterCreate(conn, done) {
        conn.query("SET TIME ZONE 'UTC'", (err) => done(err, conn));
      },
    },
    acquireConnectionTimeout: 15000,
    migrations: migrationsConfig,
  });
}

function createEncryptedSqlite(db) {
  mkdirSync(dirname(db.sqlitePath), { recursive: true });
  const key = db.sqlcipherKey.replace(/'/g, "''");
  return knexFactory({
    client: ClientEncryptedSQLite,
    connection: { filename: db.sqlitePath },
    useNullAsDefault: true,
    // SQLite allows one writer; a single pooled connection avoids SQLITE_BUSY under load.
    pool: {
      min: 1,
      max: 1,
      afterCreate(conn, done) {
        try {
          conn.pragma("cipher='sqlcipher'");
          conn.pragma('legacy=4');
          conn.pragma(`key='${key}'`);
          // Fails here if the key is wrong.
          conn.prepare('SELECT count(*) FROM sqlite_master').get();
        } catch (err) {
          // Close the handle immediately: on Windows an open handle locks the file.
          try {
            conn.close();
          } catch {
            /* already closed */
          }
          done(new DatabaseKeyError(err), conn);
          return;
        }
        conn.pragma('journal_mode = WAL');
        conn.pragma('synchronous = NORMAL');
        conn.pragma('foreign_keys = ON');
        conn.pragma('busy_timeout = 5000');
        done(null, conn);
      },
    },
    migrations: migrationsConfig,
  });
}

/** 'postgres' | 'sqlite' for a Knex instance. */
export function dialectOf(knex) {
  return knex.client.dialect === 'postgresql' ? 'postgres' : 'sqlite';
}

/** Throws if the database cannot be reached (or decrypted). */
export async function assertConnection(knex) {
  await knex.raw('SELECT 1');
}

export async function migrateLatest(knex) {
  const [batch, files] = await knex.migrate.latest();
  return { batch, files };
}

export async function migrateRollback(knex, all = false) {
  const [batch, files] = await knex.migrate.rollback(undefined, all);
  return { batch, files };
}

export async function migrationStatus(knex) {
  const [completed, pending] = await knex.migrate.list();
  return {
    completed: completed.map((m) => m.name ?? m),
    pending: pending.map((m) => m.file ?? m),
  };
}
