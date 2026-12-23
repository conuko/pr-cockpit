import { getSettings } from '../db.ts';
import { httpError } from '../errors.ts';
import { botFindingsFor } from '../scheduled-state.ts';
import { interdiff } from '../git/interdiff.ts';
import { anchorableLines } from '../../shared/diff.ts';
import type {
  CheckItem,
  CommitItem,
  DiffFile,
  DiffResponse,
  PrDetail,
  PrFileMeta,
  ReviewState,
  ReviewThread,
  TimelineItem,
} from '../../shared/types.ts';
import { classify, rollupToCi, type CommentState, type RawPr } from './classify.ts';
import { accountForRepo, client, forRepo, splitRepo } from './client.ts';
import { classifyContext, getViewer } from './inbox.ts';
import { PR_CHECKS_PAGE_QUERY, PR_DETAIL_QUERY, PR_FILES_PAGE_QUERY, PR_THREADS_PAGE_QUERY, PR_TIMELINE_PAGE_QUERY } from './queries.ts';

type Actorish = { login: string; avatarUrl?: string; __typename?: string } | null;

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: T[] };

interface DetailRaw extends RawPr {
  body: string;
  bodyHTML: string;
  baseRefOid: string;
  closingIssuesReferences: { nodes: { number: number; title: string; url: string; state: string }[] };
  files: Page<PrFileMeta>;
  detailThreads: Page<{
    id: string;
    isResolved: boolean;
    isOutdated: boolean;
    path: string;
    line: number | null;
    startLine: number | null;
    originalLine: number | null;
    diffSide: 'LEFT' | 'RIGHT';
    subjectType: 'LINE' | 'FILE';
    viewerCanResolve: boolean;
    viewerCanUnresolve: boolean;
    viewerCanReply: boolean;
    comments: {
      nodes: {
        id: string;
        databaseId: number;
        state?: CommentState;
        body: string;
        bodyHTML: string;
        createdAt: string;
        diffHunk: string;
        url: string;
        viewerCanUpdate: boolean;
        author: Actorish;
        pullRequestReview: { id: string } | null;
      }[];
    };
  }>;
  allCommits: {
    nodes: {
      commit: {
        oid: string;
        messageHeadline: string;
        messageBody: string;
        committedDate: string;
        author: { name: string | null; user: { login: string; avatarUrl: string } | null } | null;
        parents: { totalCount: number };
        statusCheckRollup: { state: string } | null;
      };
    }[];
  };
  checksCommit: {
    nodes: {
      commit: {
        oid: string;
        statusCheckRollup: {
          state: string;
          contexts: Page<
            | {
                __typename: 'CheckRun';
                id: string;
                databaseId: number;
                name: string;
                status: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
                detailsUrl: string | null;
                title: string | null;
                checkSuite: { app: { name: string; slug: string } | null; workflowRun: { workflow: { name: string } } | null } | null;
              }
            | {
                __typename: 'StatusContext';
                id: string;
                context: string;
                state: string;
                description: string | null;
                targetUrl: string | null;
                createdAt: string;
              }
          >;
        } | null;
      };
    }[];
  };
  timeline: Page<Record<string, unknown>>;
}

type ContextPage = NonNullable<DetailRaw['checksCommit']['nodes'][number]['commit']['statusCheckRollup']>['contexts'];

function actor(a: Actorish) {
  return a ? { login: a.login, avatarUrl: a.avatarUrl ?? '', isBot: a.__typename === 'Bot' } : null;
}

function checkState(status: string, conclusion: string | null): CheckItem['state'] {
  if (status !== 'COMPLETED') return 'pending';
  switch (conclusion) {
    case 'SUCCESS':
      return 'success';
    case 'FAILURE':
    case 'TIMED_OUT':
    case 'STARTUP_FAILURE':
    case 'ACTION_REQUIRED':
      return 'failure';
    case 'CANCELLED':
      return 'failure';
    default:
      return 'neutral';
  }
}

function statusState(state: string): CheckItem['state'] {
  if (state === 'SUCCESS') return 'success';
  if (state === 'FAILURE' || state === 'ERROR') return 'failure';
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending';
  return 'neutral';
}

// The PR page, the Claude panel and Claude runs all ask for the same detail within seconds; one
// request answers them. Every action that changes a PR drops its entry.
const DETAIL_TTL_MS = 15_000;
const detailCache = new Map<string, { at: number; value: Promise<PrDetail> }>();

