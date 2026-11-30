#!/usr/bin/env node
/**
 * Create a user account from the command line (e.g. the first administrator).
 *
 *   npm run user:create -- --facility KSM01 --username admin --name "System Administrator"
 *
 * A strong temporary password is generated and printed once; the user must change it at
 * first sign-in. Roles and permissions are assigned in the RBAC step.
 */
import { parseArgs } from 'node:util';
import { HybridLogicalClock } from '@jatelo-hms/shared/sync/hlc';
import { loadConfig, ConfigError } from '../src/config/index.js';
import { createDb } from '../src/db/index.js';
import { createWriteContext } from '../src/core/records.js';
import { AppError } from '../src/core/errors.js';
import { createUser, generateTemporaryPassword } from '../src/modules/users/service.js';

const out = (s) => process.stdout.write(`${s}\n`);

const { values: a } = parseArgs({
  options: {
    facility: { type: 'string' },
    username: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string', default: '' },
    phone: { type: 'string', default: '' },
  },
});

async function main() {
  if (!a.facility || !a.username || !a.name) {
    out('Required: --facility <code> --username <name> --name "<full name>"');
    process.exit(1);
  }
  const config = loadConfig();
  const db = createDb(config);
  try {
    const facility = await db('facilities').where({ code: a.facility.toUpperCase() }).first();
    if (!facility)
      throw new Error(`Facility ${a.facility} not found. Run npm run facility:init first.`);
    const ctx = createWriteContext({
      db,
      clock: new HybridLogicalClock({ nodeId: `${facility.code}-SETUP` }),
    });
    const password = generateTemporaryPassword();
    const user = await createUser(ctx, {
      organizationId: facility.organization_id,
      username: a.username,
      fullName: a.name,
      email: a.email,
      phone: a.phone,
      password,
      mustChangePassword: true,
    });
    out(`User created : ${user.fullName} (${user.username})`);
    out(`Facility     : ${facility.name} [${facility.code}]`);
    out(`Temporary password (shown once, must be changed at first sign-in):\n\n    ${password}\n`);
  } finally {
    await db.destroy();
  }
}

main().catch((e) => {
  if (e instanceof ConfigError) out(e.message);
  else if (e instanceof AppError)
    out(`${e.message}${e.details ? `\n${JSON.stringify(e.details, null, 2)}` : ''}`);
  else out(`Failed: ${e.message}`);
  process.exit(1);
});
