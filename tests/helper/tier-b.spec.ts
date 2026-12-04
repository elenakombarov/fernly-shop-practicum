import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFeature, type FeatureExample } from './feature';
import { freshCustomer, HelperPage, type HelperCall } from './helper-page';
import { writeEntries, type ResultEntry } from './manifest';
import { callsMatch, expectedCall, orderedChecks, runCheck } from './thens';

/** The doc's bar: the same message is right at least 9 times out of 10. */
const PASS_RATIO = 9 / 10;

const parsedRuns = Number(process.env.HELPER_RUNS);
const RUNS = Number.isInteger(parsedRuns) && parsedRuns > 0 ? parsedRuns : 10;

const examples = readFeature(path.join(path.dirname(fileURLToPath(import.meta.url)), 'helper.feature'));

test.describe.configure({ timeout: RUNS * 15_000 });

function signedIn(example: FeatureExample): boolean {
  return !example.givens.some((given) => /not signed in/i.test(given));
}

function phraseOf(example: FeatureExample): string {
  if (example.row.phrase) return example.row.phrase;
  const quoted = /"([^"]+)"/.exec(example.when);
  return quoted?.[1] ?? example.when;
}

function describeCall(call: HelperCall | null): string {
  if (!call) return 'none';
  return `${call.name} ${JSON.stringify(call.args)}`;
}

function holds(passed: number): boolean {
  return passed / RUNS >= PASS_RATIO;
}

for (const example of examples) {
  const callThen = example.thens.find((then) => expectedCall(then));
  const expected = callThen ? expectedCall(callThen) : undefined;
  if (!expected) continue;
  const phrase = phraseOf(example);

  test(`${example.scenario}: ${phrase}`, { tag: '@helper' }, async ({ page, request }, testInfo) => {
    test.setTimeout(RUNS * 15_000);
    const helper = new HelperPage(page);
    const customerSignedIn = signedIn(example);
    const checks = orderedChecks(example.thens);
    const seen = new Map<string, number>();
    let callPasses = 0;
    const uiPasses = new Map<string, number>(checks.map((item) => [item.then, 0]));
    const uiEvidence = new Map<string, string>();

    for (let run = 0; run < RUNS; run += 1) {
      try {
        await freshCustomer(page, request, { signedIn: customerSignedIn });
        await helper.open();
        await helper.ask(phrase);
        const actual = await helper.lastModelCall();
        const described = describeCall(actual);
        seen.set(described, (seen.get(described) ?? 0) + 1);
        if (callsMatch(actual, expected)) callPasses += 1;
        for (const item of checks) {
          const outcome = await runCheck(helper, item.check);
          if (outcome.result === 'pass') uiPasses.set(item.then, (uiPasses.get(item.then) ?? 0) + 1);
          else if (outcome.evidence && !uiEvidence.has(item.then)) uiEvidence.set(item.then, outcome.evidence);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const described = `error: ${message}`;
        seen.set(described, (seen.get(described) ?? 0) + 1);
      }
    }

    const distinctCalls = [...seen.entries()].map(([call, count]) => `${call} (${count})`).join('; ');
    const entries: ResultEntry[] = example.thens.map((then) => {
      const isCall = Boolean(expectedCall(then));
      const passed = isCall ? callPasses : uiPasses.get(then);
      const passRate = `${passed ?? 0}/${RUNS}`;
      if (passed == null) {
        return {
          tier: 'b',
          scenario: example.scenario,
          example: example.when,
          then,
          result: 'fail',
          passRate,
          evidence: 'no browser check for this Then',
        };
      }
      const ok = holds(passed);
      return {
        tier: 'b',
        scenario: example.scenario,
        example: example.when,
        then,
        result: ok ? 'pass' : 'fail',
        passRate,
        evidence: isCall ? distinctCalls : ok ? '' : (uiEvidence.get(then) ?? ''),
      };
    });

    writeEntries('b', testInfo.title, entries);
    const below = entries
      .filter((entry) => entry.result === 'fail')
      .map((entry) => `${entry.then} — ${entry.passRate}${entry.evidence ? ` — ${entry.evidence}` : ''}`);
    expect(below).toEqual([]);
  });
}
