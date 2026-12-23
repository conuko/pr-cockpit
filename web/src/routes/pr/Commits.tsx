import { GitCommitIcon } from '@primer/octicons-react';
import { useMemo } from 'react';
import { Avatar, CiIcon, cx, Time } from '../../components/ui';
import { Link, prUrl } from '../../lib/router';
import { usePr } from './context';

const day = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });

export function Commits() {
  const { repo, number, detail } = usePr();
  const groups = useMemo(() => {
    const g = new Map<string, typeof detail.commits>();
    for (const c of detail.commits) {
      const k = day.format(new Date(c.committedDate));
      if (!g.has(k)) g.set(k, []);
      g.get(k)!.push(c);
    }
    return [...g.entries()];
  }, [detail.commits]);
  const since = detail.commits.filter((c) => c.sinceMyReview).length;

  return (
    <div className="flex flex-col gap-5">
      {detail.myLastReviewedSha && (
        <p className="text-sm text-fg-muted">
          {since > 0 ? (
            <>
              <span className="text-accent font-semibold">{since}</span> commit{since === 1 ? '' : 's'} since your review at{' '}
              <span className="mono">{detail.myLastReviewedSha.slice(0, 7)}</span>.{' '}
              <Link to={`${prUrl(repo, number, 'files')}?range=since_review`}>Show changes since your review</Link>
            </>
          ) : (
            <>No new commits since your review.</>
          )}
        </p>
      )}
      {groups.map(([date, commits]) => (
        <section key={date}>
          <h2 className="flex items-center gap-2 text-sm text-fg-muted mb-2">
            <GitCommitIcon size={16} /> Commits on {date}
          </h2>
          <ul className="box">
            {commits.map((c) => (
              <li key={c.oid} className={cx('relative flex items-center gap-3 px-4 py-2.5 border-t border-line-muted first:border-t-0', c.sinceMyReview && 'bg-accent-bg/40')}>
                {c.sinceMyReview && <span className="absolute left-0 top-0 bottom-0 w-0.5 bg-accent-emphasis" aria-hidden />}
                <div className="min-w-0 flex-1">
                  <Link to={`${prUrl(repo, number, 'files')}?commit=${c.oid}`} className={cx('font-semibold text-sm', c.isMerge ? 'text-fg-muted' : 'text-fg hover:text-accent')}>
                    {c.messageHeadline}
                  </Link>
                  {c.messageBody && (
                    <details className="mt-1">
                      <summary className="text-xs text-fg-muted cursor-pointer">More</summary>
                      <pre className="mono whitespace-pre-wrap text-fg-muted mt-1">{c.messageBody}</pre>
                    </details>
                  )}
                  <div className="flex items-center gap-1.5 mt-0.5 text-xs text-fg-muted">
                    {c.author.avatarUrl && <Avatar src={c.author.avatarUrl} login={c.author.login ?? c.author.name ?? ''} size={16} />}
                    <span className="font-medium text-fg">{c.author.login ?? c.author.name}</span> committed <Time iso={c.committedDate} />
                    {c.isMerge && <span className="chip text-fg-muted bg-neutral">merge</span>}
                    {c.sinceMyReview && <span className="chip text-accent bg-accent-bg">new since your review</span>}
                  </div>
                </div>
                <CiIcon state={c.ci} />
                <a href={`https://github.com/${repo}/commit/${c.oid}`} target="_blank" rel="noreferrer" className="mono text-fg-muted hover:text-accent">
                  {c.oid.slice(0, 7)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
