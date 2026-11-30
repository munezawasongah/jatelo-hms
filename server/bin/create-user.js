#!/usr/bin/env node
/**
 * Create a user account from the command line (e.g. the first administrator).
 *
 *   npm run user:create -- --facility KSM01 --username admin --name "System Administrator" --role super_admin
 *
 * A strong temporary password is generated and printed once; the user must change it at
 * first sign-in. --role assigns a role (by code) at every facility of the organisation;
 * further roles are assigned in the user administration screens.
 */
import { parseArgs } from 'node:util';
import { HybridLogicalClock } from '@jatelo-hms/shared/sync/hlc';
import { loadConfig, ConfigError } from '../src/config/index.js';
import { createDb } from '../src/db/index.js';
import { createWriteContext } from '../src/core/records.js';
import { AppError } from '../src/core/errors.js';
import { createUser, generateTemporaryPassword } from '../src/modules/users/service.js';
import { ensureSystemRoles, assignRole } from '../src/modules/rbac/service.js';
import { recordAudit } from '../src/modules/audit/service.js';

const out = (s) => process.stdout.write(`${s}\n`);

const { values: a } = parseArgs({
  options: {
    facility: { type: 'string' },
    username: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string', default: '' },
    phone: { type: 'string', default: '' },
    role: { type: 'string' },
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
    // Check the role BEFORE creating the user, so a typo leaves nothing half-done.
    let role = null;
    if (a.role) {
      await ensureSystemRoles(ctx, facility.organization_id);
      role = await db('roles')
        .where({ organization_id: facility.organization_id, code: a.role, is_deleted: false })
        .first('id');
      if (!role) throw new Error(`Role "${a.role}" does not exist`);
    }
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
    const cli = { facilityId: facility.id, orgId: facility.organization_id, ip: 'command-line' };
    await recordAudit(ctx, {
      ...cli,
      action: 'user.created',
      entityType: 'user',
      entityId: user.id,
      after: user,
      metadata: { via: 'user:create' },
    });
    if (role) {
      // The command line runs with full authority (whoever runs it controls the server).
      const assignment = await assignRole(
        ctx,
        facility.organization_id,
        { isSuperAdmin: true, permissions: new Set() },
        user.id,
        { roleId: role.id },
      );
      await recordAudit(ctx, {
        ...cli,
        action: 'user.role_assigned',
        entityType: 'user',
        entityId: user.id,
        after: assignment,
        metadata: { via: 'user:create' },
      });
    }
    out(`User created : ${user.fullName} (${user.username})${a.role ? ` — role ${a.role}` : ''}`);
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
