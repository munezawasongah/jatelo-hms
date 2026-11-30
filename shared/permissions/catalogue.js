/**
 * Permission catalogue — every action in the system that can be granted to a role.
 * Keys are stable ("module.action"); labels are for the role editor screen.
 * Modules not built yet are listed now so roles can be configured once and kept.
 */

const g = (module, label, perms) => ({
  module,
  label,
  permissions: Object.entries(perms).map(([action, description]) => ({
    key: `${module}.${action}`,
    description,
  })),
});

export const PERMISSION_GROUPS = Object.freeze([
  g('admin', 'Administration', {
    facilities_view: 'View facility setup',
    facilities_manage: 'Manage facilities, branches, departments and service points',
    devices_manage: 'Register and revoke devices',
    settings_manage: 'Change system settings and branding',
    audit_view: 'View the audit trail',
    backups_manage: 'Run and restore backups',
    sync_resolve: 'Review and resolve sync conflicts',
    break_glass_review: 'Review emergency (break-the-glass) access',
  }),
  g('users', 'Users', {
    view: 'View user accounts',
    manage: 'Create and edit users, assign roles',
    reset_password: 'Reset passwords and unlock accounts',
  }),
  g('roles', 'Roles', {
    view: 'View roles and permissions',
    manage: 'Create and edit roles',
  }),
  g('patients', 'Patients', {
    view: 'Search and view patient demographics',
    create: 'Register patients',
    edit: 'Edit patient demographics',
    merge: 'Merge duplicate patients',
    export: 'Export patient records',
    print_card: 'Print patient cards',
  }),
  g('appointments', 'Appointments & queue', {
    view: 'View appointments and queues',
    manage: 'Book, reschedule and cancel appointments',
    queue_manage: 'Call, skip and transfer queue tokens',
  }),
  g('triage', 'Triage', { record: 'Record vitals and triage' }),
  g('clinical', 'Consultation & EMR', {
    view: 'View clinical records of patients under care',
    record: 'Write consultation notes and diagnoses',
    prescribe: 'Prescribe medicines',
    refer: 'Create and receive referrals',
    certificates: 'Issue sick-off and medical certificates',
    break_glass: 'Emergency access to any patient record (audited)',
  }),
  g('lab', 'Laboratory', {
    order: 'Order lab tests',
    collect: 'Collect and receive samples',
    enter_results: 'Enter results',
    verify_results: 'Verify and release results',
    catalogue: 'Manage the test catalogue and reference ranges',
  }),
  g('radiology', 'Radiology', {
    order: 'Order imaging',
    schedule: 'Schedule imaging',
    report: 'Write imaging reports',
    catalogue: 'Manage imaging procedures',
  }),
  g('pharmacy', 'Pharmacy', {
    dispense: 'Dispense prescriptions',
    returns: 'Process returns',
    controlled: 'Use the controlled drugs register',
    formulary: 'Manage the drug formulary',
  }),
  g('inventory', 'Inventory', {
    view: 'View stock',
    receive: 'Receive goods (GRN)',
    issue: 'Issue stock',
    transfer: 'Transfer between stores',
    adjust: 'Adjust stock and write off expiries',
    stocktake: 'Run stock takes',
  }),
  g('procurement', 'Procurement', {
    requisition: 'Raise requisitions',
    approve: 'Approve requisitions and purchase orders',
    purchase_order: 'Create purchase orders',
    suppliers: 'Manage suppliers',
  }),
  g('ipd', 'Inpatient', {
    admit: 'Admit patients',
    discharge: 'Discharge patients',
    beds: 'Manage beds and transfers',
    nursing: 'Write nursing notes and fluid charts',
    mar: 'Record medication administration',
    rounds: 'Record doctor rounds',
  }),
  g('theatre', 'Theatre', {
    schedule: 'Schedule surgery',
    record: 'Record checklists, anaesthesia and operation notes',
  }),
  g('maternity', 'Maternity & MCH', {
    record: 'Record ANC, delivery, postnatal and child welfare',
  }),
  g('emergency', 'Emergency', { register: 'Fast-register and treat emergency patients' }),
  g('clinics', 'Specialty clinics', {
    record: 'Record specialty clinic forms',
    forms_manage: 'Design clinic forms',
  }),
  g('billing', 'Billing', {
    view: 'View bills',
    charge: 'Add and reverse charges',
    discount_request: 'Request discounts and waivers',
    discount_approve: 'Approve discounts and waivers',
    refund_request: 'Request refunds',
    refund_approve: 'Approve refunds',
    prices: 'Manage price lists',
  }),
  g('cashier', 'Cashier', {
    receive: 'Receive payments and issue receipts',
    cashup: 'Close shift and cash up',
    reports: 'View cashier reports',
  }),
  g('insurance', 'Insurance & SHA', {
    view: 'View schemes and claims',
    schemes: 'Manage schemes and members',
    preauth: 'Request pre-authorisations',
    claims: 'Prepare and submit claims',
  }),
  g('etims', 'KRA eTIMS', { manage: 'Manage eTIMS submissions' }),
  g('finance', 'Finance', {
    view: 'View accounts',
    journal: 'Post journal entries',
    expenses: 'Record expenses',
    petty_cash: 'Manage petty cash',
    reports: 'Run financial reports',
  }),
  g('hr', 'Human resources', {
    view: 'View staff records',
    manage: 'Manage staff records and licences',
    leave_approve: 'Approve leave',
    rosters: 'Manage duty rosters',
  }),
  g('payroll', 'Payroll', { view: 'View payroll', run: 'Run and approve payroll' }),
  g('mortuary', 'Mortuary', { manage: 'Manage mortuary intake, storage and release' }),
  g('reports', 'Reports', {
    clinical: 'Clinical and morbidity reports',
    financial: 'Revenue and financial reports',
    moh: 'MOH registers and summaries',
    export: 'Export reports',
  }),
  g('comms', 'Communication', { send: 'Send SMS and email' }),
  g('portal', 'Patient portal', { manage: 'Manage patient portal accounts' }),
]);

