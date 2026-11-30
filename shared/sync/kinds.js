/**
 * How each table behaves during sync. Every synced table declares exactly one kind.
 *
 *  APPEND — clinical notes, vitals, lab results, MAR entries…  Rows are never edited.
 *           A correction is a NEW row whose supersedes_id points to the row it corrects.
 *  LWW    — demographics and other master data. Field-level last-writer-wins by HLC,
 *           every field change kept in field_history, conflicts sent for admin review.
 *  EVENT  — stock movements, payments, invoice lines…  Immutable events; balances are
 *           always computed from events, never stored as editable numbers.
 *  LOCAL  — node-only tables (sessions, outbox, checkpoints). Never synced.
 */
export const SYNC_KINDS = Object.freeze({
  APPEND: 'append',
  LWW: 'lww',
  EVENT: 'event',
  LOCAL: 'local',
});

const VALUES = new Set(Object.values(SYNC_KINDS));

/** @param {unknown} kind */
export function isSyncKind(kind) {
  return VALUES.has(/** @type {string} */ (kind));
}
