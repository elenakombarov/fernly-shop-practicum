import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ResultEntry {
  tier: 'a' | 'b' | 'c';
  scenario: string;
  example: string;
  then: string;
  result: 'pass' | 'fail';
  /** Tier B only, as a fraction such as "6/10". */
  passRate?: string;
  evidence: string;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function fileSlug(testTitle: string): string {
  const slug = testTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (slug || 'test').slice(0, 120);
}

/**
 * One JSON file per test. Playwright starts a fresh worker after a failure,
 * so a list kept in memory would not survive to the next test.
 */
export function writeEntries(tier: 'a' | 'b' | 'c', testTitle: string, entries: ResultEntry[]): void {
  const dir = path.join(ROOT, 'helper-results', `tier-${tier}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${fileSlug(testTitle)}.json`), `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
}
