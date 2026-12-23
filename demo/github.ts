// Answers the GitHub requests the server makes, from the made-up data. Changes last until the demo stops.
import { PRS, REPOS, VIEWER, VIEWER_TEAM, type DemoCheck, type DemoPr } from './data.ts';
import { ago, baseSha, commitSha, diff, fullDiff, headSha, html, hunkTo, lineOf, sha, snapshot, snapshotIndex } from './model.ts';

const NOW = () => new Date().toISOString();
const page = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

interface Comment {
  id: string;
  databaseId: number;
  by: string;
  at: string;
  body: string;
}
interface Thread {
  id: string;
  reviewId: string;
  path: string;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  side: 'LEFT' | 'RIGHT';
  hunk: string;
  resolved: boolean;
  comments: Comment[];
}
interface Review extends Comment {
  state: string;
  commit: string;
}
interface State {
  updatedAt: string;
  decision: string | null;
  requests: string[];
  reviews: Review[];
  threads: Thread[];
  comments: Comment[];
  viewed: Set<string>;
}

let ids = 1000;
const comment = (by: string, at: string, body: string): Comment => ({ id: `C_${++ids}`, databaseId: ids, by, at, body });

const states = new Map<DemoPr, State>();
for (const pr of PRS) {
  const reviews = (pr.reviews ?? []).map((r) => ({ ...comment(r.by, ago(r.hoursAgo), r.body), state: r.state, commit: commitSha(pr, r.commit) }));
  const head = snapshot(pr, pr.commits.length - 1);
  const threads = (pr.threads ?? []).map((t): Thread => {
    const reviewed = pr.reviews![t.review].commit;
    const originalLine = lineOf(snapshot(pr, reviewed)[t.path], t.at);
    return {
      id: `T_${++ids}`,
      reviewId: reviews[t.review].id,
      path: t.path,
      line: lineOf(head[t.path], t.at),
      startLine: null,
      originalLine,
      side: 'RIGHT',
      hunk: hunkTo(diff(pr, -1, reviewed).find((f) => f.filename === t.path)?.patch, originalLine),
      resolved: !!t.resolved,
      comments: t.comments.map((c) => comment(c.by, ago(c.hoursAgo), c.body)),
    };
  });
  const comments = (pr.comments ?? []).map((c) => comment(c.by, ago(c.hoursAgo), c.body));
  const hours = [pr.endedHoursAgo ?? pr.hoursAgo, ...pr.commits.map((c) => c.hoursAgo), ...(pr.reviews ?? []).map((r) => r.hoursAgo), ...(pr.threads ?? []).flatMap((t) => t.comments.map((c) => c.hoursAgo))];
  states.set(pr, { updatedAt: ago(Math.min(...hours)), decision: pr.decision ?? null, requests: [...(pr.requests ?? [])], reviews, threads, comments, viewed: new Set() });
}

export const threadIds = (pr: DemoPr): string[] => states.get(pr)!.threads.map((t) => t.id);

const url = (pr: DemoPr) => `https://github.com/${pr.repo}/pull/${pr.number}`;
export const jobId = (pr: DemoPr, name: string): number => Number.parseInt(sha(pr.repo, pr.number, name).slice(0, 8), 16);

function actor(login: string) {
  return { login, avatarUrl: `/demo/avatar/${login}.svg`, __typename: login === 'dependabot' ? 'Bot' : 'User' };
}

function reviewer(name: string) {
  const [org, slug] = name.split('/');
  return { requestedReviewer: slug ? { __typename: 'Team', slug, name: slug, organization: { login: org } } : actor(name) };
}

function rollup(checks: DemoCheck[] | undefined) {
  if (!checks?.length) return null;
  const count = (state: DemoCheck['state']) => checks.filter((c) => c.state === state).length;
  return {
    state: count('FAILURE') ? 'FAILURE' : count('PENDING') ? 'PENDING' : 'SUCCESS',
    contexts: {
      totalCount: checks.length,
      checkRunCountsByState: [
        { state: 'SUCCESS', count: count('SUCCESS') },
        { state: 'FAILURE', count: count('FAILURE') },
        { state: 'IN_PROGRESS', count: count('PENDING') },
      ],
      statusContextCountsByState: [],
      ...page([] as unknown[]),
    },
  };
}

const parents = { totalCount: 1 };

