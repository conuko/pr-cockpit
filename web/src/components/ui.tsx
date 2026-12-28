import DOMPurify from 'dompurify';
import {
  AlertFillIcon,
  CheckCircleFillIcon,
  CheckIcon,
  CircleIcon,
  CommentIcon,
  DotFillIcon,
  FileDiffIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  PeopleIcon,
  SkipIcon,
  SparkleFillIcon,
  XCircleFillIcon,
} from '@primer/octicons-react';
import { memo, useMemo, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { CiState, Prepared, PrListItem, Reason, ReviewerStatus, Severity, Tone } from '../../../shared/types';
import { preparedChips } from '../lib/prepared';
import { fullDate, timeAgo } from '../lib/time';

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

const PR_STATE = {
  MERGED: { label: 'Merged', Icon: GitMergeIcon, color: 'text-done', badge: 'bg-done-emphasis' },
  CLOSED: { label: 'Closed', Icon: GitPullRequestClosedIcon, color: 'text-closed', badge: 'bg-danger-emphasis' },
  DRAFT: { label: 'Draft', Icon: GitPullRequestDraftIcon, color: 'text-fg-muted', badge: 'bg-neutral' },
  OPEN: { label: 'Open', Icon: GitPullRequestIcon, color: 'text-success', badge: 'bg-success-emphasis' },
} as const;

type PrState = Pick<PrListItem, 'state' | 'isDraft'>;
const prState = (item: PrState) => PR_STATE[item.state === 'OPEN' && item.isDraft ? 'DRAFT' : item.state];

export function PrStateIcon({ item, size = 16 }: { item: PrState; size?: number }) {
  const { label, Icon, color } = prState(item);
  return <Icon size={size} className={cx(color, 'shrink-0')} aria-label={label} />;
}

export function PrStateBadge({ item }: { item: PrState }) {
  const { label, Icon, badge } = prState(item);
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-3 h-8 text-sm font-medium text-white shrink-0', badge)}>
      <Icon size={16} />
      {label}
    </span>
  );
}

export function CiIcon({ state, size = 16, title }: { state: CiState; size?: number; title?: string }) {
  const label = title ?? `Checks: ${state}`;
  switch (state) {
    case 'success':
      return <CheckIcon size={size} className="text-success shrink-0" aria-label={label} />;
    case 'failure':
      return <XCircleFillIcon size={size} className="text-danger shrink-0" aria-label={label} />;
    case 'pending':
      return <DotFillIcon size={size} className="text-attention shrink-0 pulse" aria-label={label} />;
    case 'neutral':
      return <SkipIcon size={size} className="text-fg-muted shrink-0" aria-label={label} />;
    default:
      return null;
  }
}

export function Avatar({ src, login, size = 20, square }: { src?: string; login: string; size?: number; square?: boolean }) {
  if (!src) {
    return (
      <span
        className={cx('inline-flex items-center justify-center bg-neutral text-fg-muted shrink-0', square ? 'rounded-md' : 'rounded-full')}
        style={{ width: size, height: size }}
        title={login}
      >
        <PeopleIcon size={Math.max(10, size - 8)} />
      </span>
    );
  }
  const url = src.includes('?') ? `${src}&s=${size * 2}` : `${src}?s=${size * 2}`;
  return (
    <img
      src={url}
      alt={login}
      title={login}
      width={size}
      height={size}
      loading="lazy"
      className={cx('inline-block align-middle shrink-0 bg-neutral', square ? 'rounded-md' : 'rounded-full')}
      style={{ width: size, height: size, boxShadow: '0 0 0 1px var(--avatar-borderColor)' }}
    />
  );
}

const reviewIcon: Record<string, ReactNode> = {
  APPROVED: <CheckCircleFillIcon size={12} className="text-success" />,
  CHANGES_REQUESTED: <XCircleFillIcon size={12} className="text-danger" />,
  COMMENTED: <CommentIcon size={12} className="text-fg-muted" />,
  REQUESTED: <DotFillIcon size={12} className="text-attention" />,
  DISMISSED: <CircleIcon size={12} className="text-fg-muted" />,
};

const reviewLabel: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'requested changes',
  COMMENTED: 'commented',
  REQUESTED: 'review requested',
  DISMISSED: 'review dismissed',
};

export function ReviewerStack({ reviewers, max = 5 }: { reviewers: ReviewerStatus[]; max?: number }) {
  if (!reviewers.length) return null;
  const sorted = [...reviewers].sort((a, b) => order(a.state) - order(b.state));
  const shown = sorted.slice(0, max);
  return (
    <span className="inline-flex items-center gap-0.5">
      {shown.map((r) => (
        <span
          key={r.login}
          className="relative inline-flex"
          title={`${r.login}${r.bot ? ' (bot first pass)' : ''}: ${reviewLabel[r.state] ?? r.state}`}
        >
          <Avatar src={r.avatarUrl} login={r.login} size={20} />
          <span className="absolute -right-1 -bottom-1 rounded-full bg-canvas leading-none p-px">{reviewIcon[r.state]}</span>
        </span>
      ))}
      {sorted.length > max && <span className="text-xs text-fg-muted ml-1">+{sorted.length - max}</span>}
    </span>
  );
}

function order(s: string) {
  return { CHANGES_REQUESTED: 0, APPROVED: 1, COMMENTED: 2, REQUESTED: 3, DISMISSED: 4 }[s] ?? 5;
}