export const ALL_PERMISSIONS = Object.freeze(
  PERMISSION_GROUPS.flatMap((grp) => grp.permissions.map((p) => p.key)),
);
const KNOWN = new Set(ALL_PERMISSIONS);

/** @param {string} key */
export function isPermission(key) {
  return KNOWN.has(key);
}

const pick = (...prefixes) =>
  ALL_PERMISSIONS.filter((k) =>
    prefixes.some((p) => (p.endsWith('.') ? k.startsWith(p) : k === p)),
  );

/**
 * Built-in roles created for every organisation. Admins can change their permissions
 * (except super_admin, which always has everything) and create their own roles.
 */
export const SYSTEM_ROLES = Object.freeze([
  {
    code: 'super_admin',
    name: 'Super administrator',
    description: 'Full access to everything, including roles and all facilities',
    permissions: ALL_PERMISSIONS,
  },
  {
    code: 'admin',
    name: 'Administrator',
    description: 'Facility setup, users and system settings',
    permissions: [
      ...pick('admin.', 'users.', 'roles.'),
      ...pick('reports.', 'billing.prices', 'clinics.forms_manage', 'pharmacy.formulary'),
      ...pick('lab.catalogue', 'radiology.catalogue', 'comms.send', 'portal.manage'),
    ],
  },
  {
    code: 'doctor',
    name: 'Doctor',
    description: 'Medical officer / consultant',
    permissions: pick(
      'patients.view',
      'patients.print_card',
      'appointments.view',
      'appointments.manage',
      'appointments.queue_manage',
      'triage.record',
      'clinical.',
      'lab.order',
      'radiology.order',
      'ipd.admit',
      'ipd.discharge',
      'ipd.rounds',
      'theatre.',
      'maternity.record',
      'emergency.register',
      'clinics.record',
      'billing.view',
      'reports.clinical',
      'inventory.view',
    ),
  },
  {
    code: 'clinical_officer',
    name: 'Clinical officer',
    description: 'Clinical officer',
    permissions: pick(
      'patients.view',
      'patients.print_card',
      'appointments.view',
      'appointments.manage',
      'appointments.queue_manage',
      'triage.record',
      'clinical.view',
      'clinical.record',
      'clinical.prescribe',
      'clinical.refer',
      'clinical.certificates',
      'clinical.break_glass',
      'lab.order',
      'radiology.order',
      'ipd.admit',
      'ipd.rounds',
      'maternity.record',
      'emergency.register',
      'clinics.record',
      'billing.view',
      'reports.clinical',
    ),
  },
  {
    code: 'nurse',
    name: 'Nurse',
    description: 'Nursing officer',
    permissions: pick(
      'patients.view',
      'patients.create',
      'patients.edit',
      'appointments.view',
      'appointments.queue_manage',
      'triage.record',
      'clinical.view',
      'clinical.break_glass',
      'lab.collect',
      'ipd.beds',
      'ipd.nursing',
      'ipd.mar',
      'theatre.record',
      'maternity.record',
      'emergency.register',
      'clinics.record',
      'inventory.view',
      'procurement.requisition',
    ),
  },
  {
    code: 'lab_tech',
    name: 'Laboratory technologist',
    description: 'Lab technician / technologist',
    permissions: pick(
      'patients.view',
      'lab.collect',
      'lab.enter_results',
      'lab.verify_results',
      'inventory.view',
      'inventory.issue',
      'procurement.requisition',
      'appointments.queue_manage',
    ),
  },
  {
    code: 'radiographer',
    name: 'Radiographer',
    description: 'Radiographer / sonographer',
    permissions: pick(
      'patients.view',
      'radiology.schedule',
      'radiology.report',
      'appointments.queue_manage',
      'inventory.view',
      'procurement.requisition',
    ),
  },
  {
    code: 'pharmacist',
    name: 'Pharmacist',
    description: 'Pharmacist / pharmaceutical technologist',
    permissions: pick(
      'patients.view',
      'clinical.view',
      'pharmacy.',
      'inventory.',
      'procurement.requisition',
      'appointments.queue_manage',
      'billing.view',
    ),
  },
  {
    code: 'cashier',
    name: 'Cashier',
    description: 'Cashier',
    permissions: pick(
      'patients.view',
      'billing.view',
      'billing.charge',
      'billing.discount_request',
      'billing.refund_request',
      'cashier.receive',
      'cashier.cashup',
      'insurance.view',
      'appointments.queue_manage',
    ),
  },
  {
    code: 'records',
    name: 'Health records officer',
    description: 'Registration and health records',
    permissions: pick(
      'patients.view',
      'patients.create',
      'patients.edit',
      'patients.print_card',
      'patients.export',
      'appointments.',
      'emergency.register',
      'insurance.view',
      'reports.moh',
    ),
  },
  {
    code: 'store_keeper',
    name: 'Store keeper',
    description: 'Main store and procurement',
    permissions: pick(
      'inventory.',
      'procurement.requisition',
      'procurement.purchase_order',
      'procurement.suppliers',
    ),
  },
  {
    code: 'accountant',
    name: 'Accountant',
    description: 'Finance and insurance claims',
    permissions: pick(
      'finance.',
      'billing.view',
      'billing.discount_approve',
      'billing.refund_approve',
      'billing.prices',
      'cashier.reports',
      'insurance.',
      'etims.manage',
      'reports.financial',
      'reports.export',
      'procurement.approve',
      'payroll.view',
    ),
  },
  {
    code: 'hr',
    name: 'Human resources officer',
    description: 'Staff records, rosters, leave and payroll',
    permissions: pick('hr.', 'payroll.'),
  },
]);

export const SUPER_ADMIN = 'super_admin';