export function invalidatePrDetail(repo: string, number?: number): void {
  for (const key of detailCache.keys()) if (number === undefined ? key.startsWith(`${repo}#`) : key === `${repo}#${number}`) detailCache.delete(key);
}

/** `fresh` skips a cached answer (Claude runs need the current head), but still shares one in flight. */
export function getPrDetail(repo: string, number: number, opts: { fresh?: boolean } = {}): Promise<PrDetail> {
  const key = `${repo}#${number}`;
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.at < (opts.fresh ? 1_000 : DETAIL_TTL_MS)) return hit.value;
  const value = fetchPrDetail(repo, number);
  detailCache.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (detailCache.get(key)?.value === value) detailCache.delete(key);
  });
  if (detailCache.size > 100) detailCache.delete(detailCache.keys().next().value!);
  return value;
}

const MAX_PAGES = 30;

/** Every node of a list whose first page is already there; `next` loads the page after a cursor. */
async function allNodes<T>(first: Page<T>, next: (cursor: string) => Promise<Page<T>>): Promise<T[]> {
  const nodes = [...first.nodes];
  let { pageInfo } = first;
  for (let i = 0; pageInfo.hasNextPage && i < MAX_PAGES; i++) {
    const page = await next(pageInfo.endCursor);
    nodes.push(...page.nodes);
    pageInfo = page.pageInfo;
  }
  return nodes;
}

