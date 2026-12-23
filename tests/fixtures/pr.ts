// Builders for raw GraphQL pull requests, as classify() receives them.
import type { ClassifyContext, RawPr, RawReview, RawThread } from '../../server/github/classify.ts';

export const ME = 'me';
export const AUTHOR = 'alice';
export const MARKER = '<!-- scheduled-pr-review';

export const T = (day: number, hour = 10) => `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`;

const commitNode = (oid: string, day: number, parents = 1) => ({ commit: { oid, committedDate: T(day), parents: { totalCount: parents } } });

function rollup(state: string): RawPr['headCommit']['nodes'][number]['commit']['statusCheckRollup'] {
  const failing = state === 'FAILURE' ? 1 : 0;
  return {
    state,
    contexts: {
      totalCount: 2,
      checkRunCountsByState: [
        { state: 'SUCCESS', count: 2 - failing },
        { state: 'FAILURE', count: failing },
      ],
      statusContextCountsByState: [],
    },
  };
}

/** An open PR by alice with two commits (c1, c2), green checks, no reviews and no requests. */
export function makePr(over: Partial<RawPr> = {}): RawPr {
  return {
    id: 'PR_1',
    number: 7,
    title: 'Add store hours to the basket',
    url: 'https://github.com/acme/shop/pull/7',
    isDraft: false,
    state: 'OPEN',
    createdAt: T(1),
    updatedAt: T(2),
    mergedAt: null,
    closedAt: null,
    headRefName: 'feat/store-hours',
    baseRefName: 'main',
    headRefOid: 'c2',
    isCrossRepository: false,
    additions: 40,
    deletions: 3,
    changedFiles: 2,
    reviewDecision: 'REVIEW_REQUIRED',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BLOCKED',
    totalCommentsCount: 0,
    author: { login: AUTHOR, avatarUrl: '' },
    labels: { nodes: [{ name: 'checkout', color: '0e8a16' }] },
    reviewRequests: { nodes: [] },
    reviews: { nodes: [] },
    reviewThreads: { totalCount: 0, nodes: [] },
    commits: { totalCount: 2, nodes: [commitNode('c1', 1), commitNode('c2', 2)] },
    headCommit: { nodes: [{ commit: { oid: 'c2', statusCheckRollup: rollup('SUCCESS') } }] },
    timelineItems: { nodes: [] },
    ...over,
  };
}

/** Adds a commit on top of the branch and moves the head to it. */
export function push(pr: RawPr, oid: string, day: number, { merge = false } = {}): RawPr {
  return {
    ...pr,
    headRefOid: oid,
    updatedAt: T(day),
    commits: { totalCount: pr.commits.totalCount + 1, nodes: [...pr.commits.nodes, commitNode(oid, day, merge ? 2 : 1)] },
    headCommit: { nodes: [{ commit: { ...pr.headCommit.nodes[0].commit, oid } }] },
  };
}

export function withChecks(pr: RawPr, state: 'SUCCESS' | 'FAILURE'): RawPr {
  return { ...pr, headCommit: { nodes: [{ commit: { oid: pr.headRefOid, statusCheckRollup: rollup(state) } }] } };
}

let reviewSeq = 0;
export function review(state: RawReview['state'], commitOid: string, day: number, { login = ME, body = '' } = {}): RawReview {
  return { id: `R_${++reviewSeq}`, state, submittedAt: T(day), body, author: { login, avatarUrl: '' }, commit: { oid: commitOid } };
}

export function withReviews(pr: RawPr, ...reviews: RawReview[]): RawPr {
  return { ...pr, reviews: { nodes: [...pr.reviews.nodes, ...reviews] } };
}

export const requestUser = (login = ME) => ({ requestedReviewer: { __typename: 'User' as const, login, avatarUrl: '' } });
export const requestTeam = (org: string, slug: string) => ({
  requestedReviewer: { __typename: 'Team' as const, slug, name: slug, organization: { login: org } },
});

/** A thread I started; `replies` are later comments as [login, day]. */
export function myThread(replies: [string, number][] = [], { resolved = false, day = 3 } = {}): RawThread {
  const comments = [{ author: { login: ME }, createdAt: T(day) }, ...replies.map(([login, d]) => ({ author: { login }, createdAt: T(d) }))];
  return {
    id: `TH_${comments.length}_${day}`,
    isResolved: resolved,
    isOutdated: false,
    path: 'src/basket.ts',
    first: { nodes: [{ author: { login: ME }, body: 'Please handle the closed-store case.', createdAt: T(day), pullRequestReview: null }] },
    last: { totalCount: comments.length, nodes: comments.slice(-3) },
  };
}

export function ctx(over: Partial<ClassifyContext> = {}): ClassifyContext {
  return { me: ME, myTeams: ['acme/web'], botMarker: MARKER, treatBotAsAutomated: true, botState: null, seen: null, repo: 'acme/shop', ...over };
}
