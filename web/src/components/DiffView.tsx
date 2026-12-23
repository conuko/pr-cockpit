import {
  ChevronDownIcon,
  ChevronRightIcon,
  CommentIcon,
  CopyIcon,
  LinkExternalIcon,
  PlusIcon,
  SparkleFillIcon,
  UnfoldIcon,
} from '@primer/octicons-react';
import { Fragment, memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { parsePatch } from '../../../shared/diff';
import type { DiffFile, Draft, Finding, ReviewThread } from '../../../shared/types';
import { api } from '../lib/api';
import { tokenize, type Tok } from '../lib/highlight';
import { usePr } from '../routes/pr/context';
import { FindingCard } from './ClaudePanel';
import { CommentForm, DraftCard, ThreadView } from './Thread';
import { cx, Spinner } from './ui';

export type Side = 'LEFT' | 'RIGHT';
export interface Selection {
  path: string;
  side: Side;
  start: number;
  end: number;
  composing: boolean;
}
export interface FileItems {
  threads: ReviewThread[];
  drafts: Draft[];
  findings: Finding[];
}

interface Row {
  key: string;
  type: 'add' | 'del' | 'ctx' | 'hunk' | 'meta' | 'expand';
  oldNo: number | null;
  newNo: number | null;
  content: string;
  expanded?: boolean;
  gap?: number;
  gapSize?: number | null;
}

const GENERATED = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock|poetry\.lock|uv\.lock)$|\.min\.(js|css)$|\.snap$|\.map$/;
const BIG_PATCH_LINES = 1500;

const STATUS_CHIP: Record<string, [string, string]> = {
  added: ['added', 'text-success bg-success-bg'],
  removed: ['deleted', 'text-danger bg-danger-bg'],
  renamed: ['renamed', 'text-done bg-done-bg'],
  copied: ['copied', 'text-done bg-done-bg'],
};

function buildRows(file: DiffFile, fileLines: string[] | null, expanded: Set<number>): Row[] {
  const hunks = parsePatch(file.patch);
  const rows: Row[] = [];
  let prevNewEnd = 0;
  let prevOldEnd = 0;
  const lineKey = (o: number | null, n: number | null) => `o${o ?? ''}n${n ?? ''}`;
  hunks.forEach((h, i) => {
    const oS = h.oldLines === 0 ? h.oldStart + 1 : h.oldStart;
    const nS = h.newLines === 0 ? h.newStart + 1 : h.newStart;
    const gapStart = prevNewEnd + 1;
    const gapEnd = nS - 1;
    const gapSize = Math.max(0, gapEnd - gapStart + 1);
    const delta = oS - nS;
    if (gapSize > 0 && expanded.has(i) && fileLines) {
      for (let n = gapStart; n <= gapEnd; n++) {
        rows.push({ key: lineKey(n + delta, n), type: 'ctx', oldNo: n + delta, newNo: n, content: fileLines[n - 1] ?? '', expanded: true });
      }
      rows.push({ key: `h${i}`, type: 'hunk', oldNo: null, newNo: null, content: h.header, gap: i, gapSize: 0 });
    } else {
      rows.push({ key: `h${i}`, type: 'hunk', oldNo: null, newNo: null, content: h.header, gap: i, gapSize });
    }
    let m = 0;
    for (const l of h.lines) {
      if (l.type === 'hunk') continue;
      if (l.type === 'meta') {
        rows.push({ key: `m${i}-${m++}`, type: 'meta', oldNo: null, newNo: null, content: l.content });
        continue;
      }
      rows.push({ key: lineKey(l.oldNo, l.newNo), type: l.type, oldNo: l.oldNo, newNo: l.newNo, content: l.content });
    }
    prevNewEnd = nS + h.newLines - 1;
    prevOldEnd = oS + h.oldLines - 1;
  });
  if (hunks.length && file.status !== 'removed' && file.status !== 'added') {
    const last = hunks.length;
    if (expanded.has(last) && fileLines) {
      const delta = prevOldEnd - prevNewEnd;
      for (let n = prevNewEnd + 1; n <= fileLines.length; n++) {
        rows.push({ key: lineKey(n + delta, n), type: 'ctx', oldNo: n + delta, newNo: n, content: fileLines[n - 1] ?? '', expanded: true });
      }
    } else if (!fileLines || fileLines.length > prevNewEnd) {
      rows.push({ key: 'tail', type: 'expand', oldNo: null, newNo: null, content: '', gap: last, gapSize: fileLines ? fileLines.length - prevNewEnd : null });
    }
  }
  return rows;
}

