/**
 * Validation schemas for organisations, facilities, branches, departments,
 * service points and devices. Used by the API, the PWA forms and sync.
 */
import { z } from 'zod';
import {
  isCountyCode,
  KEPH_LEVELS,
  FACILITY_OWNERSHIP,
  KRA_PIN_RE,
  normalizeKenyanPhone,
} from '../reference/kenya.js';
import { FACILITY_CODE_RE } from '../numbering.js';

const text = (max) => z.string().trim().max(max);
const required = (max) => text(max).min(1, 'Required');
const optionalText = (max) => text(max).optional().default('');

const phone = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (v === '') return '';
    const n = normalizeKenyanPhone(v);
    if (!n) ctx.addIssue({ code: 'custom', message: 'Not a valid Kenyan phone number' });
    return n;
  });
const optionalPhone = phone.optional().default('');
const optionalEmail = z
  .union([z.literal(''), z.email()])
  .optional()
  .default('');
const optionalUrl = z
  .union([z.literal(''), z.url()])
  .optional()
  .default('');
const kraPin = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => v === '' || KRA_PIN_RE.test(v), 'KRA PIN must look like P051234567X')
  .optional()
  .default('');
const code = (re, msg) => z.string().trim().toUpperCase().regex(re, msg);
const hexColor = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Use a colour like #0B3D66')
  .optional()
  .default('#0B3D66');
const deptCode = code(/^[A-Z0-9_]{2,12}$/, '2-12 letters, digits or _');

export const OrganizationCreate = z.object({
  name: required(200),
  legalName: optionalText(200),
  kraPin,
  phone: optionalPhone,
  email: optionalEmail,
  website: optionalUrl,
  postalAddress: optionalText(300),
  physicalAddress: optionalText(300),
});
export const OrganizationUpdate = OrganizationCreate.partial();

export const FacilityCreate = z.object({
  organizationId: z.uuid(),
  code: code(FACILITY_CODE_RE, 'Facility code must be 3-6 uppercase letters/digits'),
  name: required(200),
  kephLevel: z.coerce
    .number()
    .int()
    .refine((v) => v in KEPH_LEVELS, 'KEPH level must be 2-6'),
  ownership: z.enum(FACILITY_OWNERSHIP),
  kmhflCode: text(20).regex(/^\d*$/, 'KMHFL code is numeric').optional().default(''),
  shaFacilityCode: optionalText(40),
  kraPin,
  countyCode: z.string().refine(isCountyCode, 'Unknown county code'),
  subCounty: optionalText(100),
  ward: optionalText(100),
  physicalAddress: optionalText(300),
  postalAddress: optionalText(300),
  phone: optionalPhone,
  altPhone: optionalPhone,
  email: optionalEmail,
  website: optionalUrl,
  timezone: optionalText(64).transform((v) => v || 'Africa/Nairobi'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional()
    .default('KES'),
  letterhead: z
    .object({
      logoPath: optionalText(500),
      headerText: optionalText(500),
      footerText: optionalText(500),
      receiptFooter: optionalText(300),
      color: hexColor,
    })
    .optional()
    .default({ logoPath: '', headerText: '', footerText: '', receiptFooter: '', color: '#0B3D66' }),
});
// Facility code is permanent: it is printed on every receipt and invoice already issued.
export const FacilityUpdate = FacilityCreate.omit({ organizationId: true, code: true }).partial();

export const BranchCreate = z.object({
  code: deptCode,
  name: required(200),
  physicalAddress: optionalText(300),
  phone: optionalPhone,
});
export const BranchUpdate = BranchCreate.omit({ code: true }).partial();

export const DEPARTMENT_TYPES = Object.freeze([
  'clinical',
  'diagnostic',
  'support',
  'administrative',
]);

export const DepartmentCreate = z.object({
  code: deptCode,
  name: required(120),
  type: z.enum(DEPARTMENT_TYPES),
  branchId: z.uuid().nullable().optional().default(null),
  parentId: z.uuid().nullable().optional().default(null),
  costCentreCode: optionalText(20),
});
export const DepartmentUpdate = DepartmentCreate.omit({ code: true }).partial();

export const SERVICE_POINT_TYPES = Object.freeze([
  'reception',
  'triage',
  'consultation',
  'laboratory',
  'radiology',
  'pharmacy',
  'cashier',
  'ward',
  'theatre',
  'maternity',
  'emergency',
  'store',
  'mortuary',
  'other',
]);

export const ServicePointCreate = z.object({
  departmentId: z.uuid(),
  code: deptCode,
  name: required(120),
  type: z.enum(SERVICE_POINT_TYPES),
});
export const ServicePointUpdate = ServicePointCreate.omit({
  code: true,
  departmentId: true,
}).partial();

export const DEVICE_KINDS = Object.freeze(['local_server', 'workstation', 'desktop_app', 'mobile']);

export const DeviceRegister = z.object({
  name: required(120),
  kind: z.enum(DEVICE_KINDS),
  servicePointId: z.uuid().nullable().optional().default(null),
});
