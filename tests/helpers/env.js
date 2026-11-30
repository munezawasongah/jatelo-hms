import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Read one variable for tests: from the real environment first, otherwise from the
 * repo-root .env file (without loading the rest of .env into the test process).
 * @param {string} name
 */
export function testEnv(name) {
  if (process.env[name]) return process.env[name];
  const file = fileURLToPath(new URL('../../.env', import.meta.url));
  if (!existsSync(file)) return '';
  const line = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${name}=`));
  return line
    ? line
        .slice(name.length + 1)
        .trim()
        .replace(/^["']|["']$/g, '')
    : '';
}
