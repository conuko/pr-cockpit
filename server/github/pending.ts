// Drafts mirrored into the viewer's pending review on GitHub, so they show on github.com too and a
// review started there turns up here. Local drafts stay the source of truth: a failed sync never
// loses one, it only keeps it local (it then goes into the review body when submitted).
import { db, getSettings } from '../db.ts';
import { httpError } from '../errors.ts';
import { forRepo, splitRepo } from './client.ts';
import { deleteDraft, getDraft, listDrafts, setDraftSync, setReviewBody, getReviewBody, upsertDraft, type StoredDraft } from './actions.ts';
import { invalidatePrDetail } from './pr.ts';

export interface RemoteComment {
  id: string;
  body: string;
  path: string;
  line: number | null;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
}

export interface PendingReview {
  id: string;
  body: string;
  comments: RemoteComment[];
  /** Pending replies to existing threads. Drafts can't express those, so they stay on github.com. */
  replies: number;
}

export interface PendingState {
  prId: string;
  headOid: string;
  review: PendingReview | null;
}

const PENDING_QUERY = /* GraphQL */ `
  query PendingReview($owner: String!, $name: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        id
        headRefOid
        reviews(states: PENDING, first: 1) {
          nodes {
            id
            body
            comments(first: 100, after: $after) {
              pageInfo { hasNextPage endCursor }
              nodes { id body path line startLine originalLine originalStartLine subjectType replyTo { id } }
            }
          }
        }
        # Only threads know the side of the diff. Pending ones are the newest.
        reviewThreads(last: 100) { nodes { diffSide comments(first: 1) { nodes { id } } } }
      }
    }
  }
`;
const REVIEW_STATE_QUERY = /* GraphQL */ `
  query ReviewState($id: ID!) {
    node(id: $id) { ... on PullRequestReview { state } }
  }
`;
const ADD_REVIEW = /* GraphQL */ `
  mutation AddReview($pr: ID!, $commit: GitObjectID!) {
    addPullRequestReview(input: { pullRequestId: $pr, commitOID: $commit }) {
      pullRequestReview { id }
    }
  }
`;
const ADD_THREAD = /* GraphQL */ `
  mutation AddThread($review: ID!, $path: String!, $body: String!, $line: Int, $side: DiffSide, $startLine: Int, $startSide: DiffSide, $subject: PullRequestReviewThreadSubjectType) {
    addPullRequestReviewThread(
      input: { pullRequestReviewId: $review, path: $path, body: $body, line: $line, side: $side, startLine: $startLine, startSide: $startSide, subjectType: $subject }
    ) {
      thread { comments(first: 1) { nodes { id } } }
    }
  }
`;
const UPDATE_COMMENT = /* GraphQL */ `
  mutation UpdateComment($id: ID!, $body: String!) {
    updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { clientMutationId }
  }
`;
const DELETE_COMMENT = /* GraphQL */ `
  mutation DeleteComment($id: ID!) {
    deletePullRequestReviewComment(input: { id: $id }) { pullRequestReview { comments { totalCount } } }
  }
`;
const DELETE_REVIEW = /* GraphQL */ `
  mutation DeleteReview($id: ID!) {
    deletePullRequestReview(input: { pullRequestReviewId: $id }) { clientMutationId }
  }
`;

// ---------- pure planning (unit-tested) ----------

export interface PullPlan {
  /** Comments made on github.com that have no draft here yet. */
  imports: RemoteComment[];
  /** Drafts whose comment was edited on github.com. */
  updates: { id: string; body: string }[];
  /** Drafts whose comment is gone from the pending review: deleted, discarded or submitted there. */
  removals: { id: string; posted: boolean }[];
}

/**
 * How local drafts follow the pending review on GitHub. `submittedReviews` names linked reviews
 * that GitHub now shows as submitted, so their drafts count as posted rather than discarded.
 */
