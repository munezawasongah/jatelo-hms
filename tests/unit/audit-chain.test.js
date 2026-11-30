/**
 * Hash-chain primitives and secret redaction for the audit trail.
 */
import { describe, it, expect } from 'vitest';
import {
  canonicalJson,
  entryHash,
  hashMaterial,
  chainIdFor,
  GENESIS_HASH,
  HASHED_COLUMNS,
} from '../../server/src/modules/audit/chain.js';
import { redact, diff, REDACTED, isUuid } from '../../server/src/modules/audit/service.js';

const row = () => ({
  id: '0193a3b2-7c41-7000-8000-000000000001',
  chain_id: 'org/KSM01-SRV',
  seq: 1,
  prev_hash: GENESIS_HASH,
  occurred_at: '2026-11-30T10:00:00.123Z',
  hlc: '000001936F2A7C41-0000-KSM01-SRV',
  organization_id: '0193a3b2-7c41-7000-8000-0000000000aa',
  facility_id: null,
  origin_device_id: null,
  actor_user_id: null,
  actor_username: 'admin',
  session_id: null,
  action: 'user.updated',
  entity_type: 'user',
  entity_id: 'abc',
  patient_id: null,
  outcome: 'success',
  reason: '',
  ip: '10.0.0.5',
  user_agent: 'test',
  before_json: '{"status":"active"}',
  after_json: '{"status":"suspended"}',
  metadata_json: null,
  break_glass_id: null,
});

describe('canonical JSON', () => {
  it('sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } })).toBe(
      '{"a":{"d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });
  it('gives the same text for the same data in any key order', () => {
    expect(canonicalJson({ x: 1, y: 'two' })).toBe(canonicalJson({ y: 'two', x: 1 }));
  });
});

describe('entry hash', () => {
  it('is a stable SHA-256 hex digest', () => {
    const h = entryHash(row());
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(entryHash(row())).toBe(h);
  });

  it('is the same whichever database returned the row', () => {
    const pgStyle = { ...row(), seq: '1', occurred_at: new Date('2026-11-30T10:00:00.123Z') };
    expect(entryHash(pgStyle)).toBe(entryHash(row()));
  });

  it('changes when ANY hashed column changes', () => {
    const base = entryHash(row());
    for (const col of HASHED_COLUMNS) {
      const r = row();
      r[col] = col === 'seq' ? 2 : col === 'occurred_at' ? '2026-11-30T10:00:00.124Z' : 'x';
      expect(entryHash(r), col).not.toBe(base);
    }
  });

  it('ignores columns outside the hashed list', () => {
    expect(entryHash({ ...row(), hash: 'anything', updated_at: 'later' })).toBe(entryHash(row()));
  });

  it('hashes the previous hash, so chains cannot be spliced', () => {
    expect(hashMaterial(row())).toContain(GENESIS_HASH);
  });

  it('names chains per organisation and node', () => {
    expect(chainIdFor('org-1', 'KSM01-SRV')).toBe('org-1/KSM01-SRV');
    expect(chainIdFor(null, 'CLOUD')).toBe('system/CLOUD');
  });
});

describe('redaction and diffs', () => {
  it('removes secrets at any depth', () => {
    const r = redact({
      username: 'atieno',
      password: 'Mvua ya Kisumu Leo 7',
      nested: { temporaryPassword: 'Tanu-4821', pin_hash: 'h', list: [{ accessToken: 't' }] },
      mustChangePassword: true,
    });
    expect(r).toEqual({
      username: 'atieno',
      password: REDACTED,
      nested: {
        temporaryPassword: REDACTED,
        pin_hash: REDACTED,
        list: [{ accessToken: REDACTED }],
      },
      mustChangePassword: true,
    });
  });

  it('keeps only fields that changed and ignores bookkeeping', () => {
    const d = diff(
      { id: '1', name: 'Lab', phone: '0700', version: 1, updatedAt: 'a' },
      { id: '1', name: 'Laboratory', phone: '0700', version: 2, updatedAt: 'b' },
    );
    expect(d).toEqual({ before: { name: 'Lab' }, after: { name: 'Laboratory' } });
  });

  it('validates UUIDs used as route parameters', () => {
    expect(isUuid('0193a3b2-7c41-7000-8000-000000000001')).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});
