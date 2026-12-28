import { describe, expect, it } from 'vitest';
import { classify } from '../server/github/classify.ts';
import { AUTHOR, MARKER, ME, T, ctx, makePr, myThread, push, requestTeam, requestUser, review, withChecks, withReviews } from './fixtures/pr.ts';

const labels = (item: ReturnType<typeof classify>) => item.reasons.map((r) => r.label);

describe('classify: first review', () => {
  it('puts a PR requested from me and not reviewed yet in "needs your review", unread', () => {
    const item = classify(makePr({ reviewRequests: { nodes: [requestUser(ME)] } }), ctx());

    expect(item.section).toBe('needs_review');
    expect(item.unread).toBe(true);
  });

  it('treats a request to one of my teams as a request to me', () => {
    const item = classify(makePr({ reviewRequests: { nodes: [requestTeam('acme', 'web')] } }), ctx());

    expect(item.section).toBe('needs_review');
    expect(labels(item)).toContain('team requested');
  });

  it('tells a request by name from one through a team', () => {
    const requested = (r: ReturnType<typeof requestUser> | ReturnType<typeof requestTeam>) => classify(makePr({ reviewRequests: { nodes: [r] } }), ctx()).requestedDirectly;

    expect(requested(requestUser(ME))).toBe(true);
    expect(requested(requestTeam('acme', 'web'))).toBe(false);
  });

  it.each([
    ['a collaborator on a branch of the repository', { authorAssociation: 'COLLABORATOR' }, true],
    ['a collaborator from a fork', { authorAssociation: 'COLLABORATOR', isCrossRepository: true }, false],
    ['someone without write access', { authorAssociation: 'CONTRIBUTOR' }, false],
  ])('trusts %s: %o', (_, over, trusted) => {
    expect(classify(makePr(over), ctx()).authorCanBeTrusted).toBe(trusted);
  });

  it('does not count my scheduled-pr-review comments as my review', () => {
    const pr = withReviews(makePr({ reviewRequests: { nodes: [requestUser(ME)] } }), review('COMMENTED', 'c2', 3, { body: `${MARKER} round=1 -->\nBot findings` }));

    const item = classify(pr, ctx());

    expect(item.section).toBe('needs_review');
    expect(labels(item)).toContain('bot first pass');
  });

  it('counts marked reviews as mine when the bot setting is off', () => {
    const pr = withReviews(makePr(), review('COMMENTED', 'c2', 3, { body: `${MARKER} round=1 -->` }));

    expect(classify(pr, ctx({ treatBotAsAutomated: false })).section).toBe('waiting_author');
  });
});

describe('classify: re-review', () => {
  const changesRequested = () => withReviews(makePr(), review('CHANGES_REQUESTED', 'c2', 3));

  it('asks for a re-review when the author pushes after my change request', () => {
    const item = classify(push(changesRequested(), 'c3', 4), ctx());

    expect(item.section).toBe('rereview');
    expect(labels(item)).toContain('1 new commit');
  });

  it('counts the replies the author gave since my review', () => {
    const pr = changesRequested();
    pr.reviewThreads = { totalCount: 2, nodes: [myThread([[AUTHOR, 4]]), myThread([[AUTHOR, 5]], { day: 3.5 })] };

    expect(labels(classify(pr, ctx()))).toContain('2 replies');
  });

  it('keeps waiting on the author when only the base branch was merged in', () => {
    const item = classify(push(changesRequested(), 'm3', 4, { merge: true }), ctx());

    expect(item.section).toBe('waiting_author');
    expect(labels(item)).toContain('+1 merge');
  });

  it('flags a force push that removed the commit I reviewed', () => {
    const pr = withReviews(makePr({ timelineItems: { nodes: [{ __typename: 'HeadRefForcePushedEvent', createdAt: T(4) }] } }), review('CHANGES_REQUESTED', 'gone', 3));

    const item = classify(pr, ctx());

    expect(item.section).toBe('rereview');
    expect(labels(item)).toContain('force-pushed since your review');
  });

  it('asks for a re-review when the author replies to my thread', () => {
    const pr = withReviews(makePr({ reviewThreads: { totalCount: 1, nodes: [myThread([[AUTHOR, 4]])] } }), review('COMMENTED', 'c2', 3));

    const item = classify(pr, ctx());

    expect(item.section).toBe('rereview');
    expect(labels(item)).toContain('1 reply');
  });

  it('moves my approval back to re-review when the PR changes after it', () => {
    const approved = withReviews(makePr(), review('APPROVED', 'c2', 3));

    expect(classify(approved, ctx()).section).toBe('approved_by_me');
    const changed = classify(push(approved, 'c3', 4), ctx());
    expect(changed.section).toBe('rereview');
    expect(labels(changed)).toContain('changed since your approval');
  });
});

describe('classify: merge readiness and own PRs', () => {
  const approvedClean = () => makePr({ reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN' });

  it('lists an approved, green, conflict-free PR as ready to merge', () => {
    expect(classify(approvedClean(), ctx()).section).toBe('ready_to_merge');
  });

  it('does not list it as ready while a check fails', () => {
    const item = classify(withChecks(approvedClean(), 'FAILURE'), ctx());

    expect(item.section).toBe('other');
    expect(labels(item)).toContain('1 check failing');
  });

  it('puts my own PR with requested changes under "action needed"', () => {
    const item = classify(makePr({ author: { login: ME }, reviewDecision: 'CHANGES_REQUESTED' }), ctx());

    expect(item.section).toBe('mine_action');
    expect(labels(item)[0]).toBe('changes requested');
  });
});

describe('classify: unread', () => {
  it('is read after I opened it, and unread again after a new push', () => {
    const seen = { seenAt: T(5), headSha: 'c2' };
    const pr = makePr();

    expect(classify(pr, ctx({ seen })).unread).toBe(false);
    expect(classify(push(pr, 'c3', 6), ctx({ seen })).unread).toBe(true);
  });
});

describe('my pending comments', () => {
  const pendingThread = () => {
    const t = myThread();
    t.first.nodes[0].state = 'PENDING';
    t.last.nodes[0].state = 'PENDING';
    return t;
  };

  it('do not count as threads', () => {
    const item = classify(makePr({ reviewThreads: { totalCount: 2, nodes: [myThread(), pendingThread()] } }), ctx());

    expect(item).toMatchObject({ unresolvedThreads: 1, totalThreads: 1 });
    expect(item.myThreads.total).toBe(1);
  });

  it('do not hide an author reply that my pending reply follows', () => {
    const t = myThread([[AUTHOR, 4], [ME, 5]]);
    t.last.nodes[2].state = 'PENDING';

    expect(classify(makePr({ reviewThreads: { totalCount: 1, nodes: [t] } }), ctx()).myThreads.replied).toBe(1);
  });
});