/** The fields every list of pull requests asks for. */
function listNode(pr: DemoPr) {
  const s = states.get(pr)!;
  const files = fullDiff(pr);
  const ended = pr.endedHoursAgo === undefined ? null : ago(pr.endedHoursAgo);
  const threads = s.threads.map((t) => ({
    id: t.id,
    isResolved: t.resolved,
    isOutdated: t.line === null,
    path: t.path,
    first: { nodes: t.comments.slice(0, 1).map((c) => ({ state: 'SUBMITTED', author: { login: c.by }, body: c.body, createdAt: c.at, pullRequestReview: { id: t.reviewId } })) },
    last: { totalCount: t.comments.length, nodes: t.comments.slice(-3).map((c) => ({ state: 'SUBMITTED', author: { login: c.by }, createdAt: c.at })) },
  }));
  return {
    id: `PR_${pr.repo}_${pr.number}`,
    number: pr.number,
    title: pr.title,
    url: url(pr),
    isDraft: !!pr.draft,
    state: pr.state ?? 'OPEN',
    createdAt: ago(pr.hoursAgo),
    updatedAt: s.updatedAt,
    mergedAt: pr.state === 'MERGED' ? ended : null,
    closedAt: ended,
    headRefName: pr.branch,
    baseRefName: 'main',
    headRefOid: headSha(pr),
    baseRefOid: baseSha(pr),
    isCrossRepository: false,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    changedFiles: files.length,
    reviewDecision: s.decision,
    mergeable: pr.conflicts ? 'CONFLICTING' : 'MERGEABLE',
    mergeStateStatus: s.decision === 'APPROVED' ? 'CLEAN' : 'BLOCKED',
    totalCommentsCount: s.comments.length + s.threads.reduce((n, t) => n + t.comments.length, 0),
    authorAssociation: 'MEMBER',
    author: actor(pr.author),
    repository: { nameWithOwner: pr.repo },
    labels: { nodes: (pr.labels ?? []).map(([name, color]) => ({ name, color })) },
    reviewRequests: { nodes: s.requests.map(reviewer) },
    reviews: { nodes: s.reviews.map((r) => ({ id: r.id, state: r.state, submittedAt: r.at, body: r.body, author: actor(r.by), commit: { oid: r.commit } })) },
    latestOpinionatedReviews: { nodes: s.reviews.filter((r) => r.state !== 'COMMENTED').map((r) => ({ state: r.state, author: actor(r.by) })) },
    reviewThreads: { totalCount: threads.length, nodes: threads },
    commits: { totalCount: pr.commits.length, nodes: pr.commits.map((c, i) => ({ commit: { oid: commitSha(pr, i), committedDate: ago(c.hoursAgo), parents } })) },
    headCommit: { nodes: [{ commit: { oid: headSha(pr), statusCheckRollup: rollup(pr.checks) } }] },
    timelineItems: {
      nodes: (pr.requests ?? []).map((name) => ({ __typename: 'ReviewRequestedEvent', createdAt: ago(pr.requestedHoursAgo ?? pr.hoursAgo), ...reviewer(name) })),
    },
  };
}

function checkNode(pr: DemoPr, c: DemoCheck) {
  const started = (pr.commits[pr.commits.length - 1].hoursAgo * 60 - 1) / 60;
  if (!c.workflow) {
    return { __typename: 'StatusContext', id: c.name, context: c.name, state: c.state, description: 'Ready', targetUrl: null, createdAt: ago(started) };
  }
  return {
    __typename: 'CheckRun',
    id: c.name,
    databaseId: jobId(pr, c.name),
    name: c.name,
    status: c.state === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion: c.state === 'PENDING' ? null : c.state,
    startedAt: ago(started),
    completedAt: c.state === 'PENDING' ? null : ago(started - (c.minutes ?? 1) / 60),
    detailsUrl: null,
    title: null,
    checkSuite: { app: { name: 'GitHub Actions', slug: 'github-actions' }, workflowRun: { workflow: { name: c.workflow } } },
  };
}

