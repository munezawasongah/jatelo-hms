/**
 * Audit trail and access log.
 *
 *  recordAudit   append a hash-chained entry for a change or security event. Call it with the
 *                same transaction as the change, so the change and its audit entry are saved
 *                together or not at all.
 *  recordAccess  append an access-log entry for a view, print, export, download or search.
 *                If the user is working under break-the-glass for that patient, the entry is
 *                linked to the grant automatically so the reviewer sees exactly what was opened.
 *  verifyChain   recompute a chain and report the first point where it was tampered with.
 *
 * Secrets (passwords, PINs, tokens, 2FA secrets, recovery codes) are never written: they are
 * replaced with "[redacted]" wherever they appear in before/after/metadata.
 */
import { AuditQuery, AccessQuery } from '@jatelo-hms/shared/schemas/audit';
import { validate, NotFoundError } from '../../core/errors.js';
import { newRow, fromRow, toIso } from '../../core/records.js';
import { dialectOf } from '../../db/index.js';
import { GENESIS_HASH, canonicalJson, chainIdFor, entryHash } from './chain.js';
import { activeBreakGlassGrant } from '../break-glass/service.js';

export const REDACTED = '[redacted]';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** True for a syntactically valid UUID (route parameters are checked before querying). */
export const isUuid = (v) => UUID_RE.test(String(v ?? ''));

const SECRET_KEYS = new Set(
  [
    'password',
    'passwordHash',
    'currentPassword',
    'newPassword',
    'temporaryPassword',
    'pin',
    'pinHash',
    'secret',
    'mfaSecretEnc',
    'mfaPendingSecretEnc',
    'otpauthUrl',
    'code',
    'recoveryCode',
    'recoveryCodes',
    'codeHash',
    'token',
    'tokenHash',
    'accessToken',
    'refreshToken',
    'offlineGrant',
    'mfaToken',
  ].map((k) => k.toLowerCase().replace(/_/g, '')),
);

/** Copy of `value` with every secret field replaced by "[redacted]" (any depth). */
export function redact(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redact);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    out[k] = SECRET_KEYS.has(k.toLowerCase().replace(/_/g, '')) ? REDACTED : redact(v);
  }
  return out;
}

/** Bookkeeping fields that change on every write and say nothing about what changed. */
const NOISE = new Set(['updatedAt', 'updatedBy', 'version', 'hlc', 'originDeviceId', 'createdAt']);

/**
 * Only the fields that changed between two API objects.
 * @returns {{ before: Record<string, unknown>, after: Record<string, unknown> }}
 */
export function diff(before, after) {
  const b = redact(before ?? {});
  const a = redact(after ?? {});
  const out = { before: {}, after: {} };
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (NOISE.has(k)) continue;
    if (canonicalJson(b[k]) !== canonicalJson(a[k])) {
      out.before[k] = b[k] ?? null;
      out.after[k] = a[k] ?? null;
    }
  }
  return out;
}

const cut = (v, n) => String(v ?? '').slice(0, n);
const json = (v) => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) return null;
  return canonicalJson(redact(v));
};
const parse = (v) => (v === null || v === undefined || v === '' ? null : JSON.parse(v));

// A facility never moves to another organisation, so this lookup can be cached for good.
const facilityOrg = new Map();
async function orgOfFacility(db, facilityId) {
  if (!facilityId) return null;
  if (!facilityOrg.has(facilityId)) {
    const f = await db('facilities').where({ id: facilityId }).first('organization_id');
    if (!f) return null;
    facilityOrg.set(facilityId, f.organization_id);
  }
  return facilityOrg.get(facilityId);
}