export function planPull(local: StoredDraft[], remote: PendingReview | null, submittedReviews: Set<string>): PullPlan {
  const byId = new Map((remote?.comments ?? []).map((c) => [c.id, c]));
  const linked = new Set<string>();
  const plan: PullPlan = { imports: [], updates: [], removals: [] };
  for (const d of local) {
    if (!d.ghCommentId) continue;
    const c = byId.get(d.ghCommentId);
    if (c) {
      linked.add(c.id);
      // With a sync error the edit made here never reached GitHub, so the one there is the older.
      if (c.body !== d.body && !d.syncError) plan.updates.push({ id: d.id, body: c.body });
    } else {
      plan.removals.push({ id: d.id, posted: !!d.ghReviewId && submittedReviews.has(d.ghReviewId) });
    }
  }
  for (const c of remote?.comments ?? []) if (!linked.has(c.id)) plan.imports.push(c);
  return plan;
}

/** Linked reviews that are no longer the pending one: GitHub knows whether they were submitted. */
export function staleReviewIds(local: StoredDraft[], remote: PendingReview | null): string[] {
  const ids = new Set<string>();
  for (const d of local) if (d.ghCommentId && d.ghReviewId && d.ghReviewId !== remote?.id) ids.add(d.ghReviewId);
  return [...ids];
}

/** Only one sync step per PR at a time, so a pull can't import a comment a push is still linking. */
const locks = new Map<string, Promise<unknown>>();
export function withPrLock<T>(repo: string, number: number, fn: () => Promise<T>): Promise<T> {
  const key = `${repo}#${number}`;
  const run = (locks.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(key, tail);
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return run;
}

// ---------- GitHub I/O ----------

export function syncEnabled(): boolean {
  return getSettings().syncPendingReview;
}

function message(err: unknown): string {
  const e = err as { errors?: { message: string }[]; message?: string };
  return e.errors?.map((x) => x.message).join('; ') || e.message || String(err);
}

interface RawPendingComment {
  id: string;
  body: string;
  path: string;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  originalStartLine: number | null;
  subjectType: 'LINE' | 'FILE';
  replyTo: { id: string } | null;
}
export interface RawPendingThread {
  diffSide: 'LEFT' | 'RIGHT';
  comments: { nodes: { id: string }[] };
}

/** GitHub's pending comments as drafts see them: a place in the diff, without replies. */
export function toRemoteComments(comments: RawPendingComment[], threads: RawPendingThread[]): { comments: RemoteComment[]; replies: number } {
  const sides = new Map(threads.map((t) => [t.comments.nodes[0]?.id, t.diffSide]));
  const own = comments.filter((c) => !c.replyTo);
  return {
    replies: comments.length - own.length,
    comments: own.map((c) => {
      const onLine = c.subjectType !== 'FILE';
      return {
        id: c.id,
        body: c.body,
        path: c.path,
        line: onLine ? (c.line ?? c.originalLine) : null,
        startLine: onLine ? (c.line ? c.startLine : c.originalStartLine) : null,
        side: sides.get(c.id) ?? 'RIGHT',
      };
    }),
  };
}

export async function fetchPending(repo: string, number: number): Promise<PendingState> {
  const { owner, name } = splitRepo(repo);
  type Res = {
    repository: {
      pullRequest: {
        id: string;
        headRefOid: string;
        reviews: { nodes: { id: string; body: string; comments: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawPendingComment[] } }[] };
        reviewThreads: { nodes: RawPendingThread[] };
      } | null;
    } | null;
  };
  // Every page counts: a comment missing here would read as deleted on github.com.
  const raw: RawPendingComment[] = [];
  let after: string | null = null;
  for (;;) {
    const res: Res = await forRepo(repo).graphql<Res>(PENDING_QUERY, { owner, name, number, after });
    const pr = res.repository?.pullRequest;
    if (!pr) throw httpError(404, `${repo}#${number} not found`);
    const review = pr.reviews.nodes[0];
    if (!review) return { prId: pr.id, headOid: pr.headRefOid, review: null };
    raw.push(...review.comments.nodes);
    if (review.comments.pageInfo.hasNextPage) {
      after = review.comments.pageInfo.endCursor;
      continue;
    }
    return { prId: pr.id, headOid: pr.headRefOid, review: { id: review.id, body: review.body ?? '', ...toRemoteComments(raw, pr.reviewThreads.nodes) } };
  }
}

