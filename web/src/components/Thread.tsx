import {
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PencilIcon,
  SparkleFillIcon,
  TrashIcon,
} from '@primer/octicons-react';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Draft, ReviewThread, RereviewBrief, ThreadComment } from '../../../shared/types';
import { linesLabel } from '../../../shared/diff';
import { hasSuggestion, withSuggestion } from '../../../shared/suggestion';
import { MOD } from '../lib/platform';
import { api, ApiError } from '../lib/api';
import { draftNotice } from '../lib/placement';
import { usePr } from '../routes/pr/context';
import { PlacementNote, usePlacement } from './PlacementNote';
import { Avatar, cx, ErrorBanner, GitHubHtml, InlineMd, Md, Spinner, Time } from './ui';

const briefTone: Record<string, [string, string]> = {
  addressed: ['Addressed', 'text-success bg-success-bg'],
  partial: ['Partly addressed', 'text-attention bg-attention-bg'],
  not_addressed: ['Not addressed', 'text-danger bg-danger-bg'],
  unclear: ['Unclear', 'text-fg-muted bg-neutral'],
};

export function briefFor(brief: RereviewBrief | null, threadId: string) {
  return brief?.comments.find((c) => c.threadId === threadId) ?? null;
}

/** ⌘/Ctrl+Enter submits a comment box, IME-safe. */
export function submitOnModEnter(e: KeyboardEvent<HTMLTextAreaElement>, submit: () => void) {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  submit();
}

