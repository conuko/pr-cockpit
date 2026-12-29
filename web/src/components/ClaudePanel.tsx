import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CommentDiscussionIcon,
  FileIcon,
  GitCompareIcon,
  SearchIcon,
  ShieldIcon,
  SparkleFillIcon,
  StopIcon,
  ToolsIcon,
  XIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ClaudeEvent, ClaudeKind, ClaudeRun, Finding, PrSummary, ReviewResult } from '../../../shared/types';
import { EFFORT_LABEL, modelLabel } from '../../../shared/claude';
import { withSuggestion } from '../../../shared/suggestion';
import { useClaudeChoice } from '../lib/useClaudeChoice';
import { ModelPicker } from './ModelPicker';
import { api } from '../lib/api';
import { navigate, prUrl } from '../lib/router';
import { duration } from '../lib/time';
import { useRunStream } from '../lib/useRunStream';
import { usePr } from '../routes/pr/context';
import { PlacementNote, usePlacement } from './PlacementNote';
import { cx, ErrorBanner, InlineMd, Md, SeverityBadge, Spinner, Time } from './ui';

export const KIND_LABEL: Record<ClaudeKind, string> = {
  summary: 'Summary',
  rereview: 'Re-review brief',
  review: 'Review with Claude',
  chat: 'Chat',
  ci: 'CI analysis',
};

export function useClaudeStatus() {
  return useQuery({ queryKey: ['claude-status'], queryFn: () => api.claudeStatus(), staleTime: 60_000 });
}

export function ClaudeSignedOut() {
  const status = useClaudeStatus();
  const qc = useQueryClient();
  if (!status.data || (status.data.installed && status.data.loggedIn)) return null;
  return (
    <div className="flex items-start gap-2 rounded-md border border-attention/40 bg-attention-bg px-3 py-2 text-sm">
      <AlertIcon size={16} className="text-attention mt-0.5 shrink-0" />
      <div className="min-w-0">
        {status.data.installed ? (
          <>
            Claude Code is signed out. Run <code className="mono">claude auth login</code> in a terminal, then{' '}
          </>
        ) : (
          <>The Claude Code CLI was not found on your PATH. Install it, then </>
        )}
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => api.claudeStatus(true).then((s) => qc.setQueryData(['claude-status'], s))}
        >
          check again
        </button>
        .
      </div>
    </div>
  );
}

