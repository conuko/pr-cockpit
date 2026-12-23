import { ChevronDownIcon, ChevronRightIcon, CommentDiscussionIcon, LinkExternalIcon, SparkleFillIcon, SyncIcon } from '@primer/octicons-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ciKey } from '../../../../shared/ci';
import type { CheckItem, CiAnalysis, CiAnalysisEntry } from '../../../../shared/types';
import { CiIcon, cx, ErrorBanner, InlineMd, Spinner, Time } from '../../components/ui';
import { api } from '../../lib/api';
import { navigate, prUrl } from '../../lib/router';
import { duration } from '../../lib/time';
import { useClaudeChoice } from '../../lib/useClaudeChoice';
import { usePr } from './context';

const VERDICT: Record<CiAnalysis['verdict'], [string, string]> = {
  caused_by_pr: ['Caused by this PR', 'text-danger bg-danger-bg'],
  flaky: ['Looks flaky', 'text-attention bg-attention-bg'],
  infrastructure: ['CI infrastructure', 'text-attention bg-attention-bg'],
  unrelated: ['Not caused by this PR', 'text-success bg-success-bg'],
  unclear: ['Unclear', 'text-fg-muted bg-neutral'],
};

const ERROR_LINE = /(error|failed|failure|✗|✖|×|exception|panic|assert|expected|cannot|not found|ERR!)/i;

export function Checks() {
  const { detail } = usePr();
  const checks = detail.checks;
  const count = (s: string) => checks.filter((c) => c.state === s).length;
  if (!checks.length) return <p className="text-sm text-fg-muted">No checks reported for the head commit.</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4 text-sm">
        <span className="inline-flex items-center gap-1.5">
          <CiIcon state={detail.item.ci} /> <span className="font-semibold">{checks.length} checks</span>
        </span>
        {count('failure') > 0 && <span className="text-danger">{count('failure')} failing</span>}
        {count('pending') > 0 && <span className="text-attention">{count('pending')} in progress</span>}
        {count('success') > 0 && <span className="text-success">{count('success')} successful</span>}
        {count('neutral') > 0 && <span className="text-fg-muted">{count('neutral')} skipped or neutral</span>}
        <span className="ml-auto mono text-fg-muted">at {detail.item.headSha.slice(0, 7)}</span>
      </div>
      <ul className="box">
        {checks.map((c) => (
          <CheckRow key={c.id} c={c} />
        ))}
      </ul>
    </div>
  );
}

