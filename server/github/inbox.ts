import { db, getSettings, listRepos } from '../db.ts';
import { preparedLookup } from '../claude/prepared.ts';
import { botStateFor } from '../scheduled-state.ts';
import { triageFor, triageRows } from '../triage.ts';
import { NO_TRIAGE, type AccountStatus, type Actor, type InboxResponse, type PrListItem, type RepoStatus, type Section } from '../../shared/types.ts';
import { classify, type ClassifyContext, type RawPr } from './classify.ts';
import { client, findAccountFor, listAccounts, noAccountError, splitRepo, type Client, type RateLimit } from './client.ts';
import {
  INVOLVED_FINGERPRINT_QUERY,
  OPEN_FINGERPRINT_QUERY,
  OPEN_PRS_QUERY,
  PRS_BY_ID_QUERY,
  PRS_BY_NUMBER_QUERY,
  RECENT_CLOSED_QUERY,
  VIEWER_QUERY,
  VIEWER_TEAMS_QUERY,
} from './queries.ts';

const FULL_REFRESH_MS = 10 * 60_000;
const CLOSED_REFRESH_MS = 5 * 60_000;

interface RepoCache {
  account: string;
  raw: Map<number, RawPr>;
  fingerprint: Map<number, string>;
  lastFull: number;
  lastCheck: number;
  closed: PrListItem[];
  closedAt: number;
  error?: string;
  inflight?: Promise<void>;
}

/** Open PRs that involve an account, across every repository it can see. Keyed by PR node id. */
interface InvolvedCache {
  entries: Map<string, { repo: string; pr: RawPr }>;
  fingerprint: Map<string, string>;
  lastFull: number;
  lastCheck: number;
  closed: PrListItem[];
  closedAt: number;
  error?: string;
  inflight?: Promise<void>;
}

const caches = new Map<string, RepoCache>();
const involvedCaches = new Map<string, InvolvedCache>();

type Viewer = Actor & { teams: string[] };
const viewers = new Map<string, Viewer & { fetchedAt: number }>();

export async function getViewer(account: string): Promise<Viewer> {
  const cached = viewers.get(account);
  if (cached && Date.now() - cached.fetchedAt < 60 * 60_000) return cached;
  const gh = client(account);
  const v = await gh.graphql<{ viewer: { login: string; avatarUrl: string } }>(VIEWER_QUERY);
  let teams: string[] = [];
  try {
    const t = await gh.graphql<{ viewer: { organizations: { nodes: { login: string; teams: { nodes: { slug: string }[] } }[] } } }>(
      VIEWER_TEAMS_QUERY,
      { login: v.viewer.login },
    );
    teams = t.viewer.organizations.nodes.flatMap((o) => o.teams.nodes.map((tm) => `${o.login}/${tm.slug}`));
  } catch {
    // read:org missing: team requests won't count as "requested from me"
  }
  const viewer = { login: v.viewer.login, avatarUrl: v.viewer.avatarUrl, teams, fetchedAt: Date.now() };
  viewers.set(account, viewer);
  return viewer;
}

type FingerprintNode = {
  number: number;
  updatedAt: string;
  headRefOid: string;
  mergeable: string | null;
  reviewDecision: string | null;
  headCommit: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
};

function fp(n: FingerprintNode | RawPr): string {
  const rollup = n.headCommit?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? '';
  return [n.updatedAt, n.headRefOid, n.mergeable ?? '', n.reviewDecision ?? '', rollup].join('|');
}

async function fullFetch(gh: Client, repo: string, cache: RepoCache): Promise<void> {
  const { owner, name } = splitRepo(repo);
  const raw = new Map<number, RawPr>();
  let cursor: string | null = null;
  for (let page = 0; page < 40; page++) {
    const res: { repository: { pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: RawPr[] } } } =
      await gh.graphql(OPEN_PRS_QUERY, { owner, name, cursor });
    for (const pr of res.repository.pullRequests.nodes) raw.set(pr.number, pr);
    if (!res.repository.pullRequests.pageInfo.hasNextPage) break;
    cursor = res.repository.pullRequests.pageInfo.endCursor;
  }
  cache.raw = raw;
  cache.fingerprint = new Map([...raw.values()].map((p) => [p.number, fp(p)]));
  cache.lastFull = Date.now();
}