function timeline(pr: DemoPr) {
  const s = states.get(pr)!;
  const commits = pr.commits.map((c, i) => ({
    at: ago(c.hoursAgo),
    node: { __typename: 'PullRequestCommit', id: `K_${commitSha(pr, i)}`, commit: { oid: commitSha(pr, i), messageHeadline: c.headline, committedDate: ago(c.hoursAgo), author: { name: c.by ?? pr.author, user: { login: c.by ?? pr.author } }, parents } },
  }));
  const text = (c: Comment) => ({ id: c.id, body: c.body, bodyHTML: html(c.body), createdAt: c.at, url: `${url(pr)}#${c.id}`, viewerCanUpdate: c.by === VIEWER, author: actor(c.by) });
  const comments = s.comments.map((c) => ({ at: c.at, node: { __typename: 'IssueComment', ...text(c) } }));
  const reviews = s.reviews.map((r) => ({ at: r.at, node: { __typename: 'PullRequestReview', ...text(r), state: r.state, submittedAt: r.at, commit: { oid: r.commit }, comments: { nodes: [] } } }));
  const requestedAt = ago(pr.requestedHoursAgo ?? pr.hoursAgo);
  const requests = (pr.requests ?? []).map((name) => ({ at: requestedAt, node: { __typename: 'ReviewRequestedEvent', id: `Q_${name}`, createdAt: requestedAt, actor: { login: pr.author }, ...reviewer(name) } }));
  const end = pr.endedHoursAgo === undefined ? [] : [{ at: ago(pr.endedHoursAgo), node: { __typename: pr.state === 'MERGED' ? 'MergedEvent' : 'ClosedEvent', id: 'E_1', createdAt: ago(pr.endedHoursAgo), actor: { login: pr.author } } }];
  return page([...commits, ...comments, ...reviews, ...requests, ...end].sort((a, b) => a.at.localeCompare(b.at)).map((e) => e.node));
}

function detailNode(pr: DemoPr) {
  const s = states.get(pr)!;
  const checks = rollup(pr.checks);
  return {
    ...listNode(pr),
    body: pr.body ?? '',
    bodyHTML: html(pr.body ?? ''),
    closingIssuesReferences: { nodes: pr.issue ? [{ ...pr.issue, url: `https://github.com/${pr.repo}/issues/${pr.issue.number}`, state: 'OPEN' }] : [] },
    files: page(
      fullDiff(pr).map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions, changeType: f.status.toUpperCase(), viewerViewedState: s.viewed.has(f.filename) ? 'VIEWED' : 'UNVIEWED' })),
    ),
    detailThreads: page(
      s.threads.map((t) => ({
        id: t.id,
        isResolved: t.resolved,
        isOutdated: t.line === null,
        path: t.path,
        line: t.line,
        startLine: t.startLine,
        originalLine: t.originalLine,
        diffSide: t.side,
        subjectType: 'LINE',
        viewerCanResolve: !t.resolved,
        viewerCanUnresolve: t.resolved,
        viewerCanReply: true,
        comments: {
          nodes: t.comments.map((c) => ({
            id: c.id,
            databaseId: c.databaseId,
            state: 'SUBMITTED',
            body: c.body,
            bodyHTML: html(c.body),
            createdAt: c.at,
            diffHunk: t.hunk,
            url: `${url(pr)}#${c.id}`,
            viewerCanUpdate: c.by === VIEWER,
            author: actor(c.by),
            pullRequestReview: { id: t.reviewId },
          })),
        },
      })),
    ),
    allCommits: {
      nodes: pr.commits.map((c, i) => ({
        commit: {
          oid: commitSha(pr, i),
          messageHeadline: c.headline,
          messageBody: '',
          committedDate: ago(c.hoursAgo),
          author: { name: c.by ?? pr.author, user: actor(c.by ?? pr.author) },
          parents,
          statusCheckRollup: { state: i === pr.commits.length - 1 ? (checks?.state ?? 'SUCCESS') : 'SUCCESS' },
        },
      })),
    },
    checksCommit: { nodes: [{ commit: { oid: headSha(pr), statusCheckRollup: checks && { state: checks.state, contexts: page(pr.checks!.map((c) => checkNode(pr, c))) } } }] },
    timeline: timeline(pr),
  };
}

const inRepo = (repo: string) => PRS.filter((pr) => pr.repo === repo);
const isOpen = (pr: DemoPr) => (pr.state ?? 'OPEN') === 'OPEN';
const newestFirst = (a: DemoPr, b: DemoPr) => states.get(b)!.updatedAt.localeCompare(states.get(a)!.updatedAt);
const find = (repo: string, number: number) => PRS.find((pr) => pr.repo === repo && pr.number === number);

function edges(list: DemoPr[], after: unknown) {
  const from = after ? Number(after) + 1 : 0;
  const nodes = list.slice(from, from + 25);
  return { pageInfo: { hasNextPage: from + 25 < list.length }, edges: nodes.map((pr, i) => ({ cursor: String(from + i), node: listNode(pr) })) };
}

