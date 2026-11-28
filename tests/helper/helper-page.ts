import type { APIRequestContext, Locator, Page } from '@playwright/test';

const TOKEN_KEY = 'fernly_token';

interface BrowserHelper {
  run: (name: string, args: Record<string, unknown>) => Promise<void>;
  calls: { name: string; args: Record<string, unknown>; source: 'model' | 'direct' }[];
  clear: () => void;
}

export interface HelperCall {
  name: string;
  args: Record<string, unknown>;
  source: 'model' | 'direct';
}

export interface CartLineSnapshot {
  text: string;
  quantity: string;
}

export interface CatalogSnapshot {
  checked: boolean;
  loaded: boolean;
  heading: string;
  safe: number;
  unsafe: number;
  cards: number;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Resets the shop and signs in the first customer from the environment
 * (the seed customer in `.env.example`) by saving that login token.
 * Pass `{ signedIn: false }` when the scenario says the customer is not signed in.
 */
export async function freshCustomer(
  page: Page,
  request: APIRequestContext,
  options: { signedIn?: boolean } = {},
): Promise<void> {
  const reset = await request.post('/api/admin/reset');
  if (!reset.ok()) throw new Error(`POST /api/admin/reset returned ${reset.status()}`);

  const signedIn = options.signedIn !== false;
  if (!signedIn) {
    await page.addInitScript((key: string) => {
      localStorage.removeItem(key);
    }, TOKEN_KEY);
    return;
  }

  const loggedIn = await request.post('/api/auth/login', {
    data: {
      email: requiredEnv('FERNLY_USER_EMAIL'),
      password: requiredEnv('FERNLY_USER_PASSWORD'),
    },
  });
  if (!loggedIn.ok()) throw new Error(`POST /api/auth/login returned ${loggedIn.status()}`);
  const body = (await loggedIn.json()) as { token?: unknown };
  if (typeof body.token !== 'string' || !body.token) {
    throw new Error('login did not return a token');
  }
  await page.addInitScript(
    ([key, token]) => {
      localStorage.setItem(key, token);
    },
    [TOKEN_KEY, body.token] as const,
  );
}

export class HelperPage {
  constructor(private readonly page: Page) {}

  messageList(): Locator {
    return this.page.getByRole('log');
  }

  cartLink(): Locator {
    return this.page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Cart' });
  }

  /** Opens the shop and the helper, then clears tool calls recorded for this page. */
  async open(): Promise<void> {
    await this.page.goto('/');
    await this.page.getByRole('heading', { name: 'Plants for every windowsill' }).waitFor();
    await this.page.waitForFunction(() => {
      const helper = (globalThis as unknown as { __fernlyHelper?: { clear?: () => void } }).__fernlyHelper;
      return Boolean(helper);
    });
    await this.settleCustomer();
    await this.page.getByRole('button', { name: 'Ask Fernly' }).click();
    await this.messageList().waitFor();
    await this.page.evaluate(() => {
      (globalThis as unknown as { __fernlyHelper?: { clear: () => void } }).__fernlyHelper?.clear();
    });
  }

  /** Types a phrase, sends it, and waits until the reply is on screen. */
  async ask(phrase: string): Promise<void> {
    const list = this.messageList();
    const before = await list.getByRole('listitem').filter({ hasText: 'Helper:' }).count();
    await this.page.getByLabel('Message the helper').fill(phrase);
    await this.page.getByRole('button', { name: 'Send', exact: true }).click();
    await this.page.waitForFunction(
      (previous: number) => {
        const log = document.querySelector('[role="log"]');
        if (!log || log.getAttribute('aria-busy') !== 'false') return false;
        const replies = [...log.querySelectorAll('li')].filter((item) =>
          (item.textContent ?? '').trimStart().startsWith('Helper:'),
        );
        return replies.length > previous;
      },
      before,
    );
  }

  async run(tool: string, args: Record<string, unknown>): Promise<void> {
    await this.page.evaluate(
      async (call: { tool: string; args: Record<string, unknown> }) => {
        const helper = (globalThis as unknown as { __fernlyHelper?: BrowserHelper }).__fernlyHelper;
        if (!helper) throw new Error('window.__fernlyHelper is not available');
        await helper.run(call.tool, call.args);
      },
      { tool, args },
    );
  }

  async lastModelCall(): Promise<HelperCall | null> {
    return this.readCall('model');
  }

  async lastDirectCall(): Promise<HelperCall | null> {
    return this.readCall('direct');
  }

  async chatText(): Promise<string> {
    return normalize(await this.messageList().innerText());
  }

  async headerCartText(): Promise<string> {
    return normalize((await this.cartLink().textContent()) ?? '');
  }

