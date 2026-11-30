/**
 * Validation for login, passwords, two-factor authentication, PINs and user accounts.
 */
import { z } from 'zod';
import { normalizeKenyanPhone } from '../reference/kenya.js';

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
export const PIN_RE = /^\d{4,6}$/;
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,39}$/;

const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(USERNAME_RE, '3-40 characters: letters, digits, dot, dash or underscore');

export const LoginRequest = z.object({
  username: z.string().trim().toLowerCase().min(1).max(40),
  password: z.string().min(1).max(PASSWORD_MAX),
  facilityCode: z.string().trim().toUpperCase().max(6).optional(),
});

export const MfaLoginRequest = z.object({
  mfaToken: z.string().min(10).max(2000),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/)
    .optional(),
  recoveryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{5}-[A-Z0-9]{5}$/)
    .optional(),
});

export const PinLoginRequest = z.object({
  username: z.string().trim().toLowerCase().min(1).max(40),
  pin: z.string().regex(PIN_RE, 'PIN must be 4-6 digits'),
});

export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX),
  newPassword: z.string().min(1).max(PASSWORD_MAX),
});

export const SetPinRequest = z.object({
  password: z.string().min(1).max(PASSWORD_MAX),
  pin: z.string().regex(PIN_RE, 'PIN must be 4-6 digits'),
});

export const MfaConfirmRequest = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
});

export const MfaDisableRequest = z.object({
  password: z.string().min(1).max(PASSWORD_MAX),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
});

const optionalPhone = z
  .string()
  .trim()
  .optional()
  .default('')
  .transform((v, ctx) => {
    if (!v) return '';
    const n = normalizeKenyanPhone(v);
    if (!n) ctx.addIssue({ code: 'custom', message: 'Not a valid Kenyan phone number' });
    return n;
  });

export const UserCreate = z.object({
  organizationId: z.uuid(),
  username,
  fullName: z.string().trim().min(2).max(150),
  email: z
    .union([z.literal(''), z.email()])
    .optional()
    .default(''),
  phone: optionalPhone,
  password: z.string().min(1).max(PASSWORD_MAX),
  mustChangePassword: z.boolean().optional().default(true),
  locale: z.enum(['en', 'sw']).optional().default('en'),
});

export const UserUpdate = z
  .object({
    fullName: z.string().trim().min(2).max(150),
    email: z.union([z.literal(''), z.email()]),
    phone: optionalPhone,
    locale: z.enum(['en', 'sw']),
  })
  .partial();

export const USER_STATUSES = Object.freeze(['active', 'suspended', 'disabled']);