async function fetchPrDetail(repo: string, number: number): Promise<PrDetail> {
  const { owner, name } = splitRepo(repo);
  const account = accountForRepo(repo);
  const gh = client(account);
  const v = await getViewer(account);
  const settings = getSettings();
  const res = await gh.graphql<{ repository: { pullRequest: DetailRaw | null } }>(PR_DETAIL_QUERY, { owner, name, number });
  const pr = res.repository.pullRequest;
  if (!pr) throw httpError(404, `PR ${repo}#${number} not found`);

  // Large PRs: the detail query brings the first page of each list, the rest follows here.
  const page = async (query: string, cursor: string) =>
    (await gh.graphql<{ repository: { pullRequest: DetailRaw } }>(query, { owner, name, number, cursor })).repository.pullRequest;
  const checksPage = (d: DetailRaw): ContextPage => d.checksCommit.nodes[0]?.commit.statusCheckRollup?.contexts ?? { pageInfo: { hasNextPage: false, endCursor: '' }, nodes: [] };
  const [files, timelineNodes, detailThreads, contexts] = await Promise.all([
    allNodes(pr.files, async (cursor) => (await page(PR_FILES_PAGE_QUERY, cursor)).files),
    allNodes(pr.timeline, async (cursor) => (await page(PR_TIMELINE_PAGE_QUERY, cursor)).timeline),
    allNodes(pr.detailThreads, async (cursor) => (await page(PR_THREADS_PAGE_QUERY, cursor)).detailThreads),
    allNodes(checksPage(pr), async (cursor) => checksPage(await page(PR_CHECKS_PAGE_QUERY, cursor))),
  ]);

  const item = classify(pr, classifyContext(repo, number, v.login, v.teams));
  const marker = settings.botMarker;
  const isBotBody = (b: string | null | undefined) => !!b && !!marker && b.includes(marker);

  // My pending comments show as drafts, so they are left out here.
  const postedThreads = detailThreads
    .map((t) => ({ ...t, comments: { nodes: t.comments.nodes.filter((c) => c.state !== 'PENDING') } }))
    .filter((t) => t.comments.nodes.length > 0);
  const threads: ReviewThread[] = postedThreads.map((t) => {
    const comments = t.comments.nodes.map((c) => ({
      id: c.id,
      databaseId: c.databaseId,
      author: actor(c.author),
      body: c.body,
      bodyHTML: c.bodyHTML,
      createdAt: c.createdAt,
      diffHunk: c.diffHunk,
      url: c.url,
      isMe: c.author?.login === v.login,
      canEdit: c.author?.login === v.login && c.viewerCanUpdate,
      bot: isBotBody(c.body),
    }));
    return {
      id: t.id,
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      path: t.path,
      line: t.line,
      startLine: t.startLine,
      originalLine: t.originalLine,
      diffSide: t.diffSide,
      subjectType: t.subjectType,
      viewerCanResolve: t.viewerCanResolve,
      viewerCanUnresolve: t.viewerCanUnresolve,
      viewerCanReply: t.viewerCanReply,
      comments,
      startedByMe: comments[0]?.isMe ?? false,
    };
  });

  const threadIdsByReview = new Map<string, string[]>();
  for (const t of postedThreads) {
    const reviewId = t.comments.nodes[0]?.pullRequestReview?.id;
    if (!reviewId) continue;
    const list = threadIdsByReview.get(reviewId) ?? [];
    list.push(t.id);
    threadIdsByReview.set(reviewId, list);
  }

  const myLastReviewedSha = item.myLastReview?.commitOid ?? null;
  const commitList = pr.allCommits.nodes.map((n) => n.commit);
  const reviewedIdx = myLastReviewedSha ? commitList.findIndex((c) => c.oid === myLastReviewedSha) : -1;
  const commits: CommitItem[] = commitList.map((c, i) => ({
    oid: c.oid,
    messageHeadline: c.messageHeadline,
    messageBody: c.messageBody,
    committedDate: c.committedDate,
    author: { name: c.author?.name ?? null, login: c.author?.user?.login ?? null, avatarUrl: c.author?.user?.avatarUrl ?? null },
    isMerge: c.parents.totalCount > 1,
    ci: rollupToCi(c.statusCheckRollup?.state),
    sinceMyReview: myLastReviewedSha ? (reviewedIdx === -1 ? !!item.forcePushedSinceMyReview : i > reviewedIdx) : false,
  }));

  const checks: CheckItem[] = [];
  for (const c of contexts) {
    if (c.__typename === 'CheckRun') {
      checks.push({
        id: c.id,
        kind: 'check',
        name: c.name,
        workflow: c.checkSuite?.workflowRun?.workflow.name ?? null,
        app: c.checkSuite?.app?.name ?? null,
        status: c.status,
        conclusion: c.conclusion,
        state: checkState(c.status, c.conclusion),
        url: c.detailsUrl,
        startedAt: c.startedAt,
        completedAt: c.completedAt,
        jobId: c.checkSuite?.app?.slug === 'github-actions' ? c.databaseId : null,
        description: c.title,
      });
    } else if (c.__typename === 'StatusContext') {
      checks.push({
        id: c.id,
        kind: 'status',
        name: c.context,
        workflow: null,
        app: null,
        status: c.state,
        conclusion: c.state,
        state: statusState(c.state),
        url: c.targetUrl,
        startedAt: c.createdAt,
        completedAt: null,
        jobId: null,
        description: c.description,
      });
    }
  }
  const order = { failure: 0, pending: 1, neutral: 2, success: 3, none: 4 } as const;
  checks.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));

  const timeline: TimelineItem[] = [];
  for (const n of timelineNodes) {
    const tn = n.__typename as string;
    const any = n as Record<string, any>;
    switch (tn) {
      case 'IssueComment':
        timeline.push({
          type: 'comment',
          id: any.id,
          author: actor(any.author),
          body: any.body,
          bodyHTML: any.bodyHTML,
          createdAt: any.createdAt,
          url: any.url,
          isMe: any.author?.login === v.login,
          canEdit: any.author?.login === v.login && !!any.viewerCanUpdate,
          bot: isBotBody(any.body),
        });
        break;
      case 'PullRequestReview': {
        if (any.state === 'PENDING') break;
        const tids = threadIdsByReview.get(any.id) ?? [];
        // Skip empty "commented" reviews that only exist as containers of thread replies.
        if (any.state === 'COMMENTED' && !any.body && tids.length === 0) break;
        timeline.push({
          type: 'review',
          id: any.id,
          author: actor(any.author),
          state: any.state as ReviewState,
          body: any.body,
          bodyHTML: any.bodyHTML,
          createdAt: any.submittedAt ?? any.createdAt,
          url: any.url,
          commitOid: any.commit?.oid ?? null,
          threadIds: tids,
          isMe: any.author?.login === v.login,
          canEdit: any.author?.login === v.login && !!any.viewerCanUpdate,
          bot: isBotBody(any.body) || isBotBody(any.comments?.nodes?.[0]?.body),
        });
        break;
      }
      case 'PullRequestCommit': {
        const c = any.commit;
        const entry = { oid: c.oid, messageHeadline: c.messageHeadline, author: c.author?.user?.login ?? c.author?.name ?? null, isMerge: c.parents.totalCount > 1 };
        const last = timeline[timeline.length - 1];
        if (last && last.type === 'commits') last.commits.push(entry);
        else timeline.push({ type: 'commits', id: any.id, createdAt: c.committedDate, commits: [entry] });
        break;
      }
      case 'HeadRefForcePushedEvent':
        timeline.push({
          type: 'force_push',
          id: any.id,
          createdAt: any.createdAt,
          actor: any.actor?.login ?? null,
          before: any.beforeCommit?.oid ?? null,
          after: any.afterCommit?.oid ?? null,
        });
        break;
      case 'ReviewRequestedEvent':
        timeline.push({
          type: 'review_requested',
          id: any.id,
          createdAt: any.createdAt,
          actor: any.actor?.login ?? null,
          reviewer: any.requestedReviewer?.login ?? (any.requestedReviewer?.slug ? `team ${any.requestedReviewer.slug}` : null),
        });
        break;
      default: {
        const map: Record<string, [string, string]> = {
          ReviewRequestRemovedEvent: ['removed a review request', 'x'],
          MergedEvent: ['merged this pull request', 'merged'],
          ClosedEvent: ['closed this pull request', 'closed'],
          ReopenedEvent: ['reopened this pull request', 'reopened'],
          ReadyForReviewEvent: ['marked this pull request as ready for review', 'eye'],
          ConvertToDraftEvent: ['marked this pull request as draft', 'draft'],
          ReviewDismissedEvent: ['dismissed a review', 'x'],
          BaseRefChangedEvent: [`changed the base branch from ${any.previousRefName} to ${any.currentRefName}`, 'branch'],
        };
        const m = map[tn];
        if (m) timeline.push({ type: 'event', id: any.id, createdAt: any.createdAt, actor: any.actor?.login ?? null, text: m[0], icon: m[1] });
      }
    }
  }

  const trusted =
    !pr.isCrossRepository &&
    pr.author?.__typename !== 'Bot' &&
    ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.authorAssociation ?? '');

  return {
    item,
    nodeId: pr.id,
    body: pr.body,
    bodyHTML: pr.bodyHTML,
    baseSha: pr.baseRefOid,
    timeline,
    threads,
    commits,
    checks,
    files,
    closingIssues: pr.closingIssuesReferences.nodes,
    viewer: { login: v.login, avatarUrl: v.avatarUrl },
    myLastReviewedSha,
    authorCanBeTrusted: trusted,
    botFindings: botFindingsFor(repo, number),
  };
}

