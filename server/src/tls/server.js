/**
 * Creates the HTTP or HTTPS server.
 *
 *  - HTTPS when TLS_CERT_PATH and TLS_KEY_PATH point at existing files (TLS 1.2 minimum).
 *  - A renewed certificate is picked up within a minute, without a restart.
 *  - Local production server without certificate files: refuses to start.
 *  - Development, or the cloud (Railway terminates TLS in front of us): plain HTTP.
 */
import { existsSync, readFileSync, watchFile, unwatchFile } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { certInfo } from './certs.js';

const TLS_OPTIONS = { minVersion: 'TLSv1.2' };
const WATCH_MS = 60_000;

export class TlsSetupError extends Error {}

/**
 * @param {import('express').Express} app
 * @param {any} config
 * @param {import('pino').Logger} log
 * @param {{ watchIntervalMs?: number }} [opts] how often to check for a renewed certificate
 * @returns {{ server: import('node:http').Server, protocol: 'http'|'https',
 *             tlsInfo: () => ReturnType<typeof certInfo> | null, close: () => void }}
 */
export function createServer(app, config, log, { watchIntervalMs = WATCH_MS } = {}) {
  const { certPath, keyPath } = config.tls;
  const present = Boolean(certPath && keyPath && existsSync(certPath) && existsSync(keyPath));

  if (!present) {
    if (config.mode === 'local' && config.isProduction) {
      throw new TlsSetupError(
        `TLS certificate not found (${certPath || 'TLS_CERT_PATH'}). ` +
          'A production facility server must use HTTPS. Run: npm run tls:init',
      );
    }
    if (config.mode === 'local') {
      log.warn('No TLS certificate found, serving plain HTTP. For HTTPS run: npm run tls:init');
    }
    return { server: http.createServer(app), protocol: 'http', tlsInfo: () => null, close() {} };
  }

  const load = () => {
    const cert = readFileSync(certPath, 'utf8');
    return { cert, key: readFileSync(keyPath, 'utf8'), info: certInfo(cert) };
  };
  let current = load();
  const server = https.createServer({ ...TLS_OPTIONS, cert: current.cert, key: current.key }, app);

  const report = (info) => {
    const line = { tls: { subject: info.subject, expiresAt: info.expiresAt, names: info.names } };
    if (info.daysLeft <= 0)
      log.error(line, 'TLS certificate has EXPIRED. Run: npm run tls:init -- --renew');
    else if (info.daysLeft <= 30)
      log.warn(
        line,
        `TLS certificate expires in ${info.daysLeft} days. Run: npm run tls:init -- --renew`,
      );
    else log.info(line, 'TLS certificate loaded');
  };
  report(current.info);

  watchFile(certPath, { interval: watchIntervalMs }, () => {
    try {
      const next = load();
      server.setSecureContext({ ...TLS_OPTIONS, cert: next.cert, key: next.key });
      current = next;
      report(next.info);
    } catch (err) {
      log.error({ err }, 'Could not reload the TLS certificate; still using the previous one');
    }
  });

  return {
    server,
    protocol: 'https',
    tlsInfo: () => certInfo(current.cert),
    close: () => unwatchFile(certPath),
  };
}
