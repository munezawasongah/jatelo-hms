/**
 * Issue the next document number for this device. Atomic on both databases: concurrent
 * cashiers on the same device can never receive the same number.
 */
import { formatDocNumber, periodKey } from '@jatelo-hms/shared/numbering';
import { uuidv7 } from '@jatelo-hms/shared/ids';

/**
 * @param {import('knex').Knex} db
 * @param {{
 *   facility: { id: string, code: string, timezone?: string },
 *   deviceCode: string,
 *   docType: { code: string, reset: string },
 *   date?: Date,
 * }} p
 * @returns {Promise<{ number: string, sequence: number, period: string }>}
 */
export async function nextDocNumber(db, { facility, deviceCode, docType, date = new Date() }) {
  const period = periodKey(docType, date, facility.timezone || 'Africa/Nairobi');
  const now = new Date().toISOString();

  const rows = await db('number_sequences')
    .insert({
      id: uuidv7(),
      facility_id: facility.id,
      device_code: deviceCode,
      doc_type: docType.code,
      period_key: period,
      last_value: 1,
      created_at: now,
      updated_at: now,
      version: 1,
      is_deleted: false,
    })
    .onConflict(['facility_id', 'device_code', 'doc_type', 'period_key'])
    .merge({
      last_value: db.raw('?? + 1', ['number_sequences.last_value']),
      updated_at: now,
    })
    .returning(['last_value']);

  const sequence = Number(rows[0].last_value);
  return {
    sequence,
    period,
    number: formatDocNumber({
      facilityCode: facility.code,
      deviceCode,
      docType,
      period,
      sequence,
    }),
  };
}

/**
 * Highest number issued so far (0 if none) — used by the device-replacement procedure
 * and by end-of-shift reports.
 */
export async function currentSequence(db, { facilityId, deviceCode, docType, period }) {
  const row = await db('number_sequences')
    .where({
      facility_id: facilityId,
      device_code: deviceCode,
      doc_type: docType.code,
      period_key: period,
    })
    .first('last_value');
  return row ? Number(row.last_value) : 0;
}
