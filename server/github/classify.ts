// Pure, viewer-relative classification of a pull request. No I/O here, so it is easy to test.
import { NO_TRIAGE } from '../../shared/types.ts';
import type {
  BotState,
  CiState,
  MyThreadStats,
  PrListItem,
  Reason,
  ReviewState,
  ReviewerStatus,
  Section,
} from '../../shared/types.ts';

// ---- Raw GraphQL shapes (only the fields classification uses) ----

export interface RawActor {
  login: string;
  avatarUrl?: string;
  __typename?: string;
}

export interface RawReview {
  id: string;
  state: ReviewState;
  submittedAt: string | null;
  body: string | null;
  author: RawActor | null;
  commit: { oid: string } | null;
}

export interface RawThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  first: { nodes: { state?: CommentState; author: { login: string } | null; body: string; createdAt: string; pullRequestReview: { id: string } | null }[] };
  last: { totalCount: number; nodes: { state?: CommentState; author: { login: string } | null; createdAt: string }[] };
}

/** PENDING comments belong to the viewer's own unsubmitted review; nobody else sees them. */
export type CommentState = 'PENDING' | 'SUBMITTED';

export interface RawPr {
  id: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  baseRefOid?: string;
  isCrossRepository: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  reviewDecision: string | null;
  mergeable: string | null;
  mergeStateStatus: string | null;
  totalCommentsCount: number | null;
  authorAssociation?: string;
  author: RawActor | null;
  labels: { nodes: { name: string; color: string }[] };
  reviewRequests: {
    nodes: {
      requestedReviewer:
        | { __typename: 'User' | 'Bot'; login: string; avatarUrl: string }
        | { __typename: 'Team'; slug: string; name: string; organization: { login: string } }
        | null;
    }[];
  };
  reviews: { nodes: RawReview[] };
  reviewThreads: { totalCount: number; nodes: RawThread[] };
  commits: { totalCount: number; nodes: { commit: { oid: string; committedDate: string; parents: { totalCount: number } } }[] };
  headCommit: {
    nodes: {
      commit: {
        oid: string;
        statusCheckRollup: {
          state: string;
          contexts: {
            totalCount: number;
            checkRunCountsByState: { state: string; count: number }[] | null;
            statusContextCountsByState: { state: string; count: number }[] | null;
          };
        } | null;
      };
    }[];
  };
  timelineItems: {
    nodes: (
      | { __typename: 'ReviewRequestedEvent'; createdAt: string; requestedReviewer: { __typename: string; login?: string; slug?: string; organization?: { login: string } } | null }
      | { __typename: 'HeadRefForcePushedEvent'; createdAt: string }
    )[];
  };
}

export interface ClassifyContext {
  me: string;
  myTeams: string[]; // "org/slug"
  botMarker: string;
  treatBotAsAutomated: boolean;
  botState: BotState | null;
  seen: { seenAt: string; headSha: string | null } | null;
  repo: string;
}

const CHECK_SUCCESS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const CHECK_FAILURE = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']);
const CHECK_PENDING = new Set(['PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED', 'WAITING', 'REQUESTED']);

export function rollupToCi(state: string | null | undefined): CiState {
  switch (state) {
    case 'SUCCESS':
      return 'success';
    case 'FAILURE':
    case 'ERROR':
      return 'failure';
    case 'PENDING':
    case 'EXPECTED':
      return 'pending';
    case undefined:
    case null:
      return 'none';
    default:
      return 'neutral';
  }
}

export function ciCounts(pr: RawPr): PrListItem['ciCounts'] {
  const counts = { success: 0, failure: 0, pending: 0, neutral: 0, total: 0 };
  const rollup = pr.headCommit?.nodes?.[0]?.commit?.statusCheckRollup;
  if (!rollup) return counts;
  const all = [...(rollup.contexts.checkRunCountsByState ?? []), ...(rollup.contexts.statusContextCountsByState ?? [])];
  for (const { state, count } of all) {
    if (state === 'SUCCESS') counts.success += count;
    else if (CHECK_SUCCESS.has(state)) counts.neutral += count;
    else if (CHECK_FAILURE.has(state)) counts.failure += count;
    else if (CHECK_PENDING.has(state)) counts.pending += count;
    else counts.neutral += count;
  }
  counts.total = rollup.contexts.totalCount;
  return counts;
}

function isBotText(text: string | null | undefined, marker: string): boolean {
  return !!text && !!marker && text.includes(marker);
}

