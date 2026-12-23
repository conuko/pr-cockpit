// A made-up GitHub: people, repositories and pull requests that exist nowhere else.

export const VIEWER = 'robin-acme';
export const VIEWER_TEAM = { org: 'acme', slug: 'web' };
export const REPOS = ['acme/storefront', 'acme/orders-api', 'acme/design-tokens'];

/** Path to new content; null deletes the file. */
type Changes = Record<string, string | null>;

export interface DemoCommit {
  headline: string;
  hoursAgo: number;
  by?: string;
  changes: Changes;
}

export interface DemoCheck {
  name: string;
  workflow?: string;
  state: 'SUCCESS' | 'FAILURE' | 'PENDING';
  minutes?: number;
  log?: string;
}

export interface DemoComment {
  by: string;
  hoursAgo: number;
  body: string;
}

export interface DemoThread {
  path: string;
  /** Text of the commented line, looked up in the file. */
  at: string;
  /** Index of the review it belongs to. */
  review: number;
  resolved?: boolean;
  comments: DemoComment[];
}

export interface DemoReview extends DemoComment {
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED';
  /** Index of the reviewed commit. */
  commit: number;
}

export interface DemoPr {
  repo: string;
  number: number;
  title: string;
  author: string;
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
  draft?: boolean;
  branch: string;
  hoursAgo: number;
  endedHoursAgo?: number;
  labels?: [name: string, color: string][];
  body?: string;
  issue?: { number: number; title: string };
  base: Record<string, string>;
  commits: DemoCommit[];
  checks?: DemoCheck[];
  requests?: string[];
  requestedHoursAgo?: number;
  reviews?: DemoReview[];
  threads?: DemoThread[];
  comments?: DemoComment[];
  decision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED';
  conflicts?: boolean;
  summary?: string;
}

const CHECKOUT = (body: string, imports = '') => `import { createPayment, type Payment } from '../api/payments';
import type { Cart } from './cart';
import { CheckoutError } from './errors';
${imports}
export interface CheckoutResult {
  orderId: string;
  payment: Payment;
}

/** Turns a cart into an order and charges the customer. */
export async function checkout(cart: Cart, customerId: string): Promise<CheckoutResult> {
  if (cart.lines.length === 0) {
    throw new CheckoutError('empty-cart');
  }

  const orderId = crypto.randomUUID();
${body}
  return { orderId, payment };
}

export function canCheckout(cart: Cart): boolean {
  return cart.lines.length > 0 && cart.total > 0;
}

/** What the customer pays now: vouchers never bring the total below zero. */
export function amountDue(cart: Cart): number {
  const vouchers = cart.vouchers.reduce((sum, voucher) => sum + voucher.amount, 0);
  return Math.max(0, cart.total - vouchers);
}
`;

const PAYMENT = (declined: string) => `  const payment = await createPayment({
    orderId,
    customerId,
    amount: amountDue(cart),
    currency: cart.currency,
  });

  if (payment.status !== 'authorized') {
${declined}    throw new CheckoutError('payment-declined');
  }
`;

const RESERVE = (hold: string, extra = '') => `import { stockClient } from '../api/stock-client';
import type { CartLine } from './cart';
${hold}
export interface Reservation {
  id: string;
  expiresAt: Date;
}

/** Holds the items of a cart for this order until the payment went through. */
export async function reserveStock(lines: CartLine[], orderId: string): Promise<Reservation> {
  const expiresAt = new Date(Date.now() + HOLD_MINUTES * 60_000);
  const res = await stockClient.post('/reservations', {
    orderId,
    expiresAt: expiresAt.toISOString(),
    items: lines.map((line) => ({ sku: line.sku, quantity: line.quantity })),
  });

  if (res.status === 409) {
    throw new CheckoutError('out-of-stock');
  }

  return { id: res.data.id, expiresAt };
}
${extra}`;

