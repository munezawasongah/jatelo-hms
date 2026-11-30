/**
 * Signed tokens (JWT, HS256 via `jose`).
 *
 *  access  — short-lived (JWT_ACCESS_TTL), sent as "Authorization: Bearer …" on every API call.
 *  mfa     — 5-minute ticket between "password OK" and "2FA code OK".
 *  offline — lets the PWA unlock offline for OFFLINE_LOGIN_MAX_HOURS after an online login.
 *
 * Refresh tokens are NOT JWTs: they are random opaque values, stored only as SHA-256 hashes,
 * rotated on every use, and kept in an httpOnly cookie.
 */
import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';
import { randomBytes } from 'node:crypto';

const ALG = 'HS256';

/** '15m' | '7d' | '1h' | '30s' → seconds */
export function ttlSeconds(ttl) {
  const m = /^(\d+)([smhd])$/.exec(ttl);
  if (!m) throw new Error(`Bad duration: ${ttl}`);
  return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
}

export class TokenError extends Error {
  constructor(message, expired = false) {
    super(message);
    this.name = 'TokenError';
    this.expired = expired;
  }
}

/**
 * Build the signer/verifier from config. In development without secrets, random secrets are
 * generated per process (everyone is logged out on restart) — production requires real ones.
 * @param {ReturnType<typeof import('../config/index.js').loadConfig>} config
 */
export function createTokenService(config) {
  const issuer = config.brand.productSlug;
  const accessKey = new TextEncoder().encode(
    config.auth.accessSecret || randomBytes(48).toString('base64url'),
  );
  const accessTtl = ttlSeconds(config.auth.accessTtl);
  const offlineTtl = config.auth.offlineLoginMaxHours * 3600;

  async function sign(claims, audience, ttl, now = Date.now()) {
    const iat = Math.floor(now / 1000);
    return new SignJWT(claims)
      .setProtectedHeader({ alg: ALG, typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt(iat)
      .setExpirationTime(iat + ttl)
      .sign(accessKey);
  }

  async function verify(token, audience) {
    try {
      const { payload } = await jwtVerify(token, accessKey, {
        issuer,
        audience,
        algorithms: [ALG],
      });
      return payload;
    } catch (err) {
      throw new TokenError(
        err instanceof joseErrors.JWTExpired ? 'Token expired' : 'Invalid token',
        err instanceof joseErrors.JWTExpired,
      );
    }
  }

  return {
    accessTtlSeconds: accessTtl,
    offlineTtlSeconds: offlineTtl,

    /**
     * @param {{ userId: string, orgId: string, facilityId: string, sessionId: string,
     *           deviceId?: string|null, mustChangePassword?: boolean, authMethod: string }} p
     */
    signAccess: (p) =>
      sign(
        {
          sub: p.userId,
          org: p.orgId,
          fac: p.facilityId,
          sid: p.sessionId,
          dev: p.deviceId ?? null,
          pwc: Boolean(p.mustChangePassword),
          amr: p.authMethod,
        },
        'hms-api',
        accessTtl,
      ),
    verifyAccess: (t) => verify(t, 'hms-api'),

    signMfaTicket: (p) =>
      sign({ sub: p.userId, fac: p.facilityId, dev: p.deviceId ?? null }, 'hms-mfa', 300),
    verifyMfaTicket: (t) => verify(t, 'hms-mfa'),

    signOfflineGrant: (p) =>
      sign(
        { sub: p.userId, org: p.orgId, fac: p.facilityId, name: p.fullName },
        'hms-offline',
        offlineTtl,
      ),
    verifyOfflineGrant: (t) => verify(t, 'hms-offline'),
  };
}
