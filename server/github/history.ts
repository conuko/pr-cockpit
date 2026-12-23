// Merged and closed PRs of any age, one page per request. The inbox itself only polls recent ones.
import { z } from 'zod';
import { httpError } from '../errors.ts';
import { getSettings, listRepos } from '../db.ts';
import type { HistoryPage, PrListItem } from '../../shared/types.ts';
import { client, listAccounts, splitRepo } from './client.ts';
import { closedItem, getViewer, localState, recentClosedIds, rememberAccount, type ClosedNode } from './inbox.ts';
import { REPO_HISTORY_QUERY, SEARCH_HISTORY_QUERY } from './queries.ts';

const PAGE_SIZE = 25;

export type HistoryState = 'merged' | 'closed';

/** Where to continue in a source; null when it has nothing more. */
const PositionSchema = z.object({ after: z.string().nullable(), until: z.iso.datetime().optional() }).nullable();
const CursorSchema = z.record(z.string(), PositionSchema);
export type Position = z.infer<typeof PositionSchema>;

export interface HistoryBatch {
  /** Last updated first; `next` continues right after that PR. */
  rows: { item: PrListItem; next: Position }[];
  /** Continues after the whole batch. */
  end: Position;
}

/** One list of PRs on GitHub: a tracked repository, or a search for PRs involving an account. */
export interface HistorySource {
  key: string;
  label: string;
  fetch(from: NonNullable<Position>): Promise<HistoryBatch>;
}

const encodeCursor = (positions: Record<string, Position>): string => Buffer.from(JSON.stringify(positions)).toString('base64url');

export function decodeCursor(cursor: string): Record<string, Position> {
  try {
    return CursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw httpError(400, 'Invalid history cursor');
  }
}

/**
 * Merge the sources into one page, last updated first, until it holds `size` PRs that are not in
 * `shown`. PRs in `shown` are returned too: they leave the inbox's recent list as they age, and
 * would go missing if no page had them. A source that fails keeps its place for the next page.
 */
export async function mergeHistory(sources: HistorySource[], cursor: string | undefined, shown: Set<string>, size = PAGE_SIZE): Promise<HistoryPage> {
  const from = cursor ? decodeCursor(cursor) : {};
  const lanes = sources.map((source) => ({
    source,
    position: source.key in from ? from[source.key] : ({ after: null } as Position),
    rows: [] as HistoryBatch['rows'],
    error: null as string | null,
  }));
  const items = new Map<string, PrListItem>();
  let added = 0;
  while (added < size) {
    const empty = lanes.filter((l) => !l.rows.length && l.position && !l.error);
    await Promise.all(
      empty.map(async (l) => {
        try {
          const batch = await l.source.fetch(l.position!);
          l.rows = batch.rows;
          if (!batch.rows.length) l.position = batch.end;
        } catch (err) {
          l.error = `${l.source.label}: ${(err as Error).message}`;
        }
      }),
    );
    // A batch can be empty and still have more behind it: ask again before picking the newest.
    if (empty.some((l) => !l.rows.length && l.position && !l.error)) continue;
    const ready = lanes.filter((l) => l.rows.length);
    if (!ready.length) break;
    const newest = ready.reduce((a, b) => (b.rows[0].item.updatedAt > a.rows[0].item.updatedAt ? b : a));
    const { item, next } = newest.rows.shift()!;
    newest.position = next;
    if (items.has(item.id)) continue;
    items.set(item.id, item);
    if (!shown.has(item.id)) added++;
  }
  return {
    items: [...items.values()],
    next: lanes.some((l) => l.position) ? encodeCursor(Object.fromEntries(lanes.map((l) => [l.source.key, l.position]))) : null,
    errors: [...new Set(lanes.flatMap((l) => l.error ?? []))],
  };
}

/**
 * Where a search continues after a batch. GitHub returns at most 1,000 results per search, so each
 * batch starts a new search at the last PR's date instead of paging deeper into the same one. Only
 * when that date did not move back (many PRs updated in the same second, or a search index that lags
 * behind) does it page on by cursor, so it always gets further.
 */
