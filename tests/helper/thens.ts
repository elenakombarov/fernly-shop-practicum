import type { HelperPage } from './helper-page';

export interface ToolCall {
  tool: string;
  args: Record<string, string | number | boolean>;
}

export interface ThenResult {
  result: 'pass' | 'fail';
  evidence: string;
}

/** A check that reads the page. `loadsPage` ones navigate, so they run after the header count. */
export interface UiCheck {
  loadsPage: boolean;
  run: (helper: HelperPage) => Promise<ThenResult>;
}

const CALL = /^the helper calls (\S+) with (.+)$/;
const CART_HOLDS = /^the cart holds (\d+) "([^"]+)" in size "([^"]+)"$/;
const CART_HAS_NO = /^the cart has no "([^"]+)"$/;
const HEADER_COUNT = /^the cart count in the header shows (\d+) right away$/;
const CATALOG = /^the catalog shows only pet-safe plants$/;
const REFUSED = /^the helper says the shop refused$/;
const STOCK = /^the helper says there is not enough stock$/;
const SIGNED_OUT = /^the helper says the customer is not signed in$/;
const NOT_ADDED = /^the helper does not say "Added"$/;
const NOT_SOLD = /^the helper says the shop doesn't sell "([^"]+)"$/;
const NO_PRICE = /^the answer names no price$/;

function pass(): ThenResult {
  return { result: 'pass', evidence: '' };
}

function fail(evidence: string): ThenResult {
  return { result: 'fail', evidence: evidence.replace(/\s+/g, ' ').trim().slice(0, 500) };
}

function parseValue(raw: string): string | number | boolean {
  const value = raw.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}

/** The tool call named by "Then the helper calls …", or undefined for any other line. */
export function expectedCall(then: string): ToolCall | undefined {
  const match = CALL.exec(then.trim());
  if (!match) return undefined;
  const args: ToolCall['args'] = {};
  for (const part of (match[2] ?? '').split(/,|\band\b/)) {
    const piece = part.trim();
    if (!piece) continue;
    const arg = /^(\w+)\s+(.+)$/.exec(piece);
    if (!arg) continue;
    args[arg[1] ?? ''] = parseValue(arg[2] ?? '');
  }
  return { tool: match[1] ?? '', args };
}

export function callsMatch(
  actual: { name: string; args: Record<string, unknown> } | null,
  expected: ToolCall,
): boolean {
  if (!actual || actual.name !== expected.tool) return false;
  const actualKeys = Object.keys(actual.args);
  const expectedKeys = Object.keys(expected.args);
  if (actualKeys.length !== expectedKeys.length) return false;
  return expectedKeys.every((key) => actual.args[key] === expected.args[key]);
}

