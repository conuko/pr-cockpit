import {
  AlertIcon,
  CheckIcon,
  CommentIcon,
  FileAddedIcon,
  FileDiffIcon,
  FileDirectoryFillIcon,
  FileMovedIcon,
  FileRemovedIcon,
  FoldIcon,
  SidebarCollapseIcon,
  SidebarExpandIcon,
  SparkleFillIcon,
  UnfoldIcon,
} from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isAnchorable } from '../../../../shared/diff';
import type { DiffFile, Finding } from '../../../../shared/types';
import { DiffView, type FileItems, type Selection, type Side } from '../../components/DiffView';
import { cx, ErrorBanner, Spinner } from '../../components/ui';
import { api, ApiError } from '../../lib/api';
import { navigate, prUrl, useLocation } from '../../lib/router';
import { current, jump as keyJump } from '../../lib/keynav';
import { useShortcuts } from '../../lib/shortcuts';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { usePr } from './context';

type Range = 'all' | 'since_review' | 'commit';
const EMPTY: FileItems = { threads: [], drafts: [], findings: [] };

export function Files() {
  const { repo, number, detail, drafts, findings, invalidate } = usePr();
  const { query } = useLocation();
  const commit = query.get('commit');
  const range: Range = commit ? 'commit' : query.get('range') === 'since_review' ? 'since_review' : 'all';
  const head = detail.item.headSha;
  const myBase = detail.myLastReviewedSha;

  const diff = useQuery({
    queryKey: ['diff', repo, number, range, commit ?? '', head, myBase ?? ''],
    queryFn: () => {
      const q: Record<string, string> = { range, head, baseSha: detail.baseSha };
      if (range === 'since_review' && myBase) q.base = myBase;
      if (commit) q.commit = commit;
      return api.diff(repo, number, q);
    },
    enabled: range !== 'since_review' || !!myBase,
    staleTime: 5 * 60_000,
  });
  // The PR got new commits since the page loaded: reload the PR once, which brings the new head.
  const staleFor = useRef<string | null>(null);
  useEffect(() => {
    if (diff.error instanceof ApiError && diff.error.status === 409 && staleFor.current !== head) {
      staleFor.current = head;
      invalidate(['pr']);
    }
  }, [diff.error, head, invalidate]);

  const [mode, setMode] = useState<'unified' | 'split'>(() => (localStorage.getItem('cockpit.diffMode') as 'split') || 'unified');
  useEffect(() => localStorage.setItem('cockpit.diffMode', mode), [mode]);
  // Two columns of code don't fit on a phone: fall back to unified without forgetting the choice.
  const narrow = useMediaQuery('(max-width: 767px)');
  const layout = narrow ? 'unified' : mode;
  const [selection, setSelection] = useState<Selection | null>(null);
  const [viewedOverride, setViewedOverride] = useState<Record<string, boolean>>({});
  const [collapsedOverride, setCollapsedOverride] = useState<Record<string, boolean>>({});
  const [viewedError, setViewedError] = useState<string | null>(null);
  const [shownHead, setShownHead] = useState(head);
  if (shownHead !== head) {
    // New commits: GitHub decides again which files still count as viewed.
    setShownHead(head);
    setViewedOverride({});
    setCollapsedOverride({});
  }
  const [filter, setFilter] = useState('');
  const [showFindings, setShowFindings] = useState(true);
  const [showMinor, setShowMinor] = useState(() => localStorage.getItem('cockpit.minorFindings') === '1');

  const viewedState = useMemo(() => new Map(detail.files.map((f) => [f.path, f.viewerViewedState === 'VIEWED'])), [detail.files]);
  const isViewed = useCallback((path: string) => viewedOverride[path] ?? viewedState.get(path) ?? false, [viewedOverride, viewedState]);
  const isCollapsed = (path: string) => collapsedOverride[path] ?? isViewed(path);

  const toggleViewed = useCallback(
    async (path: string, v: boolean) => {
      setViewedError(null);
      setViewedOverride((o) => ({ ...o, [path]: v }));
      setCollapsedOverride((o) => ({ ...o, [path]: v }));
      try {
        await api.setViewed(repo, number, detail.nodeId, path, v);
        invalidate(['pr']);
      } catch (err) {
        setViewedOverride((o) => ({ ...o, [path]: !v }));
        setCollapsedOverride((o) => ({ ...o, [path]: !v }));
        setViewedError(`Couldn't mark ${path} as ${v ? 'viewed' : 'not viewed'}: ${(err as Error).message}`);
      }
    },
    [repo, number, detail.nodeId, invalidate],
  );

  // Comments can only be anchored to lines of the full PR diff (GitHub's rule).
  const placeable = range !== 'commit' || commit === head;
  const placeSides: Side[] = range === 'all' ? ['LEFT', 'RIGHT'] : ['RIGHT'];
  const anchorable = diff.data?.anchorable;
  const canCommentFor = useCallback(
    (path: string) =>
      (side: Side, line: number): boolean => {
        if (range === 'all') return true;
        if (!placeable || side === 'LEFT') return false;
        return isAnchorable(anchorable?.[path], side, line);
      },
    [range, placeable, anchorable],
  );
  const commentFns = useMemo(() => {
    const m = new Map<string, (s: Side, l: number) => boolean>();
    for (const f of diff.data?.files ?? []) m.set(f.path, canCommentFor(f.path));
    return m;
  }, [diff.data, canCommentFor]);

  // Deep link: ?file=…&line=…&side=…
  const targetFile = query.get('file');
  const targetLine = Number(query.get('line')) || null;
  const targetSide = (query.get('side') as Side) || 'RIGHT';

  const itemsByPath = useMemo(() => {
    const m = new Map<string, FileItems>();
    if (!placeable) return m;
    const get = (p: string) => {
      if (!m.has(p)) m.set(p, { threads: [], drafts: [], findings: [] });
      return m.get(p)!;
    };
    for (const t of detail.threads) get(t.path).threads.push(t);
    for (const d of drafts) if (d.path) get(d.path).drafts.push(d);
    // Minor findings stay off the diff until asked for, or when a link leads to one.
    const wanted = (f: Finding) => f.severity !== 'P3' || showMinor || (f.path === targetFile && f.line === targetLine);
    if (showFindings) for (const f of findings) if (f.path && f.status === 'open' && wanted(f)) get(f.path).findings.push(f);
    return m;
  }, [detail.threads, drafts, findings, placeable, showFindings, showMinor, targetFile, targetLine]);

  const files = diff.data?.files ?? [];
  const shown = useMemo(() => (filter ? files.filter((f) => f.path.toLowerCase().includes(filter.toLowerCase())) : files), [files, filter]);
  const viewedCount = files.filter((f) => isViewed(f.path)).length;
  // GitHub turns "viewed" off (DISMISSED) when a file changes after you marked it.
  const changedSinceViewed = useCallback(
    (path: string) => !isViewed(path) && detail.files.some((f) => f.path === path && f.viewerViewedState === 'DISMISSED'),
    [detail.files, isViewed],
  );
  const changedCount = files.filter((f) => changedSinceViewed(f.path)).length;

  useEffect(() => {
    if (!targetFile || !files.length) return;
    const idx = files.findIndex((f) => f.path === targetFile);
    if (idx < 0) return;
    setCollapsedOverride((o) => ({ ...o, [targetFile]: false }));
    if (targetLine) setSelection({ path: targetFile, side: targetSide, start: targetLine, end: targetLine, composing: false });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = (targetLine && document.getElementById(`d${idx}-${targetSide}${targetLine}`)) || document.getElementById(`file-${idx}`);
        el?.scrollIntoView({ block: targetLine ? 'center' : 'start' });
      }),
    );
  }, [targetFile, targetLine, targetSide, files]);

  const setRange = (r: Range, sha?: string) => {
    const base = prUrl(repo, number, 'files');
    navigate(r === 'all' ? base : r === 'since_review' ? `${base}?range=since_review` : `${base}?commit=${sha}`, { replace: true });
  };

  // The file the reader is in: the one holding the keyboard cursor, else the one at the top.
  const currentFile = (): string | null => {
    const at = current('hunk') ?? current('thread') ?? current('finding') ?? document.activeElement;
    const fromCursor = at?.closest<HTMLElement>('[data-path]')?.dataset.path;
    if (fromCursor) return fromCursor;
    const line = 130;
    for (const el of document.querySelectorAll<HTMLElement>('[data-path]')) {
      const r = el.getBoundingClientRect();
      if (r.top <= line && r.bottom > line) return el.dataset.path ?? null;
    }
    return null;
  };
  useShortcuts({
    Escape: () => setSelection(null),
    '[': () => jump(-1),
    ']': () => jump(1),
    j: () => keyJump('hunk', 1),
    k: () => keyJump('hunk', -1),
    v: () => {
      const path = currentFile();
      if (path) void toggleViewed(path, !isViewed(path));
    },
  });
  const jump = (dir: number) => {
    const ids = shown.map((_, i) => document.getElementById(`file-${files.indexOf(shown[i])}`)).filter(Boolean) as HTMLElement[];
    const top = 120;
    const cur = ids.findIndex((el) => el.getBoundingClientRect().top > top + 4);
    const target = dir > 0 ? ids[cur === -1 ? ids.length - 1 : cur] : ids[Math.max(0, (cur === -1 ? ids.length : cur) - 2)];
    target?.scrollIntoView({ block: 'start' });
  };

  const [treeOpen, setTreeOpen] = useState(() => localStorage.getItem('cockpit.fileTree') !== 'closed');
  const toggleTree = () =>
    setTreeOpen((o) => {
      localStorage.setItem('cockpit.fileTree', o ? 'closed' : 'open');
      return !o;
    });

  const sinceCount = detail.commits.filter((c) => c.sinceMyReview && !c.isMerge).length;
  const minorFindings = findings.filter((f) => f.status === 'open' && f.severity === 'P3').length;
  const openFindings = findings.filter((f) => f.status === 'open').length - minorFindings;

  return (
    <div className="px-4">
      <div className="@container sticky top-[var(--header-h)] z-20 bg-canvas -mx-4 px-4 border-b border-line-muted" style={{ height: 'var(--files-toolbar-h)' }}>
        <div className="h-full flex items-center gap-2 @min-[1100px]:gap-3 overflow-x-auto whitespace-nowrap [scrollbar-width:thin] [&>*]:shrink-0">
          <button
            type="button"
            className="btn btn-icon"
            onClick={toggleTree}
            aria-expanded={treeOpen}
            aria-controls="file-tree"
            title={treeOpen ? 'Hide the file tree' : 'Show the file tree'}
            aria-label={treeOpen ? 'Hide the file tree' : 'Show the file tree'}
          >
            {treeOpen ? <SidebarExpandIcon size={14} /> : <SidebarCollapseIcon size={14} />}
          </button>
          <div className="inline-flex rounded-md border border-line overflow-hidden text-sm" role="group" aria-label="Diff range">
            <Seg active={range === 'all'} onClick={() => setRange('all')}>
              All changes
            </Seg>
            <Seg active={range === 'since_review'} onClick={() => setRange('since_review')} disabled={!myBase} title={myBase ? `Changes since ${myBase.slice(0, 7)}` : 'You have not reviewed this PR yet'}>
              Since your review{myBase && <span className="counter ml-1.5">{sinceCount}</span>}
            </Seg>
          </div>
          <label className="text-sm">
            <span className="sr-only">Single commit</span>
            <select
              className="input !h-8 w-32 @min-[1100px]:w-72"
              value={commit ?? ''}
              onChange={(e) => (e.target.value ? setRange('commit', e.target.value) : setRange('all'))}
            >
              <option value="">Commit…</option>
              {[...detail.commits].reverse().map((c) => (
                <option key={c.oid} value={c.oid}>
                  {c.sinceMyReview ? '● ' : ''}
                  {c.oid.slice(0, 7)} {c.messageHeadline.slice(0, 60)}
                </option>
              ))}
            </select>
          </label>
          {diff.isFetching && <Spinner size={14} />}
          <div className="ml-auto flex items-center gap-2 @min-[1100px]:gap-3 text-sm [&>*]:shrink-0">
            {openFindings > 0 && (
              <label className="inline-flex items-center gap-1.5 text-claude cursor-pointer">
                <input type="checkbox" checked={showFindings} onChange={(e) => setShowFindings(e.target.checked)} />
                <SparkleFillIcon size={12} /> {openFindings} {openFindings === 1 ? 'finding' : 'findings'}
              </label>
            )}
            {minorFindings > 0 && (
              <label className="inline-flex items-center gap-1.5 text-fg-muted cursor-pointer" title="Small P3 findings, hidden on the diff by default">
                <input
                  type="checkbox"
                  checked={showMinor}
                  onChange={(e) => {
                    setShowMinor(e.target.checked);
                    localStorage.setItem('cockpit.minorFindings', e.target.checked ? '1' : '0');
                    if (e.target.checked) setShowFindings(true);
                  }}
                />
                +{minorFindings} minor
              </label>
            )}
            <span className="inline-flex items-center gap-2 text-fg-muted" title="Files marked as viewed on GitHub">
              <span className="hidden @min-[1100px]:block w-24 h-1.5 rounded-full bg-neutral overflow-hidden" aria-hidden>
                <span className="block h-full bg-accent-emphasis" style={{ width: files.length ? `${(viewedCount / files.length) * 100}%` : 0 }} />
              </span>
              {viewedCount} / {files.length} viewed
            </span>
            {changedCount > 0 && (
              <span className="chip text-attention bg-attention-bg" title="Files you marked as viewed that changed since">
                {changedCount} changed since viewed
              </span>
            )}
            <div className="hidden md:inline-flex rounded-md border border-line overflow-hidden" role="group" aria-label="Diff layout">
              <Seg active={mode === 'unified'} onClick={() => setMode('unified')}>
                Unified
              </Seg>
              <Seg active={mode === 'split'} onClick={() => setMode('split')}>
                Split
              </Seg>
            </div>
            <button
              type="button"
              className="btn btn-icon"
              title="Collapse all files"
              aria-label="Collapse all files"
              onClick={() => setCollapsedOverride(Object.fromEntries(files.map((f) => [f.path, true])))}
            >
              <FoldIcon size={14} />
            </button>
            <button
              type="button"
              className="btn btn-icon"
              title="Expand all files"
              aria-label="Expand all files"
              onClick={() => setCollapsedOverride(Object.fromEntries(files.map((f) => [f.path, false])))}
            >
              <UnfoldIcon size={14} />
            </button>
          </div>
        </div>
      </div>

      {(diff.data?.warning || !placeable) && (
        <div className="mt-3 flex items-start gap-2 rounded-md border border-attention/40 bg-attention-bg px-3 py-2 text-sm">
          <AlertIcon size={16} className="text-attention mt-0.5 shrink-0" />
          <span>
            {diff.data?.warning}
            {!placeable && ' Single-commit view: existing comments and new comments are only available in All changes or Since your review.'}
          </span>
        </div>
      )}
      {range === 'since_review' && <p className="mt-3 text-xs text-fg-muted">Comments here go on the right side of lines that are also part of the full PR diff.</p>}
      <ErrorBanner error={diff.error} className="mt-3" />
      <ErrorBanner error={viewedError} className="mt-3" />

      <div className={cx('grid grid-cols-1 gap-4 pt-4', treeOpen && 'lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)]')}>
        {treeOpen && <FileTree files={files} shown={shown} filter={filter} setFilter={setFilter} isViewed={isViewed} changedSinceViewed={changedSinceViewed} items={itemsByPath} />}
        <div className="min-w-0">
          {diff.isLoading && (
            <div className="flex items-center gap-2 justify-center py-16 text-fg-muted">
              <Spinner /> Loading diff…
            </div>
          )}
          {diff.data && files.length === 0 && <div className="py-16 text-center text-fg-muted">No file changes in this range.</div>}
          {shown.map((f) => {
            const idx = files.indexOf(f);
            return (
              <DiffView
                key={`${range}:${commit ?? ''}:${f.path}`}
                file={f}
                index={idx}
                mode={layout}
                headRef={diff.data!.head}
                items={itemsByPath.get(f.path) ?? EMPTY}
                placeSides={placeSides}
                canComment={commentFns.get(f.path)!}
                selection={selection?.path === f.path ? selection : null}
                onSelect={setSelection}
                viewed={isViewed(f.path)}
                changedSinceViewed={changedSinceViewed(f.path)}
                onToggleViewed={(v) => toggleViewed(f.path, v)}
                collapsed={isCollapsed(f.path)}
                onToggleCollapsed={() => setCollapsedOverride((o) => ({ ...o, [f.path]: !isCollapsed(f.path) }))}
                eager={idx < 3}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Seg({ active, children, ...rest }: { active: boolean; children: ReactNode; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cx(
        'h-8 px-3 text-sm inline-flex items-center border-l border-line first:border-l-0 disabled:opacity-50',
        active ? 'bg-neutral text-fg font-semibold' : 'bg-subtle text-fg-muted hover:text-fg',
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

interface Node {
  name: string;
  path: string;
  dirs: Map<string, Node>;
  files: DiffFile[];
}

function buildTree(files: DiffFile[]): Node {
  const root: Node = { name: '', path: '', dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let cur = root;
    for (const part of parts.slice(0, -1)) {
      if (!cur.dirs.has(part)) cur.dirs.set(part, { name: part, path: cur.path ? `${cur.path}/${part}` : part, dirs: new Map(), files: [] });
      cur = cur.dirs.get(part)!;
    }
    cur.files.push(f);
  }
  // Collapse chains of single-child directories: a/b/c
  const squash = (n: Node): Node => {
    for (const [k, d] of n.dirs) n.dirs.set(k, squash(d));
    if (n.name && n.files.length === 0 && n.dirs.size === 1) {
      const [child] = n.dirs.values();
      return { ...child, name: `${n.name}/${child.name}` };
    }
    return n;
  };
  return squash(root);
}

const FILE_ICON: Record<string, ReactNode> = {
  added: <FileAddedIcon size={14} className="text-success shrink-0" />,
  removed: <FileRemovedIcon size={14} className="text-danger shrink-0" />,
  renamed: <FileMovedIcon size={14} className="text-done shrink-0" />,
};

function FileTree({
  files,
  shown,
  filter,
  setFilter,
  isViewed,
  changedSinceViewed,
  items,
}: {
  files: DiffFile[];
  shown: DiffFile[];
  filter: string;
  setFilter: (s: string) => void;
  isViewed: (p: string) => boolean;
  changedSinceViewed: (p: string) => boolean;
  items: Map<string, FileItems>;
}) {
  const tree = useMemo(() => buildTree(shown), [shown]);
  const go = (f: DiffFile) => document.getElementById(`file-${files.indexOf(f)}`)?.scrollIntoView({ block: 'start' });

  const renderNode = (n: Node, depth: number): ReactNode => (
    <>
      {[...n.dirs.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((d) => (
          <li key={`d:${d.path}`}>
            <div className="flex items-center gap-1.5 h-7 text-fg-muted text-[13px] truncate" style={{ paddingLeft: depth * 12 + 6 }}>
              <FileDirectoryFillIcon size={14} className="text-fg-muted shrink-0" />
              <span className="truncate">{d.name}</span>
            </div>
            <ul>{renderNode(d, depth + 1)}</ul>
          </li>
        ))}
      {[...n.files]
        .sort((a, b) => a.path.localeCompare(b.path))
        .map((f) => {
          const it = items.get(f.path);
          const unresolved = it?.threads.filter((t) => !t.isResolved).length ?? 0;
          const viewed = isViewed(f.path);
          return (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => go(f)}
                className={cx('w-full flex items-center gap-1.5 h-7 pr-2 rounded-md text-[13px] text-left hover:bg-neutral', viewed ? 'text-fg-muted' : 'text-fg')}
                style={{ paddingLeft: depth * 12 + 6 }}
                title={f.path}
              >
                {FILE_ICON[f.status] ?? <FileDiffIcon size={14} className="text-attention shrink-0" />}
                <span className="truncate flex-1">{f.path.split('/').pop()}</span>
                {(it?.findings.length ?? 0) > 0 && <SparkleFillIcon size={10} className="text-claude shrink-0" />}
                {(it?.drafts.length ?? 0) > 0 && <span className="w-1.5 h-1.5 rounded-full bg-attention shrink-0" aria-label="pending comments" />}
                {unresolved > 0 && (
                  <span className="text-xs text-fg-muted inline-flex items-center gap-0.5 shrink-0">
                    <CommentIcon size={10} />
                    {unresolved}
                  </span>
                )}
                {changedSinceViewed(f.path) && <span className="w-1.5 h-1.5 rounded-full bg-attention shrink-0" title="Changed since you viewed it" aria-label="changed since viewed" />}
                {viewed && <CheckIcon size={12} className="text-accent shrink-0" aria-label="viewed" />}
              </button>
            </li>
          );
        })}
    </>
  );

  return (
    // Beside the diff from lg up; above it, in a short scrolling box, on narrower windows.
    <nav
      id="file-tree"
      aria-label="Changed files"
      className="overflow-y-auto pb-4 max-h-72 border-b border-line-muted lg:border-0 lg:sticky lg:self-start lg:top-[calc(var(--header-h)+var(--files-toolbar-h)+16px)] lg:max-h-[calc(100vh-var(--header-h)-var(--files-toolbar-h)-32px)]"
    >
      <label className="block mb-2">
        <span className="sr-only">Filter changed files</span>
        <input className="input w-full !h-8" placeholder="Filter files…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </label>
      <ul className="flex flex-col">{renderNode(tree, 0)}</ul>
    </nav>
  );
}