/** Reviews that belong to the viewer, split into human and automated (scheduled-pr-review marker). */
export function splitMyReviews(pr: RawPr, ctx: ClassifyContext): { human: RawReview[]; bot: RawReview[] } {
  const botReviewIds = new Set<string>();
  for (const t of pr.reviewThreads.nodes) {
    const c = t.first.nodes[0];
    if (c && c.author?.login === ctx.me && isBotText(c.body, ctx.botMarker) && c.pullRequestReview) botReviewIds.add(c.pullRequestReview.id);
  }
  const human: RawReview[] = [];
  const bot: RawReview[] = [];
  for (const r of pr.reviews.nodes) {
    if (r.author?.login !== ctx.me || r.state === 'PENDING' || !r.submittedAt) continue;
    const isBot = isBotText(r.body, ctx.botMarker) || botReviewIds.has(r.id);
    if (isBot && ctx.treatBotAsAutomated) bot.push(r);
    else human.push(r);
  }
  const byTime = (a: RawReview, b: RawReview) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? '');
  human.sort(byTime);
  bot.sort(byTime);
  return { human, bot };
}

/** The review state that expresses my stance: the latest APPROVED / CHANGES_REQUESTED, else COMMENTED. */
export function myStance(human: RawReview[]): ReviewState | null {
  let stance: ReviewState | null = null;
  for (const r of human) {
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED') stance = r.state;
    else if (r.state === 'DISMISSED') stance = stance === 'APPROVED' || stance === 'CHANGES_REQUESTED' ? 'COMMENTED' : stance;
    else if (r.state === 'COMMENTED' && stance === null) stance = 'COMMENTED';
  }
  return stance;
}

export interface CommitDelta {
  realCommits: number;
  mergeCommits: number;
  forcePushed: boolean;
}

export function commitsSince(pr: RawPr, reviewedOid: string | null, reviewedAt: string | null): CommitDelta {
  const none = { realCommits: 0, mergeCommits: 0, forcePushed: false };
  if (!reviewedOid || reviewedOid === pr.headRefOid) return none;
  const nodes = pr.commits.nodes.map((n) => n.commit);
  const idx = nodes.findIndex((c) => c.oid === reviewedOid);
  if (idx === -1) {
    // Reviewed commit is no longer in the branch history (force push or >100 commits).
    const forcePushAfter = pr.timelineItems.nodes.some(
      (n) => n.__typename === 'HeadRefForcePushedEvent' && reviewedAt && n.createdAt > reviewedAt,
    );
    if (forcePushAfter || pr.commits.totalCount <= nodes.length) {
      return { realCommits: 0, mergeCommits: 0, forcePushed: true };
    }
    return none;
  }
  const after = nodes.slice(idx + 1);
  const mergeCommits = after.filter((c) => c.parents.totalCount > 1).length;
  return { realCommits: after.length - mergeCommits, mergeCommits, forcePushed: false };
}

export function threadStats(pr: RawPr, ctx: ClassifyContext, since: string | null): MyThreadStats & { authorRepliesSince: number; firstReplyAt: string | null } {
  const stats = { total: 0, resolved: 0, outdated: 0, replied: 0, untouched: 0, authorRepliesSince: 0, firstReplyAt: null as string | null };
  const author = pr.author?.login;
  for (const t of pr.reviewThreads.nodes) {
    const first = t.first.nodes[0];
    if (!first || first.author?.login !== ctx.me) continue;
    if (ctx.treatBotAsAutomated && isBotText(first.body, ctx.botMarker)) continue;
    stats.total++;
    const lastNode = t.last.nodes[t.last.nodes.length - 1];
    const replied = t.last.totalCount > 1 && !!lastNode && lastNode.author?.login !== ctx.me;
    if (t.isResolved) stats.resolved++;
    else if (replied) stats.replied++;
    else if (t.isOutdated) stats.outdated++;
    else stats.untouched++;
    if (since) {
      for (const c of t.last.nodes) {
        if (c.author?.login && c.author.login !== ctx.me && c.author.login === author && c.createdAt > since) {
          stats.authorRepliesSince++;
          if (!stats.firstReplyAt || c.createdAt < stats.firstReplyAt) stats.firstReplyAt = c.createdAt;
        }
      }
    }
  }
  return stats;
}

