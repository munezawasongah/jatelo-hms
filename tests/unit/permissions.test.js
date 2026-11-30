import { describe, it, expect } from 'vitest';
import {
  PERMISSION_GROUPS,
  ALL_PERMISSIONS,
  SYSTEM_ROLES,
  isPermission,
} from '../../shared/permissions/catalogue.js';

describe('permission catalogue', () => {
  it('has unique, well-formed keys', () => {
    expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
    for (const k of ALL_PERMISSIONS) expect(k).toMatch(/^[a-z]+\.[a-z_]+$/);
    for (const g of PERMISSION_GROUPS) expect(g.permissions.length).toBeGreaterThan(0);
  });

  it('defines the 13 roles from the specification, each with valid permissions', () => {
    expect(SYSTEM_ROLES.map((r) => r.code)).toEqual([
      'super_admin',
      'admin',
      'doctor',
      'clinical_officer',
      'nurse',
      'lab_tech',
      'radiographer',
      'pharmacist',
      'cashier',
      'records',
      'store_keeper',
      'accountant',
      'hr',
    ]);
    for (const r of SYSTEM_ROLES) {
      expect(r.permissions.length, r.code).toBeGreaterThan(0);
      for (const p of r.permissions) expect(isPermission(p), `${r.code}: ${p}`).toBe(true);
    }
  });

  it('keeps clinical and financial powers separated', () => {
    const perms = (code) => new Set(SYSTEM_ROLES.find((r) => r.code === code).permissions);
    expect(perms('cashier').has('billing.refund_approve')).toBe(false);
    expect(perms('cashier').has('clinical.view')).toBe(false);
    expect(perms('nurse').has('clinical.prescribe')).toBe(false);
    expect(perms('doctor').has('clinical.prescribe')).toBe(true);
    expect(perms('lab_tech').has('lab.verify_results')).toBe(true);
    // Admins configure roles, but escalation guards stop them granting what they lack.
    expect(perms('admin').has('roles.manage')).toBe(true);
    expect(perms('admin').has('payroll.run')).toBe(false);
  });
});