/** Claude section at the top of the Conversation tab. */
export function ClaudePanel() {
  const { repo, number, detail, claude, invalidate } = usePr();
  const status = useClaudeStatus();
  const ready = !!status.data?.installed && !!status.data?.loggedIn;
  const it = detail.item;
  const runs = claude?.runs ?? [];
  const latest = (k: ClaudeKind) => runs.find((r) => r.kind === k) ?? null;
  const [open, setOpen] = useState(() => localStorage.getItem('cockpit.claudePanel') !== '0');
  useEffect(() => localStorage.setItem('cockpit.claudePanel', open ? '1' : '0'), [open]);

  const [summaryChoice, setSummaryChoice] = useClaudeChoice('summary');
  const [reviewChoice, setReviewChoice] = useClaudeChoice('review');
  const start = useMutation({
    mutationFn: (what: 'summary' | 'rereview' | 'quick' | 'full') =>
      what === 'summary'
        ? api.startSummary(repo, number, summaryChoice)
        : what === 'rereview'
          ? api.startRereview(repo, number, summaryChoice)
          : api.startReview(repo, number, what, reviewChoice),
    onSuccess: () => {
      invalidate(['claude']);
      setOpen(true);
    },
  });

  const summary = claude?.summary;
  const brief = claude?.rereview;
  const reviewRun = claude?.findingsRun;
  const reviewResult = reviewRun ? (reviewRun.result as ReviewResult | null) : null;
  const running = runs.filter((r) => r.status === 'running' && r.kind !== 'chat');
  const failed = (['summary', 'rereview', 'review'] as ClaudeKind[])
    .map(latest)
    .filter((r): r is ClaudeRun => !!r && (r.status === 'error' || r.status === 'cancelled'));
  const hasReviewed = !!it.myLastReview;
  const fullBlocked = !detail.authorCanBeTrusted;

  return (
    <section className="box border-claude-line mb-6" aria-label="Claude">
      <div className="flex items-center gap-2 px-3 min-h-11 py-1.5 border-b border-claude-line bg-claude-bg rounded-t-md flex-wrap">
        <button type="button" className="flex items-center gap-1.5 font-semibold text-sm text-claude" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}
          <SparkleFillIcon size={14} /> Claude
        </button>
        {!open && summary && <span className="text-sm text-fg-muted truncate min-w-0 flex-1">{(summary.json as PrSummary).oneLiner}</span>}
        <div className="ml-auto flex items-center gap-x-1.5 gap-y-1 flex-wrap justify-end">
          <span className="flex flex-wrap items-center justify-end gap-1.5">
          <button type="button" className="btn btn-claude" disabled={!ready || start.isPending || running.some((r) => r.kind === 'summary')} onClick={() => start.mutate('summary')}>
            <FileIcon size={14} /> {summary ? 'Re-summarize' : 'Summarize'}
          </button>
          {hasReviewed && (
            <button
              type="button"
              className="btn btn-claude"
              disabled={!ready || start.isPending || running.some((r) => r.kind === 'rereview')}
              onClick={() => start.mutate('rereview')}
              title="Were your comments addressed? What changed since your review?"
            >
              <GitCompareIcon size={14} /> Since my review
            </button>
          )}
          {summaryChoice && <ModelPicker label="Model for summaries and re-review briefs" value={summaryChoice} onChange={setSummaryChoice} />}
          </span>
          <span className="w-px h-5 bg-claude-line mx-1 hidden xl:block" aria-hidden />
          <span className="flex flex-wrap items-center justify-end gap-1.5">
          <span className="inline-flex">
            <button
              type="button"
              className="btn btn-claude rounded-r-none"
              disabled={!ready || start.isPending || !!claude?.activeReview}
              onClick={() => start.mutate('quick')}
              title="One pass over the change, in a temporary worktree (read-only)"
            >
              <SearchIcon size={14} /> Review: quick
            </button>
            <button
              type="button"
              className="btn btn-claude rounded-l-none border-l-0"
              disabled={!ready || start.isPending || !!claude?.activeReview || fullBlocked}
              onClick={() => start.mutate('full')}
              title={fullBlocked ? 'Full reviews are off for forks and for authors without write access' : 'A deeper review with several specialist agents: slower, and costs more'}
            >
              {fullBlocked && <ShieldIcon size={14} />} full
            </button>
          </span>
          {reviewChoice && <ModelPicker label="Model for Claude reviews" value={reviewChoice} onChange={setReviewChoice} />}
          </span>
        </div>
      </div>
      {open && (
        <div className="p-4 flex flex-col gap-4">
          <ClaudeSignedOut />
          <ErrorBanner error={start.error} />
          {running.map((r) => (
            <RunLog key={r.id} run={r} />
          ))}
          {failed.map((r) => (
            <div key={r.id} className="flex items-start gap-2 text-sm rounded-md border border-danger/40 bg-danger-bg px-3 py-2">
              <XIcon size={16} className="text-danger mt-0.5 shrink-0" />
              <div className="min-w-0">
                <span className="font-semibold">{KIND_LABEL[r.kind]}</span> {r.status === 'cancelled' ? 'was cancelled' : 'failed'} <Time iso={r.startedAt} className="text-fg-muted" />
                {r.error && <pre className="mono whitespace-pre-wrap text-xs mt-1 text-fg-muted max-h-32 overflow-auto">{r.error}</pre>}
              </div>
            </div>
          ))}

          {!summary && !brief && !reviewResult && running.length === 0 && (
            <p className="text-sm text-fg-muted">
              Summarize the PR, check whether your comments were addressed, or let Claude review the change. Claude only reads: nothing is posted until you submit a review.
            </p>
          )}

          {summary && <SummaryView data={summary.json as PrSummary} headSha={summary.headSha} createdAt={summary.createdAt} />}
          {brief && <BriefView />}
          {reviewRun && reviewResult && <ReviewResultView run={reviewRun} result={reviewResult} />}
        </div>
      )}
    </section>
  );
}