export function reviewersOf(pr: RawPr, ctx: ClassifyContext, botReviewIds: Set<string>): ReviewerStatus[] {
  const map = new Map<string, ReviewerStatus>();
  const rank: Record<string, number> = { REQUESTED: 0, COMMENTED: 1, DISMISSED: 1, APPROVED: 2, CHANGES_REQUESTED: 2 };
  // reviews are oldest -> newest; the latest decisive review wins, comments don't override decisions
  for (const r of pr.reviews.nodes) {
    if (!r.author || r.state === 'PENDING' || !r.submittedAt) continue;
    if (r.author.login === pr.author?.login) continue;
    const prev = map.get(r.author.login);
    const state = r.state;
    const decisive = state === 'APPROVED' || state === 'CHANGES_REQUESTED';
    if (!prev || decisive || rank[state] >= rank[prev.state]) {
      if (!prev || decisive || !(prev.state === 'APPROVED' || prev.state === 'CHANGES_REQUESTED')) {
        map.set(r.author.login, {
          login: r.author.login,
          avatarUrl: r.author.avatarUrl ?? '',
          isBot: r.author.__typename === 'Bot',
          state,
          isMe: r.author.login === ctx.me,
          bot: botReviewIds.has(r.id),
        });
      }
    }
  }
  for (const n of pr.reviewRequests.nodes) {
    const rr = n.requestedReviewer;
    if (!rr) continue;
    if (rr.__typename === 'Team') {
      const key = `${rr.organization.login}/${rr.slug}`;
      map.set(key, { login: key, avatarUrl: '', state: 'REQUESTED', isTeam: true });
    } else {
      // A pending request after a review means "re-requested": show as requested.
      map.set(rr.login, { login: rr.login, avatarUrl: rr.avatarUrl, state: 'REQUESTED', isMe: rr.login === ctx.me, isBot: rr.__typename === 'Bot' });
    }
  }
  return [...map.values()];
}

export function isReadyToMerge(pr: RawPr, ci: CiState): boolean {
  return (
    pr.state === 'OPEN' &&
    !pr.isDraft &&
    pr.reviewDecision === 'APPROVED' &&
    (ci === 'success' || ci === 'none' || ci === 'neutral') &&
    (pr.mergeStateStatus === 'CLEAN' || pr.mergeStateStatus === 'HAS_HOOKS')
  );
}

/** Review requests that name the viewer or one of their teams, newest last. */
function requestsOfMe(pr: RawPr, ctx: ClassifyContext): string[] {
  return pr.timelineItems.nodes
    .filter(
      (n): n is Extract<RawPr['timelineItems']['nodes'][number], { __typename: 'ReviewRequestedEvent' }> =>
        n.__typename === 'ReviewRequestedEvent' &&
        !!n.requestedReviewer &&
        (n.requestedReviewer.login === ctx.me || ctx.myTeams.includes(`${n.requestedReviewer.organization?.login}/${n.requestedReviewer.slug}`)),
    )
    .map((n) => n.createdAt)
    .sort();
}

/**
 * Since when the PR has been waiting on the viewer. A first review waits from the request (or the
 * PR's creation); a re-review from the first thing that happened after the viewer's last review.
 * Exported for tests.
 */
export function waitingSinceFor(
  pr: RawPr,
  ctx: ClassifyContext,
  section: Section,
  lastReviewAt: string | null,
  reviewedOid: string | null,
  firstReplyAt: string | null,
): string | null {
  const requests = requestsOfMe(pr, ctx);
  if (section === 'needs_review') return requests[requests.length - 1] ?? pr.createdAt;
  if (section !== 'rereview' || !lastReviewAt) return null;
  const after = (t: string | null | undefined) => (t && t > lastReviewAt ? t : null);
  const commits = pr.commits.nodes.map((n) => n.commit);
  const idx = reviewedOid ? commits.findIndex((c) => c.oid === reviewedOid) : -1;
  const firstCommit = idx >= 0 ? commits.slice(idx + 1).find((c) => c.parents.totalCount <= 1)?.committedDate : null;
  const forcePush = pr.timelineItems.nodes.find((n) => n.__typename === 'HeadRefForcePushedEvent' && n.createdAt > lastReviewAt)?.createdAt;
  const candidates = [requests.find((t) => t > lastReviewAt), firstCommit, forcePush, firstReplyAt].map(after).filter((t): t is string => !!t);
  // A rebased commit can carry a date from before the review; without another clue the wait is unknown.
  return candidates.sort()[0] ?? null;
}

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