async function fetchNumbers(gh: Client, repo: string, numbers: number[]): Promise<RawPr[]> {
  const { owner, name } = splitRepo(repo);
  const out: RawPr[] = [];
  for (let i = 0; i < numbers.length; i += 8) {
    const chunk = numbers.slice(i, i + 8);
    const res = await gh.graphql<{ repository: Record<string, RawPr | null> }>(PRS_BY_NUMBER_QUERY(chunk), { owner, name });
    for (const key of Object.keys(res.repository)) {
      const pr = res.repository[key];
      if (pr) out.push(pr);
    }
  }
  return out;
}

/**
 * Which cached PRs closed, given the open PRs the fingerprint query returned (newest update first).
 * When there are more open PRs than one page, a cached PR missing from the page may just be older
 * than it, so only PRs updated after the page's oldest entry count as closed; the next full fetch
 * settles the rest. Exported for tests.
 */
export function closedSince(cached: Map<number, { updatedAt: string }>, page: { number: number; updatedAt: string }[], hasMore: boolean): number[] {
  const openNow = new Set(page.map((n) => n.number));
  const oldest = page.length ? page[page.length - 1].updatedAt : '';
  return [...cached]
    .filter(([n, pr]) => !openNow.has(n) && (!hasMore || pr.updatedAt > oldest))
    .map(([n]) => n);
}

async function incrementalFetch(gh: Client, repo: string, cache: RepoCache): Promise<boolean> {
  const { owner, name } = splitRepo(repo);
  const res = await gh.graphql<{ repository: { pullRequests: { pageInfo: { hasNextPage: boolean }; nodes: FingerprintNode[] } } }>(
    OPEN_FINGERPRINT_QUERY,
    { owner, name },
  );
  const { nodes, pageInfo } = res.repository.pullRequests;
  const closed = closedSince(cache.raw, nodes, pageInfo.hasNextPage);
  for (const n of closed) {
    cache.raw.delete(n);
    cache.fingerprint.delete(n);
  }
  const changed = nodes.filter((n) => cache.fingerprint.get(n.number) !== fp(n)).map((n) => n.number);
  if (changed.length) {
    const prs = await fetchNumbers(gh, repo, changed);
    for (const pr of prs) {
      if (pr.state !== 'OPEN') continue;
      cache.raw.set(pr.number, pr);
      cache.fingerprint.set(pr.number, fp(pr));
    }
  }
  return closed.length > 0;
}

export type ClosedNode = {
  id: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  state: 'MERGED' | 'CLOSED' | 'OPEN';
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  reviewDecision: string | null;
  totalCommentsCount: number | null;
  repository: { nameWithOwner: string };
  author: { login: string; avatarUrl: string; __typename: string } | null;
  labels: { nodes: { name: string; color: string }[] };
  latestOpinionatedReviews: { nodes: { state: string; author: { login: string; avatarUrl: string } | null }[] };
};

