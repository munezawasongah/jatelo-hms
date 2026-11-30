/**
 * Break-the-glass: emergency access to a patient record outside the clinician's normal access.
 *
 *  - Needs the clinical.break_glass permission, a reason category, a written reason
 *    (at least 20 characters) and the user's password again (wrong passwords count towards
 *    the account lockout like any other sign-in failure).
 *  - Time-limited (15–240 minutes, default 60); the user can end it early.
 *  - Everything opened while it is active is linked to the grant in the access log.
 *  - Every grant must be reviewed by someone else holding admin.break_glass_review. A grant
 *    found unjustified while still active is revoked immediately.
 *  - Starting, ending, refusing and reviewing are all written to the hash-chained audit trail.
 */
import {
  BreakGlassStart,
  BreakGlassReview,
  BreakGlassQuery,
} from '@jatelo-hms/shared/schemas/audit';
import { AppError, NotFoundError, BusinessRuleError, validate } from '../../core/errors.js';
import { newRow, updateVersioned, fromRow, toIso, withTrx } from '../../core/records.js';
import { recordAudit, listAccess, listAudit, isUuid } from '../audit/service.js';

const ENTITY = 'break_glass_grant';

class BreakGlassError extends AppError {
  constructor(status, code, message, details) {
    super(status, code, message, details);
    this.name = 'BreakGlassError';
  }
}

/** active | expired | ended | revoked, as of `now`. */
export function grantStatus(row, now) {
  if (row.end_reason === 'revoked_on_review') return 'revoked';
  if (row.ended_at) return 'ended';
  return new Date(row.expires_at) <= now ? 'expired' : 'active';
}

function publicGrant(row, now) {
  if (!row) return null;
  const g = fromRow(row, {
    timestamps: ['started_at', 'expires_at', 'ended_at', 'reviewed_at'],
  });
  delete g.hlc;
  g.status = grantStatus(row, now);
  g.remainingSeconds =
    g.status === 'active'
      ? Math.max(0, Math.round((new Date(row.expires_at).getTime() - now.getTime()) / 1000))
      : 0;
  return g;
}

const grantQuery = (ctx) =>
  ctx
    .db('break_glass_grants as g')
    .join('users as u', 'u.id', 'g.user_id')
    .join('facilities as f', 'f.id', 'g.facility_id')
    .leftJoin('users as r', 'r.id', 'g.reviewed_by')
    .select(
      'g.*',
      'u.username',
      'u.full_name as user_name',
      'f.code as facility_code',
      'r.full_name as reviewer_name',
    );

async function grantRow(ctx, orgId, id) {
  if (!isUuid(id)) throw new NotFoundError('Emergency access');
  const row = await grantQuery(ctx)
    .where({ 'g.id': id, 'g.organization_id': orgId, 'g.is_deleted': false })
    .first();
  if (!row) throw new NotFoundError('Emergency access');
  return row;
}

/**
 * The grant that currently lets this user open this patient's record, if any.
 * Clinical modules call this when a user has no normal access to a patient.
 * @param {{ db: import('knex').Knex, now: () => Date }} ctx
 * @param {{ userId: string, patientId: string, facilityId?: string }} p
 */
export async function activeBreakGlassGrant(ctx, { userId, patientId, facilityId }) {
  const now = ctx.now().toISOString();
  const q = ctx
    .db('break_glass_grants')
    .where({ user_id: userId, patient_id: patientId, is_deleted: false })
    .whereNull('ended_at')
    .andWhere('expires_at', '>', now);
  if (facilityId) q.andWhere('facility_id', facilityId);
  const row = await q.orderBy('expires_at', 'desc').first();
  return row ? publicGrant(row, ctx.now()) : null;
}

/**
 * Start emergency access.
 * @param {any} ctx request context (with meta)
 * @param {{ userId: string, orgId: string, facilityId: string, sessionId: string }} auth
 * @param {unknown} input
 * @param {{ confirmPassword: (ctx: any, userId: string, password: string, meta: any) => Promise<boolean> }} deps
 */