  /** Waits until the header shows this count, then returns whatever the cart link actually says. */
  async waitForHeaderCount(quantity: number): Promise<string> {
    const label = quantity === 1 ? 'item' : 'items';
    try {
      await this.cartLink()
        .filter({ hasText: new RegExp(`Cart\\s+${quantity}\\s+${label}`) })
        .waitFor({ timeout: 5000 });
    } catch {
      // The caller compares the text that is on screen.
    }
    return this.headerCartText();
  }

  async openCart(): Promise<void> {
    await this.page.goto('/cart');
    await this.page.getByRole('heading', { name: /Your cart|Sign in/ }).first().waitFor({ timeout: 8000 });
  }

  async cartLine(name: string): Promise<CartLineSnapshot | null> {
    const line = this.page.getByRole('listitem').filter({ has: this.page.getByText(name, { exact: true }) });
    if ((await line.count()) === 0) return null;
    const group = line.first().getByRole('group', { name: `Quantity of ${name}` });
    const quantity = (await group.count()) > 0 ? normalize(await group.first().innerText()) : '';
    return { text: normalize(await line.first().innerText()), quantity };
  }

  async mainText(): Promise<string> {
    return normalize(await this.page.getByRole('main').innerText());
  }

  async mainHasExactText(name: string): Promise<boolean> {
    return (await this.page.getByRole('main').getByText(name, { exact: true }).count()) > 0;
  }

  async readPetSafeCatalog(): Promise<CatalogSnapshot> {
    const checkbox = this.page.getByRole('checkbox', { name: 'Pet-safe plants only' });
    await checkbox.waitFor({ timeout: 8000 });
    try {
      await this.page.waitForFunction(
        () => {
          const label = [...document.querySelectorAll('label')].find((item) =>
            (item.textContent ?? '').includes('Pet-safe plants only'),
          );
          const input = label?.querySelector('input');
          const heading = (document.querySelector('main h2')?.textContent ?? '').trim();
          const loaded = /^\d+ plants$/.test(heading) || heading === 'No plants match your filters';
          if (!input?.checked || !loaded) return false;
          const articles = [...document.querySelectorAll('main article')];
          if (articles.length === 0) return heading.startsWith('0 ');
          return articles.every((article) => {
            const text = article.textContent ?? '';
            return text.includes('Pet safe') && !text.includes('Not pet safe');
          });
        },
        undefined,
        { timeout: 8000 },
      );
    } catch {
      // Snapshot below reports the catalog the customer can see.
    }
    return this.catalogSnapshot();
  }

  private async readCall(source: 'model' | 'direct'): Promise<HelperCall | null> {
    return this.page.evaluate((wanted: 'model' | 'direct') => {
      const calls =
        (globalThis as unknown as { __fernlyHelper?: BrowserHelper }).__fernlyHelper?.calls ?? [];
      for (let index = calls.length - 1; index >= 0; index -= 1) {
        const call = calls[index];
        if (call?.source === wanted) return { name: call.name, args: call.args, source: wanted };
      }
      return null;
    }, source);
  }

  /**
   * The header cart query has to finish before a tool runs. Otherwise a late
   * first read of an empty cart can land after the add and look like a refresh.
   * StrictMode often starts that read twice; the second wait folds the extra one in.
   */
  private async settleCustomer(): Promise<void> {
    await this.page.waitForFunction(() => /\bHi, /.test(document.body.innerText) || /\bSign in\b/.test(document.body.innerText));
    if (!(await this.page.getByText(/^Hi,/).isVisible())) return;

    const cartsSettled = (): boolean => {
      const carts = performance
        .getEntriesByType('resource')
        .filter((entry) => /\/api\/cart(?:\?|$)/.test(entry.name));
      return carts.length > 0 && carts.every((entry) => (entry as PerformanceResourceTiming).responseEnd > 0);
    };
    await this.page.waitForFunction(cartsSettled, undefined, { timeout: 15000 });
    await this.page.waitForTimeout(400);
    await this.page.waitForFunction(cartsSettled, undefined, { timeout: 15000 });
  }

  private async catalogSnapshot(): Promise<CatalogSnapshot> {
    const checkbox = this.page.getByRole('checkbox', { name: 'Pet-safe plants only' });
    const heading = normalize(
      (await this.page.getByRole('main').getByRole('heading', { level: 2 }).first().textContent()) ?? '',
    );
    const cards = this.page.getByRole('main').getByRole('article');
    const total = await cards.count();
    let safe = 0;
    let unsafe = 0;
    for (let index = 0; index < total; index += 1) {
      const text = await cards.nth(index).innerText();
      if (text.includes('Not pet safe')) unsafe += 1;
      else if (text.includes('Pet safe')) safe += 1;
    }
    return {
      checked: await checkbox.isChecked(),
      loaded: /^\d+ plants$/.test(heading) || heading === 'No plants match your filters',
      heading,
      safe,
      unsafe,
      cards: total,
    };
  }
}
