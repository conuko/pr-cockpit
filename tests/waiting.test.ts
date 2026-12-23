import { describe, expect, it } from 'vitest';
import { classify } from '../server/github/classify.ts';
import { ctx, makePr, myThread, push, requestTeam, requestUser, review, T, withReviews } from './fixtures/pr.ts';

const requested = (day: number, who: ReturnType<typeof requestUser | typeof requestTeam> = requestUser()) => ({ __typename: 'ReviewRequestedEvent' as const, createdAt: T(day), ...who });

describe('waitingSince', () => {
  it('counts a first review from the latest request to the viewer', () => {
    const pr = makePr({ reviewRequests: { nodes: [requestUser()] }, timelineItems: { nodes: [requested(1), requested(4)] } });

    const item = classify(pr, ctx());

    expect(item.section).toBe('needs_review');
    expect(item.waitingSince).toBe(T(4));
  });

  it('ignores requests to other people', () => {
    const pr = makePr({ reviewRequests: { nodes: [requestUser()] }, timelineItems: { nodes: [requested(1), requested(5, requestUser('bob'))] } });

    expect(classify(pr, ctx()).waitingSince).toBe(T(1));
  });

  it("counts a request to the viewer's team, not one to a team of the same name elsewhere", () => {
    const pr = makePr({
      reviewRequests: { nodes: [requestTeam('acme', 'web')] },
      timelineItems: { nodes: [requested(2, requestTeam('acme', 'web')), requested(5, requestTeam('other-org', 'web'))] },
    });

    expect(classify(pr, ctx()).waitingSince).toBe(T(2));
  });

  it('counts a re-review from the first push after the viewer reviewed', () => {
    let pr = withReviews(makePr(), review('COMMENTED', 'c2', 3));
    pr = push(push(pr, 'c3', 5), 'c4', 8);

    const item = classify(pr, ctx());

    expect(item.section).toBe('rereview');
    expect(item.waitingSince).toBe(T(5));
  });

  it('counts a re-review from an author reply that came before any push', () => {
    let pr = withReviews(makePr({ reviewThreads: { totalCount: 1, nodes: [myThread([['alice', 4]])] } }), review('COMMENTED', 'c2', 3));
    pr = push(pr, 'c3', 6);

    expect(classify(pr, ctx()).waitingSince).toBe(T(4));
  });

  it('has no wait for PRs that are not waiting on the viewer', () => {
    const pr = withReviews(makePr(), review('APPROVED', 'c2', 3));

    expect(classify(pr, ctx()).waitingSince).toBeNull();
  });
});