type Pair = { kind: 'single'; row: Row } | { kind: 'line'; left: Row | null; right: Row | null };

function pairRows(rows: Row[]): Pair[] {
  const out: Pair[] = [];
  let dels: Row[] = [];
  let adds: Row[] = [];
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) out.push({ kind: 'line', left: dels[i] ?? null, right: adds[i] ?? null });
    dels = [];
    adds = [];
  };
  for (const r of rows) {
    if (r.type === 'del') {
      if (adds.length) flush();
      dels.push(r);
    } else if (r.type === 'add') adds.push(r);
    else {
      flush();
      if (r.type === 'ctx') out.push({ kind: 'line', left: r, right: r });
      else out.push({ kind: 'single', row: r });
    }
  }
  flush();
  return out;
}

/** The side and line a comment on this row attaches to. Context lines use RIGHT, like GitHub. */
function anchorOf(r: Row): [Side, number] | null {
  if (r.type === 'del' && r.oldNo !== null) return ['LEFT', r.oldNo];
  if ((r.type === 'add' || r.type === 'ctx') && r.newNo !== null) return ['RIGHT', r.newNo];
  return null;
}

function Code({ text, toks }: { text: string; toks?: Tok[] }) {
  if (!toks || !toks.length) return <>{text || ' '}</>;
  return (
    <>
      {toks.map((t, i) => (
        <span key={i} style={{ color: t.color, fontStyle: (t.fontStyle ?? 0) & 1 ? 'italic' : undefined, fontWeight: (t.fontStyle ?? 0) & 2 ? 600 : undefined }}>
          {t.content}
        </span>
      ))}
    </>
  );
}

interface Props {
  file: DiffFile;
  index: number;
  mode: 'unified' | 'split';
  headRef: string;
  items: FileItems;
  placeSides: Side[];
  canComment: (side: Side, line: number) => boolean;
  selection: Selection | null;
  onSelect: (s: Selection | null) => void;
  viewed: boolean;
  /** GitHub reset "viewed" because the file changed after you marked it. */
  changedSinceViewed: boolean;
  onToggleViewed: (v: boolean) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  eager: boolean;
}