/** Lock this node's head of a chain (creating it if needed) for the current transaction. */
async function lockHead(ctx, chainId) {
  const read = () => {
    const q = ctx.db('audit_chain_heads').where({ chain_id: chainId });
    return dialectOf(ctx.db) === 'postgres' ? q.forUpdate().first() : q.first();
  };
  let head = await read();
  if (head) return head;
  // First entry on this node, or the heads table was lost: continue after the last entry.
  const last = await ctx
    .db('audit_log')
    .where({ chain_id: chainId })
    .orderBy('seq', 'desc')
    .first('seq', 'hash');
  await ctx
    .db('audit_chain_heads')
    .insert(
      newRow(
        ctx,
        null,
        {
          chain_id: chainId,
          last_seq: last ? Number(last.seq) : 0,
          last_hash: last?.hash ?? GENESIS_HASH,
        },
        { local: true },
      ),
    )
    .onConflict('chain_id')
    .ignore();
  head = await read();
  return head;
}

/**
 * Append an audit entry.
 * @param {import('../../core/records.js').WriteContext & { meta?: any }} ctx
 * @param {{
 *   action: string, entityType?: string, entityId?: string|null, patientId?: string|null,
 *   facilityId?: string|null, orgId?: string|null, outcome?: 'success'|'failure'|'denied',
 *   reason?: string, before?: unknown, after?: unknown, metadata?: unknown,
 *   actorUserId?: string|null, actorUsername?: string, sessionId?: string|null,
 *   ip?: string, userAgent?: string, breakGlassId?: string|null,
 * }} ev
 */
export async function recordAudit(ctx, ev) {
  if (!ctx.db.isTransaction) {
    return ctx.db.transaction((trx) => recordAudit({ ...ctx, db: trx }, ev));
  }
  const meta = ctx.meta ?? {};
  const facilityId = ev.facilityId !== undefined ? ev.facilityId : (meta.facilityId ?? null);
  const orgId =
    ev.orgId !== undefined && ev.orgId !== null
      ? ev.orgId
      : (meta.orgId ?? (await orgOfFacility(ctx.db, facilityId)));
  const actorUserId = ev.actorUserId !== undefined ? ev.actorUserId : (ctx.userId ?? null);
  let actorUsername = ev.actorUsername;
  if (actorUsername === undefined && actorUserId) {
    const u = await ctx.db('users').where({ id: actorUserId }).first('username');
    actorUsername = u?.username ?? '';
  }

  const chainId = chainIdFor(orgId, ctx.clock.nodeId);
  const head = await lockHead(ctx, chainId);
  const seq = Number(head.last_seq) + 1;

  const row = newRow({ ...ctx, userId: actorUserId }, null, {
    organization_id: orgId,
    facility_id: facilityId,
    chain_id: chainId,
    seq,
    prev_hash: head.last_hash,
    actor_user_id: actorUserId,
    actor_username: cut(actorUsername, 40),
    session_id: ev.sessionId !== undefined ? ev.sessionId : (meta.sessionId ?? null),
    action: cut(ev.action, 60),
    entity_type: cut(ev.entityType, 40),
    entity_id: cut(ev.entityId, 64),
    patient_id: ev.patientId ?? null,
    outcome: ev.outcome ?? 'success',
    reason: cut(ev.reason, 1000),
    ip: cut(ev.ip ?? meta.ip, 64),
    user_agent: cut(ev.userAgent ?? meta.userAgent, 300),
    before_json: json(ev.before),
    after_json: json(ev.after),
    metadata_json: json(ev.metadata),
    break_glass_id: ev.breakGlassId ?? null,
  });
  row.occurred_at = row.created_at;
  row.hash = entryHash(row);

  await ctx.db('audit_log').insert(row);
  await ctx
    .db('audit_chain_heads')
    .where({ id: head.id })
    .update({
      last_seq: seq,
      last_hash: row.hash,
      updated_at: row.created_at,
      version: Number(head.version) + 1,
    });
  return publicAudit(row);
}

/**
 * Append an access-log entry (view / print / export / download / search).
 * @param {any} ctx request write context (needs userId and meta.facilityId)
 */
