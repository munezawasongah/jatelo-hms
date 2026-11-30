#!/usr/bin/env node
/**
 * Database migration CLI.
 *
 *   npm run migrate              -> apply all pending migrations
 *   npm run migrate -- status    -> list applied and pending migrations
 *   npm run migrate -- rollback  -> undo the last batch
 *   npm run migrate -- make add_patients -> create a new migration file
 *
 * Run from the repo root with: npm run db:migrate [-- <command>]
 */
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, ConfigError } from '../src/config/index.js';
import {
  createDb,
  migrateLatest,
  migrateRollback,
  migrationStatus,
  MIGRATIONS_DIR,
} from '../src/db/index.js';

const out = (s) => process.stdout.write(`${s}\n`);
const err = (s) => process.stderr.write(`${s}\n`);

const TEMPLATE = `/**
 * DESCRIBE WHAT THIS MIGRATION DOES.
 */
import { createSyncedTable } from '../schema-helpers.js';
import { SYNC_KINDS } from '@jatelo-hms/shared/sync/kinds';

export async function up(knex) {
  await createSyncedTable(knex, 'table_name', { kind: SYNC_KINDS.LWW }, (t) => {
    t.string('name', 200).notNullable();
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('table_name');
}
`;

function makeMigration(name) {
  if (!/^[a-z][a-z0-9_]*$/.test(name ?? '')) {
    err('Usage: npm run db:migrate -- make <snake_case_name>');
    process.exit(1);
  }
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(
    d.getUTCHours(),
  )}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  const file = join(MIGRATIONS_DIR, `${stamp}_${name}.js`);
  if (existsSync(file)) {
    err(`Already exists: ${file}`);
    process.exit(1);
  }
  writeFileSync(file, TEMPLATE);
  out(`Created ${file}`);
}

async function main() {
  const [command = 'latest', arg] = process.argv.slice(2);
  if (command === 'make') return makeMigration(arg);

  const config = loadConfig();
  const knex = createDb(config);
  try {
    out(`Database: ${config.db.client} (${config.mode} mode)`);
    if (command === 'latest') {
      const { batch, files } = await migrateLatest(knex);
      out(
        files.length
          ? `Batch ${batch}: applied ${files.length}\n  ${files.join('\n  ')}`
          : 'Already up to date.',
      );
    } else if (command === 'rollback') {
      const { batch, files } = await migrateRollback(knex, arg === '--all');
      out(
        files.length
          ? `Rolled back batch ${batch}:\n  ${files.join('\n  ')}`
          : 'Nothing to roll back.',
      );
    } else if (command === 'status') {
      const { completed, pending } = await migrationStatus(knex);
      out(`Applied (${completed.length}):\n  ${completed.join('\n  ') || '-'}`);
      out(`Pending (${pending.length}):\n  ${pending.join('\n  ') || '-'}`);
    } else {
      err(`Unknown command "${command}". Use: latest | status | rollback [--all] | make <name>`);
      process.exitCode = 1;
    }
  } finally {
    await knex.destroy();
  }
}

main().catch((e) => {
  err(e instanceof ConfigError ? e.message : `Migration failed: ${e.message}`);
  process.exit(1);
});
