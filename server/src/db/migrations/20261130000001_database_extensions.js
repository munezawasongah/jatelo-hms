/**
 * PostgreSQL extensions used across the system:
 *  - pgcrypto: gen_random_uuid(), digest() and column-level encryption helpers
 *  - pg_trgm:  trigram indexes for fast fuzzy patient name search at 1M+ records
 * SQLite needs no extensions (encryption is handled by SQLCipher at connection time).
 */
import { dialectOf } from '../index.js';

export async function up(knex) {
  if (dialectOf(knex) !== 'postgres') return;
  await knex.raw('CREATE EXTENSION IF NOT EXISTS pgcrypto');
  await knex.raw('CREATE EXTENSION IF NOT EXISTS pg_trgm');
}

export async function down() {
  // Extensions are intentionally left installed: dropping them could break other
  // database objects, and keeping them is harmless.
}
