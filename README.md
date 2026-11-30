# Jatelo HMS

Offline-first Hospital Management System by **Jatelo Technologies**.

A hospital can register patients, treat them, dispense drugs, bill and take payments with no
internet. Everything syncs automatically and safely when the connection returns.

> The product name lives in one place: `shared/brand.config.js`. Change it there to rename the product.

## Architecture

| Tier                  | What it is                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| Cloud server          | Node.js + Express + PostgreSQL on Railway. Master copy of all facilities.                          |
| Local facility server | Same codebase on a hospital PC (PostgreSQL or encrypted SQLite). Workstations use it over the LAN. |
| Clients               | Installable PWA, Windows desktop app (Electron), responsive UI for tablets and phones.             |

## Repository layout

| Folder       | Contents                                                                              |
| ------------ | ------------------------------------------------------------------------------------- |
| `shared/`    | Brand config, validation schemas, sync rules, permissions, i18n, clinical calculators |
| `server/`    | API server (cloud and local modes)                                                    |
| `client/`    | Offline-first PWA                                                                     |
| `desktop/`   | Electron app                                                                          |
| `installer/` | Windows installer/service and Docker files                                            |
| `tests/`     | Unit, integration, sync-engine, end-to-end and load tests                             |
| `docs/`      | Installation guides, manuals, API docs                                                |

## Requirements

- Node.js 22 LTS or newer
- npm 10 or newer
- Git

## Getting started (Windows PowerShell)

```powershell
cd $HOME\projects\jatelo-hms
npm install
Copy-Item .env.example .env
npm run check
```

## Scripts

| Command                 | What it does                   |
| ----------------------- | ------------------------------ |
| `npm run lint`          | Lint all code                  |
| `npm run format`        | Format all files with Prettier |
| `npm test`              | Run the test suite             |
| `npm run test:coverage` | Tests with coverage report     |
| `npm run check`         | Lint + format check + tests    |

---

© Jatelo Technologies. All rights reserved.
