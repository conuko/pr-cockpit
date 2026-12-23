import {
  CheckIcon,
  CommentIcon,
  EyeIcon,
  FileDiffIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  RepoPushIcon,
  XIcon,
} from '@primer/octicons-react';
import { useMutation } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import type { ReviewThread, TimelineItem } from '../../../../shared/types';
import { ClaudePanel } from '../../components/ClaudePanel';
import { CommentBody, submitOnModEnter, ThreadView } from '../../components/Thread';
import { Avatar, cx, ErrorBanner, GitHubHtml, Spinner, Time } from '../../components/ui';
import { api } from '../../lib/api';
import { navigate, prUrl } from '../../lib/router';
import { usePr } from './context';

export function Conversation() {
  const { detail } = usePr();
  const it = detail.item;
  const threadsById = useMemo(() => new Map(detail.threads.map((t) => [t.id, t])), [detail.threads]);
  const myReviewAt = it.myLastReview?.submittedAt ?? null;
  // The marker goes before the first thing someone else did after my last review.
  const firstNew = myReviewAt ? detail.timeline.findIndex((t) => t.createdAt > myReviewAt && !('isMe' in t && t.isMe)) : -1;

  return (
    <div>
      <ClaudePanel />
      <ol className="relative flex flex-col">
        <span className="absolute left-[19px] top-0 bottom-0 w-0.5 bg-line-muted -z-0" aria-hidden />
        <li className="relative">
          <CommentBox author={it.author.login} avatar={it.author.avatarUrl} createdAt={it.createdAt} url={it.url} verb="opened this pull request" highlight="author">
            <GitHubHtml html={detail.bodyHTML} />
          </CommentBox>
        </li>
        {detail.timeline.map((t, i) => {
          const marker = i === firstNew;
          return (
            <li key={t.id} className="relative">
              {marker && <NewSinceMarker />}
              <Item t={t} threadsById={threadsById} />
            </li>
          );
        })}
      </ol>
      <NewComment />
    </div>
  );
}

function NewSinceMarker() {
  return (
    <div className="relative flex items-center gap-3 my-3 ml-[52px]" role="separator">
      <span className="h-px flex-1 bg-danger/60" />
      <span className="text-xs font-semibold text-danger">New since your last review</span>
      <span className="h-px flex-1 bg-danger/60" />
    </div>
  );
}

function CommentBox({
  author,
  avatar,
  createdAt,
  url,
  verb,
  children,
  highlight,
  badges,
}: {
  author: string;
  avatar?: string;
  createdAt: string;
  url?: string;
  verb: string;
  children: ReactNode;
  highlight?: 'author' | 'me' | 'bot';
  badges?: ReactNode;
}) {
  const border = highlight === 'me' ? 'border-accent-line/60' : highlight === 'bot' ? 'border-claude-line' : 'border-line';
  const head = highlight === 'me' ? 'bg-accent-bg border-accent-line/40' : highlight === 'bot' ? 'bg-claude-bg border-claude-line' : 'bg-subtle border-line';
  return (
    <div className="relative flex gap-3 py-3">
      <div className="relative z-10 shrink-0">
        <Avatar src={avatar} login={author} size={40} />
      </div>
      <div className={cx('min-w-0 flex-1 rounded-md border bg-canvas', border)}>
        <div className={cx('flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-4 py-2 min-h-10 text-sm border-b rounded-t-md', head)}>
          <span className="font-semibold">{author}</span>
          <span className="text-fg-muted">{verb}</span>
          {url ? (
            <a href={url} target="_blank" rel="noreferrer" className="text-fg-muted hover:text-accent">
              <Time iso={createdAt} />
            </a>
          ) : (
            <Time iso={createdAt} className="text-fg-muted" />
          )}
          <span className="ml-auto flex items-center gap-1.5">
            {badges}
            {highlight === 'author' && <span className="chip border border-line text-fg-muted">Author</span>}
          </span>
        </div>
        <div className="px-4 py-3">{children}</div>
      </div>
    </div>
  );
}