export const toneClass: Record<Tone, string> = {
  accent: 'text-accent bg-accent-bg border-accent-line/40',
  success: 'text-success bg-success-bg',
  danger: 'text-danger bg-danger-bg',
  attention: 'text-attention bg-attention-bg',
  done: 'text-done bg-done-bg',
  severe: 'text-severe bg-severe-bg',
  neutral: 'text-fg-muted bg-neutral',
  claude: 'text-claude bg-claude-bg',
};

export function ReasonChip({ reason }: { reason: Reason }) {
  return (
    <span className={cx('chip', toneClass[reason.tone])}>
      {reason.tone === 'claude' && <SparkleFillIcon size={10} />}
      {reason.label}
    </span>
  );
}

/** What Claude has ready for a PR: the spark tells these from what GitHub says. */
export function PreparedChips({ prepared }: { prepared: Prepared }) {
  return (
    <>
      {preparedChips(prepared).map((c) => (
        <span key={c.label} className={cx('chip', toneClass[c.tone])} title={c.title}>
          <SparkleFillIcon size={10} className="text-claude" />
          <span className="sr-only">Claude:</span>
          {c.label}
        </span>
      ))}
      {prepared.running && (
        <span className={cx('chip', toneClass.claude)}>
          <Spinner size={10} /> Claude is working
        </span>
      )}
    </>
  );
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.padStart(6, '0').slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** GitHub-style dark label: tinted background, lightened text. */
export function LabelChip({ name, color }: { name: string; color: string }) {
  const [r, g, b] = hexToRgb(color || '888888');
  const light = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
  const lift = light < 0.6 ? 0.6 - light : 0;
  const fr = Math.min(255, Math.round(r + (255 - r) * lift * 1.2));
  const fg = Math.min(255, Math.round(g + (255 - g) * lift * 1.2));
  const fb = Math.min(255, Math.round(b + (255 - b) * lift * 1.2));
  return (
    <span
      className="chip"
      style={{
        background: `rgb(${r} ${g} ${b} / 0.18)`,
        color: `rgb(${fr} ${fg} ${fb})`,
        borderColor: `rgb(${fr} ${fg} ${fb} / 0.3)`,
      }}
    >
      {name}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const cls = {
    P0: 'bg-danger-emphasis text-white',
    P1: 'text-danger bg-danger-bg',
    P2: 'text-attention bg-attention-bg',
    P3: 'text-fg-muted bg-neutral',
  }[severity];
  return <span className={cx('chip mono font-semibold', cls)}>{severity}</span>;
}

export function Time({ iso, className }: { iso: string | null | undefined; className?: string }) {
  if (!iso) return null;
  return (
    <time dateTime={iso} title={fullDate(iso)} className={className}>
      {timeAgo(iso)}
    </time>
  );
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={cx('animate-spin shrink-0', className)} aria-label="Loading" role="img">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14.5 8A6.5 6.5 0 0 0 8 1.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/** Markdown that GitHub already rendered (bodyHTML), sanitized. */
export const GitHubHtml = memo(function GitHubHtml({ html, className }: { html: string; className?: string }) {
  const clean = useMemo(
    () => DOMPurify.sanitize(html || '', { ADD_ATTR: ['target'], FORBID_TAGS: ['style', 'form'] }),
    [html],
  );
  if (!clean.trim()) return <p className="text-fg-muted italic text-sm">No description provided.</p>;
  return <div className={cx('markdown-body', className)} dangerouslySetInnerHTML={{ __html: clean }} />;
});

/** Markdown written by Claude or the user (raw text). */
export const Md = memo(function Md({ text, className, components }: { text: string; className?: string; components?: Record<string, unknown> }) {
  return (
    <div className={cx('markdown-body', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" />,
          ...(components as object),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

const INLINE_ELEMENTS = ['p', 'code', 'strong', 'em', 'del', 'a'];

/** One line of Claude's markdown (a bullet, a note): code spans, emphasis and links, no blocks. */
export const InlineMd = memo(function InlineMd({ text, className }: { text: string; className?: string }) {
  return (
    <span className={cx('md-inline', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        allowedElements={INLINE_ELEMENTS}
        unwrapDisallowed
        components={{
          p: ({ children }) => <>{children}</>,
          a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" />,
        }}
      >
        {text}
      </ReactMarkdown>
    </span>
  );
});

export function DiffStat({ additions, deletions, files }: { additions: number; deletions: number; files?: number }) {
  return (
    <span className="mono inline-flex items-center gap-1.5 text-xs">
      <span className="text-success">+{additions.toLocaleString()}</span>
      <span className="text-danger">−{deletions.toLocaleString()}</span>
      {files !== undefined && (
        <span className="text-fg-muted inline-flex items-center gap-0.5">
          <FileDiffIcon size={12} />
          {files}
        </span>
      )}
    </span>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-16 px-6 gap-2">
      {icon && <div className="text-fg-muted mb-2">{icon}</div>}
      <h2 className="text-xl font-semibold">{title}</h2>
      {children && <div className="text-fg-muted max-w-md text-sm">{children}</div>}
    </div>
  );
}

export function ErrorBanner({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  return (
    <div className={cx('flex items-start gap-2 rounded-md border border-danger/40 bg-danger-bg px-3 py-2 text-sm', className)} role="alert">
      <AlertFillIcon size={16} className="text-danger mt-0.5 shrink-0" />
      <span className="break-words min-w-0">{msg}</span>
    </div>
  );
}

export function UnreadDot({ show }: { show: boolean }) {
  return (
    <span className="w-2 shrink-0 inline-flex justify-center" aria-label={show ? 'Unread activity' : undefined}>
      {show && <span className="w-2 h-2 rounded-full bg-accent-emphasis" />}
    </span>
  );
}