async function submittedOf(repo: string, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of ids) {
    const res = await forRepo(repo)
      .graphql<{ node: { state?: string } | null }>(REVIEW_STATE_QUERY, { id })
      .catch(() => ({ node: null }));
    const state = res.node?.state;
    if (state && state !== 'PENDING') out.add(id);
  }
  return out;
}

/** Apply what changed on github.com to the local drafts. Reads only. */
async function pullLocked(repo: string, number: number): Promise<PendingState> {
  const state = await fetchPending(repo, number);
  const local = listDrafts(repo, number);
  const plan = planPull(local, state.review, await submittedOf(repo, staleReviewIds(local, state.review)));
  for (const u of plan.updates) db.prepare('UPDATE drafts SET body = ? WHERE id = ?').run(u.body, u.id);
  for (const r of plan.removals) {
    const d = getDraft(r.id);
    db.prepare('DELETE FROM drafts WHERE id = ?').run(r.id);
    if (d?.findingId) db.prepare('UPDATE findings SET status = ? WHERE id = ?').run(r.posted ? 'posted' : 'open', d.findingId);
  }
  for (const c of plan.imports) {
    const d = upsertDraft({ repo, number, path: c.path, line: c.line, startLine: c.startLine, side: c.side, body: c.body, source: 'me', findingId: null });
    setDraftSync(d.id, { ghCommentId: c.id, ghReviewId: state.review!.id, syncError: null });
  }
  if (state.review?.body.trim() && !getReviewBody(repo, number).trim()) setReviewBody(repo, number, state.review.body);
  if (plan.removals.some((r) => r.posted)) invalidatePrDetail(repo, number);
  return state;
}

export function pullPending(repo: string, number: number): Promise<PendingState> {
  return withPrLock(repo, number, () => pullLocked(repo, number));
}

async function createReview(repo: string, prId: string, headOid: string): Promise<string> {
  type Res = { addPullRequestReview: { pullRequestReview: { id: string } } };
  return (await forRepo(repo).graphql<Res>(ADD_REVIEW, { pr: prId, commit: headOid })).addPullRequestReview.pullRequestReview.id;
}

async function deleteReview(repo: string, number: number, reviewId: string): Promise<void> {
  // Unlink first: if the delete half-fails, a later pull must not read the gap as "deleted on github.com".
  db.prepare('UPDATE drafts SET gh_comment_id = NULL, gh_review_id = NULL WHERE repo = ? AND number = ? AND gh_review_id = ?').run(repo, number, reviewId);
  await forRepo(repo).graphql(DELETE_REVIEW, { id: reviewId });
}

async function addThread(repo: string, reviewId: string, d: StoredDraft): Promise<void> {
  if (!d.path) return; // a general comment: it goes into the review body
  const vars: Record<string, unknown> = { review: reviewId, path: d.path, body: d.body };
  if (d.line) {
    Object.assign(vars, { line: d.line, side: d.side, subject: 'LINE' });
    if (d.startLine && d.startLine < d.line) Object.assign(vars, { startLine: d.startLine, startSide: d.side });
  } else {
    vars.subject = 'FILE';
  }
  try {
    type Res = { addPullRequestReviewThread: { thread: { comments: { nodes: { id: string }[] } } | null } };
    const res = await forRepo(repo).graphql<Res>(ADD_THREAD, vars);
    const id = res.addPullRequestReviewThread.thread?.comments.nodes[0]?.id;
    if (!id) throw new Error('GitHub did not create the comment');
    setDraftSync(d.id, { ghCommentId: id, ghReviewId: reviewId, syncError: null });
  } catch (err) {
    setDraftSync(d.id, { ghCommentId: null, ghReviewId: null, syncError: message(err) });
  }
}

/** The comment was deleted on github.com in the meantime. */
function isGone(err: unknown): boolean {
  return !!(err as { errors?: { type?: string }[] }).errors?.some((e) => e.type === 'NOT_FOUND');
}

/**
 * Send a linked draft's text. On failure the draft keeps it, and the next push tries again. If the
 * comment is gone, the draft is unlinked, so that push adds it anew rather than losing the edit.
 */
