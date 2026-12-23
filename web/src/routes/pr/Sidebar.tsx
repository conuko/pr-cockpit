import { AlertIcon, CheckCircleFillIcon, DependabotIcon, GitMergeIcon, IssueOpenedIcon, XCircleFillIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { Avatar, CiIcon, cx, LabelChip } from '../../components/ui';
import { usePr } from './context';

const stateText: Record<string, [string, string]> = {
  APPROVED: ['approved', 'text-success'],
  CHANGES_REQUESTED: ['requested changes', 'text-danger'],
  COMMENTED: ['commented', 'text-fg-muted'],
  REQUESTED: ['pending', 'text-attention'],
  DISMISSED: ['dismissed', 'text-fg-muted'],
};

export function Sidebar() {
  const { detail } = usePr();
  const it = detail.item;
  const t = it.myThreads;

  return (
    <aside className="flex flex-col text-sm lg:sticky lg:top-[calc(var(--header-h)+16px)] lg:max-h-[calc(100vh-var(--header-h)-32px)] lg:overflow-y-auto pr-1">
      <Block title="Reviewers">
        {it.reviewers.length === 0 && <span className="text-fg-muted">No reviewers</span>}
        <ul className="flex flex-col gap-2">
          {it.reviewers.map((r) => {
            const [label, cls] = stateText[r.state] ?? [r.state.toLowerCase(), 'text-fg-muted'];
            return (
              <li key={r.login} className="flex items-center gap-2 min-w-0">
                <Avatar src={r.avatarUrl} login={r.login} size={20} square={r.isTeam} />
                <span className={cx('truncate', r.isMe && 'font-semibold')}>{r.login}</span>
                {r.bot && <span className="chip text-claude bg-claude-bg" title="An automated review posted from your account">bot</span>}
                <span className={cx('ml-auto text-xs shrink-0', cls)}>{label}</span>
              </li>
            );
          })}
        </ul>
      </Block>

      {it.myLastReview && (
        <Block title="Your review">
          <div className="flex flex-col gap-1.5 text-fg-muted">
            <span>
              Last: <span className={cx('font-medium', stateText[it.myLastReview.state]?.[1])}>{stateText[it.myLastReview.state]?.[0] ?? it.myLastReview.state}</span> at{' '}
              <span className="mono">{it.myLastReview.commitOid?.slice(0, 7) ?? '—'}</span>
            </span>
            {(it.newCommitsSinceMyReview > 0 || it.mergeCommitsSinceMyReview > 0) && (
              <span>
                {it.newCommitsSinceMyReview} new commit{it.newCommitsSinceMyReview === 1 ? '' : 's'}
                {it.mergeCommitsSinceMyReview > 0 && `, ${it.mergeCommitsSinceMyReview} merge${it.mergeCommitsSinceMyReview === 1 ? '' : 's'}`} since
              </span>
            )}
            {it.forcePushedSinceMyReview && <span className="text-attention">Force-pushed since your review</span>}
            {t.total > 0 && (
              <div className="mt-1">
                <ThreadBar stats={t} />
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 mt-2 text-xs">
                  <span>
                    <span className="text-success">●</span> {t.resolved} resolved
                  </span>
                  <span>
                    <span className="text-accent">●</span> {t.replied} replied
                  </span>
                  <span>
                    <span className="text-done">●</span> {t.outdated} outdated
                  </span>
                  <span>
                    <span className="text-fg-muted">●</span> {t.untouched} untouched
                  </span>
                </div>
              </div>
            )}
          </div>
        </Block>
      )}

      {it.bot && (
        <Block title="Bot first pass">
          <div className="text-fg-muted flex flex-col gap-1">
            <span className="inline-flex items-center gap-1.5">
              <DependabotIcon size={14} className="text-claude" /> Automated review, round {it.bot.rounds}
            </span>
            <span>
              Reviewed at <span className="mono">{it.bot.lastReviewedSha.slice(0, 7)}</span>
              {it.bot.lastReviewedSha !== it.headSha && <span className="text-attention"> (head moved since)</span>}
            </span>
            {detail.botFindings.length > 0 && (
              <span>
                {detail.botFindings.filter((f) => f.posted).length} posted of {detail.botFindings.length} findings (
                {['P0', 'P1', 'P2', 'P3']
                  .map((s) => [s, detail.botFindings.filter((f) => f.severity === s).length] as const)
                  .filter(([, n]) => n)
                  .map(([s, n]) => `${n} ${s}`)
                  .join(', ')}
                )
              </span>
            )}
          </div>
        </Block>
      )}

      <Block title="Merge status">
        <MergeStatus />
      </Block>

      {it.labels.length > 0 && (
        <Block title="Labels">
          <div className="flex flex-wrap gap-1">
            {it.labels.map((l) => (
              <LabelChip key={l.name} name={l.name} color={l.color} />
            ))}
          </div>
        </Block>
      )}

      {detail.closingIssues.length > 0 && (
        <Block title="Closes">
          <ul className="flex flex-col gap-1.5">
            {detail.closingIssues.map((i) => (
              <li key={i.number} className="flex items-start gap-1.5">
                <IssueOpenedIcon size={14} className={cx('mt-0.5 shrink-0', i.state === 'OPEN' ? 'text-success' : 'text-done')} />
                <a href={i.url} target="_blank" rel="noreferrer" className="text-fg hover:text-accent">
                  {i.title} <span className="text-fg-muted">#{i.number}</span>
                </a>
              </li>
            ))}
          </ul>
        </Block>
      )}
    </aside>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="py-4 border-b border-line-muted first:pt-0 last:border-b-0">
      <h2 className="text-xs font-semibold text-fg-muted mb-2">{title}</h2>
      {children}
    </section>
  );
}

function ThreadBar({ stats }: { stats: { total: number; resolved: number; replied: number; outdated: number; untouched: number } }) {
  const seg = (n: number, cls: string) => n > 0 && <span className={cls} style={{ flexGrow: n }} />;
  return (
    <div className="flex h-2 rounded-full overflow-hidden gap-px bg-neutral" role="img" aria-label={`${stats.resolved} of ${stats.total} of your threads resolved`}>
      {seg(stats.resolved, 'bg-success-emphasis')}
      {seg(stats.replied, 'bg-accent-emphasis')}
      {seg(stats.outdated, 'bg-done-emphasis')}
      {seg(stats.untouched, 'bg-neutral')}
    </div>
  );
}

function MergeStatus() {
  const { detail } = usePr();
  const it = detail.item;
  if (it.state === 'MERGED') return <span className="text-done inline-flex items-center gap-1.5"><GitMergeIcon size={14} /> Merged</span>;
  if (it.state === 'CLOSED') return <span className="text-closed">Closed without merging</span>;

  const rows: [ReactNode, string, string][] = [];
  const decision = it.reviewDecision;
  rows.push(
    decision === 'APPROVED'
      ? [<CheckCircleFillIcon size={14} />, 'Approved', 'text-success']
      : decision === 'CHANGES_REQUESTED'
        ? [<XCircleFillIcon size={14} />, 'Changes requested', 'text-danger']
        : [<AlertIcon size={14} />, 'Review required', 'text-attention'],
  );
  const failing = it.ciCounts.failure;
  rows.push([
    <CiIcon state={it.ci} size={14} />,
    it.ci === 'success'
      ? 'All checks passed'
      : it.ci === 'failure'
        ? `${failing} check${failing === 1 ? '' : 's'} failing`
        : it.ci === 'pending'
          ? `${it.ciCounts.pending} check${it.ciCounts.pending === 1 ? '' : 's'} running`
          : 'No checks',
    it.ci === 'failure' ? 'text-danger' : it.ci === 'pending' ? 'text-attention' : 'text-fg-muted',
  ]);
  const conflicts = it.mergeable === 'CONFLICTING' || it.mergeStateStatus === 'DIRTY';
  rows.push(
    conflicts
      ? [<XCircleFillIcon size={14} />, 'Has conflicts', 'text-danger']
      : it.mergeStateStatus === 'BEHIND'
        ? [<AlertIcon size={14} />, 'Branch is behind the base', 'text-attention']
        : it.mergeStateStatus === 'BLOCKED'
          ? [<AlertIcon size={14} />, 'Blocked by branch protection', 'text-attention']
          : [<CheckCircleFillIcon size={14} />, 'No conflicts', 'text-success'],
  );
  const ready = it.section === 'ready_to_merge';
  return (
    <div className="flex flex-col gap-1.5">
      {rows.map(([icon, label, cls], i) => (
        <span key={i} className={cx('inline-flex items-center gap-1.5', cls)}>
          {icon} {label}
        </span>
      ))}
      {it.isDraft && <span className="text-fg-muted">Draft: not ready for review</span>}
      <a
        href={`${it.url}#partial-pull-merging`}
        target="_blank"
        rel="noreferrer"
        className={cx('btn mt-2 justify-center', ready && 'btn-primary')}
        title="Merging happens on GitHub"
      >
        <GitMergeIcon size={14} /> {ready ? 'Merge on GitHub' : 'Open merge box on GitHub'}
      </a>
    </div>
  );
}