export async function startBreakGlass(ctx, auth, input, { confirmPassword }) {
  const data = validate(BreakGlassStart, input);
  const meta = ctx.meta ?? {};
  const ok = await confirmPassword(ctx, auth.userId, data.password, meta);
  if (!ok) {
    await recordAudit(ctx, {
      action: 'break_glass.denied',
      entityType: ENTITY,
      patientId: data.patientId,
      outcome: 'failure',
      reason: data.reason,
      metadata: { reasonCode: data.reasonCode, cause: 'password_not_confirmed' },
    });
    throw new BreakGlassError(401, 'INVALID_CREDENTIALS', 'Your password is not correct');
  }

  const existing = await activeBreakGlassGrant(ctx, {
    userId: auth.userId,
    patientId: data.patientId,
    facilityId: auth.facilityId,
  });
  if (existing) {
    throw new BreakGlassError(
      409,
      'BREAK_GLASS_ACTIVE',
      'You already have emergency access to this patient',
      { id: existing.id, expiresAt: existing.expiresAt },
    );
  }

  const now = ctx.now();
  const expires = new Date(now.getTime() + data.durationMinutes * 60_000).toISOString();
  const row = newRow(ctx, auth.facilityId, {
    organization_id: auth.orgId,
    user_id: auth.userId,
    patient_id: data.patientId,
    reason_code: data.reasonCode,
    reason: data.reason,
    started_at: now.toISOString(),
    expires_at: expires,
    session_id: auth.sessionId ?? null,
    review_status: 'pending',
  });
  await ctx.db.transaction(async (trx) => {
    const t = withTrx(ctx, trx);
    await trx('break_glass_grants').insert(row);
    await recordAudit(t, {
      action: 'break_glass.started',
      entityType: ENTITY,
      entityId: row.id,
      patientId: data.patientId,
      reason: data.reason,
      breakGlassId: row.id,
      metadata: {
        reasonCode: data.reasonCode,
        durationMinutes: data.durationMinutes,
        expiresAt: expires,
      },
    });
  });
  return publicGrant(await grantRow(ctx, auth.orgId, row.id), ctx.now());
}

/** The user ends their own emergency access early. */
export async function endBreakGlass(ctx, auth, id, version) {
  const row = await grantRow(ctx, auth.orgId, id);
  if (row.user_id !== auth.userId) {
    throw new BreakGlassError(403, 'FORBIDDEN', 'Only the person who started it can end it');
  }
  if (grantStatus(row, ctx.now()) !== 'active') {
    throw new BusinessRuleError(
      'BREAK_GLASS_NOT_ACTIVE',
      'This emergency access has already ended',
    );
  }
  await ctx.db.transaction(async (trx) => {
    const t = withTrx(ctx, trx);
    await updateVersioned(
      t,
      'break_glass_grants',
      id,
      version,
      { ended_at: ctx.now().toISOString(), end_reason: 'ended_by_user' },
      'Emergency access',
    );
    await recordAudit(t, {
      action: 'break_glass.ended',
      entityType: ENTITY,
      entityId: id,
      patientId: row.patient_id,
      breakGlassId: id,
      metadata: { endReason: 'ended_by_user' },
    });
  });
  return publicGrant(await grantRow(ctx, auth.orgId, id), ctx.now());
}

/** The user's own grants that are still active. */
export async function myActiveGrants(ctx, auth) {
  const rows = await grantQuery(ctx)
    .where({ 'g.user_id': auth.userId, 'g.organization_id': auth.orgId, 'g.is_deleted': false })
    .whereNull('g.ended_at')
    .andWhere('g.expires_at', '>', ctx.now().toISOString())
    .orderBy('g.expires_at');
  return rows.map((r) => publicGrant(r, ctx.now()));
}

/**
 * Grants for review, newest first.
 * @param {{ all: boolean, facilityIds: string[] }} scope facilities the reviewer covers
 */