/** The pull requests a search asks for: the demo only understands repo:, is: and the merged/closed dates. */
function search(q: string): DemoPr[] {
  const repos = [...q.matchAll(/repo:(\S+)/g)].map((m) => m[1]);
  const since = /(?:merged|closed|updated):>=?(\S+)/.exec(q)?.[1];
  return PRS.filter(
    (pr) =>
      !isOpen(pr) &&
      (!repos.length || repos.includes(pr.repo)) &&
      (!/is:merged/.test(q) || pr.state === 'MERGED') &&
      (!/is:unmerged/.test(q) || pr.state === 'CLOSED') &&
      (!since || ago(pr.endedHoursAgo!) >= since),
  ).sort(newestFirst);
}

type Vars = Record<string, any>;

function query(name: string, text: string, v: Vars): unknown {
  const repo = `${v.owner}/${v.name}`;
  switch (name) {
    case 'Viewer':
      return { viewer: actor(VIEWER) };
    case 'ViewerTeams':
      return { viewer: { organizations: { nodes: [{ login: VIEWER_TEAM.org, teams: { nodes: [{ slug: VIEWER_TEAM.slug }] } }] } } };
    case 'OpenFingerprint':
    case 'OpenPrs':
      return { repository: { pullRequests: page(inRepo(repo).filter(isOpen).sort(newestFirst).map(listNode)) } };
    case 'PrsByNumber':
      return { repository: Object.fromEntries([...text.matchAll(/pr(\d+): pullRequest/g)].map(([, n]) => [`pr${n}`, find(repo, Number(n)) ? listNode(find(repo, Number(n))!) : null])) };
    case 'InvolvedFingerprint':
      return { involves: { nodes: [] }, requested: { nodes: [] }, reviewed: { nodes: [] } };
    case 'PrsById':
      return { nodes: [] };
    case 'RecentClosed':
      return { search: { nodes: search(v.q).slice(0, 40).map(listNode) } };
    case 'RepoHistory':
      return { repository: { pullRequests: edges(inRepo(repo).filter((pr) => v.states.includes(pr.state ?? 'OPEN')).sort(newestFirst), v.after) } };
    case 'SearchHistory':
      return { search: edges(search(v.q), v.after) };
    case 'PrDetail': {
      const pr = find(repo, v.number);
      return { repository: { pullRequest: pr ? detailNode(pr) : null } };
    }
    default:
      throw new Error(`The demo has no answer for the query ${name || text.slice(0, 80)}`);
  }
}

const touch = (pr: DemoPr) => (states.get(pr)!.updatedAt = NOW());

function change(text: string, v: Vars): unknown {
  for (const [pr, s] of states) {
    if (/(un)?markFileAsViewed/.test(text) && v.id === `PR_${pr.repo}_${pr.number}`) {
      if (text.includes('unmark')) s.viewed.delete(v.path);
      else s.viewed.add(v.path);
      return { result: { clientMutationId: null } };
    }
    const thread = s.threads.find((t) => t.id === v.id);
    if (thread) {
      if (text.includes('ThreadReply')) thread.comments.push(comment(VIEWER, NOW(), v.body));
      else thread.resolved = !text.includes('unresolveReviewThread');
      touch(pr);
      return { result: { clientMutationId: null } };
    }
    const own = [...s.comments, ...s.reviews, ...s.threads.flatMap((t) => t.comments)].find((c) => c.id === v.id);
    if (own) {
      own.body = v.body;
      return { result: { comment: { body: own.body, bodyHTML: html(own.body) } } };
    }
  }
  throw new Error('The demo does not know what to change');
}

function editable(id: string): unknown {
  for (const s of states.values()) {
    for (const [type, list] of [['IssueComment', s.comments], ['PullRequestReview', s.reviews], ['PullRequestReviewComment', s.threads.flatMap((t) => t.comments)]] as const) {
      const c = list.find((x) => x.id === id);
      if (c) return { node: { __typename: type, body: c.body, viewerDidAuthor: c.by === VIEWER } };
    }
  }
  return { node: null };
}