export function ThreadView({ thread, compact, showPath }: { thread: ReviewThread; compact?: boolean; showPath?: boolean }) {
  const { repo, number, invalidate, rereview, ask } = usePr();
  const [open, setOpen] = useState(!thread.isResolved);
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState('');
  const brief = briefFor(rereview, thread.id);

  const resolve = useMutation({
    mutationFn: (resolved: boolean) => api.resolve(repo, number, thread.id, resolved),
    onSuccess: () => invalidate(['pr', 'inbox']),
  });
  const send = useMutation({
    mutationFn: () => api.reply(repo, number, thread.id, reply),
    onSuccess: () => {
      setReply('');
      setReplying(false);
      invalidate(['pr', 'inbox']);
    },
  });

  // `x` (see PullRequest) asks the thread under the cursor to toggle resolved.
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef(() => {});
  toggle.current = () => {
    if (!resolve.isPending) resolve.mutate(!thread.isResolved);
  };
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const on = () => toggle.current();
    el.addEventListener('cockpit:resolve', on);
    return () => el.removeEventListener('cockpit:resolve', on);
  }, []);

  const first = thread.comments[0];
  const location = `${thread.path}${thread.line ? `:${thread.startLine && thread.startLine !== thread.line ? `${thread.startLine}-` : ''}${thread.line}` : ''}`;

  return (
    <div
      ref={root}
      data-nav="thread"
      aria-label={`Thread on ${location}${thread.isResolved ? ', resolved' : ''}`}
      className={cx('rounded-md border bg-canvas overflow-hidden', thread.isResolved ? 'border-line-muted' : 'border-line')}
    >
      <div className="flex items-center gap-2 px-3 h-9 bg-subtle border-b border-line-muted text-xs">
        <button type="button" className="btn-invisible btn-icon !w-6 !h-6 rounded" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Collapse thread' : 'Expand thread'}>
          {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
        </button>
        {showPath && <span className="mono truncate text-fg">{location}</span>}
        {!showPath && first && (
          <span className="truncate text-fg-muted">
            {first.author?.login ?? 'ghost'}: {first.body.replace(/<!--[\s\S]*?-->/g, '').slice(0, 80)}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 shrink-0">
          {first?.bot && <span className="chip text-claude bg-claude-bg">bot</span>}
          {thread.isOutdated && <span className="chip text-done bg-done-bg">Outdated</span>}
          {thread.isResolved && <span className="chip text-success bg-success-bg">Resolved</span>}
          {brief && (
            <span className={cx('chip', briefTone[brief.status][1])} title={brief.note}>
              <SparkleFillIcon size={10} /> {briefTone[brief.status][0]}
            </span>
          )}
          <span className="text-fg-muted">{thread.comments.length}</span>
        </span>
      </div>
      {open && (
        <>
          {compact && first?.diffHunk && <HunkPreview hunk={first.diffHunk} />}
          <ul>
            {thread.comments.map((c) => (
              <li key={c.id} className="px-3 py-2.5 border-b border-line-muted last:border-b-0">
                <div className="flex items-center gap-2 text-xs mb-1">
                  <Avatar src={c.author?.avatarUrl} login={c.author?.login ?? 'ghost'} size={20} />
                  <span className="font-semibold text-sm">{c.author?.login ?? 'ghost'}</span>
                  {c.bot && <span className="chip text-claude bg-claude-bg">scheduled review</span>}
                  <a href={c.url} target="_blank" rel="noreferrer" className="text-fg-muted hover:text-accent">
                    <Time iso={c.createdAt} />
                  </a>
                </div>
                <CommentBody comment={c} className="pl-7" />
              </li>
            ))}
          </ul>
          {brief && (
            <div className="flex items-start gap-2 px-3 py-2 text-xs border-t border-claude-line bg-claude-bg">
              <SparkleFillIcon size={12} className="text-claude mt-0.5 shrink-0" />
              <span>
                <span className="font-semibold text-claude">{briefTone[brief.status][0]}.</span> <InlineMd text={brief.note} />
              </span>
            </div>
          )}
          <div className="px-3 py-2 border-t border-line-muted bg-subtle flex flex-col gap-2">
            {replying ? (
              <>
                <label className="sr-only" htmlFor={`reply-${thread.id}`}>
                  Reply
                </label>
                <textarea
                  id={`reply-${thread.id}`}
                  className="textarea"
                  autoFocus
                  placeholder="Reply… (posts to GitHub right away)"
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  onKeyDown={(e) => submitOnModEnter(e, () => reply.trim() && send.mutate())}
                />
                <ErrorBanner error={send.error} />
                <div className="flex items-center gap-2 justify-end">
                  <button type="button" className="btn" onClick={() => setReplying(false)}>
                    Cancel
                  </button>
                  <button type="button" className="btn btn-primary" disabled={!reply.trim() || send.isPending} onClick={() => send.mutate()}>
                    {send.isPending && <Spinner size={12} />} Reply <kbd className="!bg-transparent !text-white/80 !border-white/30">{MOD}↵</kbd>
                  </button>
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2">
                {thread.viewerCanReply && (
                  <button type="button" className="input flex-1 text-left text-fg-muted cursor-text" onClick={() => setReplying(true)}>
                    Reply…
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-invisible text-claude"
                  title="Ask Claude about this thread"
                  aria-label="Ask Claude about this thread"
                  onClick={() =>
                    ask(
                      `Look at this review thread on ${location}. Has the latest code addressed it? If a reply is useful, draft one.`,
                      `Thread ${thread.id} on ${location}${thread.isOutdated ? ' (outdated)' : ''}\n\n${first?.diffHunk ?? ''}\n\n${thread.comments
                        .map((c) => `${c.author?.login ?? 'ghost'}: ${c.body}`)
                        .join('\n\n---\n\n')}`,
                    )
                  }
                >
                  <SparkleFillIcon size={14} />
                </button>
                {(thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) && (
                  <button type="button" className="btn" disabled={resolve.isPending} onClick={() => resolve.mutate(!thread.isResolved)}>
                    {resolve.isPending ? <Spinner size={12} /> : <CheckCircleIcon size={14} />}
                    {thread.isResolved ? 'Unresolve' : 'Resolve'}
                  </button>
                )}
              </div>
            )}
            <ErrorBanner error={resolve.error} />
          </div>
        </>
      )}
    </div>
  );
}

/** A submitted comment as GitHub renders it. Your own have a button that opens the text for editing. */
export function CommentBody({ comment, className }: { comment: Pick<ThreadComment, 'id' | 'body' | 'bodyHTML' | 'canEdit'>; className?: string }) {
  const { repo, number, invalidate } = usePr();
  // What GitHub returned for the last edit, shown until the PR has reloaded with it.
  const [saved, setSaved] = useState<{ from: string; body: string; bodyHTML: string } | null>(null);
  useEffect(() => setSaved(null), [comment.body]);
  const current = saved && saved.from === comment.body ? saved : comment;
  // The text the edit started from. The PR can reload while you type, so it is kept apart from it.
  const [from, setFrom] = useState<string | null>(null);
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: () => api.editComment(repo, number, comment.id, text, from!),
    onSuccess: (res) => {
      setSaved({ from: comment.body, ...res });
      close();
      invalidate(['pr']);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) invalidate(['pr']);
    },
  });
  const pencil = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const close = () => {
    returnFocus.current = true;
    setFrom(null);
  };
  useEffect(() => {
    if (from !== null || !returnFocus.current) return;
    returnFocus.current = false;
    pencil.current?.focus();
  }, [from]);

  if (from === null) {
    return (
      <div className={cx('flex items-start gap-2', className)}>
        <GitHubHtml html={current.bodyHTML} className="flex-1 min-w-0" />
        {comment.canEdit && (
          <button
            ref={pencil}
            type="button"
            className="btn btn-invisible btn-icon !w-6 !h-6 shrink-0"
            onClick={() => {
              save.reset();
              setText(current.body);
              setFrom(current.body);
            }}
            aria-label="Edit your comment"
            title="Edit your comment"
          >
            <PencilIcon size={12} />
          </button>
        )}
      </div>
    );
  }
  const canSave = !!text.trim() && text !== from && !save.isPending;
  return (
    <div className={cx('flex flex-col gap-2', className)}>
      <textarea
        className="textarea"
        value={text}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => submitOnModEnter(e, () => canSave && save.mutate())}
        aria-label="Edit your comment"
      />
      <ErrorBanner error={save.error} />
      <div className="flex items-center gap-2 justify-end">
        <span className="text-xs text-fg-muted mr-auto">Updates it on GitHub right away.</span>
        <button type="button" className="btn" disabled={save.isPending} onClick={close}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={!canSave} onClick={() => save.mutate()}>
          {save.isPending && <Spinner size={12} />} Update comment
        </button>
      </div>
    </div>
  );
}

