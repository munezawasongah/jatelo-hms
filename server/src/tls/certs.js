/**
 * Facility certificate authority for HTTPS on the hospital LAN.
 *
 * Each facility gets its own root CA (ECDSA P-256, 10 years). The CA signs the server
 * certificate (ECDSA P-256, 2 years) for every name and LAN address the server is reached by.
 * Installing the CA certificate once as a trusted root on each PC/tablet makes every
 * renewal trusted automatically.
 */
import 'reflect-metadata';
import { webcrypto, X509Certificate as NodeX509 } from 'node:crypto';
import { networkInterfaces, hostname } from 'node:os';
import { isIP } from 'node:net';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto);

const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const DAY = 86_400_000;

const pem = (label, der) =>
  `-----BEGIN ${label}-----\n${Buffer.from(der)
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .replace(/\n?$/, '\n')}-----END ${label}-----\n`;

const keyPem = async (key) => pem('PRIVATE KEY', await webcrypto.subtle.exportKey('pkcs8', key));

const importKey = (keyPemText) => {
  const der = Buffer.from(
    keyPemText.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''),
    'base64',
  );
  return webcrypto.subtle.importKey('pkcs8', der, ALG, true, ['sign']);
};

const serial = () => Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString('hex');

/** RFC 4514 name from plain parts, escaping the characters that need it. */
const dn = (parts) =>
  Object.entries(parts)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${String(v).replace(/([,+"\\<>;=])/g, '\\$1')}`)
    .join(', ');

/**
 * Create the facility root CA.
 * @param {{ facilityName: string, facilityCode?: string, years?: number, now?: Date }} p
 * @returns {Promise<{ certPem: string, keyPem: string }>}
 */
export async function createFacilityCa({
  facilityName,
  facilityCode = '',
  years = 10,
  now = new Date(),
}) {
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const name = dn({
    CN: `${facilityName} Certificate Authority`,
    O: facilityName,
    OU: facilityCode ? `Facility ${facilityCode}` : '',
    C: 'KE',
  });
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(),
    name,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + years * 365 * DAY),
    signingAlgorithm: ALG,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign |
          x509.KeyUsageFlags.cRLSign |
          x509.KeyUsageFlags.digitalSignature,
        true,
      ),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return { certPem: cert.toString('pem') + '\n', keyPem: await keyPem(keys.privateKey) };
}

/**
 * Issue the server certificate, signed by the facility CA.
 * @param {{ caCertPem: string, caKeyPem: string, hosts: string[], ips: string[],
 *           commonName?: string, days?: number, now?: Date }} p
 * @returns {Promise<{ certPem: string, keyPem: string, chainPem: string }>}
 *   chainPem = server certificate followed by the CA certificate (what the server sends)
 */
export async function issueServerCert({
  caCertPem,
  caKeyPem,
  hosts,
  ips,
  commonName,
  days = 730,
  now = new Date(),
}) {
  const ca = new x509.X509Certificate(caCertPem);
  const caKey = await importKey(caKeyPem);
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const names = [
    ...[...new Set(hosts)].map((value) => ({ type: 'dns', value })),
    ...[...new Set(ips)].map((value) => ({ type: 'ip', value })),
  ];
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serial(),
    subject: dn({ CN: commonName ?? hosts[0] ?? 'localhost' }),
    issuer: ca.subject,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + days * DAY),
    signingAlgorithm: ALG,
    publicKey: keys.publicKey,
    signingKey: caKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
      new x509.SubjectAlternativeNameExtension(names, false),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      await x509.AuthorityKeyIdentifierExtension.create(ca, false),
    ],
  });
  const certPem = cert.toString('pem') + '\n';
  return { certPem, keyPem: await keyPem(keys.privateKey), chainPem: certPem + caCertPem };
}

/** This machine's names: localhost, its host name and host-name.local (mDNS). */
export function defaultHosts() {
  const h = hostname().toLowerCase();
  return [...new Set(['localhost', h, `${h}.local`])];
}

/** Loopback plus every LAN IPv4 address of this machine. */
export function lanAddresses() {
  const ips = ['127.0.0.1', '::1'];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
  }
  return [...new Set(ips)];
}

export const isIpAddress = (v) => isIP(v) !== 0;

/**
 * Summary of a PEM certificate (the first one in the file).
 * @returns {{ subject: string, issuer: string, validFrom: string, expiresAt: string,
 *             daysLeft: number, names: string[], fingerprint: string, isCa: boolean }}
 */
export function certInfo(pemText, now = new Date()) {
  const c = new NodeX509(pemText);
  const expires = new Date(c.validTo);
  return {
    subject: c.subject.replace(/\n/g, ', '),
    issuer: c.issuer.replace(/\n/g, ', '),
    validFrom: new Date(c.validFrom).toISOString(),
    expiresAt: expires.toISOString(),
    daysLeft: Math.floor((expires.getTime() - now.getTime()) / DAY),
    names: (c.subjectAltName ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    fingerprint: c.fingerprint256,
    isCa: c.ca,
  };
}

/** True when the certificate was signed by this CA. */
export function signedBy(certPemText, caPemText) {
  return new NodeX509(certPemText).verify(new NodeX509(caPemText).publicKey);
}
