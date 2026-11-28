import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFeature, type FeatureExample } from './feature';
import { freshCustomer, HelperPage } from './helper-page';
import { writeEntries, type ResultEntry } from './manifest';
import { callsMatch, expectedCall, orderedChecks, runCheck, type ThenResult, type ToolCall } from './thens';

const examples = readFeature(path.join(path.dirname(fileURLToPath(import.meta.url)), 'helper.feature'));

interface CallGroup {
  scenario: string;
  call: ToolCall;
  signedIn: boolean;
  examples: FeatureExample[];
}

function signedIn(example: FeatureExample): boolean {
  return !example.givens.some((given) => /not signed in/i.test(given));
}

function formatCall(call: ToolCall): string {
  const args = Object.entries(call.args)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(' ');
  return `${call.tool} ${args}`;
}

function groupsOf(rows: FeatureExample[]): CallGroup[] {
  const groups = new Map<string, CallGroup>();
  for (const example of rows) {
    const callThen = example.thens.find((then) => expectedCall(then));
    if (!callThen) continue;
    const call = expectedCall(callThen);
    if (!call) continue;
    const customerSignedIn = signedIn(example);
    const key = [example.scenario, call.tool, JSON.stringify(call.args), customerSignedIn ? 'in' : 'out'].join('\0');
    const existing = groups.get(key);
    if (existing) existing.examples.push(example);
    else groups.set(key, { scenario: example.scenario, call, signedIn: customerSignedIn, examples: [example] });
  }
  return [...groups.values()];
}

for (const group of groupsOf(examples)) {
  test(`${group.scenario}: ${formatCall(group.call)}`, { tag: '@helper' }, async ({ page, request }, testInfo) => {
    test.setTimeout(60_000);
    await freshCustomer(page, request, { signedIn: group.signedIn });
    const helper = new HelperPage(page);
    await helper.open();

    let callResult: ThenResult = { result: 'pass', evidence: '' };
    try {
      await helper.run(group.call.tool, group.call.args);
      const actual = await helper.lastDirectCall();
      if (!callsMatch(actual, group.call)) {
        callResult = {
          result: 'fail',
          evidence: `recorded ${JSON.stringify(actual)}, expected ${group.call.tool} ${JSON.stringify(group.call.args)}`,
        };
      }
    } catch (error) {
      callResult = { result: 'fail', evidence: error instanceof Error ? error.message : String(error) };
    }

    const uiResults = new Map<string, ThenResult>();
    for (const item of orderedChecks(group.examples[0]?.thens ?? [])) {
      uiResults.set(item.then, await runCheck(helper, item.check));
    }

    const entries: ResultEntry[] = [];
    for (const example of group.examples) {
      for (const then of example.thens) {
        const outcome = expectedCall(then)
          ? callResult
          : (uiResults.get(then) ?? { result: 'fail' as const, evidence: 'no browser check for this Then' });
        entries.push({
          tier: 'a',
          scenario: example.scenario,
          example: example.when,
          then,
          result: outcome.result,
          evidence: outcome.evidence,
        });
      }
    }

    writeEntries('a', testInfo.title, entries);
    const failed = [...new Set(entries.filter((entry) => entry.result === 'fail').map((entry) => `${entry.then} — ${entry.evidence}`))];
    expect(failed).toEqual([]);
  });
}