function Event({ icon, children, tone }: { icon: ReactNode; children: ReactNode; tone?: string }) {
  return (
    <div className="relative flex items-start gap-3 py-2 pl-[6px] text-sm">
      <span className={cx('relative z-10 w-7 h-7 rounded-full flex items-center justify-center border-2 border-canvas shrink-0', tone ?? 'bg-neutral text-fg-muted')}>
        {icon}
      </span>
      <div className="min-w-0 flex-1 pt-1 text-fg-muted">{children}</div>
    </div>
  );
}

const REVIEW_VERB: Record<string, string> = {
  APPROVED: 'approved these changes',
  CHANGES_REQUESTED: 'requested changes',
  COMMENTED: 'reviewed',
  DISMISSED: 'reviewed (dismissed)',
  PENDING: 'started a review',
};

function Item({ t, threadsById }: { t: TimelineItem; threadsById: Map<string, ReviewThread> }) {
  switch (t.type) {
    case 'comment':
      return (
        <CommentBox author={t.author?.login ?? 'ghost'} avatar={t.author?.avatarUrl} createdAt={t.createdAt} url={t.url} verb="commented" highlight={t.bot ? 'bot' : t.isMe ? 'me' : undefined} badges={t.bot && <span className="chip text-claude bg-claude-bg">scheduled review</span>}>
          <CommentBody comment={t} />
        </CommentBox>
      );
    case 'review': {
      const threads = t.threadIds.map((id) => threadsById.get(id)).filter((x): x is ReviewThread => !!x);
      const tone =
        t.state === 'APPROVED' ? 'bg-success-emphasis text-white' : t.state === 'CHANGES_REQUESTED' ? 'bg-danger-emphasis text-white' : 'bg-neutral text-fg-muted';
      const icon = t.state === 'APPROVED' ? <CheckIcon size={14} /> : t.state === 'CHANGES_REQUESTED' ? <FileDiffIcon size={14} /> : <EyeIcon size={14} />;
      return (
        <div>
          <Event icon={icon} tone={tone}>
            <Avatar src={t.author?.avatarUrl} login={t.author?.login ?? 'ghost'} size={18} />{' '}
            <span className="font-semibold text-fg">{t.author?.login ?? 'ghost'}</span> {REVIEW_VERB[t.state] ?? 'reviewed'}{' '}
            <a href={t.url} target="_blank" rel="noreferrer" className="text-fg-muted hover:text-accent">
              <Time iso={t.createdAt} />
            </a>
            {t.commitOid && <span className="mono ml-1.5">at {t.commitOid.slice(0, 7)}</span>}
            {t.bot && <span className="chip text-claude bg-claude-bg ml-1.5">scheduled review</span>}
            {t.isMe && !t.bot && <span className="chip text-accent bg-accent-bg ml-1.5">you</span>}
          </Event>
          {(t.bodyHTML.trim() || threads.length > 0) && (
            <div className="ml-[52px] mb-2 flex flex-col gap-2">
              {t.bodyHTML.trim() && (
                <div className={cx('rounded-md border px-4 py-3 bg-canvas', t.bot ? 'border-claude-line' : t.isMe ? 'border-accent-line/60' : 'border-line')}>
                  <CommentBody comment={t} />
                </div>
              )}
              {threads.map((th) => (
                <ThreadView key={th.id} thread={th} compact showPath />
              ))}
            </div>
          )}
        </div>
      );
    }
    case 'commits':
      return <CommitsEvent t={t} />;
    case 'force_push':
      return (
        <Event icon={<RepoPushIcon size={14} />}>
          <span className="font-semibold text-fg">{t.actor ?? 'someone'}</span> force-pushed the branch from <span className="mono">{t.before?.slice(0, 7) ?? '?'}</span> to{' '}
          <span className="mono">{t.after?.slice(0, 7) ?? '?'}</span> <Time iso={t.createdAt} />
        </Event>
      );
    case 'review_requested':
      return (
        <Event icon={<EyeIcon size={14} />}>
          <span className="font-semibold text-fg">{t.actor ?? 'someone'}</span> requested a review from <span className="font-semibold text-fg">{t.reviewer ?? 'someone'}</span>{' '}
          <Time iso={t.createdAt} />
        </Event>
      );
    case 'event': {
      const icons: Record<string, [ReactNode, string?]> = {
        merged: [<GitMergeIcon size={14} />, 'bg-done-emphasis text-white'],
        closed: [<GitPullRequestClosedIcon size={14} />, 'bg-danger-emphasis text-white'],
        reopened: [<GitPullRequestIcon size={14} />, 'bg-success-emphasis text-white'],
        draft: [<GitPullRequestDraftIcon size={14} />],
        eye: [<EyeIcon size={14} />],
        branch: [<GitBranchIcon size={14} />],
        x: [<XIcon size={14} />],
      };
      const [icon, tone] = icons[t.icon] ?? [<CommentIcon size={14} />];
      return (
        <Event icon={icon} tone={tone}>
          <span className="font-semibold text-fg">{t.actor ?? 'someone'}</span> {t.text} <Time iso={t.createdAt} />
        </Event>
      );
    }
  }
}

