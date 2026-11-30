/**
 * Serves the built client app (client/dist) so tablets and PCs on the LAN only need the
 * server's address. Hashed assets are cached for a year; index.html, the service worker and
 * the manifest are always revalidated so updates reach every device. Any other GET that is
 * not an API call returns index.html (the app handles its own routes).
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import express, { Router } from 'express';
import { REPO_ROOT } from '../config/index.js';

export const DEFAULT_CLIENT_DIR = resolve(REPO_ROOT, 'client/dist');
const ALWAYS_FRESH =
  /(^|\/)(index\.html|sw\.js|registerSW\.js|manifest\.webmanifest|workbox-[^/]*\.js)$/;

/** @returns {import('express').Router | null} null when the app has not been built */
export function clientApp(dir = DEFAULT_CLIENT_DIR) {
  const index = join(dir, 'index.html');
  if (!existsSync(index)) return null;
  const r = Router();
  r.use(
    express.static(dir, {
      index: false,
      setHeaders(res, path) {
        const p = path.replace(/\\/g, '/');
        if (ALWAYS_FRESH.test(p)) res.setHeader('Cache-Control', 'no-cache');
        else if (p.includes('/assets/'))
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'public, max-age=3600');
      },
    }),
  );
  r.get(/.*/, (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/health')) return next();
    if (!req.accepts('html')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(index);
  });
  return r;
}