/** A merged or closed PR as a list item. Nothing about it needs the viewer's attention, so it is not classified. */
export function closedItem(n: ClosedNode, account: string, me: string): PrListItem {
  const section: Section = n.state === 'MERGED' ? 'merged' : 'closed';
  const repo = n.repository.nameWithOwner;
  return {
    id: n.id,
    repo,
    account,
    number: n.number,
    title: n.title,
    url: n.url,
    author: { login: n.author?.login ?? 'ghost', avatarUrl: n.author?.avatarUrl ?? '', isBot: n.author?.__typename === 'Bot' },
    state: n.state === 'OPEN' ? 'CLOSED' : n.state,
    isDraft: n.isDraft,
    isCrossRepository: n.isCrossRepository,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    mergedAt: n.mergedAt,
    closedAt: n.closedAt,
    headRefName: n.headRefName,
    baseRefName: n.baseRefName,
    headSha: n.headRefOid,
    additions: n.additions,
    deletions: n.deletions,
    changedFiles: n.changedFiles,
    commentsCount: n.totalCommentsCount ?? 0,
    labels: n.labels.nodes,
    ci: 'none',
    ciCounts: { success: 0, failure: 0, pending: 0, neutral: 0, total: 0 },
    reviewDecision: n.reviewDecision,
    mergeable: null,
    mergeStateStatus: null,
    reviewers: n.latestOpinionatedReviews.nodes
      .filter((r) => r.author)
      .map((r) => ({ login: r.author!.login, avatarUrl: r.author!.avatarUrl, state: r.state as 'APPROVED', isMe: r.author!.login === me })),
    unresolvedThreads: 0,
    totalThreads: 0,
    myThreads: { total: 0, resolved: 0, outdated: 0, replied: 0, untouched: 0 },
    viewerIsAuthor: n.author?.login === me,
    requestedFromMe: false,
    requestedDirectly: false,
    headCommittedAt: null,
    authorCanBeTrusted: false,
    myLastReview: null,
    newCommitsSinceMyReview: 0,
    mergeCommitsSinceMyReview: 0,
    forcePushedSinceMyReview: false,
    section,
    reasons: [],
    bot: null,
    unread: false,
    seenAt: null,
    summary: null,
    waitingSince: null,
    triage: NO_TRIAGE,
  };
}

async function fetchClosed(gh: Client, queries: string[], me: string, skip: (repo: string) => boolean): Promise<PrListItem[]> {
  const account = gh.account;
  const seen = new Set<string>();
  const nodes: ClosedNode[] = [];
  for (const q of queries) {
    const res = await gh.graphql<{ search: { nodes: ClosedNode[] } }>(RECENT_CLOSED_QUERY, { q });
    for (const n of res.search.nodes) {
      if (!n?.number || seen.has(n.id) || skip(n.repository.nameWithOwner)) continue;
      seen.add(n.id);
      nodes.push(n);
    }
  }
  return nodes.map((n) => closedItem(n, account, me));
}