export async function recordAccess(ctx, ev) {
  const meta = ctx.meta ?? {};
  const facilityId = ev.facilityId ?? meta.facilityId;
  const userId = ev.userId ?? ctx.userId;
  if (!facilityId || !userId) throw new Error('recordAccess needs a signed-in user and facility');
  const orgId = ev.orgId ?? meta.orgId ?? (await orgOfFacility(ctx.db, facilityId));
  let breakGlassId = ev.breakGlassId ?? null;
  if (ev.breakGlassId === undefined && ev.patientId) {
    breakGlassId =
      (await activeBreakGlassGrant(ctx, { userId, patientId: ev.patientId, facilityId }))?.id ??
      null;
  }
  const row = newRow(ctx, facilityId, {
    organization_id: orgId,
    user_id: userId,
    session_id: ev.sessionId ?? meta.sessionId ?? null,
    action: ev.action,
    entity_type: cut(ev.entityType, 40),
    entity_id: cut(ev.entityId, 64),
    patient_id: ev.patientId ?? null,
    document_number: cut(ev.documentNumber, 40),
    record_count: ev.recordCount ?? null,
    format: cut(ev.format, 12),
    purpose: cut(ev.purpose, 300),
    break_glass_id: breakGlassId,
    ip: cut(ev.ip ?? meta.ip, 64),
    user_agent: cut(ev.userAgent ?? meta.userAgent, 300),
    metadata_json: json(ev.metadata),
  });
  row.occurred_at = row.created_at;
  await ctx.db('access_log').insert(row);
  return publicAccess(row);
}

// ------------------------------------------------------------------ reading

/** audit_log row → API object. */
export function publicAudit(row) {
  if (!row) return null;
  return {
    id: row.id,
    chainId: row.chain_id,
    seq: Number(row.seq),
    occurredAt: toIso(row.occurred_at),
    organizationId: row.organization_id ?? null,
    facilityId: row.facility_id ?? null,
    facilityCode: row.facility_code ?? undefined,
    actorUserId: row.actor_user_id ?? null,
    actorUsername: row.actor_username ?? '',
    actorName: row.actor_name ?? undefined,
    sessionId: row.session_id ?? null,
    deviceId: row.origin_device_id ?? null,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    patientId: row.patient_id ?? null,
    outcome: row.outcome,
    reason: row.reason,
    ip: row.ip,
    userAgent: row.user_agent,
    before: parse(row.before_json),
    after: parse(row.after_json),
    metadata: parse(row.metadata_json),
    breakGlassId: row.break_glass_id ?? null,
    prevHash: row.prev_hash,
    hash: row.hash,
  };
}

/** access_log row → API object. */
export function publicAccess(row) {
  if (!row) return null;
  const r = fromRow(row, { timestamps: ['occurred_at'] });
  return {
    id: r.id,
    occurredAt: r.occurredAt,
    organizationId: r.organizationId,
    facilityId: r.facilityId,
    facilityCode: r.facilityCode,
    userId: r.userId,
    username: r.username,
    userName: r.userName,
    sessionId: r.sessionId,
    deviceId: r.originDeviceId ?? null,
    action: r.action,
    entityType: r.entityType,
    entityId: r.entityId,
    patientId: r.patientId,
    documentNumber: r.documentNumber,
    recordCount:
      r.recordCount === null || r.recordCount === undefined ? null : Number(r.recordCount),
    format: r.format,
    purpose: r.purpose,
    breakGlassId: r.breakGlassId,
    ip: r.ip,
    userAgent: r.userAgent,
    metadata: parse(r.metadataJson),
  };
}

/** Limit a query to the facilities the caller may see (organisation-level rows need `all`). */
function applyScope(q, column, scope) {
  if (scope.all) return q;
  return q.whereIn(column, scope.facilityIds.length ? scope.facilityIds : ['__none__']);
}

