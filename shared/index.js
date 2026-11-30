export { default as brand, copyrightLine } from './brand.config.js';
export { uuidv7, isUuidV7, uuidv7Timestamp } from './ids/uuidv7.js';
export {
  HybridLogicalClock,
  HlcDriftError,
  HlcOverflowError,
  DEFAULT_MAX_DRIFT_MS,
  formatHlc,
  parseHlc,
  isHlc,
  compareHlc,
} from './sync/hlc.js';
export { SYNC_KINDS, isSyncKind } from './sync/kinds.js';
export {
  DOC_TYPES,
  FACILITY_CODE_RE,
  DEVICE_CODE_RE,
  docTypeByCode,
  periodKey,
  deviceCodeFor,
  formatDocNumber,
  parseDocNumber,
} from './numbering.js';
export {
  KENYA_COUNTIES,
  KEPH_LEVELS,
  FACILITY_OWNERSHIP,
  KRA_PIN_RE,
  isCountyCode,
  countyName,
  normalizeKenyanPhone,
} from './reference/kenya.js';
export * as tenancySchemas from './schemas/tenancy.js';
