import { CheckIcon, CommentIcon, FileDiffIcon, LinkExternalIcon, SparkleFillIcon, TrashIcon, XIcon } from '@primer/octicons-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Draft } from '../../../shared/types';
import { api, ApiError } from '../lib/api';
import { draftNotice } from '../lib/placement';
import { usePr } from '../routes/pr/context';
import { usePlacement } from './PlacementNote';
import { cx, ErrorBanner, Spinner } from './ui';

type Event = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';

const OPTIONS: { id: Event; label: string; hint: string; icon: typeof CommentIcon }[] = [
  { id: 'COMMENT', label: 'Comment', hint: 'Submit general feedback without explicit approval.', icon: CommentIcon },
  { id: 'APPROVE', label: 'Approve', hint: 'Submit feedback and approve merging these changes.', icon: CheckIcon },
  { id: 'REQUEST_CHANGES', label: 'Request changes', hint: 'Submit feedback that must be addressed before merging.', icon: FileDiffIcon },
];

/** "Review changes" button with its popover: pending comments, review body, verdict, submit. */
export function ReviewComposer() {
  const { repo, number, detail, drafts, invalidate } = usePr();
  const stored = useQuery({ queryKey: ['drafts', repo, number], queryFn: () => api.drafts(repo, number) });
  const [body, setBody] = useState('');
  const [event, setEvent] = useState<Event>('COMMENT');
  const [done, setDone] = useState<{ url: string; comments: number; movedToBody: number } | null>(null);
  const loaded = useRef(false);
  const popRef = useRef<HTMLDivElement>(null);
  const isAuthor = detail.item.viewerIsAuthor;

  useEffect(() => {
    if (!loaded.current && stored.data) {
      setBody(stored.data.body ?? '');
      loaded.current = true;
    }
  }, [stored.data]);

  // Keep the review body on the server so it survives reloads.
  useEffect(() => {
    if (!loaded.current) return;
    const t = setTimeout(() => api.setReviewBody(repo, number, body).catch(() => {}), 600);
    return () => clearTimeout(t);
  }, [body, repo, number]);

  const submit = useMutation({
    mutationFn: () => api.submit(repo, number, event, body, detail.item.headSha),
    onSuccess: (res) => {
      setDone(res);
      setBody('');
      setEvent('COMMENT');
      invalidate();
    },
    // 409: the PR moved on (new commits) or a GitHub pending review is in the way; reload what we show.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) invalidate(['pr', 'drafts']);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDraft(repo, number, id),
    onSuccess: () => invalidate(['drafts', 'claude']),
  });

  const lineDrafts = drafts.filter((d) => d.path);
  const bodyDrafts = drafts.filter((d) => !d.path);
  const canSubmit = !submit.isPending && (event !== 'COMMENT' || body.trim() || drafts.length > 0) && !(isAuthor && event !== 'COMMENT');
  const anchorStyle = { anchorName: '--review-composer' } as CSSProperties;
  const panelStyle = { positionAnchor: '--review-composer', width: 'min(520px, 94vw)' } as CSSProperties;

  return (
    <>
      <button
        type="button"
        popoverTarget="review-composer"
        className="btn btn-primary"
        style={anchorStyle}
        onClick={() => {
          setDone(null);
          submit.reset();
        }}
      >
        Review changes
        {drafts.length > 0 && <span className="counter !bg-white/20 !text-white">{drafts.length}</span>}
      </button>
      <div id="review-composer" ref={popRef} popover="auto" className="popover-panel anchored" style={panelStyle} aria-label="Finish your review">
        <div className="flex items-center gap-2 px-4 h-11 border-b border-line">
          <h2 className="text-sm font-semibold">Finish your review</h2>
          <span className="text-xs text-fg-muted mono">at {detail.item.headSha.slice(0, 7)}</span>
          <button type="button" popoverTarget="review-composer" popoverTargetAction="hide" className="btn btn-invisible btn-icon ml-auto" aria-label="Close">
            <XIcon size={16} />
          </button>
        </div>

        {done ? (
          <div className="p-4 flex flex-col gap-2 text-sm">
            <p className="text-success font-semibold flex items-center gap-1.5">
              <CheckIcon size={16} /> Review submitted
            </p>
            <p className="text-fg-muted">
              {done.comments} inline comment{done.comments === 1 ? '' : 's'} posted.
              {done.movedToBody > 0 && ` ${done.movedToBody} comment${done.movedToBody === 1 ? ' was' : 's were'} on lines outside the diff and went into the review body.`}
            </p>
            <a href={done.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1">
              View on GitHub <LinkExternalIcon size={12} />
            </a>
          </div>
        ) : (
          <div className="p-4 flex flex-col gap-3 max-h-[70vh] overflow-y-auto overscroll-contain">
            {drafts.length > 0 ? (
              <div>
                <div className="text-xs font-semibold text-fg-muted mb-1.5">
                  {drafts.length} pending comment{drafts.length === 1 ? '' : 's'}
                </div>
                <ul className="box text-xs max-h-48 overflow-y-auto">
                  {[...lineDrafts, ...bodyDrafts].map((d) => (
                    <li key={d.id} className="flex items-center gap-2 px-2.5 h-8 border-t border-line-muted first:border-t-0">
                      {d.source === 'claude' ? <SparkleFillIcon size={12} className="text-claude shrink-0" /> : <CommentIcon size={12} className="text-fg-muted shrink-0" />}
                      <span className="mono text-fg-muted shrink-0 max-w-[45%] flex" title={d.path ?? undefined}>
                        <span className="truncate">{d.path ? d.path.split('/').pop() : 'body'}</span>
                        {d.path && d.line && <span className="shrink-0">{`:${d.startLine && d.startLine < d.line ? `${d.startLine}-` : ''}${d.line}`}</span>}
                      </span>
                      <span className="truncate min-w-0 flex-1">{d.body.split('\n')[0]}</span>
                      <DraftNotice draft={d} />
                      <button type="button" className="btn btn-invisible btn-icon !w-6 !h-6 hover:!text-danger shrink-0" onClick={() => remove.mutate(d.id)} aria-label="Delete pending comment">
                        <TrashIcon size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs text-fg-muted">No pending line comments. Add some from the Files tab, or accept Claude findings.</p>
            )}
            <ErrorBanner error={stored.error} />
            {stored.data?.pending.error && <p className="text-xs text-attention">{stored.data.pending.error}</p>}
            {stored.data?.pending.enabled && !stored.data.pending.error && drafts.some((d) => d.ghCommentId) && (
              <p className="text-xs text-fg-muted">Also saved as your pending review on github.com (only you see it there until you submit).</p>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-fg-muted">Review summary</span>
              <textarea className="textarea" placeholder="Leave a comment" value={body} onChange={(e) => setBody(e.target.value)} />
            </label>

            <fieldset className="flex flex-col gap-1">
              <legend className="sr-only">Review type</legend>
              {OPTIONS.map((o) => {
                const disabled = isAuthor && o.id !== 'COMMENT';
                return (
                  <label key={o.id} className={cx('flex items-start gap-2.5 px-2 py-1.5 rounded-md', disabled ? 'opacity-50' : 'cursor-pointer hover:bg-subtle')}>
                    <input type="radio" name="review-event" className="mt-1" checked={event === o.id} disabled={disabled} onChange={() => setEvent(o.id)} />
                    <span>
                      <span className={cx('text-sm font-semibold', o.id === 'APPROVE' && 'text-success', o.id === 'REQUEST_CHANGES' && 'text-danger')}>{o.label}</span>
                      <span className="block text-xs text-fg-muted">{disabled ? 'You cannot do this on your own pull request.' : o.hint}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            <ErrorBanner error={submit.error ?? remove.error} />
            <div className="flex items-center gap-2 justify-end pt-1">
              <span className="text-xs text-fg-muted mr-auto">Posts to GitHub as you.</span>
              <button type="button" className="btn btn-md btn-primary" disabled={!canSubmit} onClick={() => submit.mutate()}>
                {submit.isPending && <Spinner size={12} />} Submit review
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/** Marks a pending comment that won't be inline, or that GitHub doesn't have yet. */
function DraftNotice({ draft }: { draft: Draft }) {
  const notice = draftNotice(draft, usePlacement(draft));
  if (!notice) return null;
  return (
    <span className="text-attention shrink-0" title={notice.title}>
      {notice.label}
    </span>
  );
}