/**
 * Search the audit trail of an organisation, newest first.
 * @param {{ all: boolean, facilityIds: string[] }} scope from permissionScope()
 */
export async function listAudit(ctx, orgId, scope, input) {
  const f = validate(AuditQuery, input);
  const q = ctx
    .db('audit_log as a')
    .leftJoin('users as u', 'u.id', 'a.actor_user_id')
    .leftJoin('facilities as fa', 'fa.id', 'a.facility_id')
    .where('a.organization_id', orgId);
  applyScope(q, 'a.facility_id', scope);
  if (f.from) q.andWhere('a.occurred_at', '>=', new Date(f.from).toISOString());
  if (f.to) q.andWhere('a.occurred_at', '<', new Date(f.to).toISOString());
  if (f.actorUserId) q.andWhere('a.actor_user_id', f.actorUserId);
  if (f.action) {
    if (f.action.endsWith('.')) q.andWhere('a.action', 'like', `${f.action}%`);
    else q.andWhere('a.action', f.action);
  }
  if (f.entityType) q.andWhere('a.entity_type', f.entityType);
  if (f.entityId) q.andWhere('a.entity_id', f.entityId);
  if (f.patientId) q.andWhere('a.patient_id', f.patientId);
  if (f.facilityId) q.andWhere('a.facility_id', f.facilityId);
  if (f.outcome) q.andWhere('a.outcome', f.outcome);
  if (f.breakGlassId) q.andWhere('a.break_glass_id', f.breakGlassId);
  const [{ n }] = await q.clone().count('* as n');
  const rows = await q
    .select('a.*', 'u.full_name as actor_name', 'fa.code as facility_code')
    .orderBy([
      { column: 'a.occurred_at', order: 'desc' },
      { column: 'a.id', order: 'desc' },
    ])
    .limit(f.limit)
    .offset(f.offset);
  return { total: Number(n), limit: f.limit, offset: f.offset, entries: rows.map(publicAudit) };
}

/** One audit entry with an integrity check of its own hash and its link to the entry before. */
export async function getAuditEntry(ctx, orgId, scope, id) {
  if (!isUuid(id)) throw new NotFoundError('Audit entry');
  const q = ctx
    .db('audit_log as a')
    .leftJoin('users as u', 'u.id', 'a.actor_user_id')
    .leftJoin('facilities as fa', 'fa.id', 'a.facility_id')
    .where({ 'a.id': id, 'a.organization_id': orgId });
  applyScope(q, 'a.facility_id', scope);
  const row = await q.first('a.*', 'u.full_name as actor_name', 'fa.code as facility_code');
  if (!row) throw new NotFoundError('Audit entry');
  const seq = Number(row.seq);
  const prev =
    seq > 1
      ? await ctx
          .db('audit_log')
          .where({ chain_id: row.chain_id, seq: seq - 1 })
          .first('hash')
      : { hash: GENESIS_HASH };
  return {
    ...publicAudit(row),
    integrity: {
      hashValid: entryHash(row) === row.hash,
      linkValid: prev ? prev.hash === row.prev_hash : null,
    },
  };
}

/** Search the access log of an organisation, newest first. */
export async function listAccess(ctx, orgId, scope, input) {
  const f = validate(AccessQuery, input);
  const q = ctx
    .db('access_log as l')
    .leftJoin('users as u', 'u.id', 'l.user_id')
    .leftJoin('facilities as fa', 'fa.id', 'l.facility_id')
    .where('l.organization_id', orgId);
  applyScope(q, 'l.facility_id', scope);
  if (f.from) q.andWhere('l.occurred_at', '>=', new Date(f.from).toISOString());
  if (f.to) q.andWhere('l.occurred_at', '<', new Date(f.to).toISOString());
  if (f.userId) q.andWhere('l.user_id', f.userId);
  if (f.action) q.andWhere('l.action', f.action);
  if (f.entityType) q.andWhere('l.entity_type', f.entityType);
  if (f.entityId) q.andWhere('l.entity_id', f.entityId);
  if (f.patientId) q.andWhere('l.patient_id', f.patientId);
  if (f.facilityId) q.andWhere('l.facility_id', f.facilityId);
  if (f.breakGlassId) q.andWhere('l.break_glass_id', f.breakGlassId);
  const [{ n }] = await q.clone().count('* as n');
  const rows = await q
    .select('l.*', 'u.username', 'u.full_name as user_name', 'fa.code as facility_code')
    .orderBy([
      { column: 'l.occurred_at', order: 'desc' },
      { column: 'l.id', order: 'desc' },
    ])
    .limit(f.limit)
    .offset(f.offset);
  return { total: Number(n), limit: f.limit, offset: f.offset, entries: rows.map(publicAccess) };
}

