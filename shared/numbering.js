/**
 * Document numbering that stays unique even when every device works offline.
 *
 * Format:  <FACILITY>-<DEVICE>-<TYPE>-<YY>-<SEQUENCE>
 * Example: KSM01-D07-RCT-26-000123
 *
 *  - FACILITY  facility code (3-6 chars), unique across the organisation
 *  - DEVICE    device code issued at registration (D01…D999), unique within the facility
 *  - TYPE      document type (receipt, invoice…)
 *  - YY        year, for types that restart numbering every year
 *  - SEQUENCE  per facility + device + type (+ year), zero-padded to 6 (grows if needed)
 *
 * Because each device numbers only its own documents, two offline devices can never
 * produce the same number, and no central counter is needed.
 */

/** Document types. `reset: 'yearly'` restarts the sequence every 1 January. */
export const DOC_TYPES = Object.freeze({
  RECEIPT: Object.freeze({ code: 'RCT', label: 'Receipt', reset: 'yearly' }),
  INVOICE: Object.freeze({ code: 'INV', label: 'Invoice', reset: 'yearly' }),
  CREDIT_NOTE: Object.freeze({ code: 'CRN', label: 'Credit note', reset: 'yearly' }),
  REFUND: Object.freeze({ code: 'RFD', label: 'Refund', reset: 'yearly' }),
  DEPOSIT: Object.freeze({ code: 'DEP', label: 'Deposit', reset: 'yearly' }),
  PATIENT: Object.freeze({ code: 'MRN', label: 'Patient number', reset: 'never' }),
  VISIT: Object.freeze({ code: 'VIS', label: 'Visit', reset: 'yearly' }),
  ADMISSION: Object.freeze({ code: 'ADM', label: 'Admission', reset: 'yearly' }),
  LAB_ORDER: Object.freeze({ code: 'LAB', label: 'Lab order', reset: 'yearly' }),
  LAB_SAMPLE: Object.freeze({ code: 'SMP', label: 'Lab sample', reset: 'yearly' }),
  IMAGING_ORDER: Object.freeze({ code: 'IMG', label: 'Imaging order', reset: 'yearly' }),
  PRESCRIPTION: Object.freeze({ code: 'RX', label: 'Prescription', reset: 'yearly' }),
  DISPENSE: Object.freeze({ code: 'DSP', label: 'Dispensing', reset: 'yearly' }),
  PURCHASE_ORDER: Object.freeze({ code: 'LPO', label: 'Purchase order', reset: 'yearly' }),
  GRN: Object.freeze({ code: 'GRN', label: 'Goods received note', reset: 'yearly' }),
  REQUISITION: Object.freeze({ code: 'REQ', label: 'Requisition', reset: 'yearly' }),
  TRANSFER: Object.freeze({ code: 'TRF', label: 'Stock transfer', reset: 'yearly' }),
  CLAIM: Object.freeze({ code: 'CLM', label: 'Insurance claim', reset: 'yearly' }),
  MED_CERT: Object.freeze({ code: 'MC', label: 'Medical certificate', reset: 'yearly' }),
  REFERRAL: Object.freeze({ code: 'REF', label: 'Referral', reset: 'yearly' }),
  PETTY_CASH: Object.freeze({ code: 'PCV', label: 'Petty cash voucher', reset: 'yearly' }),
  BODY_INTAKE: Object.freeze({ code: 'MRT', label: 'Mortuary intake', reset: 'yearly' }),
});

const BY_CODE = new Map(Object.values(DOC_TYPES).map((t) => [t.code, t]));

export const FACILITY_CODE_RE = /^[A-Z0-9]{3,6}$/;
export const DEVICE_CODE_RE = /^D\d{2,3}$/;
const DOC_NUMBER_RE = /^([A-Z0-9]{3,6})-(D\d{2,3})-([A-Z]{2,3})(?:-(\d{2}))?-(\d{6,})$/;

/** @param {string} code e.g. 'RCT' */
export function docTypeByCode(code) {
  const t = BY_CODE.get(code);
  if (!t) throw new TypeError(`Unknown document type: ${code}`);
  return t;
}

/**
 * The period a sequence belongs to: 'YYYY' for yearly types, '' for never-reset types.
 * @param {{ reset: string }} docType
 * @param {Date} [date]
 * @param {string} [timeZone] facility time zone (year boundary is local, not UTC)
 */
export function periodKey(docType, date = new Date(), timeZone = 'Africa/Nairobi') {
  if (docType.reset === 'never') return '';
  return new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone }).format(date);
}

/** Device code for the n-th device registered at a facility (1 → D01, 120 → D120). */
export function deviceCodeFor(n) {
  if (!Number.isInteger(n) || n < 1 || n > 999) throw new RangeError('Device number must be 1-999');
  return `D${String(n).padStart(2, '0')}`;
}

/**
 * @param {{ facilityCode: string, deviceCode: string, docType: { code: string, reset: string }, period: string, sequence: number }} p
 */
export function formatDocNumber({ facilityCode, deviceCode, docType, period, sequence }) {
  if (!FACILITY_CODE_RE.test(facilityCode))
    throw new TypeError(`Bad facility code: ${facilityCode}`);
  if (!DEVICE_CODE_RE.test(deviceCode)) throw new TypeError(`Bad device code: ${deviceCode}`);
  if (!Number.isInteger(sequence) || sequence < 1) throw new RangeError('Sequence must be >= 1');
  const seq = String(sequence).padStart(6, '0');
  const yy = docType.reset === 'yearly' ? `-${String(period).slice(-2)}` : '';
  return `${facilityCode}-${deviceCode}-${docType.code}${yy}-${seq}`;
}

/** @param {string} value */
export function parseDocNumber(value) {
  const m = DOC_NUMBER_RE.exec(
    String(value ?? '')
      .trim()
      .toUpperCase(),
  );
  if (!m) return null;
  const type = BY_CODE.get(m[3]);
  if (!type) return null;
  if ((type.reset === 'yearly') !== Boolean(m[4])) return null;
  return {
    facilityCode: m[1],
    deviceCode: m[2],
    docType: type,
    year2: m[4] ?? '',
    sequence: Number(m[5]),
  };
}
