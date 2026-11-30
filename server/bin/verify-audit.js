#!/usr/bin/env node
/**
 * Check that the audit trail has not been tampered with.
 *
 *   npm run audit:verify                      every chain in this database
 *   npm run audit:verify -- --org <orgId>     one organisation's chains
 *
 * Recomputes every entry's hash and its link to the entry before. Exit code 0 when every chain
 * is intact, 2 when any chain is broken (so it can run from a scheduled task and raise alerts).
 */
import { parseArgs } from 'node:util';
import { loadConfig, ConfigError } from '../src/config/index.js';
import { createDb } from '../src/db/index.js';
import { verifyChains } from '../src/modules/audit/service.js';

const out = (s) => process.stdout.write(`${s}\n`);
const { values: a } = parseArgs({ options: { org: { type: 'string' } } });

async function main() {
  const config = loadConfig();
  const db = createDb(config);
  try {
    const result = await verifyChains({ db, now: () => new Date() }, a.org ?? null);
    if (!result.chains.length) {
      out('No audit entries yet.');
      return 0;
    }
    for (const c of result.chains) {
      out(`${c.intact ? 'OK    ' : 'BROKEN'}  ${c.chainId}  (${c.entries} entries)`);
      for (const p of c.problems) out(`          #${p.seq} ${p.problem}: ${p.message}`);
    }
    out(
      `\n${result.intact ? 'Audit trail intact' : 'AUDIT TRAIL HAS BEEN TAMPERED WITH'}: ` +
        `${result.chains.length} chain(s), ${result.entries} entries, checked ${result.verifiedAt}`,
    );
    return result.intact ? 0 : 2;
  } finally {
    await db.destroy();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    out(e instanceof ConfigError ? e.message : `Verification failed: ${e.message}`);
    process.exit(1);
  });
