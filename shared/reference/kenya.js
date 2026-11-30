/**
 * Kenyan reference data used by registration, facility setup and MOH reporting.
 */

/** The 47 counties with their official codes (Constitution of Kenya, First Schedule). */
export const KENYA_COUNTIES = Object.freeze(
  [
    ['001', 'Mombasa'],
    ['002', 'Kwale'],
    ['003', 'Kilifi'],
    ['004', 'Tana River'],
    ['005', 'Lamu'],
    ['006', 'Taita Taveta'],
    ['007', 'Garissa'],
    ['008', 'Wajir'],
    ['009', 'Mandera'],
    ['010', 'Marsabit'],
    ['011', 'Isiolo'],
    ['012', 'Meru'],
    ['013', 'Tharaka-Nithi'],
    ['014', 'Embu'],
    ['015', 'Kitui'],
    ['016', 'Machakos'],
    ['017', 'Makueni'],
    ['018', 'Nyandarua'],
    ['019', 'Nyeri'],
    ['020', 'Kirinyaga'],
    ['021', "Murang'a"],
    ['022', 'Kiambu'],
    ['023', 'Turkana'],
    ['024', 'West Pokot'],
    ['025', 'Samburu'],
    ['026', 'Trans Nzoia'],
    ['027', 'Uasin Gishu'],
    ['028', 'Elgeyo-Marakwet'],
    ['029', 'Nandi'],
    ['030', 'Baringo'],
    ['031', 'Laikipia'],
    ['032', 'Nakuru'],
    ['033', 'Narok'],
    ['034', 'Kajiado'],
    ['035', 'Kericho'],
    ['036', 'Bomet'],
    ['037', 'Kakamega'],
    ['038', 'Vihiga'],
    ['039', 'Bungoma'],
    ['040', 'Busia'],
    ['041', 'Siaya'],
    ['042', 'Kisumu'],
    ['043', 'Homa Bay'],
    ['044', 'Migori'],
    ['045', 'Kisii'],
    ['046', 'Nyamira'],
    ['047', 'Nairobi'],
  ].map(([code, name]) => Object.freeze({ code, name })),
);

const COUNTY_CODES = new Set(KENYA_COUNTIES.map((c) => c.code));

/** @param {string} code */
export function isCountyCode(code) {
  return COUNTY_CODES.has(code);
}

/** @param {string} code */
export function countyName(code) {
  return KENYA_COUNTIES.find((c) => c.code === code)?.name ?? '';
}

/** Kenya Essential Package for Health (KEPH) facility levels. */
export const KEPH_LEVELS = Object.freeze({
  2: 'Dispensary / clinic',
  3: 'Health centre / maternity / nursing home',
  4: 'Sub-county / primary hospital',
  5: 'County referral / secondary hospital',
  6: 'National referral / tertiary hospital',
});

export const FACILITY_OWNERSHIP = Object.freeze([
  'public',
  'private',
  'faith_based',
  'ngo',
  'armed_forces',
  'parastatal',
]);

/** KRA PIN: A (individual) or P (non-individual) + 9 digits + a letter. */
export const KRA_PIN_RE = /^[AP]\d{9}[A-Z]$/;

/**
 * Normalise a Kenyan phone number to E.164 (+2547XXXXXXXX / +2541XXXXXXXX).
 * Accepts 07…, 01…, 7…, 1…, 2547…, +2547…, with spaces or dashes.
 * Returns '' if it is not a valid Kenyan mobile/landline number.
 * @param {string} input
 */
export function normalizeKenyanPhone(input) {
  const digits = String(input ?? '').replace(/[\s\-().]/g, '');
  let m;
  if ((m = /^\+?254([17]\d{8})$/.exec(digits))) return `+254${m[1]}`;
  if ((m = /^0([17]\d{8})$/.exec(digits))) return `+254${m[1]}`;
  if ((m = /^([17]\d{8})$/.exec(digits))) return `+254${m[1]}`;
  // Fixed lines: 0 + 2-digit area code + 6-7 digits (e.g. 057 2021234, 020 1234567)
  if ((m = /^0([2-6]\d{7,8})$/.exec(digits))) return `+254${m[1]}`;
  if ((m = /^\+?254([2-6]\d{7,8})$/.exec(digits))) return `+254${m[1]}`;
  return '';
}