const STOCK_CLIENT = (methods: string) => `import { env } from '../env';
import { sleep } from '../lib/sleep';

const TIMEOUT_MS = 3_000;
const MAX_RETRIES = 2;

export interface StockResponse {
  status: number;
  data: any;
}

async function request(method: string, path: string, body?: unknown, attempt = 0): Promise<StockResponse> {
  const res = await fetch(\`\${env.STOCK_API_URL}\${path}\`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (res.status >= 500 && attempt < MAX_RETRIES) {
    await sleep(2 ** attempt * 200);
    return request(method, path, body, attempt + 1);
  }

  return { status: res.status, data: res.status === 204 ? null : await res.json() };
}

export const stockClient = {
  get: (path: string) => request('GET', path),
${methods}};
`;

const RESERVE_TEST = (extra = '') => `import { describe, expect, it } from 'vitest';
import { server, http, HttpResponse } from '../test/server';
import { reserveStock } from './reserve-stock';

const line = { sku: 'MUG-01', quantity: 2 };

describe('reserveStock', () => {
  it('reports an item that sold out in the meantime', async () => {
    server.use(http.post('*/reservations', () => new HttpResponse(null, { status: 409 })));

    await expect(reserveStock([line], 'order-1')).rejects.toThrow('out-of-stock');
  });
${extra}});
`;

const DOCS = (step: string) => `# Checkout

1. The cart is validated: it has lines and a total.
${step}The customer is charged.
The order is handed to the orders API.

A declined payment leaves the cart as it was, so the customer can try another card.
`;

const E2E_LOG = `Run pnpm test:e2e
> storefront@4.18.0 test:e2e
> playwright test

Running 24 tests using 4 workers

  ok  1 [chromium] cart.spec.ts:8:1 adds a product to the cart (1.9s)
  ok  2 [chromium] cart.spec.ts:21:1 keeps the cart after a reload (2.2s)
  ok  3 [chromium] search.spec.ts:6:1 finds a product by name (1.4s)
  x   4 [chromium] checkout.spec.ts:34:1 pays with a saved card (15.3s)

  1) [chromium] checkout.spec.ts:34:1 pays with a saved card

    Error: expect(locator).toBeVisible() failed

    Locator: getByRole('heading', { name: 'Thank you for your order' })
    Expected: visible
    Received: <element(s) not found>
    Timeout: 10000ms

    [mock-api] POST /payments 201
    [mock-api] POST /reservations 404 no handler for this route
    [browser] Uncaught CheckoutError: TypeError: Cannot read properties of null (reading 'id')

      38 |   await page.getByRole('button', { name: 'Pay now' }).click();
    > 39 |   await expect(page.getByRole('heading', { name: 'Thank you for your order' })).toBeVisible();
         |                                                                                 ^
        at /home/runner/work/storefront/e2e/checkout.spec.ts:39:81

  1 failed
    [chromium] checkout.spec.ts:34:1 pays with a saved card
  23 passed (48.1s)
Error: Process completed with exit code 1.`;

const green = (...names: string[]): DemoCheck[] => names.map((name, i) => ({ name, workflow: 'CI', state: 'SUCCESS', minutes: i + 1 }));

const FEATURE: [string, string] = ['feature', '1f6feb'];
const BUG: [string, string] = ['bug', 'd73a4a'];
const CHORE: [string, string] = ['chore', '8b949e'];