async function updateComment(repo: string, d: StoredDraft): Promise<void> {
  let syncError: string | null = null;
  try {
    await forRepo(repo).graphql(UPDATE_COMMENT, { id: d.ghCommentId, body: d.body });
  } catch (err) {
    if (isGone(err)) return setDraftSync(d.id, { ghCommentId: null, ghReviewId: null, syncError: null });
    syncError = message(err);
  }
  setDraftSync(d.id, { ghCommentId: d.ghCommentId, ghReviewId: d.ghReviewId, syncError });
}

async function pushLocked(repo: string, number: number): Promise<void> {
  try {
    const state = await pullLocked(repo, number);
    for (const d of listDrafts(repo, number)) if (d.ghCommentId && d.syncError) await updateComment(repo, d);
    const waiting = listDrafts(repo, number).filter((d) => d.path && !d.ghCommentId);
    if (!waiting.length) return;
    // GitHub places new comments on the PR's head, also in a pending review from an older commit.
    const reviewId = state.review?.id ?? (await createReview(repo, state.prId, state.headOid));
    for (const d of waiting) await addThread(repo, reviewId, d);
  } catch (err) {
    for (const d of listDrafts(repo, number)) if (d.path && !d.ghCommentId) setDraftSync(d.id, { ghCommentId: null, ghReviewId: null, syncError: message(err) });
  }
}

/** Put local drafts that aren't on GitHub yet into the pending review. */
export function pushDrafts(repo: string, number: number): Promise<void> {
  if (!syncEnabled()) return Promise.resolve();
  return withPrLock(repo, number, () => pushLocked(repo, number));
}

/** Edit a draft here and in the pending review. Under the lock, so a pull can't undo it halfway. */
export function editDraft(repo: string, number: number, id: string, body: string): Promise<StoredDraft | null> {
  return withPrLock(repo, number, async () => {
    const existing = getDraft(id);
    if (!existing) return null;
    const d = upsertDraft({ ...existing, body });
    if (!syncEnabled()) return d;
    if (d.ghCommentId) await updateComment(repo, d);
    if (!getDraft(id)?.ghCommentId) await pushLocked(repo, number);
    return getDraft(id);
  });
}

/**
 * Delete a draft and its comment on GitHub, the comment first: a draft deleted only here would come
 * back with the next pull. An emptied pending review goes too, so github.com shows none.
 */
export function removeDraft(repo: string, number: number, id: string): Promise<void> {
  return withPrLock(repo, number, async () => {
    const d = getDraft(id);
    if (!d) return;
    if (d.ghCommentId) {
      type Res = { deletePullRequestReviewComment: { pullRequestReview: { comments: { totalCount: number } } | null } };
      try {
        const res = await forRepo(repo).graphql<Res>(DELETE_COMMENT, { id: d.ghCommentId });
        const left = res.deletePullRequestReviewComment.pullRequestReview?.comments.totalCount ?? 0;
        if (left === 0 && d.ghReviewId && !getReviewBody(repo, number).trim()) {
          await forRepo(repo).graphql(DELETE_REVIEW, { id: d.ghReviewId }).catch(() => {});
        }
      } catch (err) {
        if (!isGone(err)) throw httpError(502, `Couldn't delete the comment from your pending review on GitHub: ${message(err)}`);
      }
    }
    deleteDraft(id);
  });
}

/**
 * Before a review is submitted: take in what was added on github.com, then delete the pending
 * review, since GitHub allows one per person and the submitted review carries every draft.
 */
export function clearPendingForSubmit(repo: string, number: number): Promise<void> {
  const linked = listDrafts(repo, number).some((d) => d.ghCommentId);
  if (!syncEnabled() && !linked) return Promise.resolve();
  return withPrLock(repo, number, async () => {
    const { review } = await pullLocked(repo, number);
    if (!review) return;
    if (review.replies) {
      const n = review.replies === 1 ? 'a reply' : `${review.replies} replies`;
      throw Object.assign(
        new Error(`Your pending review on github.com has ${n} to a thread, which can't be submitted from here. Submit the review on github.com, or delete the pending reply there first.`),
        { status: 409 },
      );
    }
    await deleteReview(repo, number, review.id);
  });
}
