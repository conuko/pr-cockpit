import { describe, expect, it } from 'vitest';
import { classify } from '../server/github/classify.ts';
import { matchesQuery } from '../web/src/lib/query.ts';
import { splitReviewComments } from '../web/src/lib/reviewComments.ts';
import { shortAge } from '../web/src/lib/time.ts';
import { snoozePresets } from '../web/src/lib/triage.ts';
import { ctx, makePr, withChecks } from './fixtures/pr.ts';

describe('inbox filter', () => {
  const item = classify(makePr(), ctx());

  it('matches free text against the number, title and branch', () => {
    expect(matchesQuery(item, '#7')).toBe(true);
    expect(matchesQuery(item, 'store-hours basket')).toBe(true);
    expect(matchesQuery(item, 'payments')).toBe(false);
  });

  it('narrows by author and label qualifiers', () => {
    expect(matchesQuery(item, 'author:alice label:checkout')).toBe(true);
    expect(matchesQuery(item, 'author:bob')).toBe(false);
  });

  it('narrows to the account a PR is seen through', () => {
    expect(matchesQuery(item, 'account:me')).toBe(true);
    expect(matchesQuery(item, 'account:octocat')).toBe(false);
  });

  it('finds PRs with failing checks via is:failing', () => {
    const failing = classify(withChecks(makePr(), 'FAILURE'), ctx());

    expect(matchesQuery(failing, 'is:failing')).toBe(true);
    expect(matchesQuery(item, 'is:failing')).toBe(false);
  });
});

describe('review-comment blocks in chat answers', () => {
  it('splits an answer into text and comment cards with their location', () => {
    const text = 'Two issues:\n\n```review-comment path=src/a.ts line=12 start_line=10\nUse `const` here.\n```\n\nThat is all.';

    expect(splitReviewComments(text)).toEqual([
      { kind: 'md', text: 'Two issues:\n\n' },
      { kind: 'rc', path: 'src/a.ts', line: 12, startLine: 10, side: 'RIGHT', body: 'Use `const` here.' },
      { kind: 'md', text: '\n\nThat is all.' },
    ]);
  });

  it('reads quoted paths and the left side', () => {
    const [rc] = splitReviewComments('```review-comment path="docs/Store hours.md" line=3 side=LEFT\nTypo.\n```');

    expect(rc).toMatchObject({ kind: 'rc', path: 'docs/Store hours.md', line: 3, side: 'LEFT' });
  });

  it('shows a block that is still streaming as a card', () => {
    const [, rc] = splitReviewComments('Look:\n```review-comment path=a.ts line=3\nThis is half wri');

    expect(rc).toMatchObject({ kind: 'rc', path: 'a.ts', body: 'This is half wri' });
  });
});

describe('snoozePresets', () => {
  const until = (now: Date, label: RegExp) => new Date(snoozePresets(now).find((p) => label.test(p.label))!.until!);

  it('snoozes "until Monday" to the next Monday morning, a full week away on a Monday', () => {
    const monday = new Date(2026, 11, 7, 15, 0);

    expect(until(monday, /Monday/)).toEqual(new Date(2026, 11, 14, 9, 0));
  });

  it('snoozes from a Sunday to the next day', () => {
    expect(until(new Date(2026, 11, 13, 22, 0), /Monday/)).toEqual(new Date(2026, 11, 14, 9, 0));
  });
});

describe('shortAge', () => {
  it('rounds waits into the unit a reviewer reads at a glance', () => {
    const now = Date.parse('2026-12-21T12:00:00Z');

    expect(shortAge('2026-12-21T11:15:00Z', now)).toBe('45m');
    expect(shortAge('2026-12-21T07:00:00Z', now)).toBe('5h');
    expect(shortAge('2026-12-18T12:00:00Z', now)).toBe('3d');
    expect(shortAge('2026-11-23T12:00:00Z', now)).toBe('4w');
  });
});
