/** Data shared by the end-to-end test server and the tests. */
export const E2E = Object.freeze({
  port: 4173,
  baseURL: 'http://localhost:4173',
  facility: { code: 'E2E01', name: 'Lakeside Test Hospital' },
  users: {
    admin: {
      username: 'akinyi',
      fullName: 'Akinyi Ouma',
      password: 'Jua Kali la Mchana 42',
      role: 'super_admin',
    },
    newbie: {
      username: 'baraka',
      fullName: 'Baraka Mwangi',
      password: 'Temporary Pass 2026',
      newPassword: 'Mvua ya Kisumu Leo 7',
      role: 'records',
      mustChange: true,
    },
    nurse: {
      username: 'chebet',
      fullName: 'Chebet Kiprono',
      password: 'Upepo wa Ziwa 2026',
      role: 'nurse',
    },
    mfa: {
      username: 'dalmas',
      fullName: 'Dalmas Owino',
      password: 'Nyota za Usiku 2026',
      role: 'doctor',
    },
    pin: {
      username: 'esther',
      fullName: 'Esther Wanjiku',
      password: 'Maua ya Bustani 2026',
      role: 'clinical_officer',
    },
  },
});
