/**
 * Audit trail, access log and break-the-glass: shared constants and validation, used by the
 * server API and (later) by the client screens.
 */
import { z } from 'zod';

/** Result of an audited action. */
export const AUDIT_OUTCOMES = Object.freeze(['success', 'failure', 'denied']);

/** What a user did with a record they did not change. */
export const ACCESS_ACTIONS = Object.freeze(['view', 'print', 'export', 'download', 'search']);

/** Why emergency access was needed. The free-text reason is always required as well. */
export const BREAK_GLASS_REASONS = Object.freeze([
  { code: 'emergency_treatment', label: 'Emergency treatment' },
  { code: 'unconscious_patient', label: 'Patient unconscious or unable to consent' },
  { code: 'life_threatening', label: 'Life-threatening condition' },
  { code: 'urgent_continuity', label: 'Urgent continuity of care (covering clinician)' },
  { code: 'other', label: 'Other (explain in the reason)' },
]);
const REASON_CODES = BREAK_GLASS_REASONS.map((r) => r.code);

export const BREAK_GLASS_DEFAULT_MINUTES = 60;
export const BREAK_GLASS_MIN_MINUTES = 15;
export const BREAK_GLASS_MAX_MINUTES = 240;

export const BREAK_GLASS_REVIEW_OUTCOMES = Object.freeze(['justified', 'unjustified']);

/** Status of a grant, derived from its timestamps and review. */
export const BREAK_GLASS_STATUSES = Object.freeze(['active', 'expired', 'ended', 'revoked']);

const isoDate = z.iso.datetime({ offset: true });
const limit = z.coerce.number().int().min(1).max(500).optional().default(50);
const offset = z.coerce.number().int().min(0).optional().default(0);
const shortText = (max) => z.string().trim().min(1).max(max);

export const BreakGlassStart = z.object({
  patientId: z.uuid(),
  reasonCode: z.enum(REASON_CODES),
  reason: z.string().trim().min(20, 'Explain the emergency in at least 20 characters').max(1000),
  password: z.string().min(1, 'Confirm your password').max(256),
  durationMinutes: z.coerce
    .number()
    .int()
    .min(BREAK_GLASS_MIN_MINUTES)
    .max(BREAK_GLASS_MAX_MINUTES)
    .optional()
    .default(BREAK_GLASS_DEFAULT_MINUTES),
});

export const BreakGlassReview = z.object({
  version: z.coerce.number().int().min(1),
  outcome: z.enum(BREAK_GLASS_REVIEW_OUTCOMES),
  notes: z
    .string()
    .trim()
    .min(10, 'Record your review findings in at least 10 characters')
    .max(2000),
});

export const BreakGlassQuery = z.object({
  status: z.enum(['pending', 'justified', 'unjustified', 'all']).optional().default('pending'),
  userId: z.uuid().optional(),
  patientId: z.uuid().optional(),
  facilityId: z.uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit,
  offset,
});

/** A view, print or export the client reports (e.g. a document printed in the browser). */
export const AccessLogCreate = z.object({
  action: z.enum(ACCESS_ACTIONS),
  entityType: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,39}$/, 'snake_case, 2-40 characters'),
  entityId: shortText(64).optional(),
  patientId: z.uuid().optional(),
  documentNumber: shortText(40).optional(),
  recordCount: z.coerce.number().int().min(0).max(10_000_000).optional(),
  format: z.enum(['screen', 'pdf', 'paper', 'csv', 'xlsx', 'json', 'image', 'other']).optional(),
  purpose: z.string().trim().max(300).optional(),
});

export const AuditQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  actorUserId: z.uuid().optional(),
  /** Exact action, or a prefix ending in "." (e.g. "auth." for every sign-in event). */
  action: z
    .string()
    .trim()
    .regex(/^[a-z_.]{2,60}$/)
    .optional(),
  entityType: z.string().trim().max(40).optional(),
  entityId: z.string().trim().max(64).optional(),
  patientId: z.uuid().optional(),
  facilityId: z.uuid().optional(),
  outcome: z.enum(AUDIT_OUTCOMES).optional(),
  breakGlassId: z.uuid().optional(),
  limit,
  offset,
});

export const AccessQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  userId: z.uuid().optional(),
  action: z.enum(ACCESS_ACTIONS).optional(),
  entityType: z.string().trim().max(40).optional(),
  entityId: z.string().trim().max(64).optional(),
  patientId: z.uuid().optional(),
  facilityId: z.uuid().optional(),
  breakGlassId: z.uuid().optional(),
  limit,
  offset,
});