export const DiffView = memo(function DiffView(p: Props) {
  const { file, index, mode, items, selection } = p;
  const { repo, number, ask } = usePr();
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(p.eager);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [fileLines, setFileLines] = useState<string[] | null>(null);
  const [loadingLines, setLoadingLines] = useState(false);
  const [linesOf, setLinesOf] = useState(p.headRef);
  if (linesOf !== p.headRef) {
    // The loaded lines are of an older commit.
    setLinesOf(p.headRef);
    setFileLines(null);
    setExpanded(new Set());
  }
  const [force, setForce] = useState(false);
  const [tokens, setTokens] = useState<{ n: Map<string, Tok[]>; o: Map<string, Tok[]> } | null>(null);
  const drag = useRef<{ side: Side; anchor: number } | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  // The "+" buttons are one tab stop per file: Tab reaches the first, ↑/↓ move between lines.
  useEffect(() => {
    const btns = tableRef.current?.querySelectorAll<HTMLButtonElement>('.add-comment-btn');
    if (btns?.length && ![...btns].some((b) => b.tabIndex === 0)) btns[0].tabIndex = 0;
  });
  const onTableKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (!t.classList.contains('add-comment-btn') || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const btns = [...tableRef.current!.querySelectorAll<HTMLButtonElement>('.add-comment-btn')];
    const next = btns[btns.indexOf(t as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    t.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  };

  const patchLines = useMemo(() => (file.patch ? file.patch.split('\n').length : 0), [file.patch]);
  const generated = GENERATED.test(file.path);
  const hiddenReason = !file.patch
    ? 'binary'
    : !force && generated
      ? 'generated'
      : !force && patchLines > BIG_PATCH_LINES
        ? 'big'
        : null;

  useEffect(() => {
    if (visible || !ref.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '800px 0px' },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [visible]);

  const rows = useMemo(() => (hiddenReason ? [] : buildRows(file, fileLines, expanded)), [file, fileLines, expanded, hiddenReason]);

  useEffect(() => {
    if (!visible || p.collapsed || !rows.length || rows.length > 6000) return;
    let cancelled = false;
    const newRows = rows.filter((r) => r.type === 'add' || r.type === 'ctx');
    const oldRows = rows.filter((r) => r.type === 'del' || r.type === 'ctx');
    const hasDel = oldRows.some((r) => r.type === 'del');
    Promise.all([tokenize(newRows.map((r) => r.content), file.path), hasDel ? tokenize(oldRows.map((r) => r.content), file.path) : Promise.resolve(null)]).then(
      ([nt, ot]) => {
        if (cancelled || !nt) return;
        const n = new Map<string, Tok[]>();
        newRows.forEach((r, i) => n.set(r.key, nt[i] ?? []));
        const o = new Map<string, Tok[]>();
        if (ot) oldRows.forEach((r, i) => r.type === 'del' && o.set(r.key, ot[i] ?? []));
        setTokens({ n, o });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [rows, visible, p.collapsed, file.path]);

  // Place threads, drafts and findings at their lines; the rest go above the diff.
  const { inline, unplaced } = useMemo(() => {
    const keys = new Set<string>();
    for (const r of rows) {
      if (r.expanded) continue;
      if (r.newNo !== null) keys.add(`RIGHT:${r.newNo}`);
      if (r.oldNo !== null) keys.add(`LEFT:${r.oldNo}`);
    }
    const inline = new Map<string, FileItems>();
    const unplaced: FileItems = { threads: [], drafts: [], findings: [] };
    const put = <K extends keyof FileItems>(k: K, side: Side, line: number | null, v: FileItems[K][number]) => {
      const key = `${side}:${line}`;
      if (line !== null && p.placeSides.includes(side) && keys.has(key)) {
        if (!inline.has(key)) inline.set(key, { threads: [], drafts: [], findings: [] });
        (inline.get(key)![k] as unknown[]).push(v);
      } else (unplaced[k] as unknown[]).push(v);
    };
    for (const t of items.threads) put('threads', t.diffSide, t.line, t);
    for (const d of items.drafts) put('drafts', d.side, d.line, d);
    for (const f of items.findings) put('findings', f.side, f.line, f);
    return { inline, unplaced };
  }, [rows, items, p.placeSides]);

  const [expandError, setExpandError] = useState<{ gap: number; message: string } | null>(null);
  const expand = async (gap: number) => {
    setExpandError(null);
    if (!fileLines) {
      setLoadingLines(true);
      try {
        const res = await api.fileLines(repo, number, file.path, p.headRef);
        const lines = res.lines;
        if (lines.length && lines[lines.length - 1] === '') lines.pop();
        setFileLines(lines);
      } catch (err) {
        setExpandError({ gap, message: (err as Error).message });
        return;
      } finally {
        setLoadingLines(false);
      }
    }
    setExpanded((s) => new Set(s).add(gap));
  };

  const isSelected = (side: Side, line: number | null) =>
    line !== null && !!selection && selection.path === file.path && selection.side === side && line >= selection.start && line <= selection.end;

  const pick = (side: Side, line: number, e: MouseEvent) => {
    if (!p.canComment(side, line)) return;
    if (e.shiftKey && selection && selection.path === file.path && selection.side === side) {
      p.onSelect({ ...selection, start: Math.min(selection.start, line), end: Math.max(selection.end, line), composing: false });
    } else {
      drag.current = { side, anchor: line };
      p.onSelect({ path: file.path, side, start: line, end: line, composing: false });
      const up = () => {
        drag.current = null;
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mouseup', up);
    }
  };
  const dragOver = (side: Side, line: number) => {
    const d = drag.current;
    if (!d || d.side !== side || !p.canComment(side, line)) return;
    p.onSelect({ path: file.path, side, start: Math.min(d.anchor, line), end: Math.max(d.anchor, line), composing: false });
  };
  const compose = (side: Side, line: number) => {
    if (selection && selection.path === file.path && selection.side === side && line >= selection.start && line <= selection.end) {
      p.onSelect({ ...selection, end: line, composing: true });
    } else p.onSelect({ path: file.path, side, start: line, end: line, composing: true });
  };

  const selectedCode = () => {
    if (!selection) return [];
    return rows
      .filter((r) => {
        const a = anchorOf(r);
        return a && a[0] === selection.side && a[1] >= selection.start && a[1] <= selection.end;
      })
      .map((r) => r.content);
  };

  const inlineFor = (r: Row | null): ReactNode => {
    if (!r || r.expanded) return null;
    const keys: string[] = [];
    if (r.type === 'del') keys.push(`LEFT:${r.oldNo}`);
    if (r.type === 'add') keys.push(`RIGHT:${r.newNo}`);
    if (r.type === 'ctx') keys.push(`RIGHT:${r.newNo}`, `LEFT:${r.oldNo}`);
    const parts: ReactNode[] = [];
    for (const k of keys) {
      const it = inline.get(k);
      if (it) {
        for (const t of it.threads) parts.push(<ThreadView key={t.id} thread={t} />);
        for (const d of it.drafts) parts.push(<DraftCard key={d.id} draft={d} />);
        for (const f of it.findings) parts.push(<FindingCard key={f.id} finding={f} />);
      }
    }
    const a = anchorOf(r);
    if (a && selection?.composing && selection.path === file.path && selection.side === a[0] && selection.end === a[1]) {
      parts.push(
        <CommentForm
          key="form"
          path={file.path}
          side={selection.side}
          line={selection.end}
          startLine={selection.start !== selection.end ? selection.start : null}
          code={selectedCode()}
          onDone={() => p.onSelect(null)}
        />,
      );
    }
    return parts.length ? parts : null;
  };

  const numCell = (r: Row | null, which: 'old' | 'new', withButton: boolean, extra?: string) => {
    const n = r ? (which === 'old' ? r.oldNo : r.newNo) : null;
    const a = r ? anchorOf(r) : null;
    const commentable = !!a && !r!.expanded && p.canComment(a[0], a[1]);
    const id = r && a && ((which === 'new' && a[0] === 'RIGHT') || (which === 'old' && a[0] === 'LEFT')) ? `d${index}-${a[0]}${a[1]}` : undefined;
    return (
      <td
        className={cx('diff-num', extra, commentable && 'cursor-pointer hover:text-fg')}
        id={id}
        data-line={n ?? undefined}
        onMouseDown={(e) => {
          if (a && commentable && e.button === 0) {
            e.preventDefault();
            pick(a[0], a[1], e);
          }
        }}
        onMouseEnter={() => a && dragOver(a[0], a[1])}
      >
        {n}
        {withButton && commentable && (
          <button
            type="button"
            className="add-comment-btn"
            tabIndex={-1}
            aria-label={`Comment on line ${a![1]}`}
            aria-keyshortcuts="ArrowUp ArrowDown"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => compose(a![0], a![1])}
          >
            <PlusIcon size={12} />
          </button>
        )}
      </td>
    );
  };

  const rowClass = (r: Row | null) =>
    !r ? 'row-empty' : r.type === 'add' ? 'row-add' : r.type === 'del' ? 'row-del' : r.expanded ? 'row-expanded' : '';

  const gapRow = (r: Row, cols: number) => {
    const canExpand = (r.gapSize ?? 1) > 0 && (file.status === 'modified' || file.status === 'renamed' || file.status === 'changed');
    return (
      <tr key={r.key} className="row-hunk" data-nav={r.type === 'hunk' ? 'hunk' : undefined}>
        <td className="diff-num !p-0" colSpan={mode === 'split' ? 1 : 2}>
          {canExpand && (
            <button
              type="button"
              className="w-full h-5 flex items-center justify-center text-fg-muted hover:text-white hover:bg-accent-emphasis"
              onClick={() => expand(r.gap!)}
              aria-label={r.type === 'expand' ? 'Show the rest of the file' : `Show ${r.gapSize ?? ''} hidden lines`}
              title={r.type === 'expand' ? 'Show the rest of the file' : `Show ${r.gapSize} hidden lines`}
            >
              {loadingLines ? <Spinner size={12} /> : <UnfoldIcon size={14} />}
            </button>
          )}
        </td>
        <td className="diff-code !pl-3" colSpan={cols - (mode === 'split' ? 1 : 2)}>
          {expandError && expandError.gap === r.gap ? (
            <span className="text-danger" role="alert">
              Couldn’t load the hidden lines: {expandError.message}
            </span>
          ) : r.type === 'expand' ? (
            ''
          ) : (
            r.content
          )}
        </td>
      </tr>
    );
  };

  const inlineRow = (key: string, content: ReactNode, cols: number) =>
    content ? (
      <tr key={`${key}-inline`} className="diff-inline-row">
        <td colSpan={cols}>
          <div className="flex flex-col gap-2 max-w-[1000px]">{content}</div>
        </td>
      </tr>
    ) : null;

  const unifiedBody = () =>
    rows.map((r) => {
      if (r.type === 'hunk' || r.type === 'expand') return gapRow(r, 3);
      if (r.type === 'meta')
        return (
          <tr key={r.key} className="row-hunk">
            <td className="diff-num" colSpan={2} />
            <td className="diff-code !pl-3">{r.content}</td>
          </tr>
        );
      const a = anchorOf(r)!;
      const toks = r.type === 'del' ? tokens?.o.get(r.key) : tokens?.n.get(r.key);
      return (
        <Fragment key={r.key}>
          <tr className={cx(rowClass(r), isSelected(a[0], a[1]) && 'row-selected')}>
            {numCell(r, 'old', false)}
            {numCell(r, 'new', true)}
            <td className="diff-code">
              <Code text={r.content} toks={toks} />
            </td>
          </tr>
          {inlineRow(r.key, inlineFor(r), 3)}
        </Fragment>
      );
    });

  const splitBody = () =>
    pairRows(rows).map((pr, i) => {
      if (pr.kind === 'single') {
        if (pr.row.type === 'meta')
          return (
            <tr key={pr.row.key} className="row-hunk">
              <td className="diff-num" />
              <td className="diff-code !pl-3" colSpan={3}>
                {pr.row.content}
              </td>
            </tr>
          );
        return gapRow(pr.row, 4);
      }
      const { left, right } = pr;
      const ctx = left && left === right;
      const lSel = left && (ctx ? isSelected('RIGHT', left.newNo) : isSelected('LEFT', left.oldNo));
      const rSel = right && isSelected('RIGHT', right.newNo);
      const lToks = left ? (left.type === 'del' ? tokens?.o.get(left.key) : tokens?.n.get(left.key)) : undefined;
      const rToks = right ? tokens?.n.get(right.key) : undefined;
      const extra = ctx ? inlineFor(left) : [inlineFor(left), inlineFor(right)].filter(Boolean).flat();
      const key = `${left?.key ?? ''}|${right?.key ?? ''}|${i}`;
      const half = (row: Row | null, sel: boolean, which: 'old' | 'new', button: boolean, toks?: Tok[]) =>
        row ? (
          <>
            {numCell(row, which, button, cx(rowClass(row), sel && 'sel'))}
            <td className={cx('diff-code', rowClass(row), sel && 'sel')}>
              <Code text={row.content} toks={toks} />
            </td>
          </>
        ) : (
          <>
            <td className="diff-num row-empty" />
            <td className="diff-code row-empty" />
          </>
        );
      return (
        <Fragment key={key}>
          <tr>
            {half(left, !!lSel, 'old', !ctx, lToks)}
            {half(right, !!rSel, 'new', true, rToks)}
          </tr>
          {inlineRow(key, Array.isArray(extra) && extra.length === 0 ? null : extra, 4)}
        </Fragment>
      );
    });

  const unresolved = items.threads.filter((t) => !t.isResolved).length;
  const headerCounts = (
    <span className="flex items-center gap-1.5 text-xs">
      {unresolved > 0 && (
        <span className="chip text-fg-muted bg-neutral" title={`${unresolved} unresolved threads`}>
          <CommentIcon size={10} /> {unresolved}
        </span>
      )}
      {items.drafts.length > 0 && <span className="chip text-attention bg-attention-bg">{items.drafts.length} pending</span>}
      {items.findings.length > 0 && (
        <span className="chip text-claude bg-claude-bg">
          <SparkleFillIcon size={10} /> {items.findings.length}
        </span>
      )}
    </span>
  );

  const total = file.additions + file.deletions;
  const blocks = 5;
  const addBlocks = total ? Math.round((file.additions / total) * blocks) : 0;
  const st = STATUS_CHIP[file.status];
  const nameAt = file.path.lastIndexOf('/') + 1;

  return (
    <div ref={ref} id={`file-${index}`} className={cx('box mb-4 scroll-mt-28', !p.eager && 'diff-file')} data-path={file.path}>
      <div className="diff-file-header flex items-center gap-2 px-3 h-11 bg-subtle border-b border-line rounded-t-md text-sm">
        <button type="button" className="btn btn-invisible btn-icon !w-6 !h-6" onClick={p.onToggleCollapsed} aria-expanded={!p.collapsed} aria-label={p.collapsed ? 'Expand file' : 'Collapse file'}>
          {p.collapsed ? <ChevronRightIcon size={16} /> : <ChevronDownIcon size={16} />}
        </button>
        <span className="mono hidden sm:inline-flex items-center gap-1.5 shrink-0">
          <span className="text-success">+{file.additions}</span>
          <span className="text-danger">−{file.deletions}</span>
          <span className="inline-flex gap-px" aria-hidden>
            {Array.from({ length: blocks }, (_, i) => (
              <span key={i} className={cx('w-2 h-2 rounded-[1px]', !total ? 'bg-neutral' : i < addBlocks ? 'bg-success-emphasis' : 'bg-danger-emphasis')} />
            ))}
          </span>
        </span>
        <span className="mono !text-[13px] min-w-0 truncate font-semibold" title={file.path}>
          {file.previousPath && file.previousPath !== file.path ? (
            <>
              <span className="text-fg-muted font-normal">{file.previousPath} → </span>
              {file.path}
            </>
          ) : (
            <>
              <span className="hidden sm:inline">{file.path.slice(0, nameAt)}</span>
              {file.path.slice(nameAt)}
            </>
          )}
        </span>
        <button
          type="button"
          className="btn btn-invisible btn-icon !w-6 !h-6 shrink-0 !hidden sm:!inline-flex"
          aria-label={`Copy path ${file.path}`}
          title="Copy path"
          onClick={() => navigator.clipboard?.writeText(file.path)}
        >
          <CopyIcon size={12} />
        </button>
        {st && <span className={cx('chip shrink-0', st[1])}>{st[0]}</span>}
        {generated && <span className="chip text-fg-muted bg-neutral shrink-0">generated</span>}
        {p.changedSinceViewed && (
          <span className="chip text-attention bg-attention-bg shrink-0" title="You marked this file as viewed, then it changed">
            changed since viewed
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 shrink-0">
          {headerCounts}
          <button
            type="button"
            className="btn btn-invisible btn-icon !w-7 !h-7 text-claude"
            title="Ask Claude about this file"
            aria-label={`Ask Claude about ${file.path}`}
            onClick={() => ask(`Walk me through the changes in ${file.path}. What should I check?`, undefined, true)}
          >
            <SparkleFillIcon size={14} />
          </button>
          {file.status !== 'removed' && (
            <a
              className="btn btn-invisible btn-icon !w-7 !h-7 !hidden sm:!inline-flex"
              href={`https://github.com/${repo}/blob/${p.headRef}/${file.path.split('/').map(encodeURIComponent).join('/')}`}
              target="_blank"
              rel="noreferrer"
              title="View file on GitHub"
              aria-label={`View ${file.path} on GitHub`}
            >
              <LinkExternalIcon size={14} />
            </a>
          )}
          <label className={cx('btn !h-7 !px-2 !text-xs cursor-pointer select-none', p.viewed && '!bg-accent-bg !border-accent-line/50 !text-accent')}>
            <input
              type="checkbox"
              checked={p.viewed}
              onChange={(e) => p.onToggleViewed(e.target.checked)}
              aria-label={`Viewed: ${p.file.path}`}
              className="accent-[var(--bgColor-accent-emphasis)]"
            />
            Viewed
          </label>
        </span>
      </div>

      {!p.collapsed && (
        <>
          {file.note && <div className="px-3 py-2 text-xs text-attention bg-attention-bg border-b border-line-muted">{file.note}</div>}
          {(unplaced.threads.length > 0 || unplaced.drafts.length > 0 || unplaced.findings.length > 0) && (
            <div className="px-3 py-2 flex flex-col gap-2 bg-canvas border-b border-line-muted">
              <div className="text-xs text-fg-muted">On lines not shown in this diff (outdated, file-level or outside the selected range)</div>
              {unplaced.threads.map((t) => (
                <ThreadView key={t.id} thread={t} compact showPath />
              ))}
              {unplaced.drafts.map((d) => (
                <DraftCard key={d.id} draft={d} showPath />
              ))}
              {unplaced.findings.map((f) => (
                <FindingCard key={f.id} finding={f} compact />
              ))}
            </div>
          )}
          {hiddenReason ? (
            <div className="px-4 py-6 text-center text-sm text-fg-muted flex flex-col items-center gap-2">
              {hiddenReason === 'binary' && <span>Binary file, or the diff is too large for GitHub to show.</span>}
              {hiddenReason === 'generated' && <span>Generated or lock file. Its diff is hidden.</span>}
              {hiddenReason === 'big' && <span>Large diff ({patchLines.toLocaleString()} lines).</span>}
              {hiddenReason !== 'binary' ? (
                <button type="button" className="btn" onClick={() => setForce(true)}>
                  <UnfoldIcon size={14} /> Load diff
                </button>
              ) : (
                <a href={`https://github.com/${repo}/pull/${number}/files`} target="_blank" rel="noreferrer" className="text-sm">
                  Open on GitHub
                </a>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-b-md">
              <table ref={tableRef} onKeyDown={onTableKey} className={cx('diff-table', mode === 'split' && 'diff-split')}>
                {mode === 'split' ? (
                  <colgroup>
                    <col style={{ width: 52 }} />
                    <col />
                    <col style={{ width: 52 }} />
                    <col />
                  </colgroup>
                ) : (
                  <colgroup>
                    <col style={{ width: 52 }} />
                    <col style={{ width: 52 }} />
                    <col />
                  </colgroup>
                )}
                <tbody>{mode === 'split' ? splitBody() : unifiedBody()}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
});
