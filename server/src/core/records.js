/**
 * Record helpers shared by every module: stamping the standard sync columns on insert and
 * update, optimistic-concurrency updates, and turning database rows into API objects.
 */
import { uuidv7 } from '@jatelo-hms/shared/ids';
import { NotFoundError, VersionConflictError } from './errors.js';

/**
 * Who/what/when of a write. Every service function receives one.
 * @typedef {{
 *   db: import('knex').Knex,
 *   clock: import('@jatelo-hms/shared').HybridLogicalClock,
 *   userId: string | null,
 *   deviceId: string | null,
 *   now: () => Date,
 * }} WriteContext
 */

/**
 * @param {{ db: import('knex').Knex, clock: any, userId?: string|null, deviceId?: string|null, now?: () => Date }} p
 * @returns {WriteContext}
 */
export function createWriteContext({
  db,
  clock,
  userId = null,
  deviceId = null,
  now = () => new Date(),
}) {
  return { db, clock, userId, deviceId, now };
}

/** Same context, but running inside a transaction. */
export function withTrx(ctx, trx) {
  return { ...ctx, db: trx };
}

/**
 * Columns for a brand-new synced row.
 * @param {WriteContext} ctx
 * @param {string|null} facilityId null for global tables (organizations, facilities)
 * @param {Record<string, unknown>} data snake_case columns
 * @param {{ local?: boolean }} [opts] local: node-only table (no hlc / origin_device_id)
 */
export function newRow(ctx, facilityId, data, { local = false } = {}) {
  const ts = ctx.now().toISOString();
  const row = {
    id: uuidv7(),
    created_at: ts,
    updated_at: ts,
    updated_by: ctx.userId,
    version: 1,
    is_deleted: false,
    deleted_at: null,
    ...(local ? {} : { hlc: ctx.clock.tick(), origin_device_id: ctx.deviceId }),
    ...data,
  };
  if (facilityId !== null) row.facility_id = facilityId;
  return row;
}

/**
 * Update a row only if nobody changed it since `expectedVersion` was read.
 * @param {WriteContext} ctx
 * @param {string} table
 * @param {string} id
 * @param {number} expectedVersion
 * @param {Record<string, unknown>} changes snake_case columns
 * @param {string} label human name for errors, e.g. "Department"
 */
export async function updateVersioned(ctx, table, id, expectedVersion, changes, label) {
  const count = await ctx
    .db(table)
    .where({ id, version: expectedVersion, is_deleted: false })
    .update({
      ...changes,
      version: expectedVersion + 1,
      updated_at: ctx.now().toISOString(),
      updated_by: ctx.userId,
      hlc: ctx.clock.tick(),
    });
  if (count === 0) {
    const current = await ctx.db(table).where({ id }).first('version', 'is_deleted');
    if (!current || isTrue(current.is_deleted)) throw new NotFoundError(label);
    throw new VersionConflictError(label, expectedVersion, Number(current.version));
  }
  return ctx.db(table).where({ id }).first();
}

const isTrue = (v) => v === true || v === 1 || v === '1';

/** Convert a Date / epoch ms / string from either database into an ISO-8601 string. */
export function toIso(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'number') return new Date(v).toISOString();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
}

const snakeToCamel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
export const camelToSnake = (s) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

const TIMESTAMP_COLS = new Set(['created_at', 'updated_at', 'deleted_at']);

/**
 * Database row → API object (camelCase, real booleans, ISO timestamps, numeric version).
 * @param {Record<string, unknown> | undefined} row
 * @param {{ booleans?: string[], timestamps?: string[] }} [opts] extra columns to coerce
 */
export function fromRow(row, { booleans = [], timestamps = [] } = {}) {
  if (!row) return null;
  const bools = new Set(['is_deleted', 'is_active', ...booleans]);
  const times = new Set([...TIMESTAMP_COLS, ...timestamps]);
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    let val = v;
    if (bools.has(k)) val = isTrue(v);
    else if (times.has(k)) val = toIso(v);
    else if (k === 'version') val = Number(v);
    out[snakeToCamel(k)] = val;
  }
  return out;
}

/**
 * API object → snake_case columns, keeping only keys present in `input`.
 * @param {Record<string, unknown>} input
 * @param {Record<string, string>} [rename] camelKey → column overrides
 */
export function toColumns(input, rename = {}) {
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    out[rename[k] ?? camelToSnake(k)] = v;
  }
  return out;
}
