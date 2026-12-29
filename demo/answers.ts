// What "Claude" says in the demo. The texts are about storefront pull request 482, written by hand.
import type { CiAnalysis, PrSummary, RereviewBrief, ReviewResult } from '../shared/types.ts';

export const SUMMARY: PrSummary = {
  oneLiner: 'Holds the items of a cart for 15 minutes before the payment starts, and releases them when it is declined.',
  summary: [
    'Checkout calls the new `reserveStock` before it charges the customer, so two people can no longer pay for the last item.',
    'An item that sold out in the meantime stops the checkout with `out-of-stock`, before any money moves.',
    'A declined payment gives the held items back through `releaseStock`.',
    'The stock client gains `post` and `delete`, which share the retry and timeout rules of `get`.',
  ],
  risk: 'medium',
  areas: ['checkout', 'stock client', 'docs'],
  reviewFocus: [
    '`src/checkout/checkout.ts`: what happens to the reservation when `createPayment` throws instead of answering.',
    '`src/api/stock-client.ts`: `post` is retried now, and a reservation is not safe to send twice.',
  ],
};

export const rereview = (threads: string[]): RereviewBrief => ({
  whatChanged: [
    'A declined payment now releases the held items before the error is thrown.',
    'The hold time moved to `config.ts` and went from 30 to 15 minutes.',
    'A new test checks that the quantity of every line is held.',
  ],
  comments: [
    { threadId: threads[0], status: 'partial', note: '`checkout.ts:27` releases on a declined payment, but not when `createPayment` throws.' },
    { threadId: threads[1], status: 'addressed', note: '`config.ts:5` sets 15 minutes, and the cart page reads the same constant.' },
  ],
  newConcerns: ['The end-to-end checkout test fails: its mock API does not know the new `/reservations` route.'],
});

/** `line` finds the line of a text in a file at the PR head. */
export function review(line: (path: string, text: string) => number): ReviewResult {
  return {
    verdict: 'Needs changes',
    summary: 'The change closes the overselling gap and is easy to follow. One path still leaks a reservation, and a retried request can hold the same items twice.',
    findings: [
      {
        severity: 'P1',
        title: 'Items stay held when the payment request fails',
        file: 'src/checkout/checkout.ts',
        line: line('src/checkout/checkout.ts', 'const payment = await createPayment({'),
        startLine: null,
        side: 'RIGHT',
        symbol: 'checkout',
        axis: 'correctness',
        evidence: 'Only a payment that answers with another status than "authorized" releases the items. A timeout or a network error makes `createPayment` throw, and `releaseStock` is never reached.',
        impact: 'During a payment outage every attempt locks its items for 15 minutes, so products look sold out although nobody bought them.',
        recommendation: 'Wrap the payment in try/catch and release the reservation in both cases.',
        confidence: 'high',
        suggestedComment: 'If `createPayment` throws, for example on a timeout, the items stay held for the full 15 minutes. Could we release the reservation in a `catch` as well, so that both ways to fail give the stock back?',
        suggestion: null,
      },
      {
        severity: 'P2',
        title: 'A retried POST can hold the same items twice',
        file: 'src/api/stock-client.ts',
        line: line('src/api/stock-client.ts', "request('POST', path, body)"),
        startLine: null,
        side: 'RIGHT',
        symbol: 'stockClient.post',
        axis: 'correctness',
        evidence: '`request` repeats every method after a 5xx answer. The stock service may have stored the first reservation before it failed.',
        impact: 'Some orders hold twice the quantity, and only one of the two reservations is ever released.',
        recommendation: 'Send an idempotency key, or do not retry POST.',
        confidence: 'medium',
        suggestedComment: 'POST is retried after a 5xx, so one checkout can end up with two reservations. Could we send the order id as an `Idempotency-Key`?',
        suggestion: null,
      },
      {
        severity: 'P3',
        title: 'The hold time needs its unit in the docs',
        file: 'docs/checkout.md',
        line: line('docs/checkout.md', 'The stock service holds the items.'),
        startLine: null,
        side: 'RIGHT',
        symbol: null,
        axis: 'docs',
        evidence: 'The page says that items are held, but not for how long.',
        impact: 'Support has to look into the code to answer customers.',
        recommendation: 'Name the 15 minutes.',
        confidence: 'high',
        suggestedComment: 'Could we name the 15 minutes here? Support gets asked about it.',
        suggestion: '2. The stock service holds the items for 15 minutes.',
      },
    ],
    reportMarkdown: `## Verdict: needs changes

The change does what issue 455 asks for: the last item can no longer be sold twice.

| Severity | Finding | Where |
| --- | --- | --- |
| P1 | Items stay held when the payment request fails | \`src/checkout/checkout.ts\` |
| P2 | A retried POST can hold the same items twice | \`src/api/stock-client.ts\` |
| P3 | The hold time needs its unit in the docs | \`docs/checkout.md\` |

### What is good

- Out-of-stock is reported before any money moves.
- The hold time has one source, shared with the cart page.

### Not checked

The app was not started, so the checkout page itself was not tested.`,
  };
}