/** The last lines of a thread's diff hunk, for threads shown outside the diff. */
export function HunkPreview({ hunk, lines = 5 }: { hunk: string; lines?: number }) {
  const all = hunk.split('\n');
  const tail = all.slice(Math.max(1, all.length - lines));
  return (
    <table className="diff-table border-b border-line-muted">
      <tbody>
        {tail.map((l, i) => {
          const t = l[0] === '+' ? 'row-add' : l[0] === '-' ? 'row-del' : '';
          return (
            <tr key={i} className={t}>
              <td className="diff-code">{l.slice(1) || ' '}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** A pending comment (not yet on GitHub). */
export function DraftCard({ draft, showPath }: { draft: Draft; showPath?: boolean }) {
  const { repo, number, invalidate } = usePr();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(draft.body);
  const save = useMutation({
    mutationFn: () => api.updateDraft(repo, number, draft.id, text),
    onSuccess: () => {
      setEditing(false);
      invalidate(['drafts']);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteDraft(repo, number, draft.id),
    onSuccess: () => invalidate(['drafts', 'claude']),
  });
  const claude = draft.source === 'claude';
  const notice = draftNotice(draft, usePlacement(draft));
  return (
    <div data-nav="thread" className={cx('rounded-md border bg-canvas overflow-hidden', claude ? 'border-claude-line' : 'border-attention/50')}>
      <div className={cx('flex items-center gap-2 px-3 h-8 text-xs border-b', claude ? 'bg-claude-bg border-claude-line' : 'bg-attention-bg border-attention/30')}>
        <span className={cx('chip', claude ? 'text-claude bg-claude-bg' : 'text-attention bg-attention-bg')}>
          {claude && <SparkleFillIcon size={10} />}
          Pending{claude ? ' · from Claude' : ''}
        </span>
        {draft.ghCommentId && (
          <span className="chip text-fg-muted bg-neutral" title="Also in your pending review on github.com">
            on GitHub
          </span>
        )}
        {notice && (
          <span className="chip text-attention bg-attention-bg" title={notice.title}>
            {notice.label}
          </span>
        )}
        {showPath && (
          <span className="mono truncate">
            {draft.path ? `${draft.path}${draft.line ? `:${draft.startLine && draft.startLine !== draft.line ? `${draft.startLine}-` : ''}${draft.line}` : ''}` : 'Review body'}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          <button type="button" className="btn btn-invisible btn-icon !w-6 !h-6" onClick={() => (setText(draft.body), setEditing(true))} aria-label="Edit pending comment">
            <PencilIcon size={12} />
          </button>
          <button type="button" className="btn btn-invisible btn-icon !w-6 !h-6 hover:!text-danger" onClick={() => remove.mutate()} aria-label="Delete pending comment">
            {remove.isPending ? <Spinner size={12} /> : <TrashIcon size={12} />}
          </button>
        </span>
      </div>
      {editing ? (
        <div className="p-2 flex flex-col gap-2">
          <textarea className="textarea" value={text} autoFocus onChange={(e) => setText(e.target.value)} onKeyDown={(e) => submitOnModEnter(e, () => save.mutate())} aria-label="Edit pending comment" />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => (setEditing(false), setText(draft.body))}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={!text.trim() || save.isPending} onClick={() => save.mutate()}>
              Save
            </button>
          </div>
        </div>
      ) : (
        <Md text={draft.body} className="px-3 py-2" />
      )}
      <ErrorBanner error={save.error ?? remove.error} />
    </div>
  );
}

/** Text of comment boxes that were closed without adding it, by line. It is back when the box opens there again. */
const unsent = new Map<string, string>();

/** Inline editor for a new comment on a diff line or range. */
export function CommentForm({
  path,
  line,
  startLine,
  side,
  code,
  onDone,
}: {
  path: string;
  line: number;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  code: string[];
  onDone: () => void;
}) {
  const { repo, number, invalidate, ask } = usePr();
  const key = [repo, number, path, side, startLine, line].join(' ');
  const [text, setText] = useState(() => unsent.get(key) ?? '');
  useEffect(() => {
    if (text.trim()) unsent.set(key, text);
    else unsent.delete(key);
  }, [key, text]);
  const discard = () => {
    unsent.delete(key);
    onDone();
  };
  const add = useMutation({
    mutationFn: () => api.addDraft(repo, number, { path, line, startLine, side, body: text }),
    onSuccess: () => {
      unsent.delete(key);
      invalidate(['drafts']);
      onDone();
    },
  });
  const suggest = () => {
    setText((t) => withSuggestion(t, code.join('\n')));
  };
  const range = linesLabel(line, startLine);
  return (
    <div className="rounded-md border border-line bg-canvas p-2 flex flex-col gap-2 max-w-[900px]">
      <div className="flex items-center gap-2 text-xs text-fg-muted">
        Comment on {range} {side === 'LEFT' && '(old version)'}
        <span className="ml-auto flex gap-1">
          {side === 'RIGHT' && (
            <button type="button" className="btn btn-invisible !h-6 !text-xs" onClick={suggest} title="Insert a suggested change">
              ± Suggestion
            </button>
          )}
          <button
            type="button"
            className="btn btn-invisible !h-6 !text-xs text-claude"
            onClick={() => ask(`Explain ${path} ${range} and point out anything risky.`, `${path} ${range}\n\n${code.join('\n')}`, true)}
          >
            <SparkleFillIcon size={12} /> Ask Claude
          </button>
        </span>
      </div>
      <textarea
        className="textarea"
        autoFocus
        placeholder="Leave a comment (added to your pending review)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onDone();
          submitOnModEnter(e, () => text.trim() && add.mutate());
        }}
        aria-label={`Comment on ${path} ${range}`}
      />
      <PlacementNote spot={{ path, side, line, startLine }} suggestion={hasSuggestion(text)} />
      <ErrorBanner error={add.error} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={discard}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={!text.trim() || add.isPending} onClick={() => add.mutate()}>
          {add.isPending && <Spinner size={12} />} Add review comment
        </button>
      </div>
    </div>
  );
}
