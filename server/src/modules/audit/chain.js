/**
 * Hash chain for the audit trail.
 *
 * Each audit entry's hash is SHA-256 over a canonical JSON of its content, which includes the
 * previous entry's hash and the entry's sequence number. Changing, deleting, inserting or
 * reordering any entry therefore breaks every hash after it. Chains are per organisation and
 * per writing node ("<organisationId>/<nodeId>"), so offline nodes can each keep an unbroken
 * chain and every chain can still be verified anywhere after sync.
 */
import { createHash } from 'node:crypto';
import { toIso } from '../../core/records.js';

export const GENESIS_HASH = '0'.repeat(64);
export const CHAIN_FORMAT = 1;

/** Columns covered by the hash, in a fixed list (order is irrelevant: keys are sorted). */
export const HASHED_COLUMNS = Object.freeze([
  'id',
  'chain_id',
  'seq',
  'prev_hash',
  'occurred_at',
  'hlc',
  'organization_id',
  'facility_id',
  'origin_device_id',
  'actor_user_id',
  'actor_username',
  'session_id',
  'action',
  'entity_type',
  'entity_id',
  'patient_id',
  'outcome',
  'reason',
  'ip',
  'user_agent',
  'before_json',
  'after_json',
  'metadata_json',
  'break_glass_id',
]);

/** JSON with object keys sorted at every level, so equal data always gives equal text. */
export function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/** The exact material that is hashed, normalised so both databases give identical input. */
export function hashMaterial(row) {
  const m = { format: CHAIN_FORMAT };
  for (const col of HASHED_COLUMNS) {
    let v = row[col];
    if (v === undefined) v = null;
    if (col === 'seq') v = Number(v);
    else if (col === 'occurred_at') v = toIso(v);
    m[col] = v;
  }
  return canonicalJson(m);
}

/** @param {Record<string, unknown>} row audit_log row (snake_case columns) */
export function entryHash(row) {
  return createHash('sha256').update(hashMaterial(row), 'utf8').digest('hex');
}

/** Chain identifier for entries written by this node for an organisation. */
export function chainIdFor(orgId, nodeId) {
  return `${orgId ?? 'system'}/${nodeId}`;
}