/** The PR without the viewer's pending comments: those are drafts, not threads anyone could answer. */
export function withoutPending(pr: RawPr): RawPr {
  const nodes = pr.reviewThreads.nodes
    .filter((t) => t.first.nodes[0]?.state !== 'PENDING')
    .map((t) => {
      const posted = t.last.nodes.filter((c) => c.state !== 'PENDING');
      return { ...t, last: { totalCount: t.last.totalCount - (t.last.nodes.length - posted.length), nodes: posted } };
    });
  return { ...pr, reviewThreads: { totalCount: pr.reviewThreads.totalCount - (pr.reviewThreads.nodes.length - nodes.length), nodes } };
}

/** Someone with write access, on a branch of this repository: only then may a run execute anything npm fetches. */
export function authorCanBeTrusted(pr: Pick<RawPr, 'isCrossRepository' | 'author' | 'authorAssociation'>): boolean {
  return !pr.isCrossRepository && pr.author?.__typename !== 'Bot' && ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.authorAssociation ?? '');
}

export function classify(raw: RawPr, ctx: ClassifyContext): PrListItem {
  const pr = withoutPending(raw);
  const me = ctx.me;
  const authorLogin = pr.author?.login ?? 'ghost';
  const viewerIsAuthor = authorLogin === me;
  const ci = rollupToCi(pr.headCommit?.nodes?.[0]?.commit?.statusCheckRollup?.state);
  const counts = ciCounts(pr);

  const { human, bot } = splitMyReviews(pr, ctx);
  const botIds = new Set(bot.map((r) => r.id));
  const lastHuman = human[human.length - 1] ?? null;
  const stance = myStance(human);

  const directRequest = pr.reviewRequests.nodes.some(
    (n) => n.requestedReviewer && n.requestedReviewer.__typename !== 'Team' && n.requestedReviewer.login === me,
  );
  const teamRequest = pr.reviewRequests.nodes.some(
    (n) =>
      n.requestedReviewer?.__typename === 'Team' &&
      ctx.myTeams.includes(`${n.requestedReviewer.organization.login}/${n.requestedReviewer.slug}`),
  );
  const requestedFromMe = directRequest || teamRequest;

  const delta = commitsSince(pr, lastHuman?.commit?.oid ?? null, lastHuman?.submittedAt ?? null);
  const threads = threadStats(pr, ctx, lastHuman?.submittedAt ?? null);
  const reRequested = !!lastHuman && directRequest;

  const unresolvedThreads = pr.reviewThreads.nodes.filter((t) => !t.isResolved).length;
  const reasons: Reason[] = [];
  const readyToMerge = isReadyToMerge(pr, ci);

  // ---- reasons that apply in several sections ----
  if (reRequested) reasons.push({ kind: 're_requested', label: 're-requested', tone: 'accent' });
  if (lastHuman?.state === 'DISMISSED') reasons.push({ kind: 'dismissed', label: 'your review was dismissed', tone: 'attention' });
  if (lastHuman) {
    if (delta.realCommits > 0) reasons.push({ kind: 'new_commits', label: plural(delta.realCommits, 'new commit'), tone: 'accent' });
    if (delta.mergeCommits > 0) reasons.push({ kind: 'merge_commits', label: `+${delta.mergeCommits} merge`, tone: 'neutral' });
    if (delta.forcePushed) reasons.push({ kind: 'force_pushed', label: 'force-pushed since your review', tone: 'attention' });
    if (threads.authorRepliesSince > 0) reasons.push({ kind: 'replies', label: plural(threads.authorRepliesSince, 'reply', 'replies'), tone: 'accent' });
    if (threads.total > 0) {
      const addressed = threads.resolved;
      reasons.push({
        kind: 'threads',
        label: `${addressed}/${threads.total} of your threads resolved`,
        tone: addressed === threads.total ? 'success' : 'neutral',
      });
    }
  }
  if (ci === 'failure') reasons.push({ kind: 'ci_failing', label: counts.failure ? `${plural(counts.failure, 'check')} failing` : 'checks failing', tone: 'danger' });
  if (pr.mergeable === 'CONFLICTING') reasons.push({ kind: 'conflicts', label: 'conflicts', tone: 'danger' });
  if (ctx.botState && ctx.botState.rounds > 0) reasons.push({ kind: 'bot', label: `bot round ${ctx.botState.rounds}`, tone: 'claude' });
  else if (bot.length > 0) reasons.push({ kind: 'bot', label: 'bot first pass', tone: 'claude' });

  // ---- section ----
  let section: Section;
  const hasNewWork = delta.realCommits > 0 || delta.forcePushed || threads.authorRepliesSince > 0 || reRequested;
  const unseenActivity = !!ctx.seen && pr.updatedAt > ctx.seen.seenAt;

  if (pr.state === 'MERGED') section = 'merged';
  else if (pr.state === 'CLOSED') section = 'closed';
  else if (viewerIsAuthor) {
    if (pr.isDraft) section = 'draft';
    else if (pr.reviewDecision === 'CHANGES_REQUESTED' || ci === 'failure' || pr.mergeable === 'CONFLICTING') {
      section = 'mine_action';
      if (pr.reviewDecision === 'CHANGES_REQUESTED') reasons.unshift({ kind: 'changes_requested', label: 'changes requested', tone: 'danger' });
    } else if (readyToMerge) section = 'ready_to_merge';
    else if (unseenActivity) {
      section = 'mine_action';
      reasons.unshift({ kind: 'new_activity', label: 'new activity', tone: 'accent' });
    } else section = 'mine_waiting';
  } else if (pr.isDraft) section = 'draft';
  else if (!lastHuman) {
    if (requestedFromMe) {
      section = 'needs_review';
      reasons.unshift({ kind: 'requested', label: teamRequest && !directRequest ? 'team requested' : 'requested', tone: 'accent' });
    } else if (readyToMerge) section = 'ready_to_merge';
    else section = 'other';
  } else if (stance === 'APPROVED') {
    if (reRequested || delta.realCommits > 0 || delta.forcePushed) {
      section = 'rereview';
      reasons.unshift({ kind: 'changed_since_approval', label: 'changed since your approval', tone: 'attention' });
    } else if (readyToMerge) section = 'ready_to_merge';
    else section = 'approved_by_me';
  } else if (hasNewWork) section = 'rereview';
  else section = 'waiting_author';

  if (readyToMerge && section !== 'ready_to_merge') reasons.push({ kind: 'ready', label: 'ready to merge', tone: 'success' });

  const seenHead = ctx.seen?.headSha ?? null;
  const unread = !ctx.seen
    ? section === 'needs_review' || section === 'rereview'
    : pr.updatedAt > ctx.seen.seenAt || (!!seenHead && seenHead !== pr.headRefOid);

  return {
    id: pr.id,
    repo: ctx.repo,
    account: me,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: { login: authorLogin, avatarUrl: pr.author?.avatarUrl ?? '', isBot: pr.author?.__typename === 'Bot' },
    state: pr.state,
    isDraft: pr.isDraft,
    isCrossRepository: pr.isCrossRepository,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt,
    closedAt: pr.closedAt,
    headRefName: pr.headRefName,
    baseRefName: pr.baseRefName,
    headSha: pr.headRefOid,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    commentsCount: pr.totalCommentsCount ?? 0,
    labels: pr.labels.nodes,
    ci,
    ciCounts: counts,
    reviewDecision: pr.reviewDecision,
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    reviewers: reviewersOf(pr, ctx, botIds),
    unresolvedThreads,
    totalThreads: pr.reviewThreads.totalCount,
    myThreads: { total: threads.total, resolved: threads.resolved, outdated: threads.outdated, replied: threads.replied, untouched: threads.untouched },
    viewerIsAuthor,
    requestedFromMe,
    requestedDirectly: directRequest,
    headCommittedAt: pr.commits.nodes[pr.commits.nodes.length - 1]?.commit.committedDate ?? null,
    authorCanBeTrusted: authorCanBeTrusted(pr),
    myLastReview: lastHuman
      ? { state: stance ?? lastHuman.state, submittedAt: lastHuman.submittedAt!, commitOid: lastHuman.commit?.oid ?? null }
      : null,
    newCommitsSinceMyReview: delta.realCommits,
    mergeCommitsSinceMyReview: delta.mergeCommits,
    forcePushedSinceMyReview: delta.forcePushed,
    section,
    reasons,
    bot: ctx.botState,
    unread,
    seenAt: ctx.seen?.seenAt ?? null,
    summary: null,
    waitingSince: waitingSinceFor(pr, ctx, section, lastHuman?.submittedAt ?? null, lastHuman?.commit?.oid ?? null, threads.firstReplyAt),
    triage: NO_TRIAGE,
  };
}