// ---------------- Diffs ----------------

const fullDiffCache = new Map<string, DiffFile[]>();

type RestFile = {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  sha?: string | null;
};

function toDiffFile(f: RestFile): DiffFile {
  return {
    path: f.filename,
    previousPath: f.previous_filename ?? null,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    patch: f.patch ?? null,
    sha: f.sha ?? null,
  };
}

/** The PR moved on since the page loaded: its diff and comment positions are for another commit. */
export class StaleHeadError extends Error {
  status = 409;
  currentHead: string;
  constructor(currentHead: string) {
    super('This PR has new commits since the page loaded. Reload it to see the current diff.');
    this.currentHead = currentHead;
  }
}

/**
 * Every file of the PR at `headSha`. GitHub only lists files for the current head, so the head is
 * checked before and after listing: a cached diff always belongs to the commit in its key.
 */
export async function getFullPrFiles(repo: string, number: number, headSha: string): Promise<DiffFile[]> {
  const key = `${repo}#${number}@${headSha}`;
  const hit = fullDiffCache.get(key);
  if (hit) return hit;
  const { owner, name } = splitRepo(repo);
  const gh = forRepo(repo).rest;
  const currentHead = async () => (await gh.pulls.get({ owner, repo: name, pull_number: number })).data.head.sha;
  const stale = (head: string) => {
    invalidatePrDetail(repo, number); // so the reload that follows sees the new head
    return new StaleHeadError(head);
  };
  const before = await currentHead();
  if (before !== headSha) throw stale(before);
  const files = (await gh.paginate(gh.pulls.listFiles, { owner, repo: name, pull_number: number, per_page: 100 })) as RestFile[];
  const after = await currentHead();
  if (after !== headSha) throw stale(after);
  const out = files.map(toDiffFile);
  fullDiffCache.set(key, out);
  if (fullDiffCache.size > 50) fullDiffCache.delete(fullDiffCache.keys().next().value!);
  return out;
}