function graphql(body: { query: string; variables?: Vars }): Response {
  const v = body.variables ?? {};
  const rateLimit = { remaining: 4987, limit: 5000, resetAt: ago(-0.6), cost: 1 };
  if (/^\s*mutation/.test(body.query)) return Response.json({ data: change(body.query, v) });
  if (/node\(id: \$id\)/.test(body.query)) return Response.json({ data: editable(v.id) });
  return Response.json({ data: { ...(query(/query (\w+)/.exec(body.query)?.[1] ?? '', body.query, v) as object), rateLimit } });
}

/** A review from the composer: its comments become threads. */
function createReview(pr: DemoPr, input: { event: string; body?: string; commit_id: string; comments?: { path: string; line: number; start_line?: number; side?: 'LEFT' | 'RIGHT'; body: string }[] }) {
  const s = states.get(pr)!;
  const state = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED' }[input.event] ?? 'COMMENTED';
  const review: Review = { ...comment(VIEWER, NOW(), input.body ?? ''), state, commit: input.commit_id };
  s.reviews.push(review);
  if (state !== 'COMMENTED') s.decision = state;
  s.requests = s.requests.filter((r) => r !== VIEWER);
  for (const c of input.comments ?? []) {
    const patch = fullDiff(pr).find((f) => f.filename === c.path)?.patch;
    s.threads.push({ id: `T_${++ids}`, reviewId: review.id, path: c.path, line: c.line, startLine: c.start_line ?? null, originalLine: c.line, side: c.side ?? 'RIGHT', hunk: hunkTo(patch, c.line), resolved: false, comments: [comment(VIEWER, NOW(), c.body)] });
  }
  touch(pr);
  return { html_url: `${url(pr)}#${review.id}` };
}

function rest(method: string, path: string, params: URLSearchParams, body: any): Response {
  const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
  const repo = m?.[1] ?? '';
  const tail = m?.[2] ?? '';
  const none = () => Response.json({ message: 'Not Found' }, { status: 404 });
  if (!REPOS.includes(repo)) return none();
  if (!tail) return Response.json({ full_name: repo });

  const ofPr = /^\/(pulls|issues)\/(\d+)(\/\w+)?$/.exec(tail);
  if (ofPr) {
    const pr = find(repo, Number(ofPr[2]));
    if (!pr) return none();
    if (ofPr[1] === 'issues') {
      states.get(pr)!.comments.push(comment(VIEWER, NOW(), body.body));
      touch(pr);
      return Response.json({}, { status: 201 });
    }
    if (ofPr[3] === '/files') return Response.json(fullDiff(pr));
    if (ofPr[3] === '/reviews' && method === 'POST') return Response.json(createReview(pr, body));
    return Response.json({ head: { sha: headSha(pr) }, base: { ref: 'main' } });
  }

  const job = /^\/actions\/jobs\/(\d+)\/logs$/.exec(tail);
  if (job) {
    for (const pr of inRepo(repo)) {
      const check = pr.checks?.find((c) => jobId(pr, c.name) === Number(job[1]));
      if (check) return new Response(check.log ?? 'Done.', { headers: { 'content-type': 'text/plain' } });
    }
    return none();
  }

  const commit = /^\/commits\/(\w+)$/.exec(tail);
  const range = /^\/compare\/(\w+)\.\.\.(\w+)$/.exec(tail);
  const file = /^\/contents\/(.+)$/.exec(tail);
  for (const pr of inRepo(repo)) {
    if (commit) {
      const i = snapshotIndex(pr, commit[1]);
      if (i !== null && i >= 0) return Response.json({ files: diff(pr, i - 1, i), parents: [{ sha: i ? commitSha(pr, i - 1) : baseSha(pr) }] });
    } else if (range) {
      const [from, to] = [snapshotIndex(pr, range[1]), snapshotIndex(pr, range[2])];
      if (from !== null && to !== null) return Response.json({ status: 'ahead', files: diff(pr, from, to), commits: [] });
    } else if (file) {
      const i = snapshotIndex(pr, params.get('ref') ?? '');
      const content = i === null ? undefined : snapshot(pr, i)[file[1]];
      if (content !== undefined) return new Response(content, { headers: { 'content-type': 'text/plain' } });
    }
  }
  return none();
}

/** Stands in for `fetch`: api.github.com is answered here, and nothing else can be reached. */
export async function demoFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const target = new URL(input instanceof Request ? input.url : input);
  if (target.host !== 'api.github.com') throw new Error(`The demo has no network: ${target.host}`);
  const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
  if (target.pathname === '/graphql') return graphql(body);
  return rest(init.method ?? 'GET', decodeURIComponent(target.pathname), target.searchParams, body);
}
