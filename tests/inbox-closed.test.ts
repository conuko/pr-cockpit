import { describe, expect, it } from 'vitest';
import { closedSince } from '../server/github/inbox.ts';

const cached = (entries: [number, string][]) => new Map(entries.map(([n, updatedAt]) => [n, { updatedAt }]));

describe('closedSince', () => {
  it('treats a cached PR missing from a complete list as closed', () => {
    const page = [{ number: 1, updatedAt: '2026-12-20T10:00:00Z' }];

    expect(closedSince(cached([[1, '2026-12-20T10:00:00Z'], [2, '2026-12-01T10:00:00Z']]), page, false)).toEqual([2]);
  });

  it('keeps a missing PR older than the page when more open PRs exist', () => {
    const page = [
      { number: 1, updatedAt: '2026-12-20T10:00:00Z' },
      { number: 3, updatedAt: '2026-12-10T10:00:00Z' },
    ];

    expect(closedSince(cached([[2, '2026-11-01T10:00:00Z']]), page, true)).toEqual([]);
  });

  it('closes a missing PR updated after the page oldest entry even when more open PRs exist', () => {
    const page = [
      { number: 1, updatedAt: '2026-12-20T10:00:00Z' },
      { number: 3, updatedAt: '2026-12-10T10:00:00Z' },
    ];

    expect(closedSince(cached([[2, '2026-12-15T10:00:00Z']]), page, true)).toEqual([2]);
  });
});
