#!/usr/bin/env node
/**
 * Set up HTTPS for a facility server on the hospital LAN.
 *
 *   npm run tls:init                         create the facility CA (first time) and the
 *                                            server certificate
 *   npm run tls:init -- --renew              issue a new server certificate from the same CA
 *                                            (devices that trust the CA keep working; every
 *                                            name the old certificate covered is kept)
 *   npm run tls:init -- --host hms.clinic.local --ip 192.168.1.20
 *                                            add names/addresses the server is reached by
 *                                            (this PC's name and LAN addresses are always added)
 *   npm run tls:init -- --new-ca             replace the CA itself (every device must trust
 *                                            the new CA again)
 *   --name "St Mary's Kisumu"                facility name shown in the CA certificate
 *   --days 730                               server certificate lifetime (30–825 days)
 *
 * Files go where TLS_CERT_PATH, TLS_KEY_PATH and TLS_CA_PATH point (default ./certs). The CA
 * private key (facility-ca.key) stays next to the CA certificate: keep a backup of it in a
 * safe place and never copy it to other machines.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { isIP } from 'node:net';
import brand from '@jatelo-hms/shared/brand';
import { REPO_ROOT } from '../src/config/index.js';
import {
  createFacilityCa,
  issueServerCert,
  defaultHosts,
  lanAddresses,
  isIpAddress,
  certInfo,
  signedBy,
} from '../src/tls/certs.js';

const out = (s = '') => process.stdout.write(`${s}\n`);

const { values: a } = parseArgs({
  options: {
    host: { type: 'string', multiple: true, default: [] },
    ip: { type: 'string', multiple: true, default: [] },
    renew: { type: 'boolean', default: false },
    'new-ca': { type: 'boolean', default: false },
    name: { type: 'string' },
    days: { type: 'string', default: '730' },
  },
});

function settings() {
  const envFile = resolve(REPO_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const path = (v, def) => resolve(REPO_ROOT, (v ?? '').trim() || def);
  const caCert = path(process.env.TLS_CA_PATH, './certs/facility-ca.crt');
  return {
    cert: path(process.env.TLS_CERT_PATH, './certs/server.crt'),
    key: path(process.env.TLS_KEY_PATH, './certs/server.key'),
    caCert,
    caKey: caCert.replace(/\.(crt|pem|cer)$/i, '') + '.key',
    facilityCode: (process.env.FACILITY_CODE ?? '').trim(),
  };
}

function write(file, text, secret = false) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: secret ? 0o600 : 0o644 });
}

const show = (p) => relative(REPO_ROOT, p) || p;

async function main() {
  const days = Number(a.days);
  if (!Number.isInteger(days) || days < 30 || days > 825) {
    throw new Error('--days must be a whole number from 30 to 825');
  }
  for (const ip of a.ip) if (!isIpAddress(ip)) throw new Error(`Not an IP address: ${ip}`);
  for (const h of a.host) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(h)) {
      throw new Error(`Not a valid host name: ${h}`);
    }
  }

  const s = settings();
  const haveCa = existsSync(s.caCert) && existsSync(s.caKey);
  const haveServer = existsSync(s.cert) && existsSync(s.key);
  let newCa = false;

  if (!haveCa || a['new-ca']) {
    if (a.renew && !haveCa) {
      throw new Error(`No facility CA found at ${show(s.caCert)}. Run without --renew first.`);
    }
    const facilityName =
      a.name || `${brand.productName}${s.facilityCode ? ` ${s.facilityCode}` : ''}`;
    const ca = await createFacilityCa({ facilityName, facilityCode: s.facilityCode });
    write(s.caCert, ca.certPem);
    write(s.caKey, ca.keyPem, true);
    newCa = true;
    out(`Created facility certificate authority: ${show(s.caCert)}`);
  }

  const caCertPem = readFileSync(s.caCert, 'utf8');
  const caKeyPem = readFileSync(s.caKey, 'utf8');

  if (haveServer && !a.renew && !newCa && !a.host.length && !a.ip.length) {
    const info = certInfo(readFileSync(s.cert, 'utf8'));
    const trusted = signedBy(readFileSync(s.cert, 'utf8'), caCertPem);
    out(`Server certificate already exists: ${show(s.cert)}`);
    out(`  Names   : ${info.names.join(', ')}`);
    out(`  Expires : ${info.expiresAt} (${info.daysLeft} days)`);
    out(`  Signed by facility CA: ${trusted ? 'yes' : 'NO — run with --renew'}`);
    out('Nothing to do. Use --renew to issue a new one.');
    return;
  }

  // Keep every name the current certificate already covers, so a renewal never drops one.
  const previous = haveServer ? certInfo(readFileSync(s.cert, 'utf8')).names : [];
  const kept = (prefix) =>
    previous.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length));
  const hosts = [...defaultHosts(), ...kept('DNS:'), ...a.host.map((h) => h.toLowerCase())];
  const ips = [...lanAddresses(), ...kept('IP Address:').filter((ip) => isIP(ip) === 4), ...a.ip];
  const server = await issueServerCert({ caCertPem, caKeyPem, hosts, ips, days });
  write(s.cert, server.chainPem);
  write(s.key, server.keyPem, true);

  const info = certInfo(server.certPem);
  const ca = certInfo(caCertPem);
  out(`Issued server certificate: ${show(s.cert)}  (key: ${show(s.key)})`);
  out(`  Names    : ${info.names.join(', ')}`);
  out(`  Expires  : ${info.expiresAt} (${info.daysLeft} days)`);
  out(`  CA       : ${ca.subject}`);
  out(`  CA SHA-256 fingerprint: ${ca.fingerprint}`);
  out();
  if (newCa) {
    out('NEXT: trust the facility CA on every PC and tablet that opens the system:');
    out(`  Windows (run PowerShell as Administrator):  certutil -addstore -f Root "${s.caCert}"`);
    out(
      '  Android: Settings > Security > Encryption & credentials > Install a certificate > CA certificate',
    );
    out('  Check the fingerprint above matches on each device.');
    out(`Back up ${show(s.caKey)} somewhere safe; it is needed to renew the certificate.`);
  } else {
    out('Devices that already trust the facility CA need no changes.');
    out('A running server picks up the new certificate within a minute.');
  }
}

main().catch((e) => {
  out(`tls:init failed: ${e.message}`);
  process.exit(1);
});