function Stale({ sha }: { sha: string }) {
  const { detail } = usePr();
  if (sha === detail.item.headSha) return null;
  return (
    <span className="chip text-attention bg-attention-bg" title="New commits were pushed after this was generated">
      outdated · <span className="mono">{sha.slice(0, 7)}</span>
    </span>
  );
}

function SummaryView({ data, headSha, createdAt }: { data: PrSummary; headSha: string; createdAt: string }) {
  const risk = { low: 'text-success bg-success-bg', medium: 'text-attention bg-attention-bg', high: 'text-danger bg-danger-bg' }[data.risk];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 flex-wrap">
        <h3 className="text-sm font-semibold">Summary</h3>
        <span className={cx('chip', risk)}>{data.risk} risk</span>
        <Stale sha={headSha} />
        <Time iso={createdAt} className="text-xs text-fg-muted ml-auto" />
      </div>
      <p className="text-[15px] font-medium">
        <InlineMd text={data.oneLiner} />
      </p>
      <ul className="list-disc pl-5 text-sm flex flex-col gap-1">
        {data.summary.map((s, i) => (
          <li key={i}>
            <InlineMd text={s} />
          </li>
        ))}
      </ul>
      {data.reviewFocus.length > 0 && (
        <div className="text-sm">
          <div className="text-xs font-semibold text-fg-muted mt-1 mb-1">Where to look</div>
          <ul className="flex flex-col gap-1">
            {data.reviewFocus.map((s, i) => (
              <li key={i} className="flex gap-2">
                <span className="text-claude">→</span>
                <InlineMd text={s} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.areas.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {data.areas.map((a) => (
            <span key={a} className="chip text-fg-muted bg-neutral">
              {a}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function BriefView() {
  const { claude, detail } = usePr();
  const b = claude!.rereview!;
  const brief = b.json;
  const counts = { addressed: 0, partial: 0, not_addressed: 0, unclear: 0 };
  for (const c of brief.comments) counts[c.status]++;
  const threadById = new Map(detail.threads.map((t) => [t.id, t]));
  return (
    <div className="flex flex-col gap-2 border-t border-line-muted pt-4">
      <div className="flex items-center gap-2 flex-wrap">
        <h3 className="text-sm font-semibold">Since your review</h3>
        <span className="text-xs text-fg-muted mono">
          {b.baseSha.slice(0, 7)}…{b.headSha.slice(0, 7)}
        </span>
        <Stale sha={b.headSha} />
        <Time iso={b.createdAt} className="text-xs text-fg-muted ml-auto" />
      </div>
      {brief.whatChanged.length > 0 && (
        <ul className="list-disc pl-5 text-sm flex flex-col gap-1">
          {brief.whatChanged.map((s, i) => (
            <li key={i}>
              <InlineMd text={s} />
            </li>
          ))}
        </ul>
      )}
      {brief.comments.length > 0 && (
        <>
          <div className="flex items-center gap-2 text-xs mt-1">
            <span className="font-semibold text-fg-muted">Your comments:</span>
            {counts.addressed > 0 && <span className="chip text-success bg-success-bg">{counts.addressed} addressed</span>}
            {counts.partial > 0 && <span className="chip text-attention bg-attention-bg">{counts.partial} partly</span>}
            {counts.not_addressed > 0 && <span className="chip text-danger bg-danger-bg">{counts.not_addressed} not addressed</span>}
            {counts.unclear > 0 && <span className="chip text-fg-muted bg-neutral">{counts.unclear} unclear</span>}
          </div>
          <ul className="flex flex-col gap-1.5 text-sm">
            {brief.comments.map((c) => {
              const t = threadById.get(c.threadId);
              const icon = { addressed: '✓', partial: '◐', not_addressed: '✗', unclear: '?' }[c.status];
              const tone = { addressed: 'text-success', partial: 'text-attention', not_addressed: 'text-danger', unclear: 'text-fg-muted' }[c.status];
              return (
                <li key={c.threadId} className="flex gap-2">
                  <span className={cx('mono w-4 shrink-0', tone)}>{icon}</span>
                  <span className="min-w-0">
                    {t && <span className="mono text-xs text-fg-muted mr-1.5">{t.path.split('/').pop()}{t.line ? `:${t.line}` : ''}</span>}
                    <InlineMd text={c.note} />
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {brief.newConcerns.length > 0 && (
        <div className="text-sm">
          <div className="text-xs font-semibold text-attention mt-1 mb-1">New concerns</div>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            {brief.newConcerns.map((s, i) => (
              <li key={i}>
                <InlineMd text={s} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ReviewResultView({ run, result }: { run: ClaudeRun; result: ReviewResult }) {
  const { claude, invalidate } = usePr();
  const findings = claude?.findings ?? [];
  const [showSettled, setShowSettled] = useState(false);
  const [showMinor, setShowMinor] = useState(false);
  const verdictTone = {
    Ready: 'text-success bg-success-bg',
    'Needs changes': 'text-attention bg-attention-bg',
    Blocked: 'text-danger bg-danger-bg',
    Unverified: 'text-fg-muted bg-neutral',
  }[result.verdict];
  const open = findings.filter((f) => f.status === 'open');
  const acceptAll = useMutation({
    mutationFn: async () => {
      for (const f of open.filter((f) => f.severity !== 'P3')) await api.acceptFinding(f.id);
    },
    onSettled: () => invalidate(['claude', 'drafts']),
  });
  const count = (s: Finding['status']) => findings.filter((f) => f.status === s).length;
  const settled = count('dismissed') + count('fixed');
  const visible = findings.filter((f) => showSettled || (f.status !== 'dismissed' && f.status !== 'fixed'));
  const minor = visible.filter((f) => f.severity === 'P3');
  return (
    <div className="flex flex-col gap-3 border-t border-line-muted pt-4">
      <div className="flex items-center gap-2 flex-wrap">
        <h3 className="text-sm font-semibold">Review with Claude</h3>
        <span className={cx('chip', verdictTone)}>{result.verdict}</span>
        {run.mode && <span className="chip text-fg-muted bg-neutral">{run.mode}</span>}
        <RunModel run={run} />
        {run.headSha && <Stale sha={run.headSha} />}
        <span className="text-xs text-fg-muted ml-auto">
          {run.durationMs ? duration(run.durationMs) : ''}
          {run.costUsd ? ` · $${run.costUsd.toFixed(2)}` : ''} · <Time iso={run.startedAt} />
        </span>
      </div>
      <p className="text-sm">
        <InlineMd text={result.summary} />
      </p>
      {findings.length > 0 && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-fg-muted">
            {findings.length} finding{findings.length === 1 ? '' : 's'} · {open.length} open · {count('accepted')} drafted · {count('posted')} posted · {count('dismissed')} dismissed
            {count('fixed') > 0 && ` · ${count('fixed')} fixed`}
          </span>
          {settled > 0 && (
            <button type="button" className="btn btn-invisible !h-6 !text-xs" onClick={() => setShowSettled((s) => !s)}>
              {showSettled ? 'Hide' : 'Show'} {count('fixed') > 0 ? 'dismissed and fixed' : 'dismissed'}
            </button>
          )}
          {open.some((f) => f.severity !== 'P3') && (
            <button type="button" className="btn btn-claude !h-7 ml-auto" disabled={acceptAll.isPending} onClick={() => acceptAll.mutate()}>
              {acceptAll.isPending ? <Spinner size={12} /> : <CheckIcon size={14} />} Accept all P0–P2 as drafts
            </button>
          )}
        </div>
      )}
      <ErrorBanner error={acceptAll.error} />
      <div className="flex flex-col gap-2">
        {visible
          .filter((f) => f.severity !== 'P3')
          .map((f) => (
            <FindingCard key={f.id} finding={f} compact />
          ))}
        {minor.length > 0 && (
          <>
            <button type="button" className="flex items-center gap-1.5 text-sm text-fg-muted hover:text-fg self-start" onClick={() => setShowMinor((s) => !s)} aria-expanded={showMinor}>
              {showMinor ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
              {minor.length} minor {minor.length === 1 ? 'finding' : 'findings'}
            </button>
            {showMinor && minor.map((f) => <FindingCard key={f.id} finding={f} compact />)}
          </>
        )}
      </div>
      {run.reportMd && (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted hover:text-fg">Full report</summary>
          <Md text={run.reportMd} className="mt-2 p-3 rounded-md bg-subtle border border-line-muted" />
        </details>
      )}
    </div>
  );
}

export function FindingCard({ finding: f, compact }: { finding: Finding; compact?: boolean }) {
  const { repo, number, detail, invalidate, ask } = usePr();
  const [expanded, setExpanded] = useState(!compact);
  const [text, setText] = useState(f.suggestedComment || f.title);
  const canSuggest = !!f.suggestion && f.side === 'RIGHT' && !!f.line;
  const [withChange, setWithChange] = useState(canSuggest);
  const placement = usePlacement(f);
  const accept = useMutation({
    mutationFn: () => api.acceptFinding(f.id, { body: canSuggest && withChange ? withSuggestion(text, f.suggestion) : text }),
    onSuccess: () => invalidate(['claude', 'drafts']),
  });
  const setStatus = useMutation({
    mutationFn: (s: 'open' | 'dismissed') => api.findingStatus(f.id, s),
    onSuccess: () => invalidate(['claude']),
  });
  const dup = useMemo(
    () =>
      // A posted finding has its own thread there.
      f.path && f.line && f.status !== 'posted'
        ? detail.threads.find((t) => t.path === f.path && Math.abs((t.line ?? t.originalLine ?? -99) - f.line!) <= 3)
        : undefined,
    [detail.threads, f.path, f.line, f.status],
  );
  const loc = f.path ? `${f.path}${f.line ? `:${f.startLine && f.startLine !== f.line ? `${f.startLine}-` : ''}${f.line}` : ''}` : null;
  const dimmed = f.status !== 'open';

  return (
    <div data-nav="finding" className={cx('rounded-md border bg-canvas', f.status === 'accepted' || f.status === 'posted' ? 'border-success/40' : 'border-claude-line', dimmed && 'opacity-70')}>
      <button type="button" className="w-full flex items-center gap-2 px-3 py-2 text-left" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded}>
        {expanded ? <ChevronDownIcon size={14} className="text-fg-muted shrink-0" /> : <ChevronRightIcon size={14} className="text-fg-muted shrink-0" />}
        <SeverityBadge severity={f.severity} />
        <span className="text-sm font-medium min-w-0 flex-1 truncate">{f.title}</span>
        {f.status === 'accepted' && <span className="chip text-success bg-success-bg">drafted</span>}
        {f.status === 'posted' && <span className="chip text-done bg-done-bg">posted</span>}
        {f.status === 'dismissed' && <span className="chip text-fg-muted bg-neutral">dismissed</span>}
        {f.status === 'fixed' && <span className="chip text-success bg-success-bg">fixed</span>}
        {dup && <span className="chip hidden sm:inline-flex text-attention bg-attention-bg" title="An existing thread is near this line">possible duplicate</span>}
        {loc && <span className="hidden sm:inline mono text-fg-muted truncate max-w-[40%] shrink-0">{loc.split('/').pop()}</span>}
      </button>
      {expanded && (
        <div className="px-3 pb-3 flex flex-col gap-2 text-sm">
          <div className="flex items-center gap-2 text-xs text-fg-muted flex-wrap">
            {loc && (
              <a
                href={prUrl(repo, number, 'files')}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`${prUrl(repo, number, 'files')}?file=${encodeURIComponent(f.path!)}${f.line ? `&line=${f.line}&side=${f.side}` : ''}`);
                }}
                className="mono"
              >
                {loc}
              </a>
            )}
            {f.symbol && <span className="mono">{f.symbol}</span>}
            <span className="chip text-fg-muted bg-neutral">{f.axis}</span>
            <span>confidence: {f.confidence}</span>
          </div>
          {dup && (
            <div className="text-xs text-attention flex items-start gap-1.5">
              <CommentDiscussionIcon size={12} className="mt-0.5" />
              Existing thread by {dup.comments[0]?.author?.login ?? 'someone'} near this line: “{dup.comments[0]?.body.replace(/<!--[\s\S]*?-->/g, '').slice(0, 100)}”
            </div>
          )}
          {f.impact && (
            <Field label="Impact">
              <Md text={f.impact} />
            </Field>
          )}
          <Field label="Evidence">
            <Md text={f.evidence} />
          </Field>
          <Field label="Recommendation">
            <Md text={f.recommendation} />
          </Field>
          {canSuggest && (
            <div>
              <div className="text-xs font-semibold text-fg-muted mb-0.5">
                Suggested change{f.startLine && f.startLine < f.line! ? ` for lines ${f.startLine}–${f.line}` : ` for line ${f.line}`}
              </div>
              <pre className="mono text-xs rounded-md border border-line-muted bg-[var(--diffBlob-additionLine-bgColor,rgb(46_160_67/0.15))] p-2 overflow-x-auto whitespace-pre">{f.suggestion}</pre>
            </div>
          )}
          {f.status === 'open' && (
            <>
              <label className="text-xs font-semibold text-fg-muted" htmlFor={`finding-${f.id}`}>
                Comment to post
              </label>
              <textarea id={`finding-${f.id}`} className="textarea" value={text} onChange={(e) => setText(e.target.value)} />
              {canSuggest && (
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={withChange} onChange={(e) => setWithChange(e.target.checked)} />
                  {placement && placement !== 'inline' ? 'Include the suggested code' : 'Post the change as a GitHub suggestion the author can apply in one click'}
                </label>
              )}
              <PlacementNote spot={f} suggestion={canSuggest && withChange} />
            </>
          )}
          <ErrorBanner error={accept.error || setStatus.error} />
          <div className="flex flex-wrap items-center gap-2 justify-end">
            <button
              type="button"
              className="btn btn-invisible text-claude mr-auto"
              onClick={() => ask(`Explain the finding “${f.title}”${loc ? ` at ${loc}` : ''}. Is it real? How would you fix it?`, `${f.severity} ${f.title}\n${f.evidence}\n${f.recommendation}`, true)}
            >
              <SparkleFillIcon size={14} /> Discuss
            </button>
            {f.status === 'open' ? (
              <>
                <button type="button" className="btn" disabled={setStatus.isPending} onClick={() => setStatus.mutate('dismissed')}>
                  Dismiss
                </button>
                <button type="button" className="btn btn-primary" disabled={!text.trim() || accept.isPending} onClick={() => accept.mutate()}>
                  {accept.isPending && <Spinner size={12} />} Add as pending comment
                </button>
              </>
            ) : f.status === 'dismissed' || f.status === 'fixed' ? (
              <button type="button" className="btn" onClick={() => setStatus.mutate('open')}>
                Reopen
              </button>
            ) : f.status === 'posted' ? (
              <span className="text-xs text-fg-muted">Posted with your review</span>
            ) : (
              <span className="text-xs text-success">In your pending review</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-xs font-semibold text-fg-muted mb-0.5">{label}</div>
      {children}
    </div>
  );
}

const EVENT_ICON: Partial<Record<ClaudeEvent['kind'], ReactNode>> = {
  tool: <ToolsIcon size={12} className="text-fg-muted" />,
  subagent: <SparkleFillIcon size={12} className="text-claude" />,
  error: <XIcon size={12} className="text-danger" />,
  result: <CheckIcon size={12} className="text-success" />,
};

/** Which model and effort a run used. */
function RunModel({ run }: { run: ClaudeRun }) {
  return (
    <>
      {run.automatic && (
        <span className="chip text-claude bg-claude-bg" title="Started by PR Cockpit, not by a click. Settings has the switch.">
          automatic
        </span>
      )}
      {(run.model || run.effort) && (
        <span className="text-xs text-fg-muted" title="Model and effort">
          {modelLabel(run.model)} · {EFFORT_LABEL[run.effort ?? ''] ?? run.effort}
        </span>
      )}
    </>
  );
}

/** Live progress of a running Claude job: tool calls, subagents, elapsed time, cancel. */
export function RunLog({ run }: { run: ClaudeRun }) {
  const { invalidate } = usePr();
  const stream = useRunStream(run.id, () => invalidate(['claude', 'drafts', 'inbox']));
  const [now, setNow] = useState(Date.now());
  const logRef = useRef<HTMLDivElement>(null);
  const cancel = useMutation({ mutationFn: () => api.cancelRun(run.id) });
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [stream.events.length]);
  const events = stream.events.filter((e) => e.kind !== 'delta' && e.kind !== 'init');
  const tools = events.filter((e) => e.kind === 'tool').length;
  const agents = events.filter((e) => e.kind === 'subagent').length;
  const done = stream.status !== 'running' && stream.status !== 'connecting';

  return (
    <div className="rounded-md border border-claude-line overflow-hidden">
      <div className="flex items-center gap-2 px-3 h-9 bg-subtle border-b border-line-muted text-sm">
        {done ? <CheckIcon size={14} className="text-success" /> : <Spinner size={14} className="text-claude" />}
        <span className="font-semibold">{KIND_LABEL[run.kind]}</span>
        {run.mode && <span className="chip text-fg-muted bg-neutral">{run.mode}</span>}
        <RunModel run={run} />
        <span className="text-xs text-fg-muted">
          {duration(now - Date.parse(run.startedAt))} · {tools} tool call{tools === 1 ? '' : 's'}
          {agents > 0 && ` · ${agents} agent${agents === 1 ? '' : 's'}`}
        </span>
        {!done && (
          <button type="button" className="btn btn-invisible !h-7 ml-auto hover:!text-danger" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
            <StopIcon size={14} /> Cancel
          </button>
        )}
      </div>
      <div ref={logRef} className="run-log max-h-56 overflow-y-auto px-3 py-2 bg-inset" aria-live="polite">
        {events.length === 0 && <div className="text-fg-muted">Starting…</div>}
        {events.slice(-200).map((e, i) => (
          <div key={i} className={cx('flex gap-2', e.kind === 'error' ? 'text-danger' : e.kind === 'text' ? 'text-fg' : 'text-fg-muted')}>
            <span className="w-10 text-right shrink-0 opacity-60">{Math.round(e.t / 1000)}s</span>
            <span className="w-3 shrink-0 pt-0.5">{EVENT_ICON[e.kind]}</span>
            <span className="min-w-0 break-words line-clamp-3">
              {e.text}
              {e.detail && <span className="opacity-60"> {e.detail}</span>}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