function sinceDate(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

async function refreshRepo(repo: string, account: string, force: boolean): Promise<void> {
  let cache = caches.get(repo);
  if (!cache || cache.account !== account) {
    cache = { account, raw: new Map(), fingerprint: new Map(), lastFull: 0, lastCheck: 0, closed: [], closedAt: 0 };
    caches.set(repo, cache);
  }
  if (cache.inflight) return cache.inflight;
  const settings = getSettings();
  const minAge = force ? 5_000 : Math.max(20_000, (settings.pollSeconds * 1000) / 2);
  if (Date.now() - cache.lastCheck < minAge && cache.lastFull > 0) return;
  const c = cache;
  c.inflight = (async () => {
    try {
      const gh = client(account);
      let closedSomething = false;
      if (force || c.lastFull === 0 || Date.now() - c.lastFull > FULL_REFRESH_MS) await fullFetch(gh, repo, c);
      else closedSomething = await incrementalFetch(gh, repo, c);
      if (closedSomething || Date.now() - c.closedAt > CLOSED_REFRESH_MS) {
        const me = (await getViewer(account)).login;
        c.closed = await fetchClosed(gh, [`repo:${repo} is:pr is:closed closed:>=${sinceDate(settings.recentDays)} sort:updated-desc`], me, () => false);
        c.closedAt = Date.now();
      }
      c.error = undefined;
    } catch (err) {
      c.error = (err as Error).message;
    } finally {
      c.lastCheck = Date.now();
      c.inflight = undefined;
    }
  })();
  return c.inflight;
}

// ---------- "involved" source ----------

export interface InvolvedNode {
  id: string;
  number: number;
  updatedAt: string;
  headRefOid: string;
  mergeable: string | null;
  reviewDecision: string | null;
  state: string;
  repository: { nameWithOwner: string };
  headCommit: FingerprintNode['headCommit'];
}

/**
 * Merge the three search results: open PRs by id, minus repositories tracked on their own (those
 * are read in full elsewhere). Returns what to fetch again and what dropped out.
 */
export function planInvolved(
  results: (InvolvedNode | Record<string, never> | null)[], // non-PR search hits come back as {}
  known: Map<string, string>,
  tracked: Set<string>,
  full: boolean,
): { open: Map<string, InvolvedNode>; changed: string[]; gone: string[] } {
  const open = new Map<string, InvolvedNode>();
  const isPr = (n: InvolvedNode | Record<string, never> | null): n is InvolvedNode => !!n && 'id' in n;
  for (const n of results) {
    if (!isPr(n) || n.state !== 'OPEN' || tracked.has(n.repository.nameWithOwner.toLowerCase())) continue;
    open.set(n.id, n);
  }
  const changed = [...open.values()].filter((n) => full || known.get(n.id) !== fp(n)).map((n) => n.id);
  const gone = [...known.keys()].filter((id) => !open.has(id));
  return { open, changed, gone };
}

const INVOLVED_BASE = 'is:pr is:open archived:false sort:updated-desc';

async function refreshInvolved(account: string, force: boolean): Promise<void> {
  let cache = involvedCaches.get(account);
  if (!cache) {
    cache = { entries: new Map(), fingerprint: new Map(), lastFull: 0, lastCheck: 0, closed: [], closedAt: 0 };
    involvedCaches.set(account, cache);
  }
  if (cache.inflight) return cache.inflight;
  const settings = getSettings();
  const minAge = force ? 5_000 : Math.max(20_000, (settings.pollSeconds * 1000) / 2);
  if (Date.now() - cache.lastCheck < minAge && cache.lastFull > 0) return;
  const c = cache;
  c.inflight = (async () => {
    try {
      const gh = client(account);
      const res = await gh.graphql<Record<'involves' | 'requested' | 'reviewed', { nodes: InvolvedNode[] }>>(INVOLVED_FINGERPRINT_QUERY, {
        involves: `${INVOLVED_BASE} involves:@me`,
        requested: `${INVOLVED_BASE} review-requested:@me`,
        reviewed: `${INVOLVED_BASE} reviewed-by:@me`,
      });
      const tracked = new Set(listRepos().map((r) => r.full_name.toLowerCase()));
      const full = force || c.lastFull === 0 || Date.now() - c.lastFull > FULL_REFRESH_MS;
      const plan = planInvolved([...res.involves.nodes, ...res.requested.nodes, ...res.reviewed.nodes], c.fingerprint, tracked, full);
      for (const id of plan.gone) {
        c.entries.delete(id);
        c.fingerprint.delete(id);
      }
      for (let i = 0; i < plan.changed.length; i += 10) {
        const ids = plan.changed.slice(i, i + 10);
        const got = await gh.graphql<{ nodes: ((RawPr & { repository: { nameWithOwner: string } }) | null)[] }>(PRS_BY_ID_QUERY, { ids });
        for (const pr of got.nodes) {
          if (!pr || pr.state !== 'OPEN') continue;
          c.entries.set(pr.id, { repo: pr.repository.nameWithOwner, pr });
          c.fingerprint.set(pr.id, fp(pr));
        }
      }
      rememberAccount([...plan.open.values()].map((n) => n.repository.nameWithOwner), account);
      if (full) c.lastFull = Date.now();
      if (plan.gone.length || Date.now() - c.closedAt > CLOSED_REFRESH_MS) {
        const me = (await getViewer(account)).login;
        const since = sinceDate(settings.recentDays);
        const closedBase = `is:pr is:closed archived:false closed:>=${since} sort:updated-desc`;
        c.closed = await fetchClosed(gh, [`${closedBase} involves:@me`, `${closedBase} reviewed-by:@me`], me, (repo) => tracked.has(repo.toLowerCase()));
        rememberAccount(c.closed.map((i) => i.repo), account);
        c.closedAt = Date.now();
      }
      c.error = undefined;
    } catch (err) {
      c.error = (err as Error).message;
    } finally {
      c.lastCheck = Date.now();
      c.inflight = undefined;
    }
  })();
  return c.inflight;
}

// ---------- pinned PRs ----------

interface Pin {
  repo: string;
  number: number;
  account: string;
}

/** Pinned PRs that no list above holds, by `repo#number`: merged or closed too long ago, mostly. */
const pinned = new Map<string, { pr: RawPr | null; due: number }>();
const pinKey = (p: { repo: string; number: number }) => `${p.repo}#${p.number}`;

/** Pins missing from `items`, as long as their repository still feeds the inbox. */
function missingPins(items: PrListItem[], involved: string[]): Pin[] {
  const shown = new Set(items.map(pinKey));
  const accounts = new Map<string, string | null>();
  for (const r of db.prepare('SELECT full_name, account FROM repo_accounts').all() as { full_name: string; account: string }[]) {
    if (involved.includes(r.account)) accounts.set(r.full_name.toLowerCase(), r.account);
  }
  for (const r of listRepos()) accounts.set(r.full_name.toLowerCase(), r.account);
  return [...triageRows().values()].flatMap(({ repo, number, pinned }) => {
    const account = accounts.get(repo.toLowerCase());
    return pinned && account && !shown.has(pinKey({ repo, number })) ? [{ repo, number, account }] : [];
  });
}

async function refreshPinned(pins: Pin[], force: boolean): Promise<void> {
  const wanted = new Set(pins.map(pinKey));
  for (const key of pinned.keys()) if (!wanted.has(key)) pinned.delete(key);
  const stale = new Map<string, Pin[]>();
  for (const p of pins) {
    if (!force && (pinned.get(pinKey(p))?.due ?? 0) > Date.now()) continue;
    stale.set(p.repo, [...(stale.get(p.repo) ?? []), p]);
  }
  await Promise.all(
    [...stale].map(async ([repo, list]) => {
      try {
        const prs = new Map((await fetchNumbers(client(list[0].account), repo, list.map((p) => p.number))).map((pr) => [pr.number, pr]));
        for (const p of list) pinned.set(pinKey(p), { pr: prs.get(p.number) ?? null, due: Date.now() + CLOSED_REFRESH_MS });
      } catch (err) {
        // Keep what is there and try again soon: a pin should not vanish over one failed request.
        console.error(`[inbox] pinned PRs in ${repo}:`, (err as Error).message);
        for (const p of list) pinned.set(pinKey(p), { pr: pinned.get(pinKey(p))?.pr ?? null, due: Date.now() + 60_000 });
      }
    }),
  );
}

/** Re-fetch one PR right away (after an action in the tool). */
export async function refreshPr(repo: string, number: number): Promise<void> {
  const cache = caches.get(repo);
  if (cache) {
    const [pr] = await fetchNumbers(client(cache.account), repo, [number]);
    if (pr && pr.state === 'OPEN') {
      cache.raw.set(number, pr);
      cache.fingerprint.set(number, fp(pr));
    }
    return;
  }
  for (const [account, ic] of involvedCaches) {
    for (const [id, e] of ic.entries) {
      if (e.repo !== repo || e.pr.number !== number) continue;
      const got = await client(account).graphql<{ nodes: (RawPr | null)[] }>(PRS_BY_ID_QUERY, { ids: [id] });
      const pr = got.nodes[0];
      if (pr && pr.state === 'OPEN') {
        ic.entries.set(id, { repo, pr });
        ic.fingerprint.set(id, fp(pr));
      }
      return;
    }
  }
}

export function getRawPr(repo: string, number: number): RawPr | undefined {
  const fromRepo = caches.get(repo)?.raw.get(number);
  if (fromRepo) return fromRepo;
  for (const ic of involvedCaches.values()) {
    for (const e of ic.entries.values()) if (e.repo === repo && e.pr.number === number) return e.pr;
  }
  return undefined;
}

function seenMap(): Map<string, { seenAt: string; headSha: string | null }> {
  const rows = db.prepare('SELECT repo, number, seen_at, head_sha FROM pr_seen').all() as {
    repo: string;
    number: number;
    seen_at: string;
    head_sha: string | null;
  }[];
  return new Map(rows.map((r) => [`${r.repo}#${r.number}`, { seenAt: r.seen_at, headSha: r.head_sha }]));
}

function summaryMap(): Map<string, { oneLiner: string; risk: string }> {
  // Only the newest summary of each PR.
  const rows = db
    .prepare(
      `SELECT repo, number, json FROM summaries s WHERE kind = 'summary'
         AND created_at = (SELECT MAX(created_at) FROM summaries WHERE repo = s.repo AND number = s.number AND kind = 'summary')`,
    )
    .all() as { repo: string; number: number; json: string }[];
  const m = new Map<string, { oneLiner: string; risk: string }>();
  for (const r of rows) {
    try {
      const j = JSON.parse(r.json);
      m.set(`${r.repo}#${r.number}`, { oneLiner: j.oneLiner, risk: j.risk });
    } catch {
      /* skip */
    }
  }
  return m;
}

/** Adds what this tool itself knows about a PR: what Claude has ready, and pin, mute and snooze. */
export function localState(): (item: PrListItem) => PrListItem {
  const summaries = summaryMap();
  const triage = triageRows();
  const prepared = preparedLookup();
  return (item) => {
    const key = `${item.repo}#${item.number}`;
    return { ...item, summary: summaries.get(key) ?? null, prepared: item.state === 'OPEN' ? prepared(item) : null, triage: triageFor(triage.get(key), item.updatedAt) };
  };
}

/** Ids of the recently merged and closed PRs the inbox shows without loading older ones. */
export function recentClosedIds(): Set<string> {
  return new Set([...caches.values(), ...involvedCaches.values()].flatMap((c) => c.closed.map((i) => i.id)));
}

/** PR pages and actions for these repositories go through this account. */
export function rememberAccount(repos: Iterable<string>, account: string): void {
  const stmt = db.prepare('INSERT INTO repo_accounts (full_name, account) VALUES (?, ?) ON CONFLICT(full_name) DO UPDATE SET account = excluded.account');
  for (const repo of new Set(repos)) stmt.run(repo, account);
}

export function classifyContext(repo: string, number: number, me: string, teams: string[]): ClassifyContext {
  const settings = getSettings();
  const seen = db.prepare('SELECT seen_at, head_sha FROM pr_seen WHERE repo = ? AND number = ?').get(repo, number) as
    | { seen_at: string; head_sha: string | null }
    | undefined;
  return {
    me,
    myTeams: teams,
    botMarker: settings.botMarker,
    treatBotAsAutomated: settings.treatBotAsAutomated,
    botState: botStateFor(repo, number),
    seen: seen ? { seenAt: seen.seen_at, headSha: seen.head_sha } : null,
    repo,
  };
}

export async function getInbox(force = false): Promise<InboxResponse> {
  const accounts = listAccounts();
  if (!accounts.length) throw noAccountError();
  const known = new Set(accounts.map((a) => a.login));
  const settings = getSettings();
  const involved = settings.involvedAccounts.filter((a) => known.has(a));

  // Tracked repositories without a usable account get the first one that can read them.
  for (const r of listRepos()) {
    if (r.account && known.has(r.account)) continue;
    const a = await findAccountFor(r.full_name);
    if (a) db.prepare('UPDATE repos SET account = ? WHERE full_name = ?').run(a, r.full_name);
  }
  const repos = listRepos();

  const used = new Set<string>([accounts[0].login, ...involved, ...repos.flatMap((r) => (r.account && known.has(r.account) ? [r.account] : []))]);
  const viewerOf = new Map<string, Viewer>();
  const accountErrors = new Map<string, string>();
  await Promise.all(
    [...used].map(async (a) => {
      try {
        viewerOf.set(a, await getViewer(a));
      } catch (err) {
        accountErrors.set(a, (err as Error).message);
      }
    }),
  );
  await Promise.all([
    ...repos.map((r) => (r.account && viewerOf.has(r.account) ? refreshRepo(r.full_name, r.account, force) : undefined)),
    ...involved.filter((a) => viewerOf.has(a)).map((a) => refreshInvolved(a, force)),
  ]);

  const seen = seenMap();
  const withLocalState = localState();
  const items: PrListItem[] = [];
  const ids = new Set<string>();
  const add = (raw: PrListItem) => {
    if (ids.has(raw.id)) return;
    ids.add(raw.id);
    const item = withLocalState(raw);
    if (item.triage.woke && item.state === 'OPEN') {
      const changed = !!item.triage.snoozedAt && item.updatedAt > item.triage.snoozedAt;
      item.reasons = [{ kind: 'woke', label: changed ? 'back from snooze: new activity' : 'snooze ended', tone: 'attention' }, ...item.reasons];
    }
    items.push(item);
  };
  const contextFor = (v: Viewer, repo: string, number: number): ClassifyContext => ({
    me: v.login,
    myTeams: v.teams,
    botMarker: settings.botMarker,
    treatBotAsAutomated: settings.treatBotAsAutomated,
    botState: botStateFor(repo, number),
    seen: seen.get(`${repo}#${number}`) ?? null,
    repo,
  });

  const statuses: RepoStatus[] = [];
  for (const r of repos) {
    const cache = caches.get(r.full_name);
    const v = r.account ? viewerOf.get(r.account) : undefined;
    statuses.push({
      fullName: r.full_name,
      localPath: r.local_path,
      account: r.account,
      error: !r.account || !known.has(r.account) ? 'No signed-in GitHub account can read this repository.' : cache?.error,
      fetchedAt: cache?.lastCheck ? new Date(cache.lastCheck).toISOString() : undefined,
    });
    if (!cache || !v || cache.account !== r.account) continue;
    // `account` is the gh account key (it differs from the login only with GITHUB_TOKEN).
    for (const pr of cache.raw.values()) add({ ...classify(pr, contextFor(v, r.full_name, pr.number)), account: cache.account });
    for (const c of cache.closed) add(c);
  }
  for (const a of involved) {
    const ic = involvedCaches.get(a);
    const v = viewerOf.get(a);
    if (!ic || !v) continue;
    for (const { repo, pr } of ic.entries.values()) add({ ...classify(pr, contextFor(v, repo, pr.number)), account: a });
    for (const c of ic.closed) add(c);
  }
  const pins = missingPins(items, involved).filter((p) => viewerOf.has(p.account));
  await refreshPinned(pins, force);
  for (const p of pins) {
    const pr = pinned.get(pinKey(p))?.pr;
    if (!pr) continue;
    const item = classify(pr, contextFor(viewerOf.get(p.account)!, p.repo, p.number));
    // Like other merged and closed PRs, it asks nothing of the viewer anymore.
    add({ ...item, account: p.account, reasons: item.state === 'OPEN' ? item.reasons : [] });
  }
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const limits: RateLimit[] = [];
  const accountStatuses: AccountStatus[] = accounts.map((a) => {
    const v = viewerOf.get(a.login);
    const rl = v ? client(a.login).rateLimit : null;
    if (rl?.resetAt) limits.push(rl);
    return {
      login: a.login,
      avatarUrl: v?.avatarUrl ?? '',
      active: a.active,
      involved: involved.includes(a.login),
      error: accountErrors.get(a.login) ?? involvedCaches.get(a.login)?.error,
      rateLimit: rl?.resetAt ? { ...rl } : null,
    };
  });
  const lowest = limits.sort((a, b) => a.remaining - b.remaining)[0];
  const active = viewerOf.get(accounts[0].login);
  return {
    viewer: { login: active?.login ?? accounts[0].login, avatarUrl: active?.avatarUrl ?? '' },
    accounts: accountStatuses,
    repos: statuses,
    items,
    fetchedAt: new Date().toISOString(),
    rateLimit: lowest ? { ...lowest } : null,
  };
}

export function forgetRepo(repo: string): void {
  caches.delete(repo);
}