function anchorsFor(files: DiffFile[]): Record<string, { right: number[]; left: number[] }> {
  const out: Record<string, { right: number[]; left: number[] }> = {};
  for (const f of files) out[f.path] = anchorableLines(f.patch);
  return out;
}

/** The lines of each file a comment can go on, by path. */
export async function getAnchors(repo: string, number: number, headSha: string): Promise<Record<string, { right: number[]; left: number[] }>> {
  return anchorsFor(await getFullPrFiles(repo, number, headSha));
}

export async function getDiff(
  repo: string,
  number: number,
  opts: { range: 'all' | 'since_review' | 'commit'; base?: string; head: string; baseSha: string; commit?: string },
): Promise<DiffResponse> {
  const { owner, name } = splitRepo(repo);
  const full = await getFullPrFiles(repo, number, opts.head);
  if (opts.range === 'all') {
    return { range: 'all', base: opts.baseSha, head: opts.head, files: full };
  }
  if (opts.range === 'commit' && opts.commit) {
    const res = await forRepo(repo).rest.repos.getCommit({ owner, repo: name, ref: opts.commit });
    const files = ((res.data.files ?? []) as RestFile[]).map(toDiffFile);
    const parent = res.data.parents?.[0]?.sha ?? '';
    const warning = (res.data.parents?.length ?? 0) > 1 ? 'Merge commit: showing the diff against its first parent.' : undefined;
    return { range: 'commit', base: parent, head: opts.commit, files, warning, anchorable: anchorsFor(full) };
  }
  if (!opts.base) throw httpError(400, 'No reviewed commit to compare from');
  const res = await forRepo(repo).rest.repos.compareCommitsWithBasehead({ owner, repo: name, basehead: `${opts.base}...${opts.head}` });
  const files = ((res.data.files ?? []) as RestFile[]).map(toDiffFile);
  let warning: string | undefined;
  if (res.data.status === 'diverged') {
    const baseRef = (await forRepo(repo).rest.pulls.get({ owner, repo: name, pull_number: number })).data.base.ref;
    const prPaths = full.flatMap((f) => (f.previousPath ? [f.path, f.previousPath] : [f.path]));
    const inter = await interdiff(repo, number, { reviewed: opts.base, head: opts.head, baseRef, prPaths }).catch(() => null);
    if (inter) {
      return {
        range: 'since_review',
        base: opts.base,
        head: opts.head,
        files: inter.files,
        interdiff: true,
        warning: `Force push since your review: this compares the commit you reviewed with the head, file by file, for the files this PR touches.${inter.rebased ? ' The branch was also rebased: files the base branch changed are marked.' : ''}`,
        anchorable: anchorsFor(full),
      };
    }
    warning =
      'The commit you reviewed is no longer in the branch (force push or rebase). This diff runs from the common ancestor, so it can include changes that were already there. Add the folder holding a clone of this repository to Project roots in Settings to see only what the author changed.';
  } else {
    const merges = (res.data.commits ?? []).filter((c) => (c.parents?.length ?? 0) > 1).length;
    if (merges > 0) warning = `${merges} merge commit${merges > 1 ? 's' : ''} since your review: changes merged in from the base branch also show here.`;
  }
  return { range: 'since_review', base: opts.base, head: opts.head, files, warning, anchorable: anchorsFor(full) };
}

export async function getFileLines(repo: string, path: string, ref: string): Promise<string[]> {
  const { owner, name } = splitRepo(repo);
  const res = await forRepo(repo).rest.repos.getContent({ owner, repo: name, path, ref, mediaType: { format: 'raw' } });
  const text = typeof res.data === 'string' ? res.data : String(res.data);
  return text.split('\n');
}

export async function getJobLogTail(repo: string, jobId: number, maxLines = 400): Promise<{ lines: string[]; truncated: boolean }> {
  const { owner, name } = splitRepo(repo);
  const res = await forRepo(repo).rest.actions.downloadJobLogsForWorkflowRun({ owner, repo: name, job_id: jobId });
  const text = typeof res.data === 'string' ? res.data : Buffer.from(res.data as ArrayBuffer).toString('utf8');
  const all = text
    .split('\n')
    .map((l) => l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '').replace(/\x1b\[[0-9;]*[A-Za-z]|\[(?:\d{1,3};)*\d{1,3}m/g, ''));
  return { lines: all.slice(-maxLines), truncated: all.length > maxLines };
}
