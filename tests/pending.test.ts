import { describe, expect, it } from 'vitest';
import type { StoredDraft } from '../server/github/actions.ts';
import { planPull, staleReviewIds, toRemoteComments, withPrLock, type PendingReview, type RemoteComment } from '../server/github/pending.ts';

function draft(over: Partial<StoredDraft>): StoredDraft {
  return {
    id: 'd1', repo: 'acme/shop', number: 7, path: 'src/a.ts', line: 12, startLine: null, side: 'RIGHT', body: 'Rename this.',
    source: 'me', findingId: null, createdAt: '', ghCommentId: null, ghReviewId: null, syncError: null, ...over,
  };
}
const comment = (over: Partial<RemoteComment>): RemoteComment => ({ id: 'C1', body: 'Rename this.', path: 'src/a.ts', line: 12, startLine: null, side: 'RIGHT', ...over });
const pending = (comments: RemoteComment[], id = 'R1'): PendingReview => ({ id, body: '', comments, replies: 0 });

describe('planPull', () => {
  it('imports comments started on github.com and leaves linked ones alone', () => {
    const local = [draft({ ghCommentId: 'C1', ghReviewId: 'R1' })];

    const plan = planPull(local, pending([comment({}), comment({ id: 'C2', body: 'Typo', line: 3 })]), new Set());

    expect(plan.imports.map((c) => c.id)).toEqual(['C2']);
    expect(plan.updates).toEqual([]);
    expect(plan.removals).toEqual([]);
  });

  it('takes a body edited on github.com', () => {
    const plan = planPull([draft({ ghCommentId: 'C1', ghReviewId: 'R1' })], pending([comment({ body: 'Rename this, please.' })]), new Set());

    expect(plan.updates).toEqual([{ id: 'd1', body: 'Rename this, please.' }]);
  });

  it('keeps an edit made here that GitHub never got', () => {
    const local = [draft({ body: 'Rename this, please.', ghCommentId: 'C1', ghReviewId: 'R1', syncError: 'offline' })];

    expect(planPull(local, pending([comment({})]), new Set()).updates).toEqual([]);
  });

  it('drops drafts whose review was submitted on github.com, as posted', () => {
    const plan = planPull([draft({ ghCommentId: 'C1', ghReviewId: 'R1' })], null, new Set(['R1']));

    expect(plan.removals).toEqual([{ id: 'd1', posted: true }]);
  });

  it('drops drafts whose comment was deleted there, as not posted', () => {
    const plan = planPull([draft({ ghCommentId: 'C1', ghReviewId: 'R1' })], pending([]), new Set());

    expect(plan.removals).toEqual([{ id: 'd1', posted: false }]);
  });

  it('never touches drafts that were not on GitHub yet', () => {
    const plan = planPull([draft({})], null, new Set());

    expect(plan).toEqual({ imports: [], updates: [], removals: [] });
  });
});

describe('toRemoteComments', () => {
  const raw = (over: Partial<Parameters<typeof toRemoteComments>[0][number]>) => ({
    id: 'C1', body: 'b', path: 'src/a.ts', line: 16, startLine: null, originalLine: 16, originalStartLine: null, subjectType: 'LINE' as const, replyTo: null, ...over,
  });
  const thread = (id: string, diffSide: 'LEFT' | 'RIGHT') => ({ diffSide, comments: { nodes: [{ id }] } });

  it('places a range on deleted lines on the left side', () => {
    const { comments } = toRemoteComments([raw({ startLine: 12, originalStartLine: 12 })], [thread('C1', 'LEFT')]);

    expect(comments[0]).toMatchObject({ line: 16, startLine: 12, side: 'LEFT' });
  });

  it('keeps the original lines of an outdated comment', () => {
    const { comments } = toRemoteComments([raw({ line: null, originalStartLine: 14 })], [thread('C1', 'RIGHT')]);

    expect(comments[0]).toMatchObject({ line: 16, startLine: 14 });
  });

  it('gives a whole-file comment no line', () => {
    const { comments } = toRemoteComments([raw({ subjectType: 'FILE', line: null, originalLine: 1 })], [thread('C1', 'RIGHT')]);

    expect(comments[0]).toMatchObject({ line: null, startLine: null });
  });

  it('counts pending replies instead of turning them into new comments', () => {
    const res = toRemoteComments([raw({}), raw({ id: 'C2', replyTo: { id: 'C1' } })], [thread('C1', 'RIGHT')]);

    expect(res.comments.map((c) => c.id)).toEqual(['C1']);
    expect(res.replies).toBe(1);
  });
});

describe('staleReviewIds', () => {
  it('names linked reviews that are no longer the pending one', () => {
    const local = [draft({ ghCommentId: 'C1', ghReviewId: 'R0' }), draft({ id: 'd2', ghCommentId: 'C2', ghReviewId: 'R1' })];

    expect(staleReviewIds(local, pending([], 'R1'))).toEqual(['R0']);
  });
});

describe('withPrLock', () => {
  it('runs one step per PR at a time, in order, even after a failure', async () => {
    const log: string[] = [];
    const step = (name: string, ms: number, fail = false) => () =>
      new Promise<void>((resolve, reject) => {
        log.push(`start ${name}`);
        setTimeout(() => {
          log.push(`end ${name}`);
          fail ? reject(new Error(name)) : resolve();
        }, ms);
      });

    const a = withPrLock('acme/shop', 7, step('a', 20, true));
    const b = withPrLock('acme/shop', 7, step('b', 1));
    await expect(a).rejects.toThrow('a');
    await b;

    expect(log).toEqual(['start a', 'end a', 'start b', 'end b']);
  });
});