export const PRS: DemoPr[] = [
  {
    repo: 'acme/storefront',
    number: 482,
    title: 'Reserve stock when checkout starts',
    author: 'ada-acme',
    branch: 'feat/reserve-stock',
    hoursAgo: 76,
    labels: [FEATURE, ['checkout', '0e8a16']],
    issue: { number: 455, title: 'Customers pay for items that sold out during checkout' },
    body: `Items could sell out between "Pay now" and the order reaching the warehouse. Checkout now holds them first.

### What changes

- \`reserveStock\` holds every cart line for 15 minutes before the payment starts.
- A declined payment gives the items back right away.
- The stock client can send and delete, with the same retries as before.

### How to test

- [x] Buy the last item in two windows: the second one sees "sold out" before paying.
- [x] Pay with the declined test card: the item is available again.
- [ ] Load test against staging`,
    base: {
      'src/checkout/checkout.ts': CHECKOUT(PAYMENT('')),
      'src/checkout/config.ts': `/** Carts nobody touched for this long are emptied. */
export const CART_TTL_MINUTES = 60;

export const MAX_LINES = 50;
`,
      'src/api/stock-client.ts': STOCK_CLIENT(''),
      'docs/checkout.md': DOCS('2. '),
    },
    commits: [
      {
        headline: 'Let the stock client send requests',
        hoursAgo: 76,
        changes: { 'src/api/stock-client.ts': STOCK_CLIENT("  post: (path: string, body: unknown) => request('POST', path, body),\n") },
      },
      {
        headline: 'Reserve stock before the payment',
        hoursAgo: 74,
        changes: {
          'src/checkout/reserve-stock.ts': RESERVE("import { CheckoutError } from './errors';\n\nconst HOLD_MINUTES = 30;\n"),
          'src/checkout/reserve-stock.test.ts': RESERVE_TEST(),
          'src/checkout/checkout.ts': CHECKOUT(`  await reserveStock(cart.lines, orderId);\n${PAYMENT('')}`, "import { reserveStock } from './reserve-stock';\n"),
          'docs/checkout.md': DOCS('2. The stock service holds the items.\n3. '),
        },
      },
      {
        headline: 'Release the items when the payment is declined',
        hoursAgo: 6,
        changes: {
          'src/api/stock-client.ts': STOCK_CLIENT("  post: (path: string, body: unknown) => request('POST', path, body),\n  delete: (path: string) => request('DELETE', path),\n"),
          'src/checkout/reserve-stock.ts': RESERVE(
            "import { CheckoutError } from './errors';\n\nconst HOLD_MINUTES = 30;\n",
            '\n/** Gives held items back, for example when the payment is declined. */\nexport async function releaseStock(reservationId: string): Promise<void> {\n  await stockClient.delete(`/reservations/${reservationId}`);\n}\n',
          ),
          'src/checkout/checkout.ts': CHECKOUT(
            `  const reservation = await reserveStock(cart.lines, orderId);\n${PAYMENT('    await releaseStock(reservation.id);\n')}`,
            "import { releaseStock, reserveStock } from './reserve-stock';\n",
          ),
          'src/checkout/reserve-stock.test.ts': RESERVE_TEST(`
  it('holds the quantity of every line', async () => {
    let held: unknown;
    server.use(
      http.post('*/reservations', async ({ request }) => {
        held = ((await request.json()) as { items: unknown }).items;
        return HttpResponse.json({ id: 'res-1' }, { status: 201 });
      }),
    );

    await reserveStock([line], 'order-1');

    expect(held).toEqual([line]);
  });
`),
        },
      },
      {
        headline: 'Hold items for 15 minutes, like the cart page says',
        hoursAgo: 5,
        changes: {
          'src/checkout/config.ts': `/** Carts nobody touched for this long are emptied. */
export const CART_TTL_MINUTES = 60;

/** How long items stay held during checkout. The cart page shows it too. */
export const HOLD_MINUTES = 15;

export const MAX_LINES = 50;
`,
          'src/checkout/reserve-stock.ts': RESERVE(
            "import { HOLD_MINUTES } from './config';\nimport { CheckoutError } from './errors';\n",
            '\n/** Gives held items back, for example when the payment is declined. */\nexport async function releaseStock(reservationId: string): Promise<void> {\n  await stockClient.delete(`/reservations/${reservationId}`);\n}\n',
          ),
        },
      },
    ],
    checks: [
      { name: 'e2e', workflow: 'CI', state: 'FAILURE', minutes: 3, log: E2E_LOG },
      ...green('build', 'lint', 'typecheck', 'unit'),
      { name: 'preview deployment', state: 'SUCCESS' },
    ],
    requests: [],
    requestedHoursAgo: 75,
    reviews: [
      { by: VIEWER, hoursAgo: 50, state: 'CHANGES_REQUESTED', commit: 1, body: 'The idea is right. Two things before this can go in: held items must come back when the payment fails, and the hold time has to match what we tell the customer.' },
      { by: 'noah-acme', hoursAgo: 30, state: 'COMMENTED', commit: 1, body: '' },
    ],
    threads: [
      {
        path: 'src/checkout/checkout.ts',
        at: 'await reserveStock(cart.lines, orderId);',
        review: 0,
        comments: [
          { by: VIEWER, hoursAgo: 50, body: 'When the payment is declined, these items stay held until they expire. Can we release them then?' },
          { by: 'ada-acme', hoursAgo: 6, body: 'Yes, that was missing. `releaseStock` now runs before the error is thrown.' },
        ],
      },
      {
        path: 'src/checkout/reserve-stock.ts',
        at: 'const HOLD_MINUTES = 30;',
        review: 0,
        comments: [
          { by: VIEWER, hoursAgo: 50, body: 'Why 30 minutes? The cart page tells the customer 15.' },
          { by: 'ada-acme', hoursAgo: 5, body: 'Good catch. Both read `HOLD_MINUTES` from the config now, and it is 15.' },
        ],
      },
      {
        path: 'src/api/stock-client.ts',
        at: "post: (path: string, body: unknown) => request('POST', path, body),",
        review: 1,
        resolved: true,
        comments: [
          { by: 'noah-acme', hoursAgo: 30, body: 'Nit: could we type the body per route later on?' },
          { by: 'ada-acme', hoursAgo: 29, body: 'Agreed, but in its own pull request. I opened an issue for it.' },
        ],
      },
    ],
    comments: [{ by: 'mira-acme', hoursAgo: 48, body: 'Support has seen this **11 times** this month, so thank you for picking it up!' }],
    decision: 'CHANGES_REQUESTED',
    summary: 'Holds the items of a cart for 15 minutes before the payment starts, and releases them when it is declined.',
  },
  {
    repo: 'acme/storefront',
    number: 487,
    title: 'Show the delivery date in the cart',
    author: 'noah-acme',
    branch: 'feat/delivery-date',
    hoursAgo: 52,
    labels: [FEATURE, ['cart', 'a371f7']],
    body: 'The cart shows when each item arrives, so nobody has to open the product page again.\n\n- Dates follow the language of the shop.\n- Items without a date say "Ships soon".',
    base: { 'src/cart/CartLine.tsx': "import { Price } from '../ui/Price';\nimport type { Line } from './types';\n\nexport function CartLine({ line }: { line: Line }) {\n  return (\n    <li className=\"cart-line\">\n      <span>{line.name}</span>\n      <Price value={line.total} />\n    </li>\n  );\n}\n" },
    commits: [
      {
        headline: 'Show the delivery date in the cart',
        hoursAgo: 52,
        changes: {
          'src/cart/CartLine.tsx':
            "import { Price } from '../ui/Price';\nimport { deliveryLabel } from './delivery-label';\nimport type { Line } from './types';\n\nexport function CartLine({ line, locale }: { line: Line; locale: string }) {\n  return (\n    <li className=\"cart-line\">\n      <span>{line.name}</span>\n      <span className=\"cart-line-date\">{deliveryLabel(line.deliveryDate, locale)}</span>\n      <Price value={line.total} />\n    </li>\n  );\n}\n",
          'src/cart/delivery-label.ts':
            "/** \"Arrives Tue, 6 May\", or \"Ships soon\" while the date is unknown. */\nexport function deliveryLabel(date: Date | null, locale: string): string {\n  if (!date) return 'Ships soon';\n  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(date);\n  return `Arrives ${day}`;\n}\n",
        },
      },
    ],
    checks: green('build', 'lint', 'typecheck', 'unit', 'e2e'),
    requests: [VIEWER, 'lena-acme'],
    requestedHoursAgo: 51,
    decision: 'REVIEW_REQUIRED',
    summary: 'Adds a localized delivery date to every cart line, with "Ships soon" as the fallback.',
  },
  {
    repo: 'acme/storefront',
    number: 489,
    title: 'Load product images when they come into view',
    author: 'lena-acme',
    branch: 'perf/lazy-images',
    hoursAgo: 4,
    labels: [['performance', 'fbca04']],
    body: 'Only the first row of a category loads its images right away.',
    base: { 'src/ui/ProductImage.tsx': 'export function ProductImage({ src, alt }: { src: string; alt: string }) {\n  return <img src={src} alt={alt} width={320} height={320} />;\n}\n' },
    commits: [
      {
        headline: 'Load product images when they come into view',
        hoursAgo: 4,
        changes: {
          'src/ui/ProductImage.tsx':
            "export function ProductImage({ src, alt, eager = false }: { src: string; alt: string; eager?: boolean }) {\n  return <img src={src} alt={alt} width={320} height={320} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} />;\n}\n",
        },
      },
    ],
    checks: [...green('build', 'lint', 'typecheck'), { name: 'unit', workflow: 'CI', state: 'PENDING' }, { name: 'e2e', workflow: 'CI', state: 'PENDING' }],
    requests: ['acme/web'],
    requestedHoursAgo: 4,
    decision: 'REVIEW_REQUIRED',
  },
  {
    repo: 'acme/orders-api',
    number: 131,
    title: 'Retry webhooks with a growing delay',
    author: 'kofi-acme',
    branch: 'fix/webhook-retries',
    hoursAgo: 98,
    labels: [BUG],
    body: 'A shop that was down for a minute lost its webhooks. They are now sent again after 1, 5 and 30 minutes.',
    base: { 'src/webhooks/send.ts': "import { post } from '../http';\nimport type { Webhook } from './types';\n\nexport async function send(hook: Webhook): Promise<void> {\n  await post(hook.url, hook.payload);\n}\n" },
    commits: [
      {
        headline: 'Retry webhooks with a growing delay',
        hoursAgo: 98,
        changes: {
          'src/webhooks/send.ts':
            "import { post } from '../http';\nimport { queue } from '../queue';\nimport type { Webhook } from './types';\n\nconst DELAYS_MINUTES = [1, 5, 30];\n\nexport async function send(hook: Webhook, attempt = 0): Promise<void> {\n  try {\n    await post(hook.url, hook.payload);\n  } catch (error) {\n    const delay = DELAYS_MINUTES[attempt];\n    if (delay === undefined) throw error;\n    await queue.later(delay, 'webhook', { hook, attempt: attempt + 1 });\n  }\n}\n",
        },
      },
    ],
    checks: [{ name: 'integration', workflow: 'Test', state: 'FAILURE', minutes: 6, log: 'Error: connect ECONNREFUSED 127.0.0.1:5432\nError: Process completed with exit code 1.' }, ...green('lint', 'unit')],
    requests: [VIEWER],
    requestedHoursAgo: 97,
    decision: 'REVIEW_REQUIRED',
    summary: 'Sends a failed webhook again after 1, 5 and 30 minutes instead of dropping it.',
  },
  {
    repo: 'acme/storefront',
    number: 471,
    title: 'Format prices with Intl.NumberFormat',
    author: 'kofi-acme',
    branch: 'refactor/price-format',
    hoursAgo: 190,
    labels: [CHORE],
    body: 'Replaces our own rounding and currency signs.',
    base: { 'src/ui/price.ts': "export function price(value: number, currency: string): string {\n  return `${(value / 100).toFixed(2)} ${currency}`;\n}\n" },
    commits: [
      {
        headline: 'Format prices with Intl.NumberFormat',
        hoursAgo: 190,
        changes: { 'src/ui/price.ts': "export function price(value: number, currency: string, locale: string): string {\n  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value / 100);\n}\n" },
      },
    ],
    checks: green('build', 'lint', 'typecheck', 'unit', 'e2e'),
    reviews: [{ by: VIEWER, hoursAgo: 120, state: 'CHANGES_REQUESTED', commit: 0, body: 'Yen has no decimals, so dividing by 100 is wrong there.' }],
    threads: [
      {
        path: 'src/ui/price.ts',
        at: 'format(value / 100)',
        review: 0,
        comments: [{ by: VIEWER, hoursAgo: 120, body: 'Can this use the number of decimals of the currency? `resolvedOptions().maximumFractionDigits` has it.' }],
      },
    ],
    decision: 'CHANGES_REQUESTED',
  },
  {
    repo: 'acme/storefront',
    number: 485,
    title: 'Cache the category tree for five minutes',
    author: VIEWER,
    branch: 'perf/category-cache',
    hoursAgo: 60,
    labels: [['performance', 'fbca04']],
    body: 'The menu asked the API on every page view.',
    base: { 'src/api/categories.ts': "import { get } from './http';\n\nexport const categories = () => get('/categories');\n" },
    commits: [
      {
        headline: 'Cache the category tree for five minutes',
        hoursAgo: 60,
        changes: { 'src/api/categories.ts': "import { cached } from '../lib/cached';\nimport { get } from './http';\n\nexport const categories = cached(() => get('/categories'), { minutes: 5 });\n" },
      },
    ],
    checks: green('build', 'lint', 'typecheck', 'unit', 'e2e'),
    reviews: [{ by: 'ada-acme', hoursAgo: 8, state: 'CHANGES_REQUESTED', commit: 0, body: 'Editors expect a new category to show up right away. Can we clear the cache when one is published?' }],
    decision: 'CHANGES_REQUESTED',
  },
  {
    repo: 'acme/storefront',
    number: 488,
    title: 'Remove the old coupon endpoint',
    author: VIEWER,
    branch: 'chore/remove-coupon-v1',
    hoursAgo: 28,
    labels: [CHORE],
    body: 'Nothing has called it since October.',
    base: { 'src/api/coupons-v1.ts': "import { post } from './http';\n\nexport const redeem = (code: string) => post('/v1/coupons', { code });\n" },
    commits: [{ headline: 'Remove the old coupon endpoint', hoursAgo: 28, changes: { 'src/api/coupons-v1.ts': null } }],
    checks: green('build', 'lint', 'typecheck', 'unit', 'e2e'),
    reviews: [{ by: 'mira-acme', hoursAgo: 20, state: 'APPROVED', commit: 0, body: 'Checked the logs as well: no calls.' }],
    decision: 'APPROVED',
  },
  {
    repo: 'acme/storefront',
    number: 490,
    title: 'Try passkeys for sign-in',
    author: 'ada-acme',
    branch: 'spike/passkeys',
    draft: true,
    conflicts: true,
    hoursAgo: 26,
    labels: [['experiment', 'd4c5f9']],
    body: 'A first try, not ready for review.',
    base: { 'src/auth/sign-in.ts': "export const methods = ['password', 'magic-link'] as const;\n" },
    commits: [{ headline: 'Try passkeys for sign-in', hoursAgo: 26, changes: { 'src/auth/sign-in.ts': "export const methods = ['passkey', 'password', 'magic-link'] as const;\n" } }],
    checks: green('build', 'lint'),
    decision: 'REVIEW_REQUIRED',
  },
  {
    repo: 'acme/orders-api',
    number: 129,
    title: 'Add an index for looking up orders by email',
    author: VIEWER,
    branch: 'perf/order-email-index',
    hoursAgo: 31,
    labels: [['database', '5319e7']],
    body: 'The support search took four seconds.',
    base: {},
    commits: [{ headline: 'Add an index for looking up orders by email', hoursAgo: 31, changes: { 'migrations/0042_order_email_index.sql': 'CREATE INDEX CONCURRENTLY orders_email_idx ON orders (lower(email));\n' } }],
    checks: green('lint', 'unit', 'integration'),
    requests: ['kofi-acme'],
    requestedHoursAgo: 31,
    decision: 'REVIEW_REQUIRED',
  },
  {
    repo: 'acme/orders-api',
    number: 127,
    title: 'Return totals in minor units',
    author: 'lena-acme',
    branch: 'feat/minor-units',
    hoursAgo: 140,
    labels: [FEATURE],
    body: 'Totals are whole numbers now, so nobody has to round.',
    base: { 'src/orders/total.ts': 'export const total = (order: Order) => order.cents / 100;\n' },
    commits: [{ headline: 'Return totals in minor units', hoursAgo: 140, changes: { 'src/orders/total.ts': 'export const total = (order: Order) => order.cents;\n' } }],
    checks: green('lint', 'unit', 'integration'),
    requests: ['kofi-acme'],
    requestedHoursAgo: 139,
    reviews: [{ by: VIEWER, hoursAgo: 90, state: 'APPROVED', commit: 0, body: 'Much better.' }],
    decision: 'REVIEW_REQUIRED',
  },
  {
    repo: 'acme/orders-api',
    number: 133,
    title: 'Bump the queue library from 5.2.0 to 5.3.1',
    author: 'dependabot',
    branch: 'dependabot/npm/queue-5.3.1',
    hoursAgo: 11,
    labels: [['dependencies', '0366d6']],
    body: 'Bumps the queue library from 5.2.0 to 5.3.1.',
    base: { 'package.json': '{\n  "name": "orders-api",\n  "dependencies": {\n    "queue": "5.2.0"\n  }\n}\n' },
    commits: [{ headline: 'Bump the queue library from 5.2.0 to 5.3.1', hoursAgo: 11, changes: { 'package.json': '{\n  "name": "orders-api",\n  "dependencies": {\n    "queue": "5.3.1"\n  }\n}\n' } }],
    checks: green('lint', 'unit', 'integration'),
    decision: 'REVIEW_REQUIRED',
  },
  {
    repo: 'acme/design-tokens',
    number: 58,
    title: 'Raise the contrast of muted text',
    author: 'mira-acme',
    branch: 'fix/muted-contrast',
    hoursAgo: 19,
    labels: [['accessibility', '0e8a16']],
    body: 'Muted text on cards had a contrast of 3.9:1. It is 5.2:1 now.',
    base: { 'tokens/color.json': '{\n  "text-muted": "#8a8f98",\n  "surface-card": "#f6f7f9"\n}\n' },
    commits: [{ headline: 'Raise the contrast of muted text', hoursAgo: 19, changes: { 'tokens/color.json': '{\n  "text-muted": "#6b7078",\n  "surface-card": "#f6f7f9"\n}\n' } }],
    checks: green('build', 'contrast'),
    requests: [VIEWER],
    requestedHoursAgo: 19,
    decision: 'REVIEW_REQUIRED',
    summary: 'Darkens the muted text color so that it passes WCAG AA on cards.',
  },
];

