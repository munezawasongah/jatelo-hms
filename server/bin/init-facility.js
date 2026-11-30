#!/usr/bin/env node
/**
 * First-time setup of a facility on this server: creates the organisation, the facility,
 * and registers THIS server as the facility's first device (D01, kind local_server).
 *
 *   npm run facility:init -- --org "Jatelo Medical Group" --code KSM01 \
 *     --name "Kisumu Medical Centre" --county 042 --keph 4 --ownership private
 *
 * Optional: --sub-county, --phone, --email, --kmhfl, --sha-code, --kra-pin, --org-id
 * (use an existing organisation instead of creating one).
 *
 * Prints the FACILITY_ID and NODE_DEVICE_ID values to put in .env.
 */
import { parseArgs } from 'node:util';
import { HybridLogicalClock } from '@jatelo-hms/shared/sync/hlc';
import { loadConfig, ConfigError } from '../src/config/index.js';
import { createDb, migrateLatest } from '../src/db/index.js';
import { createWriteContext } from '../src/core/records.js';
import { AppError } from '../src/core/errors.js';
import { recordAudit } from '../src/modules/audit/service.js';
import {
  createOrganization,
  getOrganization,
  createFacility,
  registerDevice,
} from '../src/modules/facilities/service.js';

const out = (s) => process.stdout.write(`${s}\n`);

const { values: a } = parseArgs({
  options: {
    org: { type: 'string' },
    'org-id': { type: 'string' },
    code: { type: 'string' },
    name: { type: 'string' },
    county: { type: 'string' },
    keph: { type: 'string' },
    ownership: { type: 'string', default: 'private' },
    'sub-county': { type: 'string', default: '' },
    phone: { type: 'string', default: '' },
    email: { type: 'string', default: '' },
    kmhfl: { type: 'string', default: '' },
    'sha-code': { type: 'string', default: '' },
    'kra-pin': { type: 'string', default: '' },
  },
});

async function main() {
  if (!a.code || !a.name || !a.county || !a.keph || (!a.org && !a['org-id'])) {
    out('Required: --code --name --county --keph and either --org or --org-id');
    process.exit(1);
  }
  const config = loadConfig();
  const db = createDb(config);
  try {
    await migrateLatest(db);
    const clock = new HybridLogicalClock({
      nodeId: `${a.code.toUpperCase()}-SETUP`,
      maxDriftMs: config.sync.hlcMaxDriftMs,
    });
    // All-or-nothing: a failure part-way leaves no half-created organisation behind.
    const { org, facility, device } = await db.transaction(async (trx) => {
      const ctx = createWriteContext({ db: trx, clock });

      const org = a['org-id']
        ? await getOrganization(ctx, a['org-id'])
        : await createOrganization(ctx, { name: a.org });

      const facility = await createFacility(ctx, {
        organizationId: org.id,
        code: a.code,
        name: a.name,
        countyCode: a.county.padStart(3, '0'),
        kephLevel: a.keph,
        ownership: a.ownership,
        subCounty: a['sub-county'],
        phone: a.phone,
        email: a.email,
        kmhflCode: a.kmhfl,
        shaFacilityCode: a['sha-code'],
        kraPin: a['kra-pin'],
      });

      const device = await registerDevice(ctx, facility.id, {
        name: `${facility.name} server`,
        kind: 'local_server',
      });

      const cli = { facilityId: facility.id, orgId: org.id, ip: 'command-line' };
      const metadata = { via: 'facility:init' };
      if (!a['org-id']) {
        await recordAudit(ctx, {
          ...cli,
          action: 'organization.created',
          entityType: 'organization',
          entityId: org.id,
          after: org,
          metadata,
        });
      }
      await recordAudit(ctx, {
        ...cli,
        action: 'facility.created',
        entityType: 'facility',
        entityId: facility.id,
        after: facility,
        metadata,
      });
      await recordAudit(ctx, {
        ...cli,
        action: 'device.registered',
        entityType: 'device',
        entityId: device.id,
        after: device,
        metadata,
      });
      return { org, facility, device };
    });

    out(`Organisation : ${org.name} (${org.id})`);
    out(`Facility     : ${facility.name} [${facility.code}]`);
    out(`Server device: ${device.deviceCode}`);
    out('\nAdd these lines to your .env file:\n');
    out(`FACILITY_ID=${facility.id}`);
    out(`NODE_DEVICE_ID=${device.id}`);
  } finally {
    await db.destroy();
  }
}

main().catch((e) => {
  if (e instanceof ConfigError) out(e.message);
  else if (e instanceof AppError)
    out(`${e.message}${e.details ? `\n${JSON.stringify(e.details, null, 2)}` : ''}`);
  else out(`Setup failed: ${e.message}`);
  process.exit(1);
});