// ------------------------------------------------------------------ verification

const BATCH = 1000;
const MAX_PROBLEMS = 20;

/**
 * Recompute one chain from its first entry.
 * Detects: edited entries (hash mismatch), deleted or inserted entries (sequence gap or broken
 * link), reordering, and entries removed from the end (this node's head is ahead of the log).
 * @param {{ db: import('knex').Knex }} ctx
 * @param {string} chainId
 */
export async function verifyChain(ctx, chainId) {
  const problems = [];
  const note = (p) => {
    if (problems.length < MAX_PROBLEMS) problems.push(p);
  };
  let expectedSeq = 1;
  let prevHash = GENESIS_HASH;
  let entries = 0;
  let lastSeq = 0;
  for (;;) {
    const rows = await ctx
      .db('audit_log')
      .where('chain_id', chainId)
      .andWhere('seq', '>', lastSeq)
      .orderBy('seq')
      .limit(BATCH);
    if (!rows.length) break;
    for (const row of rows) {
      const seq = Number(row.seq);
      if (seq !== expectedSeq) {
        note({
          seq: expectedSeq,
          id: null,
          problem: 'missing',
          message: `Entries ${expectedSeq}–${seq - 1} are missing`,
        });
      } else if (row.prev_hash !== prevHash) {
        note({
          seq,
          id: row.id,
          problem: 'broken_link',
          message: 'Does not link to the entry before it',
        });
      }
      if (entryHash(row) !== row.hash) {
        note({
          seq,
          id: row.id,
          problem: 'altered',
          message: 'Content does not match its hash (entry was changed)',
        });
      }
      prevHash = row.hash;
      expectedSeq = seq + 1;
      lastSeq = seq;
      entries += 1;
    }
  }
  const head = await ctx.db('audit_chain_heads').where({ chain_id: chainId }).first();
  if (head && Number(head.last_seq) > lastSeq) {
    note({
      seq: lastSeq + 1,
      id: null,
      problem: 'truncated',
      message: `Entries ${lastSeq + 1}–${Number(head.last_seq)} were removed from the end`,
    });
  } else if (head && Number(head.last_seq) === lastSeq && head.last_hash !== prevHash) {
    note({
      seq: lastSeq,
      id: null,
      problem: 'head_mismatch',
      message: 'The last entry differs from the one this node wrote',
    });
  }
  return {
    chainId,
    entries,
    lastSeq,
    lastHash: entries ? prevHash : null,
    intact: problems.length === 0,
    problems,
  };
}

/** Verify every chain of an organisation (or every chain in the database if orgId is null). */
export async function verifyChains(ctx, orgId = null) {
  const q = ctx.db('audit_log').distinct('chain_id');
  if (orgId) q.where('organization_id', orgId);
  const ids = (await q).map((r) => r.chain_id).sort();
  const chains = [];
  for (const id of ids) chains.push(await verifyChain(ctx, id));
  return {
    verifiedAt: ctx.now().toISOString(),
    intact: chains.every((c) => c.intact),
    entries: chains.reduce((s, c) => s + c.entries, 0),
    chains,
  };
}
