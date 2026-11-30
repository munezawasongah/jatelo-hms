import { describe, it, expect } from 'vitest';
import {
  DOC_TYPES,
  formatDocNumber,
  parseDocNumber,
  periodKey,
  deviceCodeFor,
  docTypeByCode,
} from '../../shared/numbering.js';
import {
  KENYA_COUNTIES,
  isCountyCode,
  countyName,
  normalizeKenyanPhone,
} from '../../shared/reference/kenya.js';
import { FacilityCreate } from '../../shared/schemas/tenancy.js';

describe('document numbering', () => {
  it('formats yearly and never-reset numbers', () => {
    expect(
      formatDocNumber({
        facilityCode: 'KSM01',
        deviceCode: 'D07',
        docType: DOC_TYPES.RECEIPT,
        period: '2026',
        sequence: 123,
      }),
    ).toBe('KSM01-D07-RCT-26-000123');
    expect(
      formatDocNumber({
        facilityCode: 'KSM01',
        deviceCode: 'D01',
        docType: DOC_TYPES.PATIENT,
        period: '',
        sequence: 1234567,
      }),
    ).toBe('KSM01-D01-MRN-1234567');
  });

  it('parses what it formats and rejects garbage', () => {
    const p = parseDocNumber('ksm01-d07-rct-26-000123');
    expect(p).toMatchObject({
      facilityCode: 'KSM01',
      deviceCode: 'D07',
      year2: '26',
      sequence: 123,
    });
    expect(p.docType).toBe(DOC_TYPES.RECEIPT);
    expect(parseDocNumber('KSM01-D07-RCT-000123')).toBeNull(); // yearly type without year
    expect(parseDocNumber('KSM01-D07-XXX-26-000123')).toBeNull();
    expect(parseDocNumber('hello')).toBeNull();
  });

  it('uses the facility time zone for the year boundary', () => {
    const newYearNairobi = new Date('2026-12-31T21:30:00Z'); // 00:30 on 1 Jan 2027 in Nairobi
    expect(periodKey(DOC_TYPES.RECEIPT, newYearNairobi, 'Africa/Nairobi')).toBe('2027');
    expect(periodKey(DOC_TYPES.RECEIPT, newYearNairobi, 'UTC')).toBe('2026');
    expect(periodKey(DOC_TYPES.PATIENT, newYearNairobi)).toBe('');
  });

  it('allocates device codes D01…D999 and validates inputs', () => {
    expect(deviceCodeFor(1)).toBe('D01');
    expect(deviceCodeFor(120)).toBe('D120');
    expect(() => deviceCodeFor(1000)).toThrow(RangeError);
    expect(() => docTypeByCode('ZZZ')).toThrow(TypeError);
    expect(() =>
      formatDocNumber({
        facilityCode: 'k',
        deviceCode: 'D01',
        docType: DOC_TYPES.RECEIPT,
        period: '2026',
        sequence: 1,
      }),
    ).toThrow(TypeError);
  });

  it('has unique document type codes', () => {
    const codes = Object.values(DOC_TYPES).map((t) => t.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('Kenyan reference data', () => {
  it('has all 47 counties with unique codes', () => {
    expect(KENYA_COUNTIES).toHaveLength(47);
    expect(new Set(KENYA_COUNTIES.map((c) => c.code)).size).toBe(47);
    expect(countyName('042')).toBe('Kisumu');
    expect(isCountyCode('048')).toBe(false);
  });

  it('normalises Kenyan phone numbers to E.164', () => {
    expect(normalizeKenyanPhone('0724 090 067')).toBe('+254724090067');
    expect(normalizeKenyanPhone('+254-724-090067')).toBe('+254724090067');
    expect(normalizeKenyanPhone('254110123456')).toBe('+254110123456');
    expect(normalizeKenyanPhone('724090067')).toBe('+254724090067');
    expect(normalizeKenyanPhone('057 2021234')).toBe('+254572021234');
    expect(normalizeKenyanPhone('12345')).toBe('');
    expect(normalizeKenyanPhone('+255668212595')).toBe(''); // Tanzanian, not Kenyan
  });
});

describe('facility schema', () => {
  const base = {
    organizationId: '0190f7a0-0000-7000-8000-000000000000',
    code: 'ksm01',
    name: 'Kisumu Medical Centre',
    kephLevel: '4',
    ownership: 'private',
    countyCode: '042',
  };

  it('accepts and normalises a valid facility', () => {
    const r = FacilityCreate.parse({ ...base, phone: '0724090067', kraPin: 'p051234567x' });
    expect(r.code).toBe('KSM01');
    expect(r.kephLevel).toBe(4);
    expect(r.phone).toBe('+254724090067');
    expect(r.kraPin).toBe('P051234567X');
    expect(r.timezone).toBe('Africa/Nairobi');
    expect(r.letterhead.color).toBe('#0B3D66');
  });

  it('rejects invalid values', () => {
    const r = FacilityCreate.safeParse({
      ...base,
      code: 'KISUMU-1',
      kephLevel: 9,
      countyCode: '099',
      kraPin: '123',
      phone: '555',
    });
    expect(r.success).toBe(false);
    const paths = r.error.issues.map((i) => i.path[0]);
    for (const p of ['code', 'kephLevel', 'countyCode', 'kraPin', 'phone'])
      expect(paths).toContain(p);
  });
});
