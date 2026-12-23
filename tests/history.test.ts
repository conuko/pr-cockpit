import { describe, expect, it } from 'vitest';
import { afterSearchBatch, mergeHistory, type HistorySource } from '../server/github/history.ts';
import type { PrListItem } from '../shared/types.ts';
import { withHistory } from '../web/src/lib/inbox.ts';
import { T } from './fixtures/pr.ts';

const pr = (id: string, day: number, over: Partial<PrListItem> = {}) => ({ id, updatedAt: T(day), ...over }) as PrListItem;

/** A source on GitHub holding `prs`, last updated first, that answers in batches of `batch`. */
function source(key: string, prs: PrListItem[], { batch = 2 } = {}): HistorySource {
  return {
    key,
    label: key,
    async fetch({ after }) {
      const start = after ? Number(after) : 0;
      const at = (n: number) => (n < prs.length ? { after: String(n) } : null);
      const rows = prs.slice(start, start + batch).map((item, i) => ({ item, next: at(start + i + 1) }));
      return { rows, end: at(start + rows.length) };
    },
  };
}

const NONE = new Set<string>();
const ids = (page: { items: PrListItem[] }) => page.items.map((i) => i.id);

async function allPages(sources: HistorySource[], size: number) {
  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = await mergeHistory(sources, cursor, NONE, size);
    pages.push(ids(page));
    cursor = page.next ?? undefined;
  } while (cursor && pages.length < 20);
  return pages;
}

describe('mergeHistory', () => {
  it('pages through several sources in one order, without gaps or repeats', async () => {
    const busy = source('busy', [pr('b1', 20), pr('b2', 18), pr('b3', 16), pr('b4', 14), pr('b5', 2)]);
    const quiet = source('quiet', [pr('q1', 17), pr('q2', 3)]);

    expect(await allPages([busy, quiet], 3)).toEqual([
      ['b1', 'b2', 'q1'],
      ['b3', 'b4', 'q2'],
      ['b5'],
    ]);
  });

  it('fills the page with PRs the inbox does not show yet, and still returns the ones it does', async () => {
    const repo = source('repo', [pr('recent1', 20), pr('recent2', 19), pr('recent3', 18), pr('old1', 5), pr('old2', 4), pr('old3', 3)]);

    const page = await mergeHistory([repo], undefined, new Set(['recent1', 'recent2', 'recent3']), 2);

    expect(ids(page)).toEqual(['recent1', 'recent2', 'recent3', 'old1', 'old2']);
  });

  it('lists a PR once when two searches find it', async () => {
    const both = pr('both', 10);

    const page = await mergeHistory([source('involves', [both, pr('a', 9)]), source('reviewed', [both, pr('b', 8)])], undefined, NONE, 5);

    expect(ids(page)).toEqual(['both', 'a', 'b']);
  });

  it('reports a source that fails, serves the others, and reads it on the next page', async () => {
    const flaky = source('acme/flaky', [pr('f1', 9)]);
    const down: HistorySource = { ...flaky, fetch: () => Promise.reject(new Error('Bad gateway')) };
    const fine = source('acme/fine', [pr('ok', 10)]);

    const first = await mergeHistory([down, fine], undefined, NONE, 5);
    const second = await mergeHistory([flaky, fine], first.next!, NONE, 5);

    expect(ids(first)).toEqual(['ok']);
    expect(first.errors).toEqual(['acme/flaky: Bad gateway']);
    expect(ids(second)).toEqual(['f1']);
    expect(second.next).toBeNull();
  });
});

describe('afterSearchBatch', () => {
  const last = { cursor: 'c50', updatedAt: T(10) };

  it('starts a new search at the last date, so it gets past the 1,000 results of one search', () => {
    expect(afterSearchBatch({ after: 'c10', until: T(12) }, last, true)).toEqual({ after: null, until: T(10) });
  });

  it('pages on by cursor when the date did not move, instead of repeating the same search', () => {
    expect(afterSearchBatch({ after: null, until: T(10) }, last, true)).toEqual({ after: 'c50', until: T(10) });
  });

  it('ends with the last batch', () => {
    expect(afterSearchBatch({ after: null }, last, false)).toBeNull();
  });
});

describe('withHistory', () => {
  it('adds loaded PRs and keeps the polled version of one the inbox has too', () => {
    const reopened = pr('PR_1', 20, { state: 'OPEN' });

    const merged = withHistory([reopened], [pr('PR_1', 5, { state: 'CLOSED' }), pr('PR_2', 4, { state: 'CLOSED' })]);

    expect(merged.map((i) => [i.id, i.state])).toEqual([
      ['PR_1', 'OPEN'],
      ['PR_2', 'CLOSED'],
    ]);
  });
});