/** The review of storefront pull request 487, which Claude did on its own. */
export const DELIVERY_REVIEW: ReviewResult = {
  verdict: 'Needs changes',
  summary: 'Small and well contained. The date is formatted in the time zone of the browser, which can show the wrong day.',
  findings: [
    {
      severity: 'P2',
      title: 'The delivery date can be a day off',
      file: 'src/cart/delivery-label.ts',
      line: 4,
      startLine: null,
      side: 'RIGHT',
      symbol: 'deliveryLabel',
      axis: 'correctness',
      evidence: '`Intl.DateTimeFormat` uses the time zone of the browser. A date stored as midnight UTC is still the day before in New York.',
      impact: 'Customers west of London see their order arriving a day early.',
      recommendation: "Pass `timeZone: 'UTC'`.",
      confidence: 'high',
      suggestedComment: "The dates come as midnight UTC, so west of London this shows the day before. Could we format them with `timeZone: 'UTC'`?",
      suggestion: "  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(date);",
    },
    {
      severity: 'P3',
      title: '"Ships soon" is not translated',
      file: 'src/cart/delivery-label.ts',
      line: 3,
      startLine: null,
      side: 'RIGHT',
      symbol: 'deliveryLabel',
      axis: 'i18n',
      evidence: 'The date follows `locale`, but both texts around it are fixed English.',
      impact: 'Shops in other languages mix two languages in one line.',
      recommendation: 'Take both texts from the translations.',
      confidence: 'medium',
      suggestedComment: 'Should "Ships soon" and "Arrives" come from the translations as well?',
      suggestion: null,
    },
  ],
  reportMarkdown: '',
};

export const CI: CiAnalysis = {
  verdict: 'caused_by_pr',
  summary: "The checkout test's mock API does not know the new /reservations route.",
  cause: 'Checkout now asks the stock service for a reservation before it pays. The mock API of the end-to-end tests answers 404 there, `reserveStock` reads `id` from an empty body and throws, and the thank-you page never appears.',
  evidence: ['[mock-api] POST /reservations 404 no handler for this route', "[browser] Uncaught CheckoutError: TypeError: Cannot read properties of null (reading 'id')"],
  fix: 'Add a handler for POST /reservations to the mock API. `reserveStock` should also treat every status other than 201 as an error, not only 409.',
  locations: [{ path: 'src/checkout/reserve-stock.ts', line: 24 }],
};

export const CHAT = `The order of the calls is safe: the items are held **before** the customer is charged, so a sold-out item never costs anyone money.

Two places deserve a closer look:

1. \`createPayment\` can throw. Then \`releaseStock\` is skipped and the items stay held for 15 minutes.
2. \`post\` is retried after a 5xx answer, which can hold the same items twice.

For the first one, you could write:

\`\`\`review-comment path=src/checkout/checkout.ts line=19
If \`createPayment\` throws, the items stay held until they expire. Could we release them in a \`catch\` too?
\`\`\``;
