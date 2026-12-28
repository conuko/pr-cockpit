import {
  BellSlashIcon,
  BookmarkIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CommentDiscussionIcon,
  FilterIcon,
  GitBranchIcon,
  InboxIcon,
  PinIcon,
  RepoIcon,
  SearchIcon,
  SparkleFillIcon,
  XIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { SECTION_META, SECTION_ORDER, type InboxResponse, type PrListItem, type Section } from '../../../shared/types';
import {
  Avatar,
  CiIcon,
  cx,
  DiffStat,
  EmptyState,
  ErrorBanner,
  LabelChip,
  PrStateIcon,
  PreparedChips,
  ReasonChip,
  ReviewerStack,
  Spinner,
  Time,
  UnreadDot,
} from '../components/ui';
import { api } from '../lib/api';
import { useHistory, withHistory } from '../lib/inbox';
import { Link, navigate, prUrl, useLocation } from '../lib/router';
import { matchesQuery } from '../lib/query';
import { useShortcuts } from '../lib/shortcuts';
import { fullDate, shortAge, timeAgo } from '../lib/time';
import { snoozePresets, useTriage, type TriagePatch } from '../lib/triage';

/** Inbox groups: the sections, plus pinned PRs on top and snoozed or muted ones at the bottom. */
type Group = Section | 'pinned' | 'snoozed';
const GROUPS: Group[] = ['pinned', ...SECTION_ORDER, 'snoozed'];
const GROUP_META: Record<Group, { label: string; hint: string }> = {
  ...SECTION_META,
  pinned: { label: 'Pinned', hint: 'PRs you pinned, whatever their state' },
  snoozed: { label: 'Snoozed and muted', hint: 'Snoozed PRs come back when the time is up or the PR changes; muted ones stay here' },
};
const DEFAULT_COLLAPSED: Group[] = ['other', 'draft', 'merged', 'closed', 'snoozed'];
const ACTIONABLE: Group[] = ['rereview', 'needs_review', 'mine_action'];
const WAITING: Group[] = ['rereview', 'needs_review'];
/** Only recent PRs are polled in these; older ones load on request. */
const isHistory = (s: Group): s is 'merged' | 'closed' => s === 'merged' || s === 'closed';

function groupOf(i: PrListItem): Group {
  if (i.state === 'OPEN' && (i.triage.snoozed || i.triage.muted)) return 'snoozed';
  if (i.triage.pinned) return 'pinned';
  return i.section;
}

function loadCollapsed(): Set<Group> {
  try {
    const raw = localStorage.getItem('cockpit.collapsed');
    if (raw) {
      const set = new Set<Group>(JSON.parse(raw));
      // Saved before the snoozed group existed: start it collapsed like the defaults.
      if (localStorage.getItem('cockpit.collapsed.v') !== '2') set.add('snoozed');
      return set;
    }
  } catch {
    /* ignore */
  }
  return new Set(DEFAULT_COLLAPSED);
}

export function Inbox({ inbox, onRefresh }: { inbox: UseQueryResult<InboxResponse>; onRefresh: () => void }) {
  const { query } = useLocation();
  const repoFilter = query.get('repo');
  const accountFilter = query.get('account');
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<Group>>(loadCollapsed);
  const [snoozeMenu, setSnoozeMenu] = useState<string | null>(null);
  const triage = useTriage();
  const qc = useQueryClient();
  const [selected, setSelected] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const recentDays = settings.data?.recentDays ?? 14;

  useEffect(() => {
    localStorage.setItem('cockpit.collapsed', JSON.stringify([...collapsed]));
    localStorage.setItem('cockpit.collapsed.v', '2');
  }, [collapsed]);

  const savedFilters = settings.data?.savedFilters ?? [];
  const saveFilters = useMutation({
    mutationFn: (list: { name: string; query: string }[]) => api.saveSettings({ savedFilters: list }),
    onSuccess: (s) => qc.setQueryData(['settings'], s),
  });
  const [naming, setNaming] = useState(false);
  const [filterName, setFilterName] = useState('');
  const activeFilter = savedFilters.find((f) => f.query.trim() === search.trim());

  const data = inbox.data;
  const inScope = (i: PrListItem) => (!repoFilter || i.repo === repoFilter) && (!accountFilter || i.account === accountFilter);
  const history = { merged: useHistory('merged', repoFilter, accountFilter), closed: useHistory('closed', repoFilter, accountFilter) };
  const all = useMemo(
    () => withHistory(data?.items ?? [], [history.merged.data, history.closed.data].flatMap((h) => h?.pages.flatMap((p) => p.items) ?? [])),
    [data, history.merged.data, history.closed.data],
  );
  const items = useMemo(() => all.filter((i) => inScope(i) && matchesQuery(i, search)), [all, repoFilter, accountFilter, search]);
  // Accounts that feed the inbox; per-account UI only shows when there is more than one.
  const feeding = useMemo(() => {
    const used = new Set([...(data?.items ?? []).map((i) => i.account), ...(data?.repos ?? []).map((r) => r.account ?? '')]);
    return (data?.accounts ?? []).filter((a) => a.involved || used.has(a.login));
  }, [data]);
  const avatarOf = useMemo(() => new Map((data?.accounts ?? []).map((a) => [a.login, a.avatarUrl])), [data]);
  // Tracked repositories always; repositories found by an account's search while they have open PRs.
  const repoList = useMemo(() => {
    const open = new Map<string, number>();
    for (const i of data?.items ?? []) if (i.state === 'OPEN' && (!accountFilter || i.account === accountFilter)) open.set(i.repo, (open.get(i.repo) ?? 0) + 1);
    const tracked = new Map((data?.repos ?? []).filter((r) => !accountFilter || r.account === accountFilter).map((r) => [r.fullName, r]));
    const names = new Set([...tracked.keys(), ...open.keys()]);
    return [...names]
      .map((name) => ({ name, count: open.get(name) ?? 0, error: tracked.get(name)?.error }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [data, accountFilter]);

  const grouped = useMemo(() => {
    const g = new Map<Group, PrListItem[]>();
    for (const s of GROUPS) g.set(s, []);
    for (const i of items) g.get(groupOf(i))!.push(i);
    for (const [s, list] of g) {
      if (isHistory(s)) list.sort((a, b) => (b.mergedAt ?? b.closedAt ?? '').localeCompare(a.mergedAt ?? a.closedAt ?? ''));
      // Who waited longest comes first, after anything unread.
      else if (WAITING.includes(s))
        list.sort((a, b) => Number(b.unread) - Number(a.unread) || (a.waitingSince ?? a.updatedAt).localeCompare(b.waitingSince ?? b.updatedAt));
      else list.sort((a, b) => Number(b.unread) - Number(a.unread) || b.updatedAt.localeCompare(a.updatedAt));
    }
    return g;
  }, [items]);

  // Flattened list of visible rows for keyboard navigation.
  const visible = useMemo(() => {
    const out: PrListItem[] = [];
    for (const s of GROUPS) if (!collapsed.has(s) || search) out.push(...grouped.get(s)!);
    return out;
  }, [grouped, collapsed, search]);

  // Keep the same PR selected when a refresh or a filter reorders the list.
  const selectedKey = useRef<string | null>(null);
  const keyOf = (i: PrListItem | undefined) => (i ? `${i.repo}#${i.number}` : null);
  useEffect(() => {
    const at = selectedKey.current ? visible.findIndex((i) => keyOf(i) === selectedKey.current) : -1;
    setSelected((i) => (at >= 0 ? at : Math.min(i, Math.max(0, visible.length - 1))));
  }, [visible]);
  useEffect(() => {
    selectedKey.current = keyOf(visible[selected]);
  }, [selected, visible]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${selected}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  useShortcuts({
    j: () => move(1),
    k: () => move(-1),
    ArrowDown: () => move(1),
    ArrowUp: () => move(-1),
    Enter: () => {
      const it = visible[selected];
      if (it) navigate(prUrl(it.repo, it.number));
    },
    o: () => {
      const it = visible[selected];
      if (it) window.open(it.url, '_blank', 'noopener');
    },
    r: () => onRefresh(),
    '/': () => searchRef.current?.focus(),
    p: () => act((it) => ({ pinned: !it.triage.pinned })),
    m: () => act((it) => ({ muted: !it.triage.muted })),
    s: () => {
      const it = visible[selected];
      if (!it || it.state !== 'OPEN') return;
      if (it.triage.snoozed) triage.mutate({ item: it, patch: { snooze: null } });
      else setSnoozeMenu(keyOf(it));
    },
  });
  const move = (by: 1 | -1) => setSelected((i) => Math.max(0, Math.min(i + by, visible.length - 1)));
  const act = (patch: (it: PrListItem) => TriagePatch) => {
    const it = visible[selected];
    if (it) triage.mutate({ item: it, patch: patch(it) });
  };

  const counts = useMemo(() => {
    const c = new Map<Group, number>();
    for (const i of all) if (inScope(i)) c.set(groupOf(i), (c.get(groupOf(i)) ?? 0) + 1);
    return c;
  }, [all, repoFilter, accountFilter]);

  if (inbox.isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-fg-muted">
        <Spinner /> Loading pull requests…
      </div>
    );
  }

  if (data && data.repos.length === 0 && !data.accounts.some((a) => a.involved)) {
    return (
      <EmptyState icon={<RepoIcon size={32} />} title="Connect a repository">
        Add the repositories you review in <Link to="/settings">Settings</Link>, or turn on "Show every open PR that involves me" there.
      </EmptyState>
    );
  }

  let rowIndex = 0;
  const toggle = (s: Group) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(s)) n.delete(s);
      else n.add(s);
      return n;
    });

  return (
    <div className="grid grid-cols-1 md:grid-cols-[248px_minmax(0,1fr)] max-w-[1600px] mx-auto">
      <aside className="hidden md:flex sticky top-[var(--header-h)] self-start h-[calc(100vh-var(--header-h))] overflow-y-auto border-r border-line-muted px-3 py-4 flex-col gap-5">
        <nav aria-label="Sections" className="flex flex-col gap-0.5">
          {GROUPS.map((s) => {
            const n = counts.get(s) ?? 0;
            if ((s === 'pinned' || s === 'snoozed') && !n) return null;
            const actionable = ACTIONABLE.includes(s) && n > 0;
            return (
              <a
                key={s}
                href={`#section-${s}`}
                onClick={() => collapsed.has(s) && toggle(s)}
                className={cx(
                  'flex items-center justify-between h-8 px-2 rounded-md text-sm hover:bg-neutral hover:no-underline',
                  n ? 'text-fg' : 'text-fg-muted',
                )}
              >
                <span className="truncate flex items-center gap-1.5">
                  {s === 'pinned' && <PinIcon size={12} className="text-fg-muted" />}
                  {s === 'snoozed' && <ClockIcon size={12} className="text-fg-muted" />}
                  {GROUP_META[s].label}
                </span>
                <span className={cx('counter', actionable && '!bg-accent-emphasis !text-white')}>{n}</span>
              </a>
            );
          })}
        </nav>

        {savedFilters.length > 0 && (
          <div>
            <h2 className="px-2 mb-1 text-xs font-semibold text-fg-muted">Saved filters</h2>
            <ul className="flex flex-col gap-0.5">
              {savedFilters.map((f) => (
                <li key={f.name} className="group flex items-center">
                  <button
                    type="button"
                    onClick={() => setSearch(activeFilter === f ? '' : f.query)}
                    aria-pressed={activeFilter === f}
                    title={f.query}
                    className={cx(
                      'flex-1 min-w-0 flex items-center gap-2 h-8 px-2 rounded-md text-sm text-left hover:bg-neutral',
                      activeFilter === f ? 'bg-neutral text-fg font-semibold' : 'text-fg-muted',
                    )}
                  >
                    <FilterIcon size={14} />
                    <span className="truncate flex-1">{f.name}</span>
                    <span className="counter">{all.filter((i) => inScope(i) && matchesQuery(i, f.query)).length}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-invisible btn-icon !w-7 !h-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label={`Delete saved filter ${f.name}`}
                    onClick={() => saveFilters.mutate(savedFilters.filter((x) => x !== f))}
                  >
                    <XIcon size={12} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {feeding.length > 1 && (
          <div>
            <h2 className="px-2 mb-1 text-xs font-semibold text-fg-muted">Accounts</h2>
            <div className="flex flex-col gap-0.5">
              <RepoLink label="All accounts" active={!accountFilter} to={inboxUrl(repoFilter, null)} count={(data?.items ?? []).filter((i) => i.state === 'OPEN').length} />
              {feeding.map((a) => (
                <RepoLink
                  key={a.login}
                  label={a.login}
                  icon={<Avatar src={a.avatarUrl} login={a.login} size={14} />}
                  active={accountFilter === a.login}
                  to={inboxUrl(null, a.login)}
                  count={(data?.items ?? []).filter((i) => i.account === a.login && i.state === 'OPEN').length}
                  error={a.error}
                />
              ))}
            </div>
          </div>
        )}

        <div>
          <h2 className="px-2 mb-1 text-xs font-semibold text-fg-muted">Repositories</h2>
          <div className="flex flex-col gap-0.5">
            <RepoLink
              label="All repositories"
              active={!repoFilter}
              to={inboxUrl(null, accountFilter)}
              count={(data?.items ?? []).filter((i) => i.state === 'OPEN' && (!accountFilter || i.account === accountFilter)).length}
            />
            {repoList.map((r) => (
              <RepoLink
                key={r.name}
                label={r.name.split('/')[1]}
                title={r.name}
                active={repoFilter === r.name}
                to={inboxUrl(r.name, accountFilter)}
                count={r.count}
                error={r.error}
              />
            ))}
          </div>
        </div>

        <div className="mt-auto px-2 text-xs text-fg-muted flex flex-col gap-1">
          {data && <span>Updated {timeAgo(data.fetchedAt)}</span>}
          {feeding.length > 1
            ? feeding.map(
                (a) =>
                  a.rateLimit && (
                    <span key={a.login} className="mono truncate" title={`${a.login}: resets ${a.rateLimit.resetAt}`}>
                      {a.login} API {a.rateLimit.remaining.toLocaleString()}/{a.rateLimit.limit.toLocaleString()}
                    </span>
                  ),
              )
            : data?.rateLimit && (
                <span className="mono" title={`Resets ${data.rateLimit.resetAt}`}>
                  API {data.rateLimit.remaining.toLocaleString()}/{data.rateLimit.limit.toLocaleString()}
                </span>
              )}
          <span>
            <kbd>j</kbd> <kbd>k</kbd> move · <kbd>↵</kbd> open · <kbd>p</kbd> pin · <kbd>s</kbd> snooze · <kbd>?</kbd> all keys
          </span>
        </div>
      </aside>

      <section className="@container min-w-0 px-4 md:px-6 py-4" ref={listRef}>
        <div className="flex items-center gap-3 mb-4">
          <label className="relative flex-1">
            <span className="sr-only">Filter pull requests</span>
            <SearchIcon size={16} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-muted pointer-events-none" />
            <input
              ref={searchRef}
              className="input w-full pl-8"
              placeholder="Filter: text, author:, label:, reviewer:, is:unread, is:failing, is:requested"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearch('');
                  e.currentTarget.blur();
                }
              }}
            />
          </label>
          {search.trim() && !activeFilter && !naming && savedFilters.length < 20 && (
            <button type="button" className="btn" onClick={() => setNaming(true)}>
              <BookmarkIcon size={14} /> Save filter
            </button>
          )}
          {naming && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const name = filterName.trim();
                if (!name) return;
                saveFilters.mutate([...savedFilters.filter((f) => f.name !== name), { name, query: search.trim() }], {
                  onSuccess: () => {
                    setNaming(false);
                    setFilterName('');
                  },
                });
              }}
            >
              <label className="sr-only" htmlFor="filter-name">
                Name for this filter
              </label>
              <input
                id="filter-name"
                autoFocus
                className="input w-44"
                placeholder="Name this filter"
                maxLength={40}
                value={filterName}
                onChange={(e) => setFilterName(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setNaming(false)}
              />
              <button type="submit" className="btn btn-primary" disabled={!filterName.trim() || saveFilters.isPending}>
                Save
              </button>
            </form>
          )}
        </div>
        {/* The sidebar has no room on a phone: its filters move up here. */}
        <div className="md:hidden flex flex-wrap gap-2 mb-4 empty:hidden">
          {repoList.length > 1 && (
            <FilterSelect label="Repository" all="All repositories" value={repoFilter} options={repoList.map((r) => r.name)} onChange={(repo) => navigate(inboxUrl(repo, accountFilter))} />
          )}
          {feeding.length > 1 && (
            <FilterSelect label="Account" all="All accounts" value={accountFilter} options={feeding.map((a) => a.login)} onChange={(account) => navigate(inboxUrl(null, account))} />
          )}
          {savedFilters.length > 0 && (
            <FilterSelect
              label="Saved filter"
              all="No saved filter"
              value={activeFilter?.name ?? null}
              options={savedFilters.map((f) => f.name)}
              onChange={(name) => setSearch(savedFilters.find((f) => f.name === name)?.query ?? '')}
            />
          )}
        </div>
        {saveFilters.error && <ErrorBanner error={saveFilters.error} className="mb-4" />}
        {triage.error && <ErrorBanner error={triage.error} className="mb-4" />}

        {inbox.error && <ErrorBanner error={inbox.error} className="mb-4" />}
        {data?.repos.filter((r) => r.error).map((r) => <ErrorBanner key={r.fullName} error={`${r.fullName}: ${r.error}`} className="mb-4" />)}
        {feeding.filter((a) => a.error).map((a) => <ErrorBanner key={a.login} error={`${a.login}: ${a.error}`} className="mb-4" />)}

        <div className="flex flex-col gap-4">
          {(data ? GROUPS : []).map((s) => {
            const list = grouped.get(s)!;
            if (!list.length && !ACTIONABLE.includes(s) && !isHistory(s)) return null;
            const isCollapsed = collapsed.has(s) && !search;
            const older = isHistory(s) ? history[s] : null;
            return (
              <div key={s} id={`section-${s}`} className="box scroll-mt-16">
                <button
                  type="button"
                  onClick={() => toggle(s)}
                  aria-expanded={!isCollapsed}
                  className={cx('box-header w-full flex items-center gap-2 px-4 h-10 text-left', isCollapsed && 'border-b-0 rounded-b-md')}
                >
                  {isCollapsed ? <ChevronRightIcon size={16} className="text-fg-muted" /> : <ChevronDownIcon size={16} className="text-fg-muted" />}
                  <span className="text-sm font-semibold">{GROUP_META[s].label}</span>
                  <span className={cx('counter', ACTIONABLE.includes(s) && list.length > 0 && '!bg-accent-emphasis !text-white')}>{list.length}</span>
                  <span className="text-xs text-fg-muted truncate ml-1 hidden @min-[600px]:inline">{older?.data ? `The last ${recentDays} days, plus older ones you loaded` : GROUP_META[s].hint.replace('{days}', String(recentDays))}</span>
                </button>
                {!isCollapsed &&
                  (list.length ? (
                    <ul>
                      {list.map((item) => {
                        const idx = rowIndex++;
                        return (
                          <PrRow
                            key={`${item.repo}#${item.number}`}
                            item={item}
                            index={idx}
                            selected={idx === selected}
                            onHover={() => setSelected(idx)}
                            showRepo={!repoFilter && repoList.length > 1}
                            accountAvatar={feeding.length > 1 ? avatarOf.get(item.account) : undefined}
                            showWait={WAITING.includes(item.section)}
                            onTriage={(patch) => triage.mutate({ item, patch })}
                            snoozeOpen={snoozeMenu === keyOf(item)}
                            onSnoozeMenu={(open) => setSnoozeMenu(open ? keyOf(item) : null)}
                          />
                        );
                      })}
                    </ul>
                  ) : (
                    !older && (
                      <div className="px-4 py-3 text-sm text-fg-muted flex items-center gap-2">
                        <InboxIcon size={16} /> {search.trim() ? 'No match for this filter.' : 'Nothing here. Nice.'}
                      </div>
                    )
                  ))}
                {!isCollapsed && isHistory(s) && (
                  <LoadOlder state={s} history={history[s]} loaded={counts.get(s) ?? 0} matching={search.trim() ? list.length : null} />
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function inboxUrl(repo: string | null, account: string | null): string {
  const q = new URLSearchParams({ ...(repo && { repo }), ...(account && { account }) }).toString();
  return q ? `/?${q}` : '/';
}

function FilterSelect({ label, all, value, options, onChange }: { label: string; all: string; value: string | null; options: string[]; onChange: (value: string | null) => void }) {
  return (
    <select className="input flex-1 min-w-[140px]" aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{all}</option>
      {options.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}

/** The end of the Merged and Closed groups: how much is loaded, and a button for the next page. */
function LoadOlder({
  state,
  history,
  loaded,
  matching,
}: {
  state: 'merged' | 'closed';
  history: ReturnType<typeof useHistory>;
  loaded: number;
  /** How many of the loaded PRs match the filter; null without one. */
  matching: number | null;
}) {
  const done = !!history.data && !history.hasNextPage;
  const pages = history.data?.pages ?? [];
  const errors = history.error ? [history.error.message] : (pages[pages.length - 1]?.errors ?? []);
  return (
    <div className="px-4 py-3 border-t border-line-muted first:border-t-0 flex flex-col gap-3">
      {!history.isFetching && errors.map((e) => <ErrorBanner key={e} error={`Could not load older PRs. ${e}`} />)}
      <div className="flex items-center gap-3 flex-wrap text-sm text-fg-muted">
        {!done && (
          <button type="button" className="btn" aria-disabled={history.isFetching || undefined} onClick={() => !history.isFetching && void history.fetchNextPage()}>
            {history.isFetching ? <Spinner size={14} /> : <ChevronDownIcon size={14} />}
            {history.isFetching ? 'Loading…' : `Load older ${state} PRs`}
          </button>
        )}
        <span role="status">
          {matching !== null ? `${matching} of ${loaded} loaded PRs match the filter` : done ? `All ${loaded} ${state} PRs are loaded` : `${loaded} loaded`}
        </span>
      </div>
    </div>
  );
}

function RepoLink({
  label,
  to,
  active,
  count,
  title,
  error,
  icon,
}: {
  label: string;
  to: string;
  active: boolean;
  count: number;
  title?: string;
  error?: string;
  icon?: ReactNode;
}) {
  return (
    <Link
      to={to}
      title={error ? `${title ?? label}: ${error}` : title}
      className={cx(
        'flex items-center gap-2 h-8 px-2 rounded-md text-sm hover:bg-neutral hover:no-underline',
        active ? 'bg-neutral text-fg font-semibold' : 'text-fg-muted',
      )}
    >
      {icon ?? <RepoIcon size={14} className={error ? 'text-danger' : undefined} />}
      <span className="truncate flex-1">{label}</span>
      <span className="counter">{count}</span>
    </Link>
  );
}

function PrRow({
  item,
  index,
  selected,
  onHover,
  showRepo,
  accountAvatar,
  showWait,
  onTriage,
  snoozeOpen,
  onSnoozeMenu,
}: {
  item: PrListItem;
  index: number;
  selected: boolean;
  onHover: () => void;
  showRepo: boolean;
  /** Set when several accounts feed the inbox: which one this PR is seen through. */
  accountAvatar?: string;
  showWait: boolean;
  onTriage: (patch: TriagePatch) => void;
  snoozeOpen: boolean;
  onSnoozeMenu: (open: boolean) => void;
}) {
  const t = item.triage;
  const waitDays = item.waitingSince ? (Date.now() - new Date(item.waitingSince).getTime()) / 86_400_000 : 0;
  const href = prUrl(item.repo, item.number);
  const closed = item.state !== 'OPEN';
  return (
    <li
      data-row={index}
      onMouseEnter={onHover}
      className={cx(
        'group relative grid grid-cols-[8px_16px_minmax(0,1fr)_auto] gap-x-3 px-4 py-2.5 border-t border-line-muted first:border-t-0',
        selected ? 'bg-subtle' : 'hover:bg-subtle',
      )}
    >
      {selected && <span className="absolute left-0 top-0 bottom-0 w-0.5 bg-accent-emphasis" aria-hidden />}
      <span className="pt-1.5">
        <UnreadDot show={item.unread && !closed} />
      </span>
      <span className="pt-0.5">
        <PrStateIcon item={item} />
      </span>
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <Link to={href} className={cx('font-semibold text-[15px] leading-6 text-fg hover:text-accent', item.unread && !closed ? '' : 'font-medium')}>
            {item.title}
          </Link>
          {item.labels.slice(0, 4).map((l) => (
            <LabelChip key={l.name} name={l.name} color={l.color} />
          ))}
        </div>
        <div className="mt-0.5 flex items-center gap-x-2 gap-y-1 flex-wrap text-xs text-fg-muted">
          {accountAvatar !== undefined && (
            <span className="inline-flex" title={`Seen as ${item.account}`}>
              <Avatar src={accountAvatar} login={item.account} size={14} square />
              <span className="sr-only">as {item.account}</span>
            </span>
          )}
          <span className="mono" title={item.repo}>
            {showRepo && <span>{item.repo.split('/')[1]}</span>}#{item.number}
          </span>
          <span className="inline-flex items-center gap-1">
            <Avatar src={item.author.avatarUrl} login={item.author.login} size={14} />
            {item.author.login}
          </span>
          <span className="inline-flex items-center gap-1 mono max-w-[280px] truncate" title={`${item.headRefName} → ${item.baseRefName}`}>
            <GitBranchIcon size={12} />
            <span className="truncate">{item.headRefName}</span>
          </span>
          <span>
            {item.state === 'MERGED' ? (
              <>
                merged <Time iso={item.mergedAt} />
              </>
            ) : item.state === 'CLOSED' ? (
              <>
                closed <Time iso={item.closedAt} />
              </>
            ) : (
              <>
                updated <Time iso={item.updatedAt} />
              </>
            )}
          </span>
          {/* The column on the right is hidden on a phone. */}
          {item.ci !== 'none' && (
            <span className="@min-[720px]:hidden inline-flex">
              <CiIcon state={item.ci} title={`${item.ciCounts.success} passed, ${item.ciCounts.failure} failed, ${item.ciCounts.pending} pending`} />
            </span>
          )}
          {item.unresolvedThreads > 0 && (
            <span className="@min-[720px]:hidden inline-flex items-center gap-1" title={`${item.unresolvedThreads} unresolved of ${item.totalThreads} threads`}>
              <CommentDiscussionIcon size={12} /> {item.unresolvedThreads}
            </span>
          )}
          {showWait && item.waitingSince && !closed && (
            <span
              className={cx('chip', waitDays >= 3 ? 'text-danger bg-danger-bg' : waitDays >= 1 ? 'text-attention bg-attention-bg' : 'text-fg-muted bg-neutral')}
              title={`Waiting on you since ${fullDate(item.waitingSince)}`}
            >
              <ClockIcon size={10} /> waiting {shortAge(item.waitingSince)}
            </span>
          )}
          {t.muted && !closed && (
            <span className="chip text-fg-muted bg-neutral">
              <BellSlashIcon size={10} /> muted
            </span>
          )}
          {t.snoozed && !closed && (
            <span className="chip text-fg-muted bg-neutral" title={t.snoozedUntil ? `Snoozed until ${fullDate(t.snoozedUntil)}, or until the PR changes` : 'Snoozed until the PR changes'}>
              <ClockIcon size={10} /> {t.snoozedUntil ? `until ${timeAgo(t.snoozedUntil).replace(/^in /, '')}` : 'until it changes'}
            </span>
          )}
          {item.reasons.map((r) => (
            <ReasonChip key={r.kind + r.label} reason={r} />
          ))}
          {item.prepared && <PreparedChips prepared={item.prepared} />}
        </div>
        {item.summary?.oneLiner && (
          <div className="mt-1 text-xs text-fg-muted flex items-start gap-1.5">
            <SparkleFillIcon size={12} className="text-claude mt-0.5 shrink-0" />
            <span className="line-clamp-2">{item.summary.oneLiner}</span>
          </div>
        )}
      </div>
      <div className="flex items-center gap-4 self-center">
        <div
          className={cx(
            'relative items-center gap-0.5 transition-opacity',
            // The menu also opens with a key, so it must show at every width.
            snoozeOpen ? 'flex' : 'hidden @min-[440px]:flex',
            selected || snoozeOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
          )}
        >
          <button
            type="button"
            className={cx('btn btn-invisible btn-icon !w-7 !h-7', t.pinned && '!text-accent')}
            aria-pressed={t.pinned}
            aria-label={t.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`}
            title={t.pinned ? 'Unpin (p)' : 'Pin to the top (p)'}
            onClick={() => onTriage({ pinned: !t.pinned })}
          >
            <PinIcon size={14} />
          </button>
          {!closed && (
            <>
              <button
                type="button"
                className={cx('btn btn-invisible btn-icon !w-7 !h-7', t.snoozed && '!text-accent')}
                aria-haspopup="menu"
                aria-expanded={snoozeOpen}
                aria-label={t.snoozed ? `Wake ${item.title}` : `Snooze ${item.title}`}
                title={t.snoozed ? 'Wake up (s)' : 'Snooze (s)'}
                onClick={() => (t.snoozed ? onTriage({ snooze: null }) : onSnoozeMenu(!snoozeOpen))}
              >
                <ClockIcon size={14} />
              </button>
              <button
                type="button"
                className={cx('btn btn-invisible btn-icon !w-7 !h-7', t.muted && '!text-accent')}
                aria-pressed={t.muted}
                aria-label={t.muted ? `Unmute ${item.title}` : `Mute ${item.title}`}
                title={t.muted ? 'Unmute (m)' : 'Mute: hide it and stop notifications (m)'}
                onClick={() => onTriage({ muted: !t.muted })}
              >
                <BellSlashIcon size={14} />
              </button>
            </>
          )}
          {snoozeOpen && (
            <SnoozeMenu
              onPick={(until) => {
                onSnoozeMenu(false);
                onTriage({ snooze: { until } });
              }}
              onClose={() => onSnoozeMenu(false)}
            />
          )}
        </div>
        <div className="hidden @min-[720px]:flex items-center gap-4">
          <ReviewerStack reviewers={item.reviewers} />
          <span className="w-10 inline-flex items-center justify-end gap-1 text-xs text-fg-muted" title={`${item.unresolvedThreads} unresolved of ${item.totalThreads} threads`}>
            {item.unresolvedThreads > 0 && (
              <>
                <CommentDiscussionIcon size={14} />
                {item.unresolvedThreads}
              </>
            )}
          </span>
          <span className="w-4 inline-flex justify-center">
            <CiIcon state={item.ci} title={`${item.ciCounts.success} passed, ${item.ciCounts.failure} failed, ${item.ciCounts.pending} pending`} />
          </span>
          <span className="w-[118px] text-right">
            <DiffStat additions={item.additions} deletions={item.deletions} files={item.changedFiles} />
          </span>
        </div>
      </div>
    </li>
  );
}

/** Snooze choices for one PR. Arrow keys move, Escape closes, a click outside closes. */
function SnoozeMenu({ onPick, onClose }: { onPick: (until: string | null) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const presets = useMemo(() => snoozePresets(), []);
  useEffect(() => {
    const el = ref.current;
    el?.querySelector<HTMLButtonElement>('button')?.focus();
    const outside = (e: PointerEvent) => {
      // Not on the button that opened it: that one closes the menu itself.
      if (el && !el.parentElement!.contains(e.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [onClose]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(at + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    }
  };
  return (
    <div ref={ref} role="menu" aria-label="Snooze until" onKeyDown={onKeyDown} className="absolute right-0 top-8 z-20 w-max min-w-52 whitespace-nowrap py-1 rounded-md border border-line bg-overlay shadow-lg">
      {presets.map((p) => (
        <button key={p.label} type="button" role="menuitem" className="w-full flex items-center justify-between gap-6 px-3 h-8 text-sm text-left hover:bg-neutral focus:bg-neutral outline-none" onClick={() => onPick(p.until)}>
          <span>{p.label}</span>
          {p.until && (
            <span className="text-xs text-fg-muted">
              {new Date(p.until).toDateString() === new Date().toDateString()
                ? new Date(p.until).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })
                : new Date(p.until).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' })}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
