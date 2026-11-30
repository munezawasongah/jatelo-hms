/**
 * Validation for roles and role assignments.
 */
import { z } from 'zod';
import { isPermission } from '../permissions/catalogue.js';

export const RoleCreate = z.object({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,39}$/, '2-40 characters: letters, digits or _'),
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(300).optional().default(''),
  permissions: z
    .array(z.string().refine(isPermission, 'Unknown permission'))
    .max(500)
    .optional()
    .default([]),
});

export const RoleUpdate = z
  .object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(300),
  })
  .partial();

export const RolePermissionsSet = z.object({
  permissions: z.array(z.string().refine(isPermission, 'Unknown permission')).max(500),
});

export const RoleAssign = z
  .object({
    roleId: z.uuid(),
    facilityId: z.uuid().nullable().optional().default(null),
    departmentId: z.uuid().nullable().optional().default(null),
    validFrom: z.iso.datetime({ offset: true }).nullable().optional().default(null),
    validUntil: z.iso.datetime({ offset: true }).nullable().optional().default(null),
  })
  .refine(
    (v) => !v.validFrom || !v.validUntil || Date.parse(v.validFrom) < Date.parse(v.validUntil),
    {
      message: 'validUntil must be after validFrom',
      path: ['validUntil'],
    },
  )
  .refine((v) => !v.departmentId || v.facilityId, {
    message: 'A department-limited role must also name its facility',
    path: ['facilityId'],
  });