function CommitsEvent({ t }: { t: Extract<TimelineItem, { type: 'commits' }> }) {
  const { repo, number, detail } = usePr();
  const [all, setAll] = useState(false);
  const since = useMemo(() => new Set(detail.commits.filter((c) => c.sinceMyReview).map((c) => c.oid)), [detail.commits]);
  const shown = all ? t.commits : t.commits.slice(-6);
  const authors = [...new Set(t.commits.map((c) => c.author).filter(Boolean))];
  return (
    <Event icon={<GitCommitIcon size={14} />}>
      <div>
        <span className="font-semibold text-fg">{authors.join(', ') || 'someone'}</span> added {t.commits.length} commit{t.commits.length === 1 ? '' : 's'} <Time iso={t.createdAt} />
      </div>
      <ul className="mt-1.5 flex flex-col gap-0.5">
        {t.commits.length > shown.length && (
          <li>
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => setAll(true)}>
              Show {t.commits.length - shown.length} earlier commits
            </button>
          </li>
        )}
        {shown.map((c) => (
          <li key={c.oid} className="flex items-center gap-2 min-w-0">
            <span className={cx('w-1.5 h-1.5 rounded-full shrink-0', since.has(c.oid) ? 'bg-accent-emphasis' : 'bg-line')} />
            <a
              href={prUrl(repo, number, 'files') + `?commit=${c.oid}`}
              onClick={(e) => {
                e.preventDefault();
                navigate(prUrl(repo, number, 'files') + `?commit=${c.oid}`);
              }}
              className={cx('truncate min-w-0', c.isMerge ? 'text-fg-muted' : 'text-fg hover:text-accent')}
            >
              {c.messageHeadline}
            </a>
            <span className="mono text-fg-muted ml-auto shrink-0">{c.oid.slice(0, 7)}</span>
          </li>
        ))}
      </ul>
    </Event>
  );
}

function NewComment() {
  const { repo, number, invalidate, detail } = usePr();
  const [text, setText] = useState('');
  const send = useMutation({
    mutationFn: () => api.comment(repo, number, text),
    onSuccess: () => {
      setText('');
      invalidate(['pr', 'inbox']);
    },
  });
  return (
    <div className="flex gap-3 pt-4 mt-2 border-t border-line">
      <Avatar src={detail.viewer.avatarUrl} login={detail.viewer.login} size={40} />
      <div className="flex-1 min-w-0 flex flex-col gap-2">
        <label htmlFor="new-comment" className="text-sm font-semibold">
          Add a comment
        </label>
        <textarea
          id="new-comment"
          className="textarea"
          placeholder="Comment on the whole pull request (posts to GitHub right away). For a review, use Review changes."
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => submitOnModEnter(e, () => text.trim() && send.mutate())}
        />
        <ErrorBanner error={send.error} />
        <div className="flex justify-end">
          <button type="button" className="btn btn-md btn-primary" disabled={!text.trim() || send.isPending} onClick={() => send.mutate()}>
            {send.isPending && <Spinner size={12} />} Comment
          </button>
        </div>
      </div>
    </div>
  );
}