function CheckRow({ c }: { c: CheckItem }) {
  const { repo, number, ask, claude, detail, invalidate } = usePr();
  const [open, setOpen] = useState(false);
  const key = ciKey(c);
  const analysis = claude?.ci.find((a) => a.key === key) ?? null;
  const lastRun = claude?.runs.find((r) => r.kind === 'ci' && r.mode === key) ?? null;
  const running = lastRun?.status === 'running';
  const [choice] = useClaudeChoice('summary');
  const explain = useMutation({ mutationFn: () => api.startCi(repo, number, key, choice), onSuccess: () => invalidate(['claude']) });
  const current = !!analysis && analysis.headSha === detail.item.headSha;
  const canLog = c.jobId !== null && c.status === 'COMPLETED';
  const log = useQuery({
    queryKey: ['joblog', repo, c.jobId],
    queryFn: () => api.jobLog(repo, number, c.jobId!),
    enabled: open && canLog,
    staleTime: Infinity,
  });
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (log.data && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log.data]);
  const took = c.startedAt && c.completedAt ? duration(Date.parse(c.completedAt) - Date.parse(c.startedAt)) : null;
  return (
    <li className="border-t border-line-muted first:border-t-0">
      <div className="flex items-center gap-3 px-4 h-11 text-sm">
        {canLog ? (
          <button type="button" className="btn btn-invisible btn-icon !w-6 !h-6" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Hide log' : 'Show log'}>
            {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
          </button>
        ) : (
          <span className="w-6" />
        )}
        <CiIcon state={c.state} />
        <span className="min-w-0 truncate">
          {c.workflow && <span className="text-fg-muted">{c.workflow} / </span>}
          <span className="font-semibold">{c.name}</span>
          {c.description && <span className="text-fg-muted"> · {c.description}</span>}
        </span>
        <span className="ml-auto flex items-center gap-3 text-xs text-fg-muted shrink-0">
          {c.app && <span>{c.app}</span>}
          {c.conclusion && <span className={cx(c.state === 'failure' && 'text-danger')}>{c.conclusion.toLowerCase().replace(/_/g, ' ')}</span>}
          {!c.conclusion && c.status !== 'COMPLETED' && <span className="text-attention">{c.status.toLowerCase().replace(/_/g, ' ')}</span>}
          {took && <span>{took}</span>}
          {c.state === 'failure' && !current && (
            <button type="button" className="btn btn-claude !h-7" disabled={running || explain.isPending} onClick={() => explain.mutate()} title="Claude reads the log next to the diff">
              {running || explain.isPending ? <Spinner size={12} /> : <SparkleFillIcon size={12} />} {running ? 'Reading the log…' : 'Explain failure'}
            </button>
          )}
          {c.url && (
            <a href={c.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-accent">
              Details <LinkExternalIcon size={12} />
            </a>
          )}
        </span>
      </div>
      {(explain.error || (lastRun?.status === 'error' && !running)) && (
        <div className="px-4 pb-3">
          <ErrorBanner error={explain.error ?? `Couldn't explain the failure: ${lastRun?.error ?? 'the run failed'}`} />
        </div>
      )}
      {analysis && c.state === 'failure' && (
        <CiAnalysisCard
          a={analysis}
          stale={!current}
          running={running || explain.isPending}
          onRerun={() => explain.mutate()}
          onDiscuss={() =>
            ask(
              `About the failing check "${c.name}": ${analysis.json.summary} What exactly should change?`,
              `Check: ${c.name}\nVerdict: ${analysis.json.verdict}\nCause: ${analysis.json.cause}\nEvidence:\n${analysis.json.evidence.join('\n')}\nSuggested fix: ${analysis.json.fix}`,
              true,
            )
          }
          onOpenFile={(path, line) => navigate(`${prUrl(repo, number, 'files')}?file=${encodeURIComponent(path)}${line ? `&line=${line}&side=RIGHT` : ''}`)}
        />
      )}
      {open && (
        <div className="px-4 pb-3">
          {log.isLoading && (
            <div className="flex items-center gap-2 text-sm text-fg-muted py-2">
              <Spinner size={14} /> Loading log…
            </div>
          )}
          <ErrorBanner error={log.error} />
          {log.data && (
            <pre ref={logRef} className="run-log bg-inset border border-line-muted rounded-md p-3 max-h-[480px] overflow-auto">
              {log.data.truncated && <div className="text-fg-muted">… earlier lines omitted</div>}
              {log.data.lines.map((l, i) => (
                <div key={i} className={cx(ERROR_LINE.test(l) ? 'text-danger' : 'text-fg-muted', l.startsWith('##[group]') && 'text-fg font-semibold')}>
                  {l.replace(/^##\[(group|endgroup|error|warning)\]/, (_m, g) => (g === 'error' ? '✖ ' : g === 'warning' ? '⚠ ' : ''))}
                </div>
              ))}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

function CiAnalysisCard({
  a,
  stale,
  running,
  onRerun,
  onDiscuss,
  onOpenFile,
}: {
  a: CiAnalysisEntry;
  stale: boolean;
  running: boolean;
  onRerun: () => void;
  onDiscuss: () => void;
  onOpenFile: (path: string, line: number | null) => void;
}) {
  const j = a.json;
  const [label, tone] = VERDICT[j.verdict] ?? VERDICT.unclear;
  return (
    <div className={cx('mx-4 mb-3 rounded-md border border-claude-line bg-canvas', stale && 'opacity-80')}>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-claude-line bg-claude-bg rounded-t-md text-sm flex-wrap">
        <SparkleFillIcon size={14} className="text-claude" />
        <span className={cx('chip', tone)}>{label}</span>
        <span className="font-medium min-w-0 flex-1">
          <InlineMd text={j.summary} />
        </span>
        <span className="text-xs text-fg-muted">
          {stale ? `for ${a.headSha.slice(0, 7)}, an older commit` : <Time iso={a.createdAt} />}
        </span>
      </div>
      <div className="px-3 py-2.5 flex flex-col gap-2 text-sm">
        <p>
          <InlineMd text={j.cause} />
        </p>
        {j.evidence.length > 0 && (
          <pre className="run-log bg-inset border border-line-muted rounded-md p-2 overflow-x-auto text-danger">{j.evidence.join('\n')}</pre>
        )}
        <div>
          <span className="text-xs font-semibold text-fg-muted">Fix: </span>
          <InlineMd text={j.fix} />
        </div>
        {j.locations.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <span className="text-fg-muted">Involved:</span>
            {j.locations.map((l) => (
              <button key={`${l.path}:${l.line}`} type="button" className="mono text-accent hover:underline" onClick={() => onOpenFile(l.path, l.line)}>
                {l.path}
                {l.line ? `:${l.line}` : ''}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2 justify-end">
          <button type="button" className="btn btn-invisible text-claude" onClick={onDiscuss}>
            <CommentDiscussionIcon size={14} /> Discuss
          </button>
          <button type="button" className="btn" disabled={running} onClick={onRerun}>
            {running ? <Spinner size={12} /> : <SyncIcon size={14} />} {stale ? 'Explain for the current commit' : 'Explain again'}
          </button>
        </div>
      </div>
    </div>
  );
}