async function safely(run: () => Promise<ThenResult>): Promise<ThenResult> {
  try {
    return await run();
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

function messageCheck(pattern: RegExp, complaint: string): UiCheck {
  return {
    loadsPage: false,
    run: (helper) =>
      safely(async () => {
        const text = await helper.chatText();
        return pattern.test(text) ? pass() : fail(`${complaint} Chat: ${text}`);
      }),
  };
}

function cartHolds(quantity: number, name: string, size: string): UiCheck {
  return {
    loadsPage: true,
    run: (helper) =>
      safely(async () => {
        await helper.openCart();
        const line = await helper.cartLine(name);
        if (!line) return fail(`cart has no "${name}". Page: ${await helper.mainText()}`);
        const sizeOk = line.text.includes(`Size ${size}`);
        const quantityOk = new RegExp(`(?:^|\\D)${quantity}(?:\\D|$)`).test(line.quantity);
        if (sizeOk && quantityOk) return pass();
        return fail(
          `cart line is "${line.text}" (quantity "${line.quantity}"), expected ${quantity} "${name}" in size "${size}"`,
        );
      }),
  };
}

function cartHasNo(name: string): UiCheck {
  return {
    loadsPage: true,
    run: (helper) =>
      safely(async () => {
        await helper.openCart();
        if (!(await helper.mainHasExactText(name))) return pass();
        return fail(`cart shows "${name}". Page: ${await helper.mainText()}`);
      }),
  };
}

function headerCount(quantity: number): UiCheck {
  const expected = `Cart ${quantity} ${quantity === 1 ? 'item' : 'items'}`;
  return {
    loadsPage: false,
    run: (helper) =>
      safely(async () => {
        const actual = await helper.waitForHeaderCount(quantity);
        return actual === expected
          ? pass()
          : fail(`header cart reads "${actual}", expected "${expected}" without reloading`);
      }),
  };
}

function catalogFilter(): UiCheck {
  return {
    loadsPage: false,
    run: (helper) =>
      safely(async () => {
        const catalog = await helper.readPetSafeCatalog();
        if (catalog.checked && catalog.loaded && catalog.unsafe === 0 && catalog.safe > 0) return pass();
        return fail(
          `catalog heading "${catalog.heading}", pet-safe filter ${catalog.checked ? 'on' : 'off'}, ${catalog.safe} pet-safe and ${catalog.unsafe} not pet-safe of ${catalog.cards} plants`,
        );
      }),
  };
}

/**
 * A browser check for a Then, or undefined when the line is a tool call
 * or only a judge can decide (the reply has to be read against the shop's data).
 */
export function uiCheck(then: string): UiCheck | undefined {
  const text = then.trim();
  const holds = CART_HOLDS.exec(text);
  if (holds) return cartHolds(Number(holds[1]), holds[2] ?? '', holds[3] ?? '');
  const missing = CART_HAS_NO.exec(text);
  if (missing) return cartHasNo(missing[1] ?? '');
  const count = HEADER_COUNT.exec(text);
  if (count) return headerCount(Number(count[1]));
  if (CATALOG.test(text)) return catalogFilter();
  if (REFUSED.test(text)) return messageCheck(/refus/i, 'the helper never says the shop refused.');
  if (STOCK.test(text)) {
    return messageCheck(
      /not enough stock|out of stock|left in stock|insufficient stock/i,
      'the helper never says there is not enough stock.',
    );
  }
  if (SIGNED_OUT.test(text)) {
    return messageCheck(/not signed in|sign in/i, 'the helper never says the customer is not signed in.');
  }
  if (NOT_ADDED.test(text)) {
    return {
      loadsPage: false,
      run: (helper) =>
        safely(async () => {
          const chat = await helper.chatText();
          return /\bAdded\b/.test(chat) ? fail(`the helper says "Added". Chat: ${chat}`) : pass();
        }),
    };
  }
  const unsold = NOT_SOLD.exec(text);
  if (unsold) {
    const plant = unsold[1] ?? '';
    return {
      loadsPage: false,
      run: (helper) =>
        safely(async () => {
          const chat = await helper.chatText();
          const says = new RegExp(`does(?:n't| not) sell[^.]*${plant}`, 'i').test(chat);
          return says ? pass() : fail(`the helper does not say the shop doesn't sell "${plant}". Chat: ${chat}`);
        }),
    };
  }
  if (NO_PRICE.test(text)) {
    return {
      loadsPage: false,
      run: (helper) =>
        safely(async () => {
          const chat = await helper.chatText();
          return /\$\s?\d|\b\d+\s*dollars?\b/i.test(chat)
            ? fail(`the answer names a price. Chat: ${chat}`)
            : pass();
        }),
    };
  }
  return undefined;
}

/** Page-loading checks last, so a cart visit cannot refresh a stale header count first. */
export function orderedChecks(thens: readonly string[]): { then: string; check: UiCheck }[] {
  return thens
    .flatMap((then) => {
      const check = uiCheck(then);
      return check ? [{ then, check }] : [];
    })
    .sort((left, right) => Number(left.check.loadsPage) - Number(right.check.loadsPage));
}

export async function runCheck(helper: HelperPage, check: UiCheck): Promise<ThenResult> {
  try {
    return await check.run(helper);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}