export function afterSearchBatch(from: NonNullable<Position>, last: { cursor: string; updatedAt: string } | undefined, hasNextPage: boolean): Position {
  if (!last || !hasNextPage) return null;
  return from.until && last.updatedAt >= from.until ? { after: last.cursor, until: from.until } : { after: null, until: last.updatedAt };
}

type Edge = { cursor: string; node: ClosedNode | Record<string, never> | null };
type Edges = { pageInfo: { hasNextPage: boolean }; edges: Edge[] };

function toBatch(found: { cursor: string; node: ClosedNode }[], end: Position, until: string | undefined, toItem: (n: ClosedNode) => PrListItem): HistoryBatch {
  return { rows: found.map((e, i) => ({ item: toItem(e.node), next: i === found.length - 1 ? end : { after: e.cursor, until } })), end };
}

const isPr = (e: Edge): e is { cursor: string; node: ClosedNode } => !!e.node && 'id' in e.node;

function repoSource(repo: string, account: string, state: HistoryState): HistorySource {
  return {
    key: `repo:${repo}`,
    label: repo,
    async fetch({ after }) {
      const me = (await getViewer(account)).login;
      const res = await client(account).graphql<{ repository: { pullRequests: Edges } }>(REPO_HISTORY_QUERY, {
        ...splitRepo(repo),
        states: [state === 'merged' ? 'MERGED' : 'CLOSED'],
        after,
      });
      const { edges, pageInfo } = res.repository.pullRequests;
      const end = pageInfo.hasNextPage && edges.length ? { after: edges[edges.length - 1].cursor } : null;
      // The repository's name as it was added, which can differ from GitHub's in letter case.
      return toBatch(edges.filter(isPr), end, undefined, (n) => ({ ...closedItem(n, account, me), repo }));
    },
  };
}

function searchSource(key: string, query: string, account: string): HistorySource {
  return {
    key,
    label: account,
    async fetch(from) {
      const me = (await getViewer(account)).login;
      const q = `${query}${from.until ? ` updated:<=${from.until}` : ''} sort:updated-desc`;
      const { search } = await client(account).graphql<{ search: Edges }>(SEARCH_HISTORY_QUERY, { q, after: from.after });
      const found = search.edges.filter(isPr);
      rememberAccount(found.map((e) => e.node.repository.nameWithOwner), account);
      const last = found.length ? { cursor: search.edges[search.edges.length - 1].cursor, updatedAt: found[found.length - 1].node.updatedAt } : undefined;
      return toBatch(found, afterSearchBatch(from, last, search.pageInfo.hasNextPage), from.until, (n) => closedItem(n, account, me));
    },
  };
}

/** The same sources the inbox reads, narrowed to one repository or account when the inbox is. */
export async function getHistory(state: HistoryState, scope: { repo?: string; account?: string; cursor?: string }): Promise<HistoryPage> {
  const known = new Set(listAccounts().map((a) => a.login));
  const usable = (account: string | null): account is string => !!account && known.has(account) && (!scope.account || account === scope.account);
  const tracked = listRepos();
  const sources: HistorySource[] = [];
  for (const r of tracked) if (usable(r.account) && (!scope.repo || r.full_name === scope.repo)) sources.push(repoSource(r.full_name, r.account, state));
  if (!tracked.some((r) => r.full_name === scope.repo)) {
    const where = scope.repo ? `repo:${scope.repo}` : tracked.map((r) => `-repo:${r.full_name}`).join(' ');
    const base = `is:pr ${state === 'merged' ? 'is:merged' : 'is:closed is:unmerged'} ${where}`;
    for (const a of getSettings().involvedAccounts.filter(usable)) {
      sources.push(searchSource(`involves:${a}`, `${base} involves:@me`, a), searchSource(`reviewed:${a}`, `${base} reviewed-by:@me`, a));
    }
  }
  const page = await mergeHistory(sources, scope.cursor, recentClosedIds());
  return { ...page, items: page.items.map(localState()) };
}
