/**
 * BRAND CONFIGURATION — the ONE place the product name and branding live.
 *
 * To rename the product, change the values in this file only. Every part of the
 * system (server, PWA, desktop app, installer, printouts, SMS/email templates)
 * reads its name and branding from here. A test (tests/unit/brand-config.test.js)
 * fails if the product name is hard-coded anywhere else in the source code.
 *
 * Facility-level branding (hospital name, logo, letterhead on printouts) is NOT set
 * here — each hospital configures its own in Administration → Facility Settings.
 * This file is the branding of the software product itself.
 */

/** @typedef {{ primary: string, primaryDark: string, accent: string, danger: string, warning: string, success: string }} BrandColors */

/**
 * @type {Readonly<{
 *   productName: string,
 *   shortName: string,
 *   productSlug: string,
 *   tagline: { en: string, sw: string },
 *   vendor: { name: string, website: string, email: string, phone: string, country: string },
 *   colors: Readonly<BrandColors>,
 *   assets: Readonly<{ logo: string, logoDark: string, icon192: string, icon512: string, favicon: string }>,
 *   defaultLocale: 'en' | 'sw',
 *   supportedLocales: ReadonlyArray<'en' | 'sw'>,
 *   defaultCurrency: string,
 *   defaultTimezone: string,
 *   copyrightStartYear: number
 * }>}
 */
const brand = Object.freeze({
  // Display name used in UI titles, printouts, installer, desktop window title.
  productName: 'Jatelo HMS',

  // Short name for PWA home-screen icons and narrow headers (max 12 chars).
  shortName: 'Jatelo HMS',

  // Lower-case, hyphenated identifier: used for the Windows service name,
  // IndexedDB database name, Electron app id and file names. Letters, digits, hyphens only.
  productSlug: 'jatelo-hms',

  tagline: Object.freeze({
    en: 'Hospital management that keeps working, online or offline',
    sw: 'Usimamizi wa hospitali unaofanya kazi, mtandaoni au nje ya mtandao',
  }),

  vendor: Object.freeze({
    name: 'Jatelo Technologies',
    website: 'https://www.jatelo-techs.com',
    email: 'info@jatelo-techs.com',
    phone: '+254724090067',
    country: 'KE',
  }),

  colors: Object.freeze({
    primary: '#0B3D66',
    primaryDark: '#072A47',
    accent: '#0E7C86',
    danger: '#C62828',
    warning: '#E08A00',
    success: '#2E7D32',
  }),

  // Paths are relative to the client's public/ folder.
  assets: Object.freeze({
    logo: '/brand/logo.svg',
    logoDark: '/brand/logo-dark.svg',
    icon192: '/brand/icon-192.png',
    icon512: '/brand/icon-512.png',
    favicon: '/brand/favicon.ico',
  }),

  defaultLocale: 'en',
  supportedLocales: Object.freeze(['en', 'sw']),
  defaultCurrency: 'KES',
  defaultTimezone: 'Africa/Nairobi',
  copyrightStartYear: 2026,
});

/**
 * Copyright line for footers and the About screen.
 * @param {number} [year] defaults to the current year
 */
export function copyrightLine(year = new Date().getFullYear()) {
  const span = year > brand.copyrightStartYear ? `${brand.copyrightStartYear}–${year}` : `${year}`;
  return `© ${span} ${brand.vendor.name}. ${brand.productName}.`;
}

export default brand;