export async function listGrants(ctx, orgId, scope, input) {
  const f = validate(BreakGlassQuery, input);
  const base = () => {
    const q = ctx
      .db('break_glass_grants as g')
      .where({ 'g.organization_id': orgId, 'g.is_deleted': false });
    if (!scope.all) {
      q.whereIn('g.facility_id', scope.facilityIds.length ? scope.facilityIds : ['__none__']);
    }
    return q;
  };
  const q = base();
  if (f.status !== 'all') q.andWhere('g.review_status', f.status);
  if (f.userId) q.andWhere('g.user_id', f.userId);
  if (f.patientId) q.andWhere('g.patient_id', f.patientId);
  if (f.facilityId) q.andWhere('g.facility_id', f.facilityId);
  if (f.from) q.andWhere('g.started_at', '>=', new Date(f.from).toISOString());
  if (f.to) q.andWhere('g.started_at', '<', new Date(f.to).toISOString());
  const [{ n }] = await q.clone().count('* as n');
  const [{ p }] = await base().andWhere('g.review_status', 'pending').count('* as p');
  const ids = await q
    .clone()
    .orderBy([
      { column: 'g.started_at', order: 'desc' },
      { column: 'g.id', order: 'desc' },
    ])
    .limit(f.limit)
    .offset(f.offset)
    .pluck('g.id');
  const rows = ids.length ? await grantQuery(ctx).whereIn('g.id', ids) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    total: Number(n),
    pending: Number(p),
    limit: f.limit,
    offset: f.offset,
    grants: ids.map((id) => publicGrant(byId.get(id), ctx.now())),
  };
}

/**
 * One grant, with everything opened under it and its audit history.
 * Visible to the person who started it and to reviewers covering its facility.
 */
export async function getGrant(ctx, orgId, { userId, reviewScope }, id) {
  const row = await grantRow(ctx, orgId, id);
  const isOwner = row.user_id === userId;
  const isReviewer =
    reviewScope && (reviewScope.all || reviewScope.facilityIds.includes(row.facility_id));
  if (!isOwner && !isReviewer) throw new NotFoundError('Emergency access');
  const all = { all: true, facilityIds: [] };
  const [access, audit] = await Promise.all([
    listAccess(ctx, orgId, all, { breakGlassId: id, limit: 500 }),
    listAudit(ctx, orgId, all, { breakGlassId: id, limit: 500 }),
  ]);
  return {
    ...publicGrant(row, ctx.now()),
    accessLog: access.entries,
    auditTrail: audit.entries,
  };
}

/** Record the review of a grant. Nobody may review their own emergency access. */
export async function reviewGrant(ctx, orgId, reviewer, id, input) {
  const data = validate(BreakGlassReview, input);
  const row = await grantRow(ctx, orgId, id);
  const { scope } = reviewer;
  if (!scope.all && !scope.facilityIds.includes(row.facility_id)) {
    throw new NotFoundError('Emergency access');
  }
  if (row.user_id === reviewer.userId) {
    throw new BreakGlassError(
      403,
      'SELF_REVIEW',
      'You cannot review your own emergency access. Another reviewer must do it.',
    );
  }
  if (row.review_status !== 'pending') {
    throw new BreakGlassError(
      409,
      'ALREADY_REVIEWED',
      'This emergency access was already reviewed',
      {
        reviewStatus: row.review_status,
        reviewedAt: toIso(row.reviewed_at),
      },
    );
  }
  const now = ctx.now().toISOString();
  const revoke = data.outcome === 'unjustified' && grantStatus(row, ctx.now()) === 'active';
  const changes = {
    review_status: data.outcome,
    reviewed_by: reviewer.userId,
    reviewed_at: now,
    review_notes: data.notes,
    ...(revoke ? { ended_at: now, end_reason: 'revoked_on_review' } : {}),
  };
  await ctx.db.transaction(async (trx) => {
    const t = withTrx(ctx, trx);
    await updateVersioned(t, 'break_glass_grants', id, data.version, changes, 'Emergency access');
    await recordAudit(t, {
      action: 'break_glass.reviewed',
      entityType: ENTITY,
      entityId: id,
      patientId: row.patient_id,
      breakGlassId: id,
      reason: data.notes,
      before: { reviewStatus: 'pending' },
      after: { reviewStatus: data.outcome, ...(revoke ? { endReason: 'revoked_on_review' } : {}) },
      metadata: { grantUserId: row.user_id, revoked: revoke },
    });
  });
  return publicGrant(await grantRow(ctx, orgId, id), ctx.now());
}