const HISTORY: [repo: string, title: string, author: string][] = [
  ['acme/storefront', 'Keep the filter when going back to a category', 'noah-acme'],
  ['acme/storefront', 'Show a hint when a voucher has expired', 'lena-acme'],
  ['acme/orders-api', 'Log the reason a refund was refused', 'kofi-acme'],
  ['acme/design-tokens', 'Add a spacing step between 16 and 24', 'mira-acme'],
  ['acme/storefront', 'Move the newsletter form to the footer', VIEWER],
  ['acme/orders-api', 'Answer 404 for an order of another customer', 'ada-acme'],
  ['acme/storefront', 'Fix the focus order in the address form', 'mira-acme'],
  ['acme/storefront', 'Update the size guide', 'noah-acme'],
  ['acme/orders-api', 'Split the export into batches', VIEWER],
  ['acme/storefront', 'Announce search results to screen readers', 'lena-acme'],
  ['acme/design-tokens', 'Rename the brand colors', 'mira-acme'],
  ['acme/storefront', 'Stop the banner from moving the page', 'ada-acme'],
];

// Finished pull requests: a few recent ones, and enough older ones for "Load older".
for (let i = 0; i < 48; i++) {
  const [repo, title, author] = HISTORY[i % HISTORY.length];
  const closed = i % 9 === 4;
  const round = Math.floor(i / HISTORY.length);
  PRS.push({
    repo,
    number: { 'acme/storefront': 481, 'acme/orders-api': 126, 'acme/design-tokens': 57 }[repo]! - i,
    title: round ? `${title} (part ${5 - round})` : title,
    author,
    state: closed ? 'CLOSED' : 'MERGED',
    branch: title.toLowerCase().replace(/[^a-z]+/g, '-'),
    hoursAgo: 80 + i * 40,
    endedHoursAgo: 30 + i * 40,
    base: { 'README.md': '# Notes\n' },
    commits: [{ headline: title, hoursAgo: 80 + i * 40, changes: { 'README.md': `# Notes\n\n${title}.\n` } }],
    checks: green('build', 'lint', 'unit'),
    reviews: closed ? [] : [{ by: author === VIEWER ? 'ada-acme' : VIEWER, hoursAgo: 40 + i * 40, state: 'APPROVED', commit: 0, body: '' }],
    decision: closed ? 'REVIEW_REQUIRED' : 'APPROVED',
  });
}
